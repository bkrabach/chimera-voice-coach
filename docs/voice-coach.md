# Voice Coach: how it works

What this fork adds to CHIMERA, for whoever changes it next. The README says what it is for.

## Coach

A lesson (`src/coach/lessons.ts`) is words plus **takes**. A take is a posture and a voice source
for the engine: a calibrated vowel, optionally blended toward another, nudged (`Shape`), and
`VoiceSource` settings on top of `BASE_SOURCE`. `player.ts` sings it live (posture and source
first, then the breath, then the pattern's notes on timers); `src/analyze/demo.ts` sings the same
take offline. `callouts.ts` draws the take's parts and zones over the head and picks the four
readouts.

The numbers were chosen by rendering and measuring (the engine at 4x real time, then spectra):

| Setting | What it measurably does (adult male, "ah", A3) |
|---|---|
| `tension` 0.05 → 0.95 | the source's slope goes from −13 to −2 dB per octave |
| `breathiness` 0.85 | at the source the first harmonic stands 9 dB over the second; hiss above 2 kHz |
| `epilarynx` 0.9 (twang) | F4 falls about 400 Hz toward F3; 2.4-3.8 kHz up about 3 dB (7 with the larynx raised) |
| `larynx` ±1 cm | every formant the other way, by 3 to 10 % |
| `velum` 0.6 | the formant pattern is replaced by the nasal one |
| `distortion` 0.36 / 0.56 | a subharmonic an octave down / noise between the harmonics |
| `ventricular` | narrows the false folds in the drawing and the tube; little change to the sound by itself |

Two things the model does not do by itself, and how the lessons handle it: twang alone is subtler
than in a real throat, so the twang takes also brighten the source (a narrowed epilarynx does
help the folds close more sharply, so this is the right direction); and the false folds do not
vibrate, so the grit takes get their sound from `distortion` (irregular fold cycles) while the
false folds are drawn in. The grit lesson says so.

### How a take is sung

Left to itself the engine starts a note dead on its pitch, holds it there, and swings a vibrato
as evenly as a machine: a test tone with a vowel, tiring to listen to and nothing like what the
singer is asked to copy. So every take is sung with what a singer does without being asked
(`src/coach/natural.ts`). The numbers come from trained singers' held notes (VocalSet's long
tones, 298 of them, as Analyze read them; `python3 tools/eval/held.py`), and the takes are
measured the same way (`bun tools/coach-held.ts`). The middle value of each is given.

| A held note | Singers, straight on purpose (100 notes) | Singers, loud and soft (198) | A take, engine alone | A take now |
|---|---|---|---|---|
| starts, in cents from the note (first 50 ms) | −32 | −94 and −105 | +8 | −30 |
| stays within 25 cents of the note after | 0.14 s | 0.18 s and 0.20 s | 0 s | 0.15 s |
| wander slower than half a second | 8 cents; the steadiest quarter 4 | (vibrato leaks into it) | 2.5 cents | 5.8 cents |
| has vibrato | 27 % of the men's, 13 % of the women's | 89 to 100 % | no | yes |
| the vibrato begins | | 0.02 to 0.05 s into the note (0.24 to 0.33 s when it swells) | | 0.25 s in |
| its rate | | 5.0 to 5.4 per second | 5.8, where a take had one | 5.0 to 5.1 |
| its width, each way | | ±54 to ±97 cents | ±36 | ±35 |
| one swing to the next, in width | | differs by 21 to 31 % | 7 % | 19 to 29 % |
| one swing to the next, in rate | | differs by 9 to 11 % | 6 % | 8 to 10 % |

- **The start.** The first note begins half a semitone under its pitch and closes on it with a
  0.14 s time constant (`SCOOP`).
- **The wander.** `BASE_SOURCE.drift` is 12 (it was 5): the engine's slow random pitch drift.
- **The vibrato.** A note held for 1.2 s or more has one (`VIBRATO`): from a quarter second in,
  at half its width, to ±30 cents as set (±35 as read) over the next 0.45 s. It is lighter than
  the trained singers', who are classical and musical-theatre voices on long tones; a rock
  singer's is. Short notes in a scale get none, as in real singing. A first version waited 0.7 s
  and then faded in evenly, and sounded like a synthesizer's: the singers' is there almost at once.
- **Unevenness.** Any vibrato, a take's own included, is made uneven (`UNEVEN`): its width and
  its rate each follow a slow random walk, set so that Analyze reads the spread the singers have.
  The walk is mirrored about the middle of the vibrato with its sign turned, so the width and
  rate asked for stay true on average and in the middle (left to chance over a dozen swings, the
  "even" take read 5.4 per second where it asks for 5.8). Sung live the walk is new every time;
  offline it is seeded by the take's name, so the Mic's target and the tests are repeatable.
- **What keeps its own.** A take that sets `vibratoDepth` (the vibrato lesson's five) keeps its
  width and rate, made uneven; "straight" stays straight. A fault (`kind: "avoid"`) gets the
  start and the wander but no vibrato of its own: pushing and gripping are what hold a voice
  straight, and the lesson says so. A slide (the siren) gets none.
- **The room.** The engine is dry: no room at all, which nobody hears of a real voice and which
  is tiring on headphones. Coach sends its takes into a small synthetic room
  (`AudioEngine.setRoom`, `roomImpulse`; `ROOM_SEND` in `player.ts`): the room is 17 dB under the
  voice and 0.45 s after a take ends, when the microphone starts to listen, 65 dB under it. Only
  what is heard: the offline renders, and so the Mic's targets and Analyze, are dry.

What Analyze reads on the takes (`bun tools/coach-takes.ts`, the published version beside this
one): twenty contrasts the lessons' words claim (twang rings more than plain, breathy is airier
than clean, and so on) read the right way round for the man's body before and after. For the
woman's, the same three fail before and after (the known limits below) and no new one does. Of
the 180 readings per body, 6 moved by more than 0.03 for the man's (the largest: registers "head"
drive 0.51 to 0.37, still between falsetto 0.06 and mix 0.85; modify "cover" ring 0.11 to 0.22)
and 14 for the woman's (the largest: grit "rasp" drive 1.00 to 0.47, vowels "oo" air 0.11 to
0.28). Two vowel names changed, both on takes whose frames were already split: the woman's "ee"
is named OO in about half its frames (it was a fifth), and the man's hum is named EE, not OO
(a hum is neither). Any one of the changes alone moves these same readings: a reading taken on a
pitch that never moves was the special case, and real voices, which the scales were fitted to,
always move.

What this does not cover, measured on the same singers (`data/eval`), and not yet changed:

- **Noise above the harmonics.** Real singers have noise 18 to 24 dB under the harmonics above
  the voice's main band (straight tone and belt, both sexes). The man's "steady" take reads 21,
  as they do, but his firmer and higher takes (mix, belt) read 27 to 28 and every clean take of
  the woman's body 26 to 30: cleaner than three quarters of the singers. Harmonics that pure up
  high are what makes a synthetic voice buzz. More `breathiness` does not fix it (0.07 to
  0.14 on the belt take: no change), and the woman's body makes about 15 dB less noise than the
  man's at the same setting, which is also why her breathy takes do not read airy.
- **How hard the belt rings.** The belt take's 2 to 4 kHz band stands 2 dB under the band below
  it for the man's body and 4 dB over it for the woman's (`spr`); real belters' is 8 and 12 dB
  under (for the ringiest quarter, 4 and 6 dB under). Its ring comes from the take's shape (the twang funnel, the
  tall mouth), not the source: `brightness` 0.55 to 0.1 moves it by 4 dB.
- **The woman's ordinary voice is bright.** Her "steady" take has 3 dB less energy above 1 kHz
  than below; real women's straight tone has 10 dB less (their belt 2 dB less).
- How fast the loudness rises at the start of a note was not measured on the singers (the saved
  frames hold pitch only), so the breath's attack is the engine's (about 30 ms).

These are the engine's and the takes' shapes, and a change to either is voice tuning
(`docs/hill-climb/README.md`), with the goldens to re-bless. Whether a take is pleasant is for a
listener to say: the numbers only show where it does and does not move and sound as a voice does.

### The microphone

`src/coach/mic.ts`. A small AudioWorklet (`src/worklet/tap.ts`) hands the microphone's samples to
the page; the last eight seconds are kept in memory and nothing else is. Every 100 ms the last
1.6 s go to the analysis worker (`type: "live"`), which reads them exactly as it reads a
recording; the frames whose windows are full (all but the last 100 ms) are new information, and
the newest drives the engine in silence, so the head, the folds and the spectrum are the
singer's. The browser's echo cancelling, noise suppression and gain control are switched off:
they flatten what is being measured.

- **Turns.** While a take sings, the microphone is ignored (it would hear the speakers), and
  for 350 ms after (the room). `player.ts` calls `hooks.beforeTake` so the engine is the take's
  again before its first note, and awaits `hooks.afterTake` between takes of a loop or a tour:
  that is the singer's go, ended by 0.6 s of silence, or skipped if nothing is sung in 3.8 s.
- **A go** is a phrase of at least half a second of singing, summed up as medians
  (`compare.ts`: `Gather`, `Summary`) and kept per take.
- **The target** is the take itself, rendered offline and read by the same analysis
  (`type: "targets"`), so the two are on the same scales. `advise()` names the one or two scales
  furthest apart (0.18 or more), and the pitch when the take holds one note (octaves ignored).
  Grit and air are only spoken of when the take or the singer is clearly above "none" (`NONE` in
  `compare.ts`: grit 0.5, air 0.3): clean voices read anywhere below that, the synthesizer's a
  little higher than a trained singer's, and a difference down there means nothing.

Tested with the browser's fake microphone fed a file (`--use-file-for-fake-audio-capture`): the
"No twang" take sung into the Twang lesson reads "Less ring than the take"; the Breathy take sung
half a semitone low into "Clean" reads "Airier than the take" and "About 50 cents flat";
`tests/compare.test.ts` checks that reading a voice in overlapping chunks gives the same summary
as reading it whole.

With real singers played into the fake microphone (one of VocalSet's men, three seconds each,
answering the Clean take of Cord closure): his breathy singing reads "Airier than the take" and
"Softer than the take"; his belt "Driven harder" and "More ring"; his vocal fry "More rattle than
the take"; his straight tone no word about air or rattle. Prepare such a file without re-encoding
tricks: a first attempt that joined the excerpt to generated silence added enough noise to read as
rattle. What has not been tried is a live room: a laptop microphone, its noise, and a singer
answering in real time.

## Analyze

`analyze()` (`src/analyze/analyze.ts`) works at 16 kHz in 10 ms frames. What it measures is
checked on real singers in [validation.md](validation.md).

1. **Pitch** (`dsp.ts`): YIN's difference function, on the sound below 2 kHz, gives each frame a
   few candidate periods; a path search picks one per frame or "unvoiced", paying for jumps and a
   little for each octave down (which is what picks the note itself out of its multiples).
2. **Formants** (`formants.ts`): linear prediction by Burg's method, the way Praat does it (the
   formant ceiling follows the body: 5000 Hz for a man, 5500 for a woman).
3. **Harmonics**: the stretch around each voiced frame is re-timed so that its pitch is constant
   (`HarmonicAnalyser.steady`), then transformed. Without this a vibrato smears the upper
   harmonics into the gaps between them and reads as noise. Harmonic levels come from the middle
   five periods; what lies between the harmonics from all ten. From them: the source's slope (the
   harmonics with the measured formants taken out), the first harmonic's lead over the second,
   the energy above 1 kHz over below, the share at 2.4-3.8 kHz, noise between the harmonics below
   and above 1.5 kHz, and a peak half-way between harmonics (a subharmonic).
4. **Vowel** (`vowels.ts`): the nearest of five sung vowels by F1 and F2, whose centres are the
   middle of where VocalSet's singers put each; the next nearest too when it lies between.
5. **Vibrato**: a swing of the pitch that repeats 4.5 to 8 times a second over 0.7 s; the note's
   centre is the mean over two whole swings.
6. **Scales** (`interpret.ts`): air, drive, ring and grit are logistic models over those measures,
   fitted to labelled singing by `tools/eval/fit.py`, which writes `scales.generated.json`.
7. **The shape drawn** (`codebook.ts`): the model's posture, among every calibrated vowel and the
   blends between them (441 shapes), whose first two resonances are nearest the measured F1 and
   F2. It is an illustration: nothing else is taken from it.

While a recording plays, `store.ts` sends the engine the posture and a source that reads about the
same on the scales (`articAt`, `sourceAt`), so the head, the folds and the spectrum are the
engine's own, and its voice can be faded in against the recording.

### The model voice keeps time

Blended with the recording (the Recording to Model slider), the engine sings what was measured,
and it has to sing it when the recording does. Two things make it late.

- **The engine answers slowly.** Its breath opens with a 25 ms time constant and closes with 70,
  its pitch glides, its tongue and jaw travel. So it is sent what the recording is about to do
  (`LEAD` in `src/analyze/follow.ts`: the posture 35 ms ahead, the source 25 ms). Driven with no
  delay at all, the model's notes then start and stop within 5 ms of the recording's, its level
  within 4, its pitch steps within 5, its vowels within 7 (`tests/follow.test.ts`; with the source
  only 10 ms ahead, as it was, the notes were 15 ms late).
- **The device adds its own delay** between the page sending a command and the audio thread
  singing it, and it plays the recording itself a little before or after the playhead it
  reports. In a desktop Chromium the two come to 10 to 25 ms; on an iPad the model was plainly
  behind. It is measured, not guessed: while a recording plays, its loudness and the model's are
  read at the same moments at the point where they are mixed, so whatever comes after (a
  Bluetooth speaker) delays both alike, and `envelopeLag` finds the shift, up to 0.9 s either
  way, that lines up where the notes start and stop. Sung to a beat the notes line up again a
  beat away, so of the shifts that fit about as well as the best the smallest is taken. The
  model is then sent that much earlier, or later (`keepTime` in `store.ts`), a reading every five
  seconds: nearly all the way at once when it is far out, 0.4 of the way when it is close,
  because one reading is good to about 20 ms. A stretch with nothing to time against (one held
  note) gives no reading. The lead is kept per device.

In a test browser: with every command held back 250 ms the lead settles near 300 ms; with the
recording made the late one by 200 ms it settles near −170 ms; either way the lag then reads
within about 25 ms. A first version could only send the model earlier, and read no further than
0.4 s: on the iPad that tried it, it changed nothing.

**Model timing**, under Right now, shows what is applied ("150 ms early") and what was last heard
("heard 12 ms late", or why there was no reading), and − and + set it by ear, 20 ms at a time;
set by hand it stays put until **Auto**. Slowed to 75 or 50 %, the same delay is less of the
recording, and the leads are scaled. While the full track is heard there is no reading (its
level is the band's), and the last lead stays. The automatic reading is not confirmed on an iPad:
it was checked only in a Chromium with the delay put in, and on the one iPad that tried this
version the timing was brought in by hand, with − (the model sent later).

### Songs kept in the browser

Opening a song costs time: choosing the file, isolating the vocal from a full track (a minute or
two on a CPU), analysing it. So a song that has been opened is kept (`src/analyze/library.ts`),
in the browser's own storage for the site (IndexedDB) on that device: its sound (the vocal, and
the full track if the vocal was isolated from one), and what was read from it. Three stores, so
listing the songs does not read their sound and a new analysis does not write the sound again.

- Reopening one (the **Saved songs** menu, or the list on the empty screen) decodes the kept
  vocal and shows the kept analysis: a 41 s recording is ready in 0.2 s, against 1.1 s to read
  and analyse it afresh, and a full track skips the isolator altogether.
- Choosing the same file again (same name, size, date and Full-track switch) opens what is kept.
- The analysis is kept with the body it was matched against and `TRACK_VERSION`. A kept song
  opened under another body, or kept by an older version of the analysis, is analysed again from
  its kept sound, and that is kept in its place.
- Up to 20 songs; opening another drops the one opened longest ago. **Forget** drops one. If the
  storage is full or missing the song still opens, and its title says it was not kept.

### Known limits

See [validation.md](validation.md) for the numbers. In short:

- The scales rank techniques within one voice better than across voices.
- Drive is how strong the upper harmonics are, not fold closure; ring does not say whether twang
  or driving harder made it, and depends on the vowel.
- F1 is rougher the higher the note; above about 550 Hz the vowel is not named. The woman's
  body singing "ee" at 262 Hz (Coach's take) is named OO in about half its frames: the two share
  a low F1, and the second formant is missed that often. A hum is named EE or OO: it is neither.
- The mouth and the folds drawn are the model's, fitted to the measurements, not the singer's.
- Larynx height, nasality and register are not read. No consonants. One voice at a time
  (harmonies and doubled vocals confuse the pitch). Heavy distortion with no steady pitch is
  marked HARSH and gets no note.

### Checking it

- `tools/eval/run.sh`: Analyze over the open datasets, the scales fitted, and the report
  validation.md is written from (`tools/data/fetch.sh` gets the recordings first).
- `bun tools/coach-takes.ts [male|female]`: what Analyze reads on every take of every lesson.
- `bun tools/coach-held.ts` beside `python3 tools/eval/held.py`: how a take's held note moves,
  beside how real singers' do (the second needs the evaluation's output in `data/eval/`).
- `bun tools/analyze-calibrate.ts [male|female]`: about 50 notes sung by the engine with known
  settings, and what was read beside what was sung.
- `bun tools/eval/formant-truth.ts`: formants against vowels whose resonances are known.
- `tests/measure.test.ts` (no engine: pitch, formants, vowel names, noise, the scales file),
  `tests/analyze.test.ts` (the engine's singing read back; a known vibrato) and
  `tests/compare.test.ts` (the singer beside the take).

## Installed, with no network

The published site can be installed as an app (README, "Install it") and then works with no
network: Coach, the microphone, and Analyze of a vocal need nothing but the page's own files.

- `public/manifest.webmanifest` and the icons (`public/icons/`, drawn by `tools/gen-icons.ts`
  from the mark the browser tab shows) are what a browser needs to offer the install; iOS reads
  the `apple-*` lines in `index.html` instead.
- The page keeps a copy of the site (`src/pwa/register.ts`). A build writes `offline.json`, its
  own file list with a hash of it (`tools/pwa/vite-plugin.ts`: everything built but source maps,
  32 files, 3.4 MB). When the page has loaded it reads that list, fetches every file into a cache
  named for the build, and once all are in drops the copies of older builds. All or nothing: a
  copy that was cut short is taken again, and the older one answers until then.
- The service worker (`public/sw.js`) answers from the copy. The page itself is asked of the
  network first (3 s), so a new version shows the moment it is published; with no network it
  comes from the copy, and so does everything else.
- So a new version reaches an installed app when it is next opened with a network: the page is
  the new one at once, and its copy replaces the old within seconds.

Why the page takes the copy and not the worker, as is usual: a worker that carries the build's
file list must be replaced at every build, by the browser's own update of it. In the test browser
that update never ran while this app's page was open, with any worker, an empty one included
(no request for the worker's file reached the server, and the page's own call to update it never
came back). A copy that can never be replaced is the one fault a new build could not mend, so
the worker here has no list and no version and never needs replacing.

Checked with `bun tools/offline-check.ts`, which stops its own server (a test browser's "offline"
switch does not stop a service worker's requests): after one visit the app opens, sings, shows
every tab and reloads with the server gone; after one visit to a newer build, it opens as the
newer build with the server gone. Checked in a desktop Chromium only. Not checked: the install
itself on any device, an iPad or iPhone at all (Safari's engine keeps its own rules for how long
a site's storage lives), and the microphone inside an installed app there. The isolator is not
part of it: full tracks still need the dev server. Under the dev server nothing is kept.

## Full tracks

`tools/separate/separate.py` runs Demucs (`htdemucs`) and writes the vocal. On this project's
machine (an NVIDIA GB10) it split 34 s of sound in 11 s, the model's download and loading included.

One check of what the isolation costs the analysis (2026-11-14): the engine's "Daisy Bell" under a
synthetic band (bass, keys, hi-hat). Against the analysis of the clean vocal, the isolated vocal
gave 99 % of the sung frames, every pitch within a quarter tone, the same vowel name on 76 % of
them, and the four scales within 0.01 to 0.09 (measured with the earlier scales, before they were
refitted to real singers; not repeated since). The unseparated
mix gave half the sung frames. A real band is harder than that one (distorted guitars sit where
the voice does, and backing vocals are voices too); this has not been measured.

The Vite plugin beside the script serves `GET /api/separate` (is the Python environment there?) and `POST /api/separate` (a track
in, a WAV out, one at a time). It exists only under the dev and preview servers; a static build
has no isolator and Analyze takes vocals only.
