/**
 * How a take's held note moves, in the terms tools/eval/held.py uses on real singers' long tones:
 * where the pitch starts, how soon it settles, how much it moves while held, and its vibrato.
 * A take should read like a voice (docs/voice-coach.md has both tables side by side), not like a
 * test tone: before src/coach/natural.ts a held note started on its pitch and moved by 3.6 cents.
 *
 * Usage: bun tools/coach-held.ts [lesson/take …]     (every take is held for 2.6 s, whatever its pattern)
 */
import { initEngine } from "../tests/harness.ts";
import { OfflineVoice } from "./lib/voice.ts";

await initEngine();
const { buildCodebook } = await import("../src/analyze/codebook.ts");
const { analyze } = await import("../src/analyze/analyze.ts");
const { VoiceModel } = await import("../src/ui/analysis.ts");
const { LESSONS, HOME, REGISTER } = await import("../src/coach/lessons.ts");
const { renderTake } = await import("../src/analyze/demo.ts");

const fs = 48000;
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v: number[]) => Math.sqrt(mean(v.map((x) => (x - mean(v)) ** 2)));
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** The longest sung stretch of a pitch track (10 ms frames), measured as held.py measures it. */
function held(f0: ArrayLike<number>) {
  let best = [0, 0], start = -1, gap = 0;
  for (let i = 0; i <= f0.length; i++) {
    if (i < f0.length && f0[i] > 0) {
      if (start < 0) start = i;
      gap = 0;
    } else if (start >= 0 && (++gap > 2 || i === f0.length)) {
      const end = i - gap + 1;
      if (end - start > best[1] - best[0]) best = [start, end];
      start = -1;
    }
  }
  const [a, b] = best;
  if (b - a < 150) return null;
  const sung: number[] = [];
  for (let i = a + 30; i < b - 20; i++) if (f0[i] > 0) sung.push(i);
  const ref = median(sung.map((i) => f0[i]));
  const cents = (i: number) => 1200 * Math.log2(f0[i] / ref);
  const c = sung.map(cents);
  const slow = c.map((_, i) => mean(c.slice(Math.max(0, i - 25), i + 26)));
  let settle = 0;
  for (let i = a; i < b - 5; i++)
    if ([0, 1, 2, 3, 4].every((k) => f0[i + k] > 0 && Math.abs(cents(i + k)) <= 25)) {
      settle = (i - a) * 0.01;
      break;
    }
  return { start: mean([0, 1, 2, 3, 4].map((k) => cents(a + k)).filter(Number.isFinite)), settle, sd: sd(c), slowSd: sd(slow) };
}

const only = process.argv.slice(2);
const want = only.length ? only : ["breath/steady", "closure/pressed", "registers/mix", "twang/twang", "belt/belt", "vibrato/straight", "vibrato/even"];
const rows: Record<string, string | number>[] = [];
for (const bodyName of ["male", "female"] as const) {
  const body = bodyName === "female" ? { female: 1, child: 0 } : { female: 0, child: 0 };
  const cb = await buildCodebook(body);
  const vm = new VoiceModel(body, fs);
  for (const l of LESSONS)
    for (const t of l.takes) {
      if (!want.includes(`${l.id}/${t.id}`)) continue;
      const v = new OfflineVoice(fs, body);
      const x = renderTake(v, vm, { ...l, pattern: "hold" }, { ...t, pattern: "hold" }, HOME[bodyName] + REGISTER[l.register] + (t.semis ?? 0));
      v.free();
      const tr = analyze(x, fs, cb);
      const h = held(tr.f0);
      const sung: number[] = [];
      for (let i = 0; i < tr.n; i++) if (tr.f0[i] > 0) sung.push(i);
      const vib = sung.filter((i) => tr.vibExtent[i] > 0);
      rows.push({
        body: bodyName,
        take: `${l.id}/${t.id}`,
        kind: t.kind,
        "starts (cents)": h ? Math.round(h.start) : "-",
        "settles (s)": h ? +h.settle.toFixed(2) : "-",
        "moves (sd, cents)": h ? +h.sd.toFixed(1) : "-",
        "slow wander (cents)": h ? +h.slowSd.toFixed(1) : "-",
        "with vibrato": `${Math.round((100 * vib.length) / Math.max(1, sung.length))} %`,
        vibrato: vib.length ? `${median(vib.map((i) => tr.vibRate[i])).toFixed(1)}/s ±${Math.round(median(vib.map((i) => tr.vibExtent[i])))}c` : "-",
      });
    }
}
console.table(rows);
