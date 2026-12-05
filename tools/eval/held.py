"""How real singers' held notes move: VocalSet's long tones, from what Analyze read on them
(data/eval/vocalset.*.jsonl and vocalset.frames.*.jsonl, written by tools/eval/run.sh).
`bun tools/coach-held.ts` measures Coach's takes the same way; docs/voice-coach.md has both.

For each note: where the pitch starts (its first 50 ms, in cents from the note), how soon it stays
within 25 cents, how much it moves while held (standard deviation in cents, and the part of that
slower than half a second), and its vibrato. Each cell is the 25th | 50th | 75th percentile: a
quarter of the pitch tracks have an octave jump or a second note in them, so read the middle and
the low side, not the high one.

Usage: python3 tools/eval/held.py
"""
import glob, json, math, statistics as st

rows = {}
for f in sorted(glob.glob("data/eval/vocalset.[0-9].jsonl")):
    for line in open(f):
        d = json.loads(line)
        rows[d["path"]] = d


def held(f0):
    """the longest sung stretch of a pitch track (10 ms frames), as tools/coach-held.ts measures it"""
    best, start, gap, n = (0, 0), -1, 0, len(f0)
    for i in range(n + 1):
        if i < n and f0[i] > 0:
            if start < 0:
                start = i
            gap = 0
        elif start >= 0:
            gap += 1
            if gap > 2 or i == n:
                end = i - gap + 1
                if end - start > best[1] - best[0]:
                    best = (start, end)
                start = -1
    a, b = best
    if b - a < 150:
        return None
    sung = [i for i in range(a + 30, b - 20) if f0[i] > 0]
    ref = st.median(f0[i] for i in sung)
    cents = lambda i: 1200 * math.log2(f0[i] / ref)
    c = [cents(i) for i in sung]
    slow = [st.fmean(c[max(0, i - 25): i + 26]) for i in range(len(c))]
    settle = 0.0
    for i in range(a, b - 5):
        if all(f0[i + k] > 0 and abs(cents(i + k)) <= 25 for k in range(5)):
            settle = (i - a) * 0.01
            break
    return dict(start=st.fmean(cents(a + k) for k in range(5) if f0[a + k] > 0), settle=settle, sd=st.pstdev(c), slow=st.pstdev(slow))


by = {}
for f in sorted(glob.glob("data/eval/vocalset.frames.[0-9].jsonl")):
    for line in open(f):
        d = json.loads(line)
        r = rows.get(d["path"])
        if r and r.get("context") == "long_tones" and r.get("technique") in ("straight", "forte", "pp"):
            h = held(d["f0"])
            if h:
                by.setdefault(r["technique"], []).append((h, r))

q = lambda v, p: sorted(v)[min(len(v) - 1, int(p * len(v)))]
three = lambda v, d=1: " | ".join(f"{q(v, p):.{d}f}" for p in (0.25, 0.5, 0.75)) if v else "-"
print(f"{'sung':9} {'notes':>5} {'starts (cents)':>20} {'settles (s)':>20} {'moves (sd, cents)':>22} {'slow wander (cents)':>22}")
for tech, items in sorted(by.items()):
    hs = [h for h, _ in items]
    print(f"{tech:9} {len(items):5d} {three([h['start'] for h in hs], 0):>20} {three([h['settle'] for h in hs], 2):>20} {three([h['sd'] for h in hs]):>22} {three([h['slow'] for h in hs]):>22}")
print()
print(f"{'sung':9} {'body':7} {'notes':>5} {'with vibrato':>13} {'rate (per s)':>18} {'extent (cents)':>18}")
for tech, items in sorted(by.items()):
    for body in ("male", "female"):
        rs = [r for _, r in items if r["body"] == body]
        if rs:
            vib = [r for r in rs if (r.get("vibShare") or 0) > 0.3]
            print(f"{tech:9} {body:7} {len(rs):5d} {len(vib) / len(rs):13.0%} {three([r['vibRate'] for r in rs if r.get('vibRate')]):>18} {three([r['vibExtent'] for r in rs if r.get('vibExtent')], 0):>18}")
