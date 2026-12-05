/**
 * The model voice keeps time with the recording it follows (Analyze's Recording <-> Model blend).
 * Sent what is under the playhead, the engine sings behind it: its breath, its pitch and its
 * mouth all take time. And a device adds its own delay on top (an iPad's was plain to hear), which
 * Analyze measures as it plays from the two loudnesses. Both halves are checked here: the engine
 * with no delay at all, and the measurement on loudnesses with a known shift.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { initEngine } from "./harness.ts";
import { OfflineVoice } from "../tools/lib/voice.ts";
import { envelopeLag, follow, frameAt, LEAD, type LevelPair } from "../src/analyze/follow.ts";
import type { VoiceTrack } from "../src/analyze/analyze.ts";

const fs = 48000;

describe("the loudness lag between a recording and the model", () => {
  /** notes that start and stop, read every 16 ms or so, the model `shift` s after the recording */
  const pairs = (shift: number, seconds = 5, model?: (t: number) => number): LevelPair[] => {
    const level = (t: number) => {
      const u = ((t % 0.72) + 0.72) % 0.72;
      // a note of 0.45 s: up in 30 ms, down in 60 ms, silence between
      const on = Math.min(1, u / 0.03) * Math.min(1, Math.max(0, (0.45 - u) / 0.06));
      return -70 + 50 * on + 3 * Math.sin(t * 9);
    };
    const out: LevelPair[] = [];
    for (let t = 0, k = 0; t < seconds; t += 0.0167 + 0.004 * Math.sin(k++ * 1.7)) out.push({ t, rec: level(t), model: (model ?? ((x) => level(x - shift)))(t) });
    return out;
  };

  test("a model 80 ms late, 30 ms early, and far out either way (0.6 s late, 0.4 s early) are read to within 6 ms", () => {
    // irregular notes, so that a far shift cannot be mistaken for the next note
    const far = (shift: number) => {
      const starts = [0.2, 0.9, 1.35, 2.3, 2.75, 3.6, 4.6, 5.0, 5.9, 6.7, 7.3];
      const level = (t: number) => {
        const before = starts.filter((x) => x <= t), u = before.length ? t - before[before.length - 1] : 9;
        return -70 + 50 * Math.min(1, u / 0.03) * Math.min(1, Math.max(0, (0.3 - u) / 0.06));
      };
      const out: LevelPair[] = [];
      for (let t = 0, k = 0; t < 8; t += 0.0167 + 0.004 * Math.sin(k++ * 1.7)) out.push({ t, rec: level(t), model: level(t - shift) });
      return out;
    };
    expect(Math.abs(envelopeLag(pairs(0.08)).lag! - 0.08)).toBeLessThan(0.006);
    expect(Math.abs(envelopeLag(pairs(-0.03)).lag! + 0.03)).toBeLessThan(0.006);
    expect(Math.abs(envelopeLag(pairs(0)).lag!)).toBeLessThan(0.006);
    expect(Math.abs(envelopeLag(far(0.6)).lag! - 0.6)).toBeLessThan(0.006);
    expect(Math.abs(envelopeLag(far(-0.4)).lag! + 0.4)).toBeLessThan(0.006);
  });

  test("no reading, and why, from one long note, a tap that hears nothing, a model that is not following, or too short a stretch", () => {
    expect(envelopeLag(pairs(0.05, 5).map((p) => ({ ...p, rec: -20 + Math.sin(p.t) }))).why).toBe("the recording's level is not moving");
    expect(envelopeLag(pairs(0.05, 5).map((p) => ({ ...p, model: -120 }))).why).toBe("the model's level is not moving");
    expect(envelopeLag(pairs(0, 5, (t) => -40 + 20 * Math.sin(t * 2.3))).why).toBe("no shift lines them up");
    expect(envelopeLag(pairs(0.05, 1.5)).why).toBe("too short a stretch");
    expect(envelopeLag(pairs(0.05, 1.5)).lag).toBeNull();
  });
});

describe("the model following a recording", () => {
  test("what is sent leads the playhead by the engine's own delay plus the device's, less of the recording when slowed", () => {
    const n = 400;
    const t = { n, hop: 0.01, f0: new Float32Array(n).fill(200), shape: new Int16Array(n), artic: new Float32Array(0), keys: [], press: new Float32Array(n), grit: new Float32Array(n), breath: new Float32Array(n), level: new Float32Array(n), ring: new Float32Array(n) } as unknown as VoiceTrack;
    for (let i = 0; i < n; i++) t.f0[i] = 100 + i;
    const sent = (now: number, extra = 0, rate = 1) => follow(t, now, -20, extra, rate).source!.f0! - 100;
    expect(sent(1)).toBe(frameAt(t, 1 + LEAD.source));
    expect(sent(1, 0.1)).toBe(frameAt(t, 1 + LEAD.source + 0.1));
    expect(sent(1, 0.1, 0.5)).toBe(frameAt(t, 1 + (LEAD.source + 0.1) * 0.5));
    // a device that plays the recording late: the model is held back
    expect(sent(1, -0.2)).toBe(frameAt(t, 1 + LEAD.source - 0.2));
  });

  // With the source sent 10 ms ahead the model's notes started and stopped 15 ms after the
  // recording's and its pitch stepped 13 ms after; with 25 ms they are within a few ms.
  let analyze: typeof import("../src/analyze/analyze.ts").analyze;
  let buildCodebook: typeof import("../src/analyze/codebook.ts").buildCodebook;
  let VoiceModel: typeof import("../src/ui/analysis.ts").VoiceModel;
  let resolveShape: typeof import("../src/coach/shape.ts").resolveShape;
  let BASE_SOURCE: typeof import("../src/coach/lessons.ts").BASE_SOURCE;
  beforeAll(async () => {
    await initEngine();
    analyze = (await import("../src/analyze/analyze.ts")).analyze;
    buildCodebook = (await import("../src/analyze/codebook.ts")).buildCodebook;
    VoiceModel = (await import("../src/ui/analysis.ts")).VoiceModel;
    resolveShape = (await import("../src/coach/shape.ts")).resolveShape;
    BASE_SOURCE = (await import("../src/coach/lessons.ts")).BASE_SOURCE;
  });

  const cat = (parts: Float32Array[]) => {
    const o = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
    let k = 0;
    for (const p of parts) {
      o.set(p, k);
      k += p.length;
    }
    return o;
  };

  /** the shift of b against a (frames) that lines them up best; positive: b is late */
  const shiftOf = (a: number[], b: number[], max = 30): number => {
    const score = (L: number) => {
      let sab = 0, sa = 0, sb = 0, saa = 0, sbb = 0, n = 0;
      for (let i = max; i < a.length - max; i++) {
        const x = a[i], y = b[i + L];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        sab += x * y;
        sa += x;
        sb += y;
        saa += x * x;
        sbb += y * y;
        n++;
      }
      return n < 20 ? -2 : (sab - (sa * sb) / n) / Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n) + 1e-12);
    };
    let best = -2, bl = 0;
    for (let L = -max; L <= max; L++) if (score(L) > best) [best, bl] = [score(L), L];
    const y0 = score(bl - 1), y2 = score(bl + 1), den = y0 - 2 * best + y2;
    return bl + (den < 0 ? (0.5 * (y0 - y2)) / den : 0);
  };

  test("driven with no delay, the model's notes, loudness, pitch steps and vowels fall within 12 ms of the recording's", async () => {
    for (const body of [{ female: 0, child: 0 }, { female: 1, child: 0 }]) {
      const cb = await buildCodebook(body), vm = new VoiceModel(body, fs);
      // a recording with things to time: separate notes, a scale sung through, vowels on one note
      const v = new OfflineVoice(fs, body), parts: Float32Array[] = [], marks: Record<string, [number, number]> = {};
      const base = body.female ? 262 : 196, scale = [0, 2, 4, 5, 7, 5, 4, 2, 0, 4];
      let at = 0;
      const run = (s: number) => {
        parts.push(v.render(s));
        at += s;
      };
      const src = (o: object) => v.setSource({ ...BASE_SOURCE, drift: 3, ...o } as never);
      v.setArtic(resolveShape(vm, "ɑ", undefined), true);
      src({ f0: base, glide: 0.005 });
      run(0.3);
      marks.notes = [at, 0];
      for (const st of [0, 2, 4, 5, 7, 4]) {
        src({ f0: base * 2 ** (st / 12), glide: 0.005 });
        run(0.02);
        v.gate(1);
        run(0.45);
        v.gate(0);
        run(0.27);
      }
      marks.notes[1] = at;
      marks.scale = [at, 0];
      v.gate(1);
      for (const st of scale) {
        src({ f0: base * 2 ** (st / 12), glide: 0.03 });
        run(0.3);
      }
      v.gate(0);
      marks.scale[1] = at;
      run(0.4);
      marks.vowels = [at, 0];
      src({ f0: base * 2 ** (2 / 12), glide: 0.01 });
      v.gate(1);
      for (const vowel of ["ɑ", "i", "ɑ", "u", "ɛ", "i", "ɔ", "ɑ"]) {
        v.setArtic(resolveShape(vm, vowel, undefined), true);
        run(0.5);
      }
      v.gate(0);
      marks.vowels[1] = at;
      run(0.5);
      v.free();
      const t = analyze(cat(parts), fs, cb);
      const lv: number[] = [];
      for (let i = 0; i < t.n; i++) if (t.f0[i] > 0) lv.push(t.level[i]);
      lv.sort((a, b) => a - b);
      const loud = lv[Math.floor(lv.length * 0.95)];
      // the model, driven from the analysis sixty times a second as Analyze drives the live engine
      const m2 = new OfflineVoice(fs, body), sung: Float32Array[] = [];
      for (let now = 0; now < t.duration; now += 1 / 60) {
        const f = follow(t, now, loud);
        if (f.artic) m2.setArtic(f.artic, true);
        if (f.source) {
          m2.setSource(f.source);
          m2.gate(1);
        } else m2.gate(0);
        sung.push(m2.render(1 / 60));
      }
      m2.free();
      const m = analyze(cat(sung), fs, cb);
      const late = (name: string, f: (tr: VoiceTrack, i: number) => number) => {
        const [a, b] = marks[name].map((s) => Math.round(s / t.hop));
        const A: number[] = [], B: number[] = [];
        for (let i = a - 30; i < b + 30; i++) {
          A.push(i >= 0 && i < t.n ? f(t, i) : NaN);
          B.push(i >= 0 && i < m.n ? f(m, i) : NaN);
        }
        return shiftOf(A, B) * t.hop;
      };
      expect(Math.abs(late("notes", (tr, i) => (tr.f0[i] > 0 ? 1 : 0)))).toBeLessThan(0.012);
      expect(Math.abs(late("notes", (tr, i) => Math.max(-60, tr.level[i])))).toBeLessThan(0.012);
      expect(Math.abs(late("vowels", (tr, i) => (tr.formants[i * 3] > 0 ? tr.formants[i * 3] : NaN)))).toBeLessThan(0.012);
      expect(Math.abs(late("vowels", (tr, i) => (tr.formants[i * 3 + 1] > 0 ? tr.formants[i * 3 + 1] : NaN)))).toBeLessThan(0.012);
      // each step of the scale: when the pitch crosses half way, in the recording and in the model
      const gaps: number[] = [];
      for (let k = 1; k < scale.length; k++) {
        if (scale[k] === scale[k - 1]) continue;
        const when = marks.scale[0] + k * 0.3, mid = base * 2 ** ((scale[k - 1] + scale[k]) / 24), up = scale[k] > scale[k - 1];
        const cross = (tr: VoiceTrack) => {
          for (let i = Math.round((when - 0.1) / tr.hop); i < Math.round((when + 0.2) / tr.hop); i++) {
            const a = tr.f0[i], b = tr.f0[i + 1];
            if (a > 0 && b > 0 && (up ? a < mid && b >= mid : a > mid && b <= mid)) return (i + (mid - a) / (b - a)) * tr.hop;
          }
          return NaN;
        };
        if (Number.isFinite(cross(t)) && Number.isFinite(cross(m))) gaps.push(cross(m) - cross(t));
      }
      expect(gaps.length).toBeGreaterThan(5);
      expect(Math.abs(gaps.reduce((x, y) => x + y, 0) / gaps.length)).toBeLessThan(0.012);
    }
  }, 240_000);
});
