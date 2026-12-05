# CHIMERA Voice Coach

A physical-modeling voice synthesizer: a Rust engine (wasm in an AudioWorklet, native for tests
and the CLI) under a React UI. This is a fork of jamesondh/chimera-vocal-synth (remote `upstream`,
never pushed to) that adds Coach and Analyze for a singer. See the README.

## Working here

- Do what was asked, the simplest way. Side work nobody asked for (experiments, tooling, paid
  runs) is a proposal with its cost. If the work grows well past the estimate, stop and say so.
- Weigh every feature against README → Vision & scope; anything outside it is a proposal with
  its cost, not work to do.
- Before repeating or reversing earlier work, read its history (`git log -- <path>`, `git log -S`).
- Commit small. The subject names what changed and the trap, in searchable words; the body gives
  the why, what you ruled out, what you ran (with numbers) and what you didn't test.
- Keep each fixed bug's reproduction as a test.
- PRs follow `CONTRIBUTING.md`: the body is written top-down, with evidence, and ends with the
  model and harness that wrote it.
- Code outranks this file: fix the file when they disagree. When something breaks unnoticed, add
  a rule here, with a check.

## Map

- `crates/chimera/`: the engine (no I/O). `crates/chimera-wasm/`: the browser's C ABI.
  `crates/chimera-cli/`: `chimera render | compare csd | compare tsp | diagnose | calibrate`.
- `src/wasm/`: the UI's facade over the engine. `src/worklet/`: the AudioWorklet. `src/ui/`: React
  and the canvas renderers. `src/song/`: Sing's tunes, fitting words to them, clip recording.
- `src/coach/`: the lessons (`lessons.ts`: words and engine settings), the demo player, what
  every take is sung with (`natural.ts`: the start under the note, the wander, the uneven
  vibrato; the room is `AudioEngine.setRoom`), the callouts drawn on the head, the microphone (`mic.ts`: the singer's live voice; `compare.ts`:
  a go beside a take). `src/analyze/`: a recording → what was sung (`dsp.ts` pitch and
  harmonics, `formants.ts` and `vowels.ts` the resonances and the vowel named from them,
  `analyze.ts` the measuring, `interpret.ts` the 0..1 scales, `codebook.ts` the shapes drawn,
  `follow.ts` what the engine is sent to sing a recording and how late it is heard,
  `store.ts` playback and driving the engine, `library.ts` the songs kept in the browser,
  `worker.ts`). `tools/separate/`: the
  vocal isolator (Demucs) and the dev server's `/api/separate`.
- `tests/`: bun tests on the wasm build. `tools/`: e2e, layout lint, spectrogram, speech judges
  (`asr/` Whisper, `tsp/` the real speakers' data), and Analyze's evaluation on real singers
  (`data/fetch.sh` the open datasets, `eval/` the scripts; `eval/run.sh` runs them all).
- `docs/`: architecture, the engine contract (`rust-engine.md`), the UI look, the singer and
  speech judges, the hill-climb rules, and how a language plugs in (`language-front-ends.md`).
- `src/pwa/register.ts`, `public/sw.js`, `tools/pwa/vite-plugin.ts`, `public/manifest.webmanifest`,
  `public/icons/` (`tools/gen-icons.ts`): what makes a published build installable as an app and
  usable with no network (docs/voice-coach.md, "Installed, with no network").
- `.github/workflows/pages.yml`: builds the app and publishes it to GitHub Pages on each push to
  `main`. The site has no isolator: `/api/separate` answers 404 there, which turns Analyze's
  full-track switch off.

## Rules

- **The engine's contract** (`docs/rust-engine.md`): transcendental math only through
  `chimera::math`, no allocation while rendering, output independent of block size. `cargo test`
  enforces each.
- **The voice must hold at any device sample rate** (a Bluetooth headset runs the page at 16 kHz,
  and an airway simulated too slowly goes NaN: silence, no error). Check:
  `cargo test -p chimera --test engine the_voice_holds`.
- **Any change to the sound or the plans fails the golden tests, by design.** Re-bless with
  `CHIMERA_BLESS=1 cargo test --workspace --no-fail-fast`, run twice. Human-voice audio, plans
  (including the beat sounds' gestures and the beat player), the tract geometry and the human
  airway's transfer functions re-bless; see `crates/chimera/tests/golden/README.md` for the rest.
- **`*.generated.json` tables are regenerated (`chimera calibrate`, `tools/gen-*`), never edited.**
  Vowel calibration isn't bit-reproducible, so rerun it only when the formants should move.
- **`src/wasm/chimera.wasm` is a gitignored build product.** After a Rust change, `bun test tests`
  alone tests the old engine: use `bun run test`. Don't share a cargo `target/` between checkouts.
- **Gesture records are defined twice**, in `crates/chimera-wasm/src/lib.rs` and
  `src/wasm/wire.ts`. Change both and bump `LAYOUT_VERSION`.
- **The wasm loads before the UI.** A module that calls the engine at import must not be reachable
  from `src/main.tsx`'s static imports. Check: `bun tools/e2e.ts` against `bun run preview`.
- **DOM content flows in `.screen-body`, never absolutely positioned.** Check: `bun run lint:layout`.
- **Nothing copyrighted goes in git.** `public/shows/` is gitignored; never ship CSD audio or
  anything derived from it.
- **Voice tuning follows `docs/hill-climb/README.md`** and never edits its judges.
- **A lesson's take must do what its words say.** Its numbers were chosen by rendering and
  measuring it; after changing one, read `bun tools/coach-takes.ts` (what Analyze reads on every
  take) and run `bun test tests/coach.test.ts tests/compare.test.ts`.
- **A take is sung, not sounded.** The engine alone starts a note on its pitch, holds it within
  4 cents and swings an even vibrato, which no singer does and which grates: every take starts
  under its note, wanders, has vibrato from a quarter second into a held note, and any vibrato is
  uneven (`src/coach/natural.ts`, numbers from real singers in docs/voice-coach.md). A vibrato
  that waits and then fades in evenly was tried and sounded like a synthesizer's. The live player
  and the offline renderer (`player.ts`, `demo.ts`) each apply it: change both. Check:
  `bun test tests/coach.test.ts`, and `bun tools/coach-held.ts` beside `python3 tools/eval/held.py`.
- **The room must be gone before the microphone listens.** Coach's takes are heard in a small
  room (`AudioEngine.setRoom`); 0.45 s after a take, when the microphone starts, its tail is
  65 dB under the voice. A longer room (`ROOM.rt`) or more of it (`ROOM_SEND`) must be measured
  again, or the microphone hears the room as the singer.
- **A kept analysis carries its version.** Songs opened in Analyze are kept in the browser with
  what was read from them (`src/analyze/library.ts`). After changing `VoiceTrack` or what
  `analyze()` reads into it, raise `TRACK_VERSION`: a song kept under an older number is analysed
  again from its kept sound instead of showing readings the app no longer makes.
- **Labels are thickened.** The display face (Hershey) draws hairlines that anti-alias to a dim
  grey at label sizes whatever their colour: `.app` in `styles.css` strokes all text in its own
  colour and `label()` in `render/vector.ts` does the same on the canvases. A rule that sets
  Archivo (body copy) turns the stroke off. A new way of drawing text needs the same.
- **Nothing waits for the audio to start.** Safari's engine (every browser on an iPad or an
  iPhone) starts audio only from a tap and leaves `resume()` pending otherwise: Analyze waited on
  it after a file was chosen and sat at "Reading the file" for ever. `AudioEngine.start()` stops
  waiting after 0.8 s and `store.start()` wakes a sleeping context on every call, so whatever a
  file, a drop or a timer starts must work with the context asleep, and the next tap starts the
  sound. Check: `bun tools/e2e.ts` (its `[no-tap]` page).
- **The model keeps time with the recording.** In Analyze the engine is sent what the recording
  is about to do (`LEAD` in `src/analyze/follow.ts`: its breath, pitch and mouth take time), plus
  what the device adds, which is measured while it plays from the recording's loudness and the
  model's (`envelopeLag`, `keepTime` in `store.ts`); on an iPad the model was plainly behind.
  The correction goes both ways (a device may play the recording late instead) and up to 0.9 s;
  when it could only go earlier, and no further than 0.4 s, it did nothing on that iPad. A change
  to the engine's dynamics, to `follow.ts` or to how Analyze drives the engine is checked with
  `bun test tests/follow.test.ts` (no delay: within 12 ms) and `bun tools/e2e.ts` (its `[follow]`
  pages: 150 ms of delay made up, and a recording 200 ms late).
- **Coach's button row stays on one line at 1280 px.** A control wider than the one it replaces
  wraps the row; the head's screen grows with the column beside it, the head is drawn larger,
  and its readouts run into each other (the key menu did this at 123 px where the note had been
  58). Check: `bun tools/layout-lint.ts --mode coach` finds nothing.
- **The app offers no Bestiary.** The fork is a voice coach. The engine's creatures, their panel
  and view, and the store's `bestiary` mode stay (upstream's changes merge, and a test uses the
  mode); `App.tsx`, `tools/e2e.ts` and `tools/layout-lint.ts` no longer reach them.
- **Analyze's scales are fitted to real, labelled singing,** by `tools/eval/fit.py`, which writes
  `src/analyze/scales.generated.json` (regenerate, never edit). After touching what
  `src/analyze/` measures: `tools/eval/run.sh --write`, then update the numbers in
  `docs/validation.md` from its output, then `bun tools/coach-takes.ts` and
  `bun test tests/measure.test.ts tests/analyze.test.ts tests/compare.test.ts`. A change that
  only looks better on the synthesizer or on made-up signals is not an improvement: a formant fit
  that was three times closer on pulse-train vowels named real singers' vowels worse
  (docs/validation.md has it).
- **Say what is measured and what is drawn.** The pitch, vibrato, formants and scales are
  measured and checked; the mouth shape and the folds shown are the model's. Do not show a
  reading nothing has checked (larynx height, register and nasality were dropped for that), and
  do not word a scale as more than it is (drive is not fold closure).
- **Evaluation audio is openly licensed and never in git.** `data/` is ignored. A new dataset
  goes in `tools/data/fetch.sh` and `docs/datasets.md` with its license, checked on its own page;
  nothing non-commercial, nothing from released songs.
- **Downloads are on disk once.** `fetch.sh` deletes each archive as soon as it is unpacked (the
  archives were once 3.5 GB of 8.8 GB left behind). When an evaluation is finished and the disk
  is short, `data/` can go except `data/eval/` (the 40-minute Praat pass), and so can
  `target/debug`; `fetch.sh` and `cargo` bring them back. Check: `ls data/*.zip
  data/emvd/*.tar.xz` finds nothing.
- **The dev server watches only source.** A big folder that is not source (datasets, build
  output, a Python environment) goes in `unwatched` in `vite.config.ts`: with `data/` watched, a
  running dev server stopped answering when the datasets were unpacked and deleted under it.
- **The installed app's copy is the build, taken by the page.** A build lists its own files
  (`offline.json`); the page fetches them into a cache and drops older copies; the service worker
  only answers from the copy and holds no list or version, so it never needs replacing. Do not
  move the list into the worker: the browser's update of a worker never ran in the test browser
  while this app's page was open, and a copy stuck at an old build cannot be mended by a new
  one. Whatever the page fetches at run time must be a file of the build, or it is missing with
  no network. The worker and the copy exist only in a build (`import.meta.env.PROD`), and the
  browser test and the layout lint open their pages with service workers refused. Check:
  `bun run build && bun tools/offline-check.ts` (it stops its own server: a test browser's
  "offline" switch leaves the worker's requests on).
- **The site is served under a path.** GitHub Pages serves it at `/chimera-voice-coach/`, so a
  path the page asks for at run time starts from `import.meta.env.BASE_URL`, never from `/`: the
  dictionary was `/data/…`, which there is another site's, and Sing and Speak would have had no
  words. Vite rewrites imports and CSS `url()` by itself. The workflow fails the build on such a
  path; to check by hand, `bun run build --base /x/`, serve `dist` as `/x/`, then
  `bun tools/e2e.ts http://127.0.0.1:<port>/x/`.
- **`bun.lock` is lockfile version 2** (upstream's Bun 1.4). Bun 1.3 cannot read it: it ignores
  it, `bun install --frozen-lockfile` fails, and a plain `bun install` rewrites it in the old
  format (do not commit that). The Pages workflow pins its Bun; keep the pin at a version that
  reads the lockfile.
- **A steady high note must not read an octave off.** The true period was once dropped from the
  pitch tracker's shortlist of candidates; `tests/measure.test.ts` keeps notes from 110 to 1047 Hz.
- **A measurement must survive a moving pitch.** Vibrato read as grit until each window was
  re-timed to a steady pitch (`HarmonicAnalyser.steady`); the test's vibrato case keeps it so.
- **The microphone must never hear the speakers as the singer.** It waits while a take sings and
  just after, and the engine it drives is muted. A change to the player's timing or to `mic.ts`
  is checked with a fake microphone (docs/voice-coach.md says how) and `bun test tests/compare.test.ts`.
- **This machine's Node is too old for Vite 8:** the scripts run Vite and tsc under Bun
  (`bunx --bun`). `tools/layout-lint.ts` takes `CHIMERA_CHROME=<path to a Chromium>` when
  Playwright's own revision is not installed.

## Checks

| When you touch | Run |
|---|---|
| anything | `bun run test` and `bun run typecheck` |
| `crates/chimera/` sound | re-bless goldens (above); `cargo run --release -q -p chimera --example bench` against the previous commit |
| `crates/chimera-wasm/`, `src/wasm/`, `src/worklet/`, `src/main.tsx` | `bun run build && bun run preview`, then `bun tools/e2e.ts` |
| `src/ui/`, `src/show/`, CSS | `bun run lint:layout` |
| `src/pwa/`, `public/sw.js`, `tools/pwa/`, `index.html`, what a build contains | `bun run build && bun tools/offline-check.ts` |
| `src/coach/`, `src/analyze/` | `bun test tests/coach.test.ts tests/analyze.test.ts tests/compare.test.ts tests/measure.test.ts`; `bun tools/coach-takes.ts`; `bun tools/layout-lint.ts --mode coach` and `--mode analyze` |
| what `src/analyze/` measures | also `tools/eval/run.sh --write` (needs `tools/data/fetch.sh` once), and `docs/validation.md` |
