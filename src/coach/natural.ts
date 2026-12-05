/**
 * What a singer does to a note without being asked, added to every take.
 *
 * Left alone, the engine starts a note dead on its pitch, holds it within 3 cents, and swings a
 * vibrato as evenly as a machine: a test tone with a vowel, and tiring to listen to. Trained
 * singers' long tones (VocalSet, 298 of them; the tables are in docs/voice-coach.md) start under
 * the note and slide up to it, wander by 8 cents or more even when sung straight on purpose, and
 * nine in ten of the ordinary ones have vibrato: there from the first quarter second, and uneven
 * (one swing differs from the next by a fifth to a third in width and a tenth in speed).
 * So a take starts under its note, wanders (`BASE_SOURCE.drift`), a held note has vibrato, and
 * any vibrato, a take's own included, is uneven as a singer's is.
 */
import type { VoiceSource } from "../wasm/types.ts";
import type { Step, Take } from "./types.ts";

/** The first note starts this far under its pitch (semitones) and closes on it with this time constant (s). */
export const SCOOP = { semis: -0.5, glide: 0.14 };

/**
 * The vibrato of a note held for `hold` seconds or more, in a take that sets none of its own:
 * it begins `after` s into the note at half its width, reaches `depth` cents each way over
 * `over` s, and has widened by `grow` at the end; `rate` swings per second, a little faster by
 * the end (`speedUp`). The singers' begins 0.02 to 0.33 s in, widens by a fifth, runs at 5.0 to
 * 5.4 per second and quickens by 2 to 7 %. Their width (±54 to ±97 cents) is a classical one:
 * this is lighter, as a rock singer's is, and lighter than the vibrato lesson's own takes.
 */
export const VIBRATO = { depth: 30, rate: 5.0, after: 0.25, over: 0.45, grow: 1.1, speedUp: 1.04, hold: 1.2 };

/**
 * How uneven a vibrato is from one swing to the next, as a share of its width and of its rate.
 * The engine's own is even to 7 % and 6 %; the singers' varies by 21 to 31 % and 9 to 11 %.
 * These two give 0.2 to 0.3 and about 0.1 as Analyze reads them (tools/coach-held.ts).
 */
export const UNEVEN = { width: 0.2, rate: 0.1, every: 0.06, memory: 0.2 };

/** A repeatable random source (mulberry32), so a take rendered offline is the same every time. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** a seed from a take's name */
export const seedOf = (id: string): number => [...id].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/**
 * The vibrato a take is sung with, as steps to run beside the pattern's and the take's own:
 * the width and rate the take asks for at each moment (its own `vibratoDepth`, or the natural
 * vibrato of a held note), made uneven. `random` is `Math.random` for a live take, so no two
 * are alike, and `seeded(seedOf(id))` offline.
 *
 * A take with its own vibrato keeps its width and rate in the middle (the vibrato lesson's five,
 * "straight" included, which stays straight). A fault ("avoid") without one gets none: pushing
 * and gripping are what hold a voice straight. A slide gets none.
 */
export function natural(pattern: { steps: Step[]; length: number }, take: Take, base: Partial<VoiceSource>, random: () => number = Math.random): Step[] {
  // what the take asks for over time: [from, width, rate]
  const asks: [number, number, number][] = [[0, take.source?.vibratoDepth ?? 0, take.source?.vibratoRate ?? base.vibratoRate ?? VIBRATO.rate]];
  for (const s of [...(take.steps ?? [])].sort((a, b) => a.at - b.at)) {
    if (s.source?.vibratoDepth === undefined && s.source?.vibratoRate === undefined) continue;
    const last = asks[asks.length - 1];
    asks.push([s.at, s.source.vibratoDepth ?? last[1], s.source.vibratoRate ?? last[2]]);
  }
  const own = take.source?.vibratoDepth !== undefined || asks.length > 1;
  const notes = pattern.steps.filter((s) => s.semis !== undefined);
  const held = own || take.kind === "avoid" || notes.some((s) => (s.glide ?? 0) > 0.2) ? [] : notes.map((n, i) => [n.at, notes[i + 1]?.at ?? pattern.length]).filter(([a, b]) => b - a >= VIBRATO.hold);
  const ask = (t: number): [number, number] => {
    if (own) {
      let k = 0;
      while (k + 1 < asks.length && asks[k + 1][0] <= t) k++;
      return [asks[k][1], asks[k][2]];
    }
    for (const [a, b] of held) {
      if (t < a || t >= b) continue;
      const u = t - a - VIBRATO.after;
      if (u < 0) return [0, VIBRATO.rate];
      const through = u / Math.max(0.001, b - a - VIBRATO.after);
      return [VIBRATO.depth * (0.5 + 0.5 * smooth(u / VIBRATO.over)) * (1 + (VIBRATO.grow - 1) * through), VIBRATO.rate * (1 + (VIBRATO.speedUp - 1) * through)];
    }
    return [0, VIBRATO.rate];
  };
  const n = Math.ceil(pattern.length / UNEVEN.every);
  const asked = Array.from({ length: n }, (_, i) => ask(i * UNEVEN.every));
  const first = asked.findIndex(([width]) => width > 0);
  if (first < 0) return [];
  const span = n - first;
  // two slow random walks over the stretch that has vibrato, one for the width and one for the
  // rate. Each is mirrored about the stretch's middle with its sign turned, so it is as often
  // above as below and by as much: the vibrato's width and rate stay what was asked, on average
  // and in the middle (a 2.6 s note is a dozen swings, and a walk left to chance read 5.4 per
  // second where 5.8 was asked).
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const keep = Math.exp(-UNEVEN.every / UNEVEN.memory), fresh = Math.sqrt(1 - keep * keep);
  const walk = () => {
    const v: number[] = [gauss()];
    for (let i = 1; i < span; i++) v.push(keep * v[i - 1] + fresh * gauss());
    const odd = v.map((x, i) => x - v[span - 1 - i]);
    const size = Math.sqrt(odd.reduce((x, y) => x + y * y, 0) / span) || 1;
    return odd.map((x) => x / size);
  };
  const w = walk(), r = walk();
  const out: Step[] = [];
  let swinging = false;
  for (let i = first; i < n; i++) {
    const [width, rate] = asked[i];
    if (width > 0) out.push({ at: i * UNEVEN.every, source: { vibratoDepth: width * Math.max(0.3, 1 + UNEVEN.width * w[i - first]), vibratoRate: rate * Math.max(0.7, 1 + UNEVEN.rate * r[i - first]) } });
    else if (swinging) out.push({ at: i * UNEVEN.every, source: { vibratoDepth: 0 } });
    swinging = width > 0;
  }
  return out;
}
