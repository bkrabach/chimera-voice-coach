/**
 * The model voice following a recording: what the engine is sent, frame by frame, so that it
 * sings what was measured. No audio here, so the same code drives the live engine (store.ts) and
 * an offline one (tests/follow.test.ts, which checks that the model keeps time with the recording).
 */
import type { HumanArtic, VoiceSource } from "../wasm/types.ts";
import type { VoiceTrack } from "./analyze.ts";

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
/** piecewise-linear lookup */
function table(x: number, pts: [number, number][]): number {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) return pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * (x - pts[i - 1][0])) / (pts[i][0] - pts[i - 1][0]);
  return pts[pts.length - 1][1];
}

/**
 * The engine's source settings that read about the same on the scales as a frame does: the inverse
 * of what tools/coach-takes.ts and tools/analyze-calibrate.ts measure on the engine's own singing
 * (its falsetto, tension 0.05, reads drive 0.07; flow, 0.5, about 0.3 to 0.7; chest, 0.72, 0.83;
 * pressed, 0.95, 0.92; breathiness 0.5 reads air 0.65; distortion 0.36 reads grit 0.95). This is
 * the model voice imitating the recording, not a measurement of the singer's folds.
 */
export function sourceAt(t: VoiceTrack, i: number, loudDb: number): Partial<VoiceSource> {
  const tension = table(t.press[i], [[0.05, 0.05], [0.3, 0.42], [0.55, 0.55], [0.85, 0.72], [0.95, 0.95]]);
  const grit = t.grit[i];
  return {
    f0: t.f0[i],
    glide: 0.012,
    vibratoDepth: 0,
    drift: 0,
    fry: 0,
    roughness: 0,
    voiced: true,
    tension,
    brightness: 0.1 + 0.5 * t.press[i],
    breathiness: 0.05 + 0.7 * t.breath[i],
    distortion: grit > 0.4 ? 0.1 + 0.45 * grit : 0,
    pressure: 5 + 8 * clamp01((t.level[i] - (loudDb - 28)) / 28) + 3 * t.press[i],
  };
}

/**
 * The posture drawn for a frame: the shape that gives its measured formants, with the twang funnel
 * narrowed by its ring and the false folds drawn in by its grit. Those two are how the model makes
 * ring and grit, drawn so the head shows them; the sound alone does not say how the singer made them.
 */
export function articAt(t: VoiceTrack, i: number): Partial<HumanArtic> {
  const a: Record<string, number> = {};
  const nK = t.keys.length;
  for (let k = 0; k < nK; k++) a[t.keys[k]] = t.artic[i * nK + k];
  a.epilarynx = 0.12 + 0.78 * t.ring[i];
  a.ventricular = 0.9 * t.grit[i];
  a.velum = -0.15;
  return a as Partial<HumanArtic>;
}

/** the frame index at a time, inside the track */
export const frameAt = (t: VoiceTrack, sec: number) => Math.max(0, Math.min(t.n - 1, Math.round(sec / t.hop)));

/**
 * How far ahead of the playhead the engine is sent the recording (s of real time). The engine
 * does not answer at once: the tongue and jaw take time to arrive, the pitch glides, and the
 * breath takes time to open and to close. Sent what is under the playhead, the model sings behind
 * the recording. With these, an engine driven with no delay at all keeps time with it to about
 * 10 ms (tests/follow.test.ts); what a device adds on top is measured as it plays (`envelopeLag`).
 */
export const LEAD = { artic: 0.035, source: 0.025 };

/**
 * What to send the engine with the playhead at `now`: the posture, and the source settings, or
 * null where the recording is not singing (the breath closes). `extra` (s of real time) is added
 * to both leads: what the device adds between this call and the engine singing it, less how
 * late it plays the recording itself (so it can be negative: the model is then held back).
 * `rate` is the playback speed: slowed down, the same delay is less of the recording.
 */
export function follow(t: VoiceTrack, now: number, loudDb: number, extra = 0, rate = 1): { artic: Partial<HumanArtic> | null; source: Partial<VoiceSource> | null } {
  const i = frameAt(t, now + (LEAD.artic + extra) * rate), j = frameAt(t, now + (LEAD.source + extra) * rate);
  return { artic: t.artic.length ? articAt(t, i) : null, source: t.f0[j] > 0 && t.shape[j] >= 0 ? sourceAt(t, j, loudDb) : null };
}

/** the recording's and the model's loudness (dB) read at the same moment `t` (s) */
export interface LevelPair {
  t: number;
  rec: number;
  model: number;
}

/** a reading of the model's lag, or why there is none */
export interface LagReading {
  /** s the model is heard after the recording (negative: before it), or null */
  lag: number | null;
  why: "" | "too short a stretch" | "the recording's level is not moving" | "the model's level is not moving" | "no shift lines them up";
}

/**
 * How late the model's loudness is against the recording's (negative: early), from the two read
 * together over a few seconds: the shift, up to `maxLag` either way, that lines up where the
 * notes start and stop. No reading from too short a stretch, from a level that hardly moves (one
 * long note, or a tap that hears nothing), or when no shift makes the two agree.
 */
export function envelopeLag(pairs: LevelPair[], maxLag = 0.9): LagReading {
  const none = (why: LagReading["why"]): LagReading => ({ lag: null, why });
  if (pairs.length < 30) return none("too short a stretch");
  const step = 0.01, t0 = pairs[0].t, n = Math.floor((pairs[pairs.length - 1].t - t0) / step);
  if (n < 250 || n * step < 2.5 * maxLag) return none("too short a stretch");
  // onto an even 10 ms grid, each no further under its own peak than 45 dB (silence is silence)
  const grid = (key: "rec" | "model"): Float64Array | null => {
    const g = new Float64Array(n);
    let k = 0, peak = -Infinity;
    for (let i = 0; i < n; i++) {
      const t = t0 + i * step;
      while (k + 1 < pairs.length - 1 && pairs[k + 1].t <= t) k++;
      const a = pairs[k], b = pairs[k + 1], u = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
      g[i] = a[key] + (b[key] - a[key]) * u;
      peak = Math.max(peak, g[i]);
    }
    let mean = 0;
    for (let i = 0; i < n; i++) mean += (g[i] = Math.max(g[i], peak - 45)) / n;
    let sd = 0;
    for (let i = 0; i < n; i++) sd += (g[i] - mean) ** 2 / n;
    sd = Math.sqrt(sd);
    // notes starting and stopping move the level by 15 dB and more; a held note whose level only drifts says nothing about timing
    if (sd < 6) return null;
    for (let i = 0; i < n; i++) g[i] = (g[i] - mean) / sd;
    return g;
  };
  const r = grid("rec"), m = grid("model");
  if (!r) return none("the recording's level is not moving");
  if (!m) return none("the model's level is not moving");
  const L = Math.round(maxLag / step);
  const at = (lag: number) => {
    let s = 0, c = 0;
    for (let i = Math.max(0, -lag); i < Math.min(n, n - lag); i++) {
      s += r[i] * m[i + lag];
      c++;
    }
    return s / c;
  };
  const fit: number[] = [];
  let top = -2;
  for (let lag = -L; lag <= L; lag++) top = Math.max(top, (fit[lag + L] = at(lag)));
  if (top < 0.6) return none("no shift lines them up");
  // Sung to a beat, the notes line up again a beat away, nearly as well. Of the shifts that fit
  // about as well as the best, the smallest is the delay: a device is late by a part of a second,
  // not by a bar.
  let bl = NaN;
  for (let lag = -L + 1; lag < L; lag++) {
    const v = fit[lag + L];
    if (v >= top - 0.05 && v >= fit[lag + L - 1] && v >= fit[lag + L + 1] && !(Math.abs(lag) >= Math.abs(bl))) bl = lag;
  }
  if (Number.isNaN(bl)) return none("no shift lines them up");
  const best = fit[bl + L];
  const y0 = at(bl - 1), y2 = at(bl + 1), den = y0 - 2 * best + y2;
  return { lag: (bl + (den < 0 ? (0.5 * (y0 - y2)) / den : 0)) * step, why: "" };
}
