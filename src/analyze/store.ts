/**
 * Analyze's state: the recording that was opened, its analysis, and its playback. While the
 * recording plays, the engine is driven from the analysis frame under the playhead, so the head,
 * the folds and the spectrum show what was measured, and the engine's own voice (the "model")
 * can be faded in against the original.
 */
import { create } from "zustand";
import { engine } from "../audio/AudioEngine.ts";
import { useStore } from "../ui/store.ts";
import { sameBody, type BodyMix } from "../ui/body.ts";
import { DEFAULT_SOURCE, type HumanArtic, type VoiceSource } from "../wasm/engine.ts";
import { KIND, type VoiceTrack } from "./analyze.ts";
import type { Mark } from "./demo.ts";
import { askWorker, nextId } from "./client.ts";
import { articAt, envelopeLag, follow, frameAt, sourceAt as sourceOf, type LevelPair } from "./follow.ts";
import { forgetSong, listSongs, loadSong, saveSong, songId, touchSong, TRACK_VERSION, type SavedSong, type SavedTrack } from "./library.ts";

export type Status = "empty" | "working" | "ready" | "error";

interface AnalyzeState {
  status: Status;
  stage: string;
  progress: number;
  error: string | null;
  /** the file's name, or "Demo" */
  name: string | null;
  track: VoiceTrack | null;
  /** what was sung when, where that is known (the demo) */
  marks: Mark[];
  playing: boolean;
  rate: number;
  /** 0 the recording alone … 1 the model voice alone */
  mix: number;
  loop: [number, number] | null;
  /** which sound plays: the isolated vocal, or the full track it came from */
  heard: "vocal" | "full";
  hasFull: boolean;
  /** can full tracks be split here (the local helper is running)? null until asked */
  canIsolate: boolean | null;
  /** the songs kept in this browser, most recently opened first (library.ts) */
  saved: SavedSong[];
  /** the kept song that is open now, if the one open is kept */
  savedId: string | null;
  /** why the open song could not be kept (no storage, or it is full) */
  keepError: string | null;
  open: (file: File, isolate: boolean) => Promise<void>;
  /** open a kept song again: no file to choose, no isolating, and no analysing if what is kept still fits */
  reopen: (id: string) => Promise<void>;
  forget: (id: string) => Promise<void>;
  refreshSaved: () => Promise<void>;
  demo: () => Promise<void>;
  toggle: () => void;
  seek: (t: number) => void;
  setRate: (r: number) => void;
  setMix: (m: number) => void;
  setLoop: (l: [number, number] | null) => void;
  setHeard: (h: "vocal" | "full") => void;
  checkIsolate: () => Promise<void>;
}

// ------------------------------------------------------------------ outside React

/** the newest request: an older one's result is dropped */
let request = 0;
/** the vocal, mono at the context's rate: kept so another body can be matched without reopening */
let samples: { x: Float32Array; fs: number } | null = null;
let trackBody: BodyMix | null = null;
/** the level the recording's louder singing reaches (dB) */
let loud = -20;
/** the open song as the library knows it (null for the demo) */
let song: { key: string; name: string } | null = null;

interface Player {
  el: HTMLAudioElement;
  node: MediaElementAudioSourceNode;
  url: string;
}
const players: { vocal: Player | null; full: Player | null } = { vocal: null, full: null };
let recGain: GainNode | null = null;
/** the recording as it enters the mix, to time the model against (keepTime) */
let recTap: AnalyserNode | null = null;
let raf = 0;
let entered = false;

function current(): Player | null {
  const s = useAnalyze.getState();
  return (s.heard === "full" ? players.full : null) ?? players.vocal;
}

/** The playhead (s). */
export function position(): number {
  return current()?.el.currentTime ?? 0;
}

function disposePlayers(): void {
  for (const k of ["vocal", "full"] as const) {
    const p = players[k];
    if (!p) continue;
    p.el.pause();
    p.node.disconnect();
    URL.revokeObjectURL(p.url);
    players[k] = null;
  }
}

function makePlayer(blob: Blob): Player {
  const ctx = engine.ctx!;
  if (!recGain) {
    recGain = ctx.createGain();
    recGain.connect(engine.mixIn!);
    recTap = ctx.createAnalyser();
    recTap.fftSize = 2048;
    if (engine.quietOut) recTap.connect(engine.quietOut);
  }
  const url = URL.createObjectURL(blob);
  const el = new Audio();
  el.preload = "auto";
  el.src = url;
  // slowed down, the pitch stays where it was sung
  (el as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
  const node = ctx.createMediaElementSource(el);
  node.connect(recGain);
  node.connect(recTap!);
  return { el, node, url };
}

function applyMix(): void {
  const m = useAnalyze.getState().mix;
  if (recGain && engine.ctx) recGain.gain.setTargetAtTime(Math.cos((m * Math.PI) / 2), engine.ctx.currentTime, 0.02);
  engine.setVoiceLevel(entered ? Math.sin((m * Math.PI) / 2) : 1);
}

/** 16-bit mono WAV of a float signal. */
export function encodeWav(x: Float32Array, fs: number): Blob {
  const buf = new ArrayBuffer(44 + x.length * 2);
  const dv = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  dv.setUint32(4, 36 + x.length * 2, true);
  str(8, "WAVEfmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, fs, true);
  dv.setUint32(28, fs * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  str(36, "data");
  dv.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), true);
  return new Blob([buf], { type: "audio/wav" });
}

/** progress of the newest request, onto the screen */
const stageOf = (id: number) => (stage: string, fraction: number) => {
  if (id === request) useAnalyze.setState({ stage, progress: fraction });
};

function setTrack(track: VoiceTrack, body: BodyMix): void {
  trackBody = body;
  const lv: number[] = [];
  for (let i = 0; i < track.n; i++) if (track.kind[i] === KIND.voiced) lv.push(track.level[i]);
  lv.sort((a, b) => a - b);
  loud = lv.length ? lv[Math.floor(lv.length * 0.95)] : -20;
  useAnalyze.setState({ track, status: "ready", stage: "", progress: 1, error: null });
}

const fail = (e: unknown) => useAnalyze.setState({ status: "error", error: e instanceof Error ? e.message : String(e), playing: false });

/** Keep the open song's analysis in the library, and its sound too the first time (`audio`). */
async function keep(track: VoiceTrack, body: BodyMix, audio: { vocal: Blob; full: Blob | null } | null): Promise<void> {
  const it = song;
  if (!it) return;
  try {
    await saveSong(it.name, { id: it.key, track, body, version: TRACK_VERSION }, audio && { id: it.key, ...audio });
    const saved = await listSongs();
    if (song === it) useAnalyze.setState({ saved, savedId: it.key, keepError: null });
    else useAnalyze.setState({ saved });
  } catch (e) {
    if (song === it) useAnalyze.setState({ savedId: null, keepError: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * Show a song: decode its vocal, make its players, and analyse it, or take the analysis that was
 * kept if it was made by this version for the body shown. Then keep what is new.
 */
async function present(id: number, vocal: Blob, full: Blob | null, kept: SavedTrack | null, isKept: boolean): Promise<void> {
  useAnalyze.setState({ stage: "Decoding", progress: 0 });
  const audio = await engine.ctx!.decodeAudioData(await vocal.arrayBuffer());
  const x = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c);
    for (let i = 0; i < x.length; i++) x[i] += ch[i] / audio.numberOfChannels;
  }
  if (id !== request) return;
  samples = { x, fs: audio.sampleRate };
  disposePlayers();
  players.vocal = makePlayer(vocal);
  players.full = full ? makePlayer(full) : null;
  useAnalyze.setState({ hasFull: !!full, heard: "vocal" });
  applyMix();
  const body = useStore.getState().body;
  const fits = !!kept && kept.version === TRACK_VERSION && sameBody(kept.body, body);
  const track = fits ? kept.track : (await askWorker({ type: "analyze", id, samples: x.slice(), sampleRate: audio.sampleRate, body }, [], stageOf(id))).track;
  if (id !== request) return;
  setTrack(track, body);
  if (fits) {
    // nothing new to write: it only moves to the top of the list
    const it = song, line = useAnalyze.getState().saved.find((k) => k.id === it?.key);
    useAnalyze.setState({ savedId: it?.key ?? null, keepError: null });
    if (line) void touchSong(line).then(listSongs).then((saved) => useAnalyze.setState({ saved }), () => {});
  } else void keep(track, body, isKept ? null : { vocal, full });
}

// ------------------------------------------------------------------ driving the engine

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** a frame's source settings at this recording's loudness (follow.ts) */
export const sourceAt = (t: VoiceTrack, i: number, loudDb: number = loud): Partial<VoiceSource> => sourceOf(t, i, loudDb);
export { articAt, frameAt };

// ------------------------------------------------------------------ keeping time on this device

/**
 * Between a command sent here and the engine singing it, a device adds its own delay (the
 * message to the audio thread, the size of its audio buffers), and it plays the recording
 * itself a little before or after the playhead it reports. On a desktop the two come to 10 to
 * 25 ms; on an iPad they were plain to hear. They are not guessed: while a recording plays, its
 * loudness and the model's are read at the same moments, where they are mixed (so whatever
 * comes after, a Bluetooth speaker included, delays both alike), and the model is sent that
 * much earlier, or later. Learned once per device and kept. It can also be set by hand
 * (`nudgeLead`), which holds it there until `autoLead`.
 */
const LEAD_STORE = "analyze.lead", HAND_STORE = "analyze.lead.byHand";
const MIN_LEAD = -0.6, MAX_LEAD = 0.9;
const within = (v: number) => Math.max(MIN_LEAD, Math.min(MAX_LEAD, v));
const kept = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const keep2 = (): void => {
  try {
    localStorage.setItem(LEAD_STORE, lead.toFixed(3));
    localStorage.setItem(HAND_STORE, byHand ? "1" : "");
  } catch {
    /* private mode: learned again next time */
  }
};
let lead = Number.isFinite(Number(kept(LEAD_STORE))) ? within(Number(kept(LEAD_STORE))) : 0;
let byHand = kept(HAND_STORE) === "1";
let lastLag: number | null = null, lastWhy = "";
const tell = (): void => {
  engine.following = { lag: lastLag, why: lastWhy, lead, byHand };
};
tell();
let levels: LevelPair[] = [];
const tapA = new Float32Array(1024), tapB = new Float32Array(1024);
const levelOf = (x: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return 10 * Math.log10(s / x.length + 1e-12);
};

/** Move the model's timing by hand (s; positive: earlier). It stays where it is put until `autoLead`. */
export function nudgeLead(by: number): void {
  lead = within(lead + by);
  byHand = true;
  levels = [];
  keep2();
  tell();
}

/** Back to measuring the timing while a recording plays. */
export function autoLead(): void {
  byHand = false;
  levels = [];
  keep2();
  tell();
}

/** One reading of both loudnesses; every few seconds of them, move the lead by what they say. */
function keepTime(): void {
  const s = useAnalyze.getState();
  // the full track's level is the band's, not the voice's: nothing to learn from it
  if (!s.playing || s.heard !== "vocal" || !recTap || !engine.voiceTap) {
    levels = [];
    return;
  }
  recTap.getFloatTimeDomainData(tapA);
  engine.voiceTap.getFloatTimeDomainData(tapB);
  levels.push({ t: performance.now() / 1000, rec: levelOf(tapA), model: levelOf(tapB) });
  if (levels[levels.length - 1].t - levels[0].t < 5) return;
  const read = envelopeLag(levels);
  levels = [];
  lastLag = read.lag;
  lastWhy = read.why;
  // Within 8 ms is in time. Far out, nearly all the way at once; closer in, 0.4 of the way: one
  // reading is good to about 20 ms (it leans on whether its notes mostly started or stopped), so
  // close in it is averaged rather than followed. Set by hand, it is only reported.
  if (read.lag !== null && !byHand && Math.abs(read.lag) >= 0.008) {
    lead = within(lead + (Math.abs(read.lag) > 0.1 ? 0.9 : 0.4) * read.lag);
    keep2();
  }
  tell();
}

function drive(): void {
  raf = requestAnimationFrame(drive);
  const s = useAnalyze.getState();
  const t = s.track;
  const p = current();
  if (!t || !p || !useStore.getState().started) return;
  let now = p.el.currentTime;
  if (s.playing) {
    if (s.loop && (now >= s.loop[1] || now < s.loop[0] - 0.05)) {
      p.el.currentTime = s.loop[0];
      now = s.loop[0];
    }
    if (p.el.ended) {
      useAnalyze.setState({ playing: false });
      engine.gate(0);
      return;
    }
  }
  keepTime();
  const f = follow(t, now, loud, lead, s.rate);
  if (f.artic) engine.setArtic(f.artic, true);
  if (f.source) {
    engine.setSource(f.source);
    engine.gate(s.playing ? 1 : 0);
  } else engine.gate(0);
}

/** Entering Analyze: the engine follows the playhead. */
export function enterAnalyze(): void {
  if (entered) return;
  entered = true;
  applyMix();
  raf = requestAnimationFrame(drive);
  void useAnalyze.getState().checkIsolate();
  void useAnalyze.getState().refreshSaved();
}

/** Leaving Analyze: silence, and the other tabs get their voice back. */
export function leaveAnalyze(): void {
  if (!entered) return;
  entered = false;
  cancelAnimationFrame(raf);
  current()?.el.pause();
  useAnalyze.setState({ playing: false });
  engine.gate(0);
  engine.setVoiceLevel(1);
  const st = useStore.getState();
  st.setSource({ ...DEFAULT_SOURCE, f0: st.source.f0 });
  st.setArtic({ velum: -0.15, epilarynx: 0, ventricular: 0 }, true);
}

/** The body changed: the same recording is matched against the new body's shapes. */
export async function rematch(): Promise<void> {
  const body = useStore.getState().body;
  if (!samples || !trackBody || sameBody(body, trackBody) || useAnalyze.getState().status === "working") return;
  const id = (request = nextId());
  useAnalyze.setState({ status: "working", stage: "Matching the new body", progress: 0, playing: false });
  current()?.el.pause();
  try {
    const r = await askWorker({ type: "analyze", id, samples: samples.x.slice(), sampleRate: samples.fs, body }, [], stageOf(id));
    if (id !== request) return;
    setTrack(r.track, body);
    // a kept song is kept as it was last seen: its sound is there already
    if (useAnalyze.getState().savedId) void keep(r.track, body, null);
  } catch (e) {
    if (id === request) fail(e);
  }
}

// ------------------------------------------------------------------ the store

export const useAnalyze = create<AnalyzeState>((set, get) => ({
  status: "empty",
  stage: "",
  progress: 0,
  error: null,
  name: null,
  track: null,
  marks: [],
  playing: false,
  rate: 1,
  mix: 0,
  loop: null,
  heard: "vocal",
  hasFull: false,
  canIsolate: null,
  saved: [],
  savedId: null,
  keepError: null,
  refreshSaved: async () => set({ saved: await listSongs() }),
  forget: async (id) => {
    await forgetSong(id).catch(() => {});
    set({ saved: await listSongs(), ...(get().savedId === id ? { savedId: null } : {}) });
  },
  reopen: async (key) => {
    const id = (request = nextId());
    current()?.el.pause();
    const line = get().saved.find((k) => k.id === key);
    set({ status: "working", stage: "Opening the saved song", progress: 0, error: null, name: line?.name ?? "Saved song", playing: false, loop: null, marks: [], track: null, savedId: null, keepError: null });
    try {
      await useStore.getState().start();
      if (!useStore.getState().started || !engine.ctx) throw new Error(useStore.getState().startError ?? "the audio could not start");
      const kept = await loadSong(key);
      if (id !== request) return;
      if (!kept) {
        set({ saved: await listSongs() });
        throw new Error("that song is no longer kept in this browser: open its file again");
      }
      song = { key, name: line?.name ?? "Saved song" };
      await present(id, kept.audio.vocal, kept.audio.full, kept.track, true);
    } catch (e) {
      if (id === request) fail(e);
    }
  },
  checkIsolate: async () => {
    try {
      const r = await fetch("/api/separate");
      const j = r.ok ? ((await r.json()) as { available?: boolean }) : {};
      set({ canIsolate: !!j.available });
    } catch {
      set({ canIsolate: false });
    }
  },
  open: async (file, isolate) => {
    const id = (request = nextId());
    current()?.el.pause();
    set({ status: "working", stage: "Reading the file", progress: 0, error: null, name: file.name, playing: false, loop: null, marks: [], track: null, savedId: null, keepError: null });
    try {
      await useStore.getState().start();
      if (!useStore.getState().started || !engine.ctx) throw new Error(useStore.getState().startError ?? "the audio could not start");
      // the same file opened the same way before: what was kept of it, without isolating it again
      const key = songId(file, isolate);
      const kept = await loadSong(key).catch(() => null);
      if (id !== request) return;
      song = { key, name: file.name };
      if (kept) return await present(id, kept.audio.vocal, kept.audio.full, kept.track, true);
      let vocal: Blob = file;
      if (isolate) {
        set({ stage: "Isolating the vocal from the track (a minute or two)", progress: 0 });
        const res = await fetch("/api/separate", { method: "POST", headers: { "content-type": "application/octet-stream", "x-filename": encodeURIComponent(file.name) }, body: file });
        if (!res.ok) {
          let msg = `the vocal could not be isolated (HTTP ${res.status})`;
          try {
            msg = ((await res.json()) as { error?: string }).error ?? msg;
          } catch {
            /* not JSON: keep the status */
          }
          throw new Error(msg);
        }
        vocal = await res.blob();
      }
      if (id !== request) return;
      await present(id, vocal, isolate ? file : null, null, false);
    } catch (e) {
      if (id === request) fail(e);
    }
  },
  demo: async () => {
    const id = (request = nextId());
    current()?.el.pause();
    song = null;
    set({ status: "working", stage: "Singing the demo", progress: 0, error: null, name: "Demo: the synthesizer sings Coach's takes", playing: false, loop: null, marks: [], track: null, savedId: null, keepError: null });
    try {
      await useStore.getState().start();
      if (!useStore.getState().started || !engine.ctx) throw new Error(useStore.getState().startError ?? "the audio could not start");
      const body = useStore.getState().body;
      const r = await askWorker({ type: "demo", id, body }, [], stageOf(id));
      if (id !== request || !r.demo) return;
      samples = { x: r.demo.samples, fs: r.demo.sampleRate };
      disposePlayers();
      players.vocal = makePlayer(encodeWav(r.demo.samples, r.demo.sampleRate));
      set({ hasFull: false, heard: "vocal", marks: r.demo.marks });
      applyMix();
      setTrack(r.track, body);
    } catch (e) {
      if (id === request) fail(e);
    }
  },
  toggle: () => {
    const p = current();
    if (!p || get().status !== "ready") return;
    if (get().playing) {
      p.el.pause();
      engine.gate(0);
      set({ playing: false });
      return;
    }
    const s = get();
    if (p.el.ended || p.el.currentTime >= p.el.duration - 0.05) p.el.currentTime = s.loop ? s.loop[0] : 0;
    p.el.playbackRate = s.rate;
    void engine.ctx?.resume();
    void p.el.play().then(
      () => set({ playing: true }),
      (e) => fail(e),
    );
  },
  seek: (t) => {
    const p = current();
    if (!p) return;
    p.el.currentTime = Math.max(0, Math.min(Number.isFinite(p.el.duration) ? p.el.duration : t, t));
  },
  setRate: (r) => {
    set({ rate: r });
    const p = current();
    if (p) p.el.playbackRate = r;
  },
  setMix: (m) => {
    set({ mix: clamp01(m) });
    applyMix();
  },
  setLoop: (l) => set({ loop: l && l[1] - l[0] > 0.15 ? l : null }),
  setHeard: (h) => {
    const was = current();
    const at = was?.el.currentTime ?? 0;
    const playing = get().playing;
    was?.el.pause();
    set({ heard: h });
    const p = current();
    if (!p) return;
    p.el.currentTime = at;
    p.el.playbackRate = get().rate;
    if (playing) void p.el.play();
  },
}));
