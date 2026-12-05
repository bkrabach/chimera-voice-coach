/**
 * Main-thread side of the audio engine: AudioContext + worklet node + analyser, coalesced
 * parameter messages (at most one per animation frame per kind) and telemetry fan-out.
 */
import workletUrl from "../worklet/processor.ts?worker&url";
import { chimeraModule } from "../wasm/chimera.ts";
import { preferPlaybackSession } from "./session.ts";
import type { ToWorklet, FromWorklet, TelemetryMessage, PlannedMessage, CreatureTelemetryMessage } from "../worklet/protocol.ts";
import type { BodyMix } from "../wasm/types.ts";
import type { HumanArtic } from "../wasm/types.ts";
import type { VoiceSource } from "../wasm/types.ts";

type Listener = (t: TelemetryMessage) => void;

/**
 * Wait for the audio to run, but not for ever. Safari's engine (every browser on an iPad or an
 * iPhone) starts audio only from a tap, and leaves resume() pending when it was called from
 * anything else, such as a file having been chosen: Analyze then sat at "Reading the file" and
 * never went on. The graph is built either way, and the next tap wakes it (`wake`).
 */
const settled = (p: Promise<unknown>): Promise<unknown> => Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, 800))]);

/** how long the room rings (s, to 60 dB down) and the gap before its first reflection (s) */
export const ROOM = { rt: 0.55, pre: 0.012 };

/**
 * A small room's impulse response, made here so nothing is fetched: noise that has died away by
 * 60 dB after `ROOM.rt` seconds, its highs sooner than its lows as in a furnished room, different
 * in each ear. The convolver scales it to unit loudness, so the send's gain is the room's level.
 */
export function roomImpulse(ctx: BaseAudioContext): AudioBuffer {
  const fs = ctx.sampleRate, i0 = Math.round(ROOM.pre * fs), n = i0 + Math.ceil(ROOM.rt * 1.15 * fs);
  const buf = ctx.createBuffer(2, n, fs);
  for (let c = 0; c < 2; c++) {
    const x = buf.getChannelData(c);
    let seed = c ? 0x9e3779b9 : 0x7f4a7c15, lp = 0;
    const noise = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 2147483648 - 1;
    };
    for (let i = i0; i < n; i++) {
      const t = (i - i0) / fs;
      // a one-pole low-pass that closes as the sound dies: about 9 kHz at first, 1.5 kHz at the end
      const open = 0.2 + 0.5 * Math.exp(-t / (ROOM.rt * 0.3));
      lp += open * (noise() - lp);
      x[i] = lp * Math.exp((-6.91 * t) / ROOM.rt);
    }
  }
  return buf;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  analyser: AnalyserNode | null = null;
  /** unsmoothed, short-window analyser for the spectrogram */
  analyserFast: AnalyserNode | null = null;
  /** long time-domain window for the waveform scope */
  analyserScope: AnalyserNode | null = null;
  private master: GainNode | null = null;
  /** the voice's own level, ahead of the master (Analyze fades the model voice against a recording) */
  private voice: GainNode | null = null;
  /** into the analysers only, never the speakers (a microphone must be seen, not played back) */
  private listen: GainNode | null = null;
  /** "close mic" chain: proximity bass, presence, compression (beatboxers cup the mic) */
  private micIn: AudioNode | null = null;
  private micOn = false;
  /** the voice alone, ahead of its level and the room: what Analyze times against a recording */
  voiceTap: AnalyserNode | null = null;
  /** an output nothing is heard from, for nodes that only listen (a tap must lead somewhere to be run) */
  quietOut: GainNode | null = null;
  /**
   * What Analyze knows of this device's timing (store.ts keeps it; here for the screen and the
   * debug handle): how late the model was last heard against the recording (s), or why that
   * could not be read; how far ahead of the playhead it is sent now on top of the engine's own
   * leads (negative: held back); and whether that was set by hand.
   */
  following: { lag: number | null; why: string; lead: number; byHand: boolean } = { lag: null, why: "", lead: 0, byHand: false };
  /** how much of the voice is sent into the room (0: dry, as the engine makes it) */
  private room = 0;
  private roomSend: GainNode | null = null;
  latest: TelemetryMessage | null = null;
  /** performance.now() when `latest` arrived */
  private latestAt = 0;
  latestCreature: CreatureTelemetryMessage | null = null;
  /** load of the most recent telemetry of either kind */
  load = 0;
  sampleRate = 48000;
  private listeners = new Set<Listener>();
  private pendingArtic: Partial<HumanArtic> | null = null;
  private pendingTipFree: boolean | undefined;
  private pendingSource: Partial<VoiceSource> | null = null;
  private pendingCParams: Record<string, number> | null = null;
  private flushScheduled = false;
  private readyListeners = new Set<() => void>();
  private plannedListeners = new Set<(p: PlannedMessage) => void>();
  /** most recent planned utterance (for timelines) */
  lastPlan: PlannedMessage | null = null;
  private speakId = 0;
  error: string | null = null;

  /** The human voice's clock now (s), extrapolated from the latest telemetry; null if none. */
  voiceClock(): number | null {
    if (!this.latest) return null;
    return this.latest.t.clock + Math.min(0.25, (performance.now() - this.latestAt) / 1000);
  }

  private tap: MediaStreamAudioDestinationNode | null = null;

  /** What the speakers play, as a media stream (to record a clip); null before start(). */
  recordStream(): MediaStream | null {
    if (!this.ctx || !this.master) return null;
    if (!this.tap) {
      this.tap = this.ctx.createMediaStreamDestination();
      this.master.connect(this.tap);
    }
    return this.tap.stream;
  }

  get running(): boolean {
    return !!this.ctx && this.ctx.state === "running";
  }

  async start(): Promise<void> {
    if (this.ctx) {
      await settled(this.ctx.resume());
      return;
    }
    // 48 kHz whatever the device runs at (the browser resamples): the airway's cost grows with
    // the square of its rate, and a 192 kHz device took ~3x the CPU of 48 kHz and starved the
    // worklet (load 120-150%, no sound; issue #33)
    preferPlaybackSession();
    const ctx = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 });
    // resume now, while the tap that called start() is still the current gesture: iOS Safari
    // refuses a resume() that comes after the awaits below (the context stays suspended, silent)
    const resumed = ctx.resume().catch(() => {});
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate;
    let node: AudioWorkletNode;
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      // the worklet instantiates the engine from the module compiled at startup (main.tsx)
      node = new AudioWorkletNode(ctx, "chimera", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { module: chimeraModule() } });
    } catch (e) {
      // without its worklet the context is empty: forget it, so a retry builds the graph again
      // instead of resuming a context with nothing in it (and reporting that the audio started)
      this.ctx = null;
      void ctx.close().catch(() => {});
      throw e;
    }
    this.node = node;
    const master = ctx.createGain();
    master.gain.value = 0.8;
    this.master = master;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.6;
    this.analyser = analyser;
    const fast = ctx.createAnalyser();
    fast.fftSize = 2048;
    fast.smoothingTimeConstant = 0;
    this.analyserFast = fast;
    const scope = ctx.createAnalyser();
    scope.fftSize = 16384;
    this.analyserScope = scope;
    // close-mic chain: proximity effect (low shelf), presence peak, fast compressor, make-up
    const shelf = ctx.createBiquadFilter();
    shelf.type = "lowshelf";
    shelf.frequency.value = 120;
    shelf.gain.value = 9;
    const presence = ctx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 3500;
    presence.Q.value = 0.8;
    presence.gain.value = 3;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -28;
    comp.knee.value = 8;
    comp.ratio.value = 5;
    comp.attack.value = 0.002;
    comp.release.value = 0.12;
    const makeup = ctx.createGain();
    makeup.gain.value = 2.2;
    shelf.connect(presence).connect(comp).connect(makeup).connect(master);
    this.micIn = shelf;
    const voice = ctx.createGain();
    this.voice = voice;
    node.connect(voice);
    const voiceTap = ctx.createAnalyser();
    voiceTap.fftSize = 2048;
    node.connect(voiceTap);
    this.voiceTap = voiceTap;
    // a tap that leads nowhere may never be run by the browser: a silent way out for it
    const quiet = ctx.createGain();
    quiet.gain.value = 0;
    quiet.connect(ctx.destination);
    voiceTap.connect(quiet);
    this.quietOut = quiet;
    voice.connect(this.micOn ? shelf : master);
    // a room for the voice: a send into a short reverb made here (roomImpulse). Dry until
    // something asks for it (Coach does: setRoom).
    const send = ctx.createGain();
    send.gain.value = this.room;
    const verb = ctx.createConvolver();
    verb.buffer = roomImpulse(ctx);
    send.connect(verb).connect(master);
    voice.connect(send);
    this.roomSend = send;
    master.connect(ctx.destination);
    master.connect(analyser);
    master.connect(fast);
    master.connect(scope);
    const listen = ctx.createGain();
    listen.connect(analyser);
    listen.connect(fast);
    listen.connect(scope);
    this.listen = listen;
    node.port.onmessage = (e: MessageEvent<FromWorklet>) => {
      const m = e.data;
      if (m.type === "telemetry") {
        this.latest = m;
        this.latestAt = performance.now();
        this.latestCreature = null;
        this.load = m.load;
        for (const l of this.listeners) l(m);
      } else if (m.type === "ctelemetry") {
        this.latestCreature = m;
        this.latest = null;
        this.load = m.load;
      } else if (m.type === "planned") {
        this.lastPlan = m;
        for (const l of this.plannedListeners) l(m);
      } else if (m.type === "ready") {
        for (const l of this.readyListeners) l();
      } else if (m.type === "error") {
        this.error = m.message;
        console.error("worklet:", m.message);
      }
    };
    // a second chance where the first resume was refused (the result is what callers see)
    await settled(resumed.then(() => ctx.resume()));
  }

  /**
   * Ask a context that is not running to run. Call it from a tap: where the browser would not
   * start the audio outside one (see `settled`), this is what starts it.
   */
  wake(): void {
    if (this.ctx && this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
  }

  onTelemetry(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onPlanned(l: (p: PlannedMessage) => void): () => void {
    this.plannedListeners.add(l);
    return () => this.plannedListeners.delete(l);
  }

  /** Send a gestural plan (times relative to now). Returns the request id. */
  schedule(plan: { gestures: import("../wasm/types.ts").Gesture[]; segments: import("../wasm/types.ts").PlannedSegment[]; end: number }, replace = true): number {
    const id = ++this.speakId;
    this.send({ type: "schedule", gestures: plan.gestures, segments: plan.segments, end: plan.end, id, replace });
    return id;
  }

  /** Switch voice ("human" or a creature id), starting the creature from the given settings. */
  setCreature(id: string, params?: Record<string, number>): void {
    // settings still waiting for the next frame belong to the previous creature
    this.pendingCParams = null;
    this.send({ type: "creature", id, params });
  }

  setCreatureParams(values: Record<string, number>): void {
    this.pendingCParams = { ...(this.pendingCParams ?? {}), ...values };
    this.scheduleFlush();
  }

  playCall(id: string, pitch?: number, amp?: number): void {
    this.send({ type: "call", id, pitch, amp });
  }

  stopCall(): void {
    this.send({ type: "stopCall" });
  }

  stopSpeech(): void {
    this.send({ type: "stopSpeech" });
  }

  /** The output's RMS over the fast analyser's window (~40 ms); 0 before start(). */
  level(): number {
    const a = this.analyserFast;
    if (!a) return 0;
    const buf = new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(buf);
    let s = 0;
    for (const x of buf) s += x * x;
    return Math.sqrt(s / buf.length);
  }

  /**
   * Resolves once the output has stayed below `floor` for `hold` s, or after `max` s: a clip
   * mustn't open on the tail of what was sounding (a stopped song keeps ringing for a moment).
   */
  async quiet(floor = 0.003, hold = 0.15, max = 2): Promise<void> {
    const t0 = performance.now();
    let since = t0;
    while (performance.now() - t0 < max * 1000) {
      const t = performance.now();
      if (this.level() >= floor) since = t;
      else if (t - since >= hold * 1000) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  onReady(l: () => void): () => void {
    this.readyListeners.add(l);
    return () => this.readyListeners.delete(l);
  }

  private send(m: ToWorklet): void {
    this.node?.port.postMessage(m);
  }

  /** Route the voice through the close-mic chain (on) or straight to the output (off). */
  setMic(on: boolean): void {
    if (on === this.micOn) return;
    this.micOn = on;
    if (!this.voice || !this.master || !this.micIn) return;
    this.voice.disconnect();
    this.voice.connect(on ? this.micIn : this.master);
    if (this.roomSend) this.voice.connect(this.roomSend);
  }

  /**
   * Put the voice in a room: `send` is how much of it goes into the reverb (0 is dry). The engine
   * makes a voice with no room on it at all, which nobody ever hears of a real one and which is
   * tiring on headphones; Coach sings its takes in a small one.
   */
  setRoom(send: number): void {
    this.room = send;
    if (this.roomSend && this.ctx) this.roomSend.gain.setTargetAtTime(send, this.ctx.currentTime, 0.05);
  }

  setBeat(m: { steps?: import("../wasm/types.ts").BeatStep[] | (import("../wasm/types.ts").BeatStep | null)[]; bpm?: number; swing?: number; playing?: boolean }): void {
    this.send({ type: "beat", ...m });
  }

  /** End the sung note (open-ended gestures) with this tag. */
  release(tag: number): void {
    this.send({ type: "release", tag });
  }

  /** Gestures planned on the main thread, times relative to arrival + lead (live playing). */
  scheduleGestures(gestures: import("../wasm/types.ts").Gesture[], lead = 0.006): void {
    this.send({ type: "schedule", gestures, segments: [], end: 0, id: ++this.speakId, replace: false, lead });
  }

  beatHit(id: string, note?: number, accent?: number): void {
    this.send({ type: "beatHit", id, note, accent });
  }

  /** The engine voice's level (1 = as it is), separate from the master volume. */
  setVoiceLevel(v: number): void {
    if (this.voice && this.ctx) this.voice.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Where another sound (a recording played beside the voice) joins the output and the analysers; null before start(). */
  get mixIn(): AudioNode | null {
    return this.master;
  }

  /** Where a sound that should be seen but not heard (the singer's microphone) joins the analysers; null before start(). */
  get listenIn(): AudioNode | null {
    return this.listen;
  }

  setVolume(v: number): void {
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  setBody(body: BodyMix): void {
    this.send({ type: "body", body });
  }

  gate(level: number): void {
    this.send({ type: "gate", level });
  }

  /** Coalesced: many calls within a frame become one message. */
  setArtic(values: Partial<HumanArtic>, tipFree?: boolean): void {
    this.pendingArtic = { ...(this.pendingArtic ?? {}), ...values };
    if (tipFree !== undefined) this.pendingTipFree = tipFree;
    this.scheduleFlush();
  }

  setSource(values: Partial<VoiceSource>): void {
    this.pendingSource = { ...(this.pendingSource ?? {}), ...values };
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    const flush = () => {
      this.flushScheduled = false;
      if (this.pendingArtic || this.pendingTipFree !== undefined) {
        this.send({ type: "artic", values: this.pendingArtic ?? {}, tipFree: this.pendingTipFree });
        this.pendingArtic = null;
        this.pendingTipFree = undefined;
      }
      if (this.pendingSource) {
        this.send({ type: "source", values: this.pendingSource });
        this.pendingSource = null;
      }
      if (this.pendingCParams) {
        this.send({ type: "cparams", values: this.pendingCParams });
        this.pendingCParams = null;
      }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(flush);
    else setTimeout(flush, 16);
  }
}

export const engine = new AudioEngine();
