/** Coach's lessons are well formed: every take resolves to a posture the engine accepts, for each body. */
import { beforeAll, describe, expect, test } from "bun:test";
import { initEngine } from "./harness.ts";
import { OfflineVoice } from "../tools/lib/voice.ts";
import type { Lesson } from "../src/coach/types.ts";

let LESSONS: Lesson[];
let E: typeof import("../src/wasm/engine.ts");
let shape: typeof import("../src/coach/shape.ts");
let lessons: typeof import("../src/coach/lessons.ts");
let demo: typeof import("../src/analyze/demo.ts");
let VoiceModel: typeof import("../src/ui/analysis.ts").VoiceModel;

beforeAll(async () => {
  await initEngine();
  E = await import("../src/wasm/engine.ts");
  shape = await import("../src/coach/shape.ts");
  lessons = await import("../src/coach/lessons.ts");
  demo = await import("../src/analyze/demo.ts");
  VoiceModel = (await import("../src/ui/analysis.ts")).VoiceModel;
  LESSONS = lessons.LESSONS;
});

describe("coach lessons", () => {
  test("ids are unique and every lesson has something to aim for or compare", () => {
    expect(new Set(LESSONS.map((l) => l.id)).size).toBe(LESSONS.length);
    for (const l of LESSONS) {
      expect(new Set(l.takes.map((t) => t.id)).size).toBe(l.takes.length);
      expect(l.takes.length).toBeGreaterThanOrEqual(2);
      expect(l.what.length && l.feel.length && l.practice.length).toBeTruthy();
    }
  });

  test("every take and step resolves to a posture inside the engine's ranges, for each body", () => {
    for (const body of [{ female: 0, child: 0 }, { female: 1, child: 0 }]) {
      const vm = new VoiceModel(body, 48000);
      const known = new Set(vm.vowels.map((v) => v.ipa));
      for (const l of LESSONS) {
        expect(known.has(l.vowel)).toBe(true);
        for (const t of l.takes) {
          const shapes = [t.shape, ...(t.steps ?? []).filter((s) => s.shape).map((s) => shape.mergeShape(t.shape, s.shape))];
          for (const s of shapes) {
            if (s?.vowel) expect(known.has(s.vowel)).toBe(true);
            if (s?.toward) expect(known.has(s.toward[0])).toBe(true);
            const a = shape.resolveShape(vm, l.vowel, s);
            for (const k of E.ARTIC_KEYS) {
              expect(Number.isFinite(a[k])).toBe(true);
              expect(a[k]).toBeGreaterThanOrEqual(E.ARTIC_SPECS[k].min);
              expect(a[k]).toBeLessThanOrEqual(E.ARTIC_SPECS[k].max);
            }
          }
        }
      }
    }
  });

  test("every take sings: it makes sound, and none of it is NaN", () => {
    const body = { female: 0, child: 0 };
    const vm = new VoiceModel(body, 48000);
    for (const l of LESSONS) {
      for (const t of l.takes) {
        const v = new OfflineVoice(48000, body);
        const note = lessons.HOME.male + lessons.REGISTER[l.register] + (t.semis ?? 0);
        const x = demo.renderTake(v, vm, l, t, note, 0.7);
        v.free();
        let peak = 0;
        for (const s of x) {
          expect(Number.isNaN(s)).toBe(false);
          peak = Math.max(peak, Math.abs(s));
        }
        expect(peak).toBeGreaterThan(0.02);
      }
    }
  }, 120_000);

  // Sung by the engine alone a take started dead on its pitch and held it within 3.6 cents: a test
  // tone with a vowel. Trained singers' long tones (VocalSet; docs/voice-coach.md) start 32 to 105
  // cents under the note, wander by 8 cents or more when sung straight, and nine in ten of the
  // others have vibrato, from the first quarter second on.
  test("a take is sung, not sounded: it starts under its note, wanders, and a held note has vibrato", async () => {
    const { analyze } = await import("../src/analyze/analyze.ts");
    const { buildCodebook } = await import("../src/analyze/codebook.ts");
    const body = { female: 0, child: 0 };
    const cb = await buildCodebook(body);
    const vm = new VoiceModel(body, 48000);
    /** a take's held note as Analyze reads it: cents from its middle pitch, frame by frame */
    const read = (lessonId: string, takeId: string) => {
      const l = lessons.lessonById(lessonId);
      const t = l.takes.find((k) => k.id === takeId)!;
      const v = new OfflineVoice(48000, body);
      const x = demo.renderTake(v, vm, l, t, lessons.HOME.male + lessons.REGISTER[l.register] + (t.semis ?? 0));
      v.free();
      const tr = analyze(x, 48000, cb);
      const sung: number[] = [];
      for (let i = 0; i < tr.n; i++) if (tr.f0[i] > 0) sung.push(i);
      const mid = sung.slice(30, -20).map((i) => tr.f0[i]).sort((a, b) => a - b);
      const cents = (i: number) => 1200 * Math.log2(tr.f0[i] / mid[mid.length >> 1]);
      const c = sung.slice(30, -20).map(cents);
      const mean = c.reduce((a, b) => a + b, 0) / c.length;
      const share = (from: number, to: number) => {
        const f = sung.filter((i) => (i - sung[0]) * tr.hop >= from && (i - sung[0]) * tr.hop < to);
        return f.filter((i) => tr.vibExtent[i] > 0).length / Math.max(1, f.length);
      };
      const swinging = sung.filter((i) => tr.vibExtent[i] > 0);
      return {
        start: sung.slice(0, 5).map(cents).reduce((a, b) => a + b, 0) / 5,
        sd: Math.sqrt(c.reduce((a, b) => a + (b - mean) * (b - mean), 0) / c.length),
        late: share(1.0, 2.4),
        rate: swinging.map((i) => tr.vibRate[i]).sort((a, b) => a - b)[swinging.length >> 1] ?? 0,
      };
    };
    // what to copy: under the note at first, then vibrato to the end
    const aim = read("breath", "steady");
    expect(aim.start).toBeLessThan(-15);
    expect(aim.start).toBeGreaterThan(-110);
    expect(aim.sd).toBeGreaterThan(8);
    expect(aim.late).toBeGreaterThan(0.8);
    // a fault is pushed or gripped, which is what holds a voice straight: no vibrato, but it still starts as a voice does
    const fault = read("closure", "pressed");
    expect(fault.start).toBeLessThan(-8);
    expect(fault.late).toBeLessThan(0.1);
    // the vibrato lesson's takes keep their own: "straight" stays straight, "even" keeps its rate
    const straight = read("vibrato", "straight");
    expect(straight.late).toBeLessThan(0.1);
    expect(straight.sd).toBeLessThan(5);
    expect(Math.abs(read("vibrato", "even").rate - 5.8)).toBeLessThan(0.3);
  }, 120_000);

  // The engine's vibrato is even to 7 % in width and 6 % in rate from one swing to the next; the
  // singers' varies by 21 to 31 % and 9 to 11 %, and begins 0.02 to 0.33 s into the note. An even
  // one that fades in late is the sound of a synthesizer.
  test("a vibrato is uneven, as a singer's is; a take's own keeps its width and rate in the middle", async () => {
    const { natural, seeded, seedOf, VIBRATO, UNEVEN } = await import("../src/coach/natural.ts");
    const steps = (lessonId: string, takeId: string) => {
      const l = lessons.lessonById(lessonId);
      const t = l.takes.find((k) => k.id === takeId)!;
      return natural(lessons.patternSteps(t.pattern ?? l.pattern), t, lessons.BASE_SOURCE, seeded(seedOf(`${lessonId}/${takeId}`)));
    };
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    const spread = (v: number[]) => Math.sqrt(mean(v.map((x) => (x - mean(v)) ** 2))) / mean(v);
    const middle = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
    // a held note in a take with no vibrato of its own: early, and uneven in width and in rate
    const held = steps("breath", "steady").filter((s) => (s.source?.vibratoDepth ?? 0) > 0);
    expect(held[0].at).toBeGreaterThanOrEqual(VIBRATO.after);
    expect(held[0].at).toBeLessThan(VIBRATO.after + UNEVEN.every);
    const settled = held.filter((s) => s.at > VIBRATO.after + VIBRATO.over);
    expect(spread(settled.map((s) => s.source!.vibratoDepth!))).toBeGreaterThan(0.1);
    expect(spread(settled.map((s) => s.source!.vibratoDepth!))).toBeLessThan(0.35);
    expect(spread(settled.map((s) => s.source!.vibratoRate!))).toBeGreaterThan(0.04);
    expect(spread(settled.map((s) => s.source!.vibratoRate!))).toBeLessThan(0.2);
    // offline, the same take is the same every time (the Mic compares the singer with it)
    expect(steps("breath", "steady")).toEqual(steps("breath", "steady"));
    // its own vibrato stays where the lesson put it, in the middle
    const even = steps("vibrato", "even");
    expect(Math.abs(middle(even.map((s) => s.source!.vibratoDepth!)) / 36 - 1)).toBeLessThan(0.12);
    expect(Math.abs(middle(even.map((s) => s.source!.vibratoRate!)) / 5.8 - 1)).toBeLessThan(0.05);
    // "straight" stays straight; a fault and a slide get none
    expect(steps("vibrato", "straight")).toEqual([]);
    expect(steps("closure", "pressed")).toEqual([]);
    expect(steps("registers", "siren")).toEqual([]);
  });
});
