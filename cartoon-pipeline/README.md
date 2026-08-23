# cartoon-pipeline

An end-to-end pipeline that writes, voices, draws, animates and publishes a
20-plus-minute animated cartoon episode. Gemini does the writing, voicing and
art. Remotion does the animation and rendering. Everything else is free.

```
  topic ──▶ script ──▶ art ──▶ voice ──▶ timeline ──▶ render ──▶ publish
            Gemini      Gemini   Gemini    (frames)    Remotion   YouTube
            + gate      + Veo    + edge                + ffmpeg   Data API
```

Run the whole thing with one command:

```bash
npm run run -- --topic "the lighthouse lamp goes out during the harbour festival"
```

---

## The one design decision that matters

The obvious way to build this is to ask an image model for every shot. It does
not work. Ask for "Opal in her kitchen" fourteen times and you get fourteen
different women. Over 22 minutes an audience notices instantly, and a channel
of drifting characters reads as exactly the machine-generated content YouTube
demonetizes.

So this pipeline builds **puppets** instead:

1. Generate **one** reference sheet per character.
2. Generate every other asset by *editing that image* — expressions, mouth
   shapes, eyes — which keeps the model on-model.
3. Composite the parts at render time, driven by the real dialogue audio.

The result is a character who is recognisably the same person in episode 1 and
episode 40, whose mouth actually matches the words, and who costs about a dozen
image generations *once* rather than one per shot forever.

Motion that sells it — breathing, blinks on a pseudo-random schedule, a talk
bob scaled to how open the mouth is, a settle when a character takes a line —
is procedural, in `remotion/src/components/Puppet.tsx`. It is cheap and it is
the difference between animation and a slideshow.

---

## Setup

```bash
cd cartoon-pipeline
npm install
cp .env.example .env      # add your GEMINI_API_KEY
npm run doctor            # tells you exactly what will and won't work
```

`npm run doctor` is the source of truth. It checks your key, your binaries,
your show bible and your audio library, and names the fix for anything missing.

### What you actually need

| | Required? | Why | Cost |
|---|---|---|---|
| **Gemini API key** | yes | script, art, voices | free tier is enough to start |
| **ffmpeg** | yes | joins render chunks | free — auto-falls back to the bundled `ffmpeg-static` |
| **Rhubarb Lip Sync** | no | real audio-driven visemes | free — [releases](https://github.com/DanielSWolf/rhubarb-lip-sync/releases) |
| **edge-tts** | no | free fallback voices | free — `pip install edge-tts` |
| **Freesound key** | no | auto-fetch CC0 sound effects | free |
| **Higgsfield key** | no | generated video for wordless shots | subscription |
| **YouTube OAuth** | only to publish | uploading | free |

Without Rhubarb the built-in estimator produces mouth cues from the script
text. It is deterministic, dependency-free, and reads as talking at 30 fps.
Install Rhubarb when you want it to read as *acting*.

### Windows

Everything works on Windows, with three things worth knowing up front.

**Clone somewhere short.** `node_modules` under Remotion gets deep, and
Windows' 260-character path limit is easy to hit:

```powershell
E:
cd \
git clone https://github.com/rashmi0057/docs.git youtube
cd E:\youtube\cartoon-pipeline
npm install
copy .env.example .env
npm run doctor
```

If npm still complains about long paths, enable them once as admin:

```powershell
git config --system core.longpaths true
New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" `
  -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force
```

**Symlinks.** The build step links each episode's assets into a public dir
Remotion can serve. On Windows it uses directory junctions, which do *not*
need admin rights, and falls back to copying if even that is blocked. Nothing
to configure.

**ffmpeg.** Nothing to install — `ffmpeg-static` ships a Windows binary and
the pipeline finds it. Install a system ffmpeg only if you want your own
build, then set `FFMPEG_PATH`.

Optional extras: Rhubarb ships a Windows build (unzip it and set
`RHUBARB_PATH` to `rhubarb.exe`), and edge-tts is `pip install edge-tts`.

Use PowerShell rather than `cmd`, and note that npm flags need the extra
`--` you already see in the commands below.

---

## Configure your show

Everything about the series lives in `config/show.config.json` — the cast,
their voices, the art style, the episode structure, the models. There is no
show-specific logic anywhere in the code. Change that file and you have a
different series.

```jsonc
{
  "characters": [{
    "id": "opal",
    "description": "Retired lighthouse keeper. Short, silver bob, round wire
                    glasses, mustard sweater, red rubber boots.",
    "voice": {
      "provider": "gemini",
      "name": "Sulafat",
      "styleDirection": "dry, gravelly, unhurried; lands jokes flat"
    }
  }]
}
```

`styleDirection` is doing real work — Gemini's TTS takes performance direction
in plain English, and the pipeline appends the line's emotion to it, so the
same voice reads angry and worried differently.

See the voice list with `npm run bible -- --voices`.

---

## The stages

Each runs standalone, and each is **resumable** — rerunning after a failure
picks up from cached artifacts instead of paying for the same tokens twice.

### `npm run script -- --topic "…"`

Two passes: break the story into beats, then write each scene in its own call
with the outline as context and the previous scene's tail for continuity. One
call for a whole 22-minute script gives you a synopsis with quotes in it.

Then the **originality gate** runs, and this is the part that protects the
channel. It measures the new episode against every previous one:

- Jaccard similarity on title, premise and emotional beat
- structural variance — a series where every episode has the same shape reads
  as mass-produced even when the words differ
- location reuse — at least one setting must be new
- a Gemini self-critique scoring the script 1–10 as a story someone would
  choose to watch, with `formulaic` as an explicit verdict

Fail any hard threshold and it rewrites, twice, then stops. Thresholds live
under `monetization` in the show bible.

It also writes `out/ep-NNN/REVIEW.md` — a human sign-off sheet with the full
script and a checklist. `npm run publish --privacy public` refuses to run
while any box is unticked.

### `npm run art -- --ep N`

Character rigs (once per series, cached forever) and background plates (once
per episode). Plates are rendered 125% oversized so a push-in never hits the
edge of the image, and identical locations within an episode reuse one plate.

If the Gemini image quota runs out mid-episode it falls back to
[Pollinations](https://pollinations.ai) — free, keyless, uncapped — for
backgrounds only. Character art always uses Gemini, because only Gemini can
edit a reference image, and that is the whole consistency mechanism.

**Tuning the rigs.** Where the mouth and eyes sit on a body is per-character
and generated art will not land them perfectly. Each rig gets
`assets/rigs/<id>/anchors.json`:

```json
{
  "mouth": { "x": 0.5, "y": 0.185, "scale": 0.11 },
  "eyes":  { "x": 0.5, "y": 0.13,  "scale": 0.2 }
}
```

Fractions of the body sprite. Edit, rebuild the timeline, check it in Studio.
Anchors are re-read on every build, so you never regenerate art to nudge a
mouth two percent left.

### `npm run voice -- --ep N`

Every line to its own WAV — not one long track. Per-line files are what make
the timeline frame-accurate: each Remotion `<Audio>` starts exactly at its
line's frame. Silence is trimmed off both ends so lines don't drift, and the
script's `holdAfter` beats are padded on as real silence, because comic timing
lives in the gaps.

Falls back to edge-tts automatically if Gemini TTS fails or is rate-limited.

### `npm run build -- --ep N`

Assembles the frame-accurate timeline: absolute frame positions for every
scene and line, mouth cues, camera moves, staging, music. Writes
`out/ep-NNN/timeline.json` and links the episode's assets into a public dir
Remotion can serve.

Preview it before you spend an hour rendering:

```bash
npm run studio -- --public-dir out/ep-001/public
```

### `npm run render -- --ep N`

A 22-minute 1080p30 episode is ~40,000 frames. Rendered as one call, a single
Chromium leak takes the whole run with it and there is no resume. So it renders
in two-minute chunks with identical settings and concatenates by stream copy —
no re-encode, no generation loss, seconds instead of minutes.

```bash
npm run render -- --ep 1 --preview 60      # check the look in ~1 minute
npm run render -- --ep 1 --concurrency 6   # then the real thing
```

Chunks are cached. Kill it and rerun and it resumes where it stopped.

If a Chromium is already on the machine (Playwright's, or a system install) it
is used instead of downloading Remotion's — useful in CI and sandboxes.

### `npm run publish -- --ep N`

Generates the listing, builds a thumbnail, uploads.

Thumbnail text is drawn as SVG over the generated image rather than baked into
it, because image models cannot spell. Chapters are derived from scene
headings and obey YouTube's three rules that fail silently when broken: first
chapter exactly `0:00`, at least three, each at least 10 seconds.

```bash
npm run publish -- --auth                          # one-time OAuth
npm run publish -- --ep 1 --dry-run                # see the listing
npm run publish -- --ep 1 --privacy unlisted       # watch it yourself first
npm run publish -- --ep 1 --privacy public --at 2026-09-01T15:00:00Z
```

Defaults to **private**. Going public is a deliberate flag.

> **Quota:** an upload costs 1,600 units against a default 10,000/day, so a
> fresh Google Cloud project publishes about six videos a day. Also, videos
> from an API client that has not passed Google's compliance audit are locked
> to private regardless of what you request. That is expected, not a bug.

---

## Generated video: Veo 3 and Higgsfield

Both are wired in behind one abstraction (`src/art/motion.ts`), and both are
**second unit only** — establishing shots, montages, wordless action. Neither
can hold a character on-model for 22 minutes or lip-sync to dialogue you have
already written and voiced, so any scene the model marks for generated video
but *gives dialogue to* is forced back to `puppet`. Unsynced mouths are worse
than a still plate.

```bash
MOTION_PROVIDER=higgsfield   # none | veo | higgsfield
```

Unset, it auto-picks whatever is configured, preferring Higgsfield because a
flat subscription beats metered billing. With nothing configured those scenes
render as plates with a Remotion camera move — free, and a perfectly good
establishing shot. A failed generation falls back to the plate automatically.

### Higgsfield

[Higgsfield](https://higgsfield.ai) is an aggregator: Sora 2, Veo 3.1,
Kling 3.0, Seedance and others behind **one subscription and one async API**,
plus its own camera controls and character tooling. For this pipeline that is
a better shape than calling Veo directly — one credit pool, and a choice of
model per shot.

```bash
HF_KEY="your-api-key:your-api-secret"        # from https://cloud.higgsfield.ai/
HIGGSFIELD_VIDEO_APPLICATION=...             # from https://docs.higgsfield.ai/docs
HIGGSFIELD_IMAGE_APPLICATION=bytedance/seedream/v4/text-to-image
```

**Application ids are configuration, not constants.** Higgsfield adds and
renames models often, so the pipeline never hard-codes one — you copy the id
you want from their docs. Anything model-specific (resolution, duration, a
camera preset) goes in `higgsfield.arguments` in the show bible and is merged
into every request:

```jsonc
"higgsfield": {
  "videoApplication": "…",
  "imageApplication": "bytedance/seedream/v4/text-to-image",
  "arguments": { "resolution": "1080p", "duration": 5 }
}
```

The client (`src/art/higgsfield.ts`) is written against the official Python
SDK's source, so the transport is the real one: `Authorization: Key key:secret`
(not Bearer), `POST /{application}` returning a request id, polling
`GET {status_url}` until `completed`, and the presigned
`POST /files/generate-upload-url` → `PUT` flow for uploads. Background plates
are uploaded and used as the image-to-video conditioning frame, which is what
keeps a generated shot in the same art direction as the rest of the episode.
`npm test` covers all of that against a mocked server.

Higgsfield can also paint background plates and thumbnails — set
`IMAGE_PROVIDER=higgsfield`. Character art always stays on Gemini regardless,
because only Gemini can *edit* a reference image, and that editing step is the
entire consistency mechanism.

### Veo 3

```bash
VEO_ENABLED=true
VEO_TIER=fast          # or "quality"
```

Veo clips are conditioned on the scene's background plate for the same reason.

> **Cost, plainly:** Veo through the Gemini *API* is billed per second of
> generated video and needs a paid key. A Google AI Pro or Ultra subscription
> covers Veo in the Gemini app and Flow — **not** the API. If your Gemini Pro
> access is the subscription, either use Higgsfield instead, leave
> `VEO_ENABLED=false`, or generate clips by hand in Flow and drop them in
> `out/ep-NNN/veo/<sceneId>.mp4`, where the pipeline will find them.

## Free asset sources

Run `npm run audio` for the annotated list, or `npm run bible -- --sources`.

The bar is not "free to download", it is **free to use in a monetized YouTube
video**. A Content ID claim on your music bed redirects 100% of that video's
revenue to the claimant.

| Source | Licence | Claim risk |
|---|---|---|
| **YouTube Audio Library** | first-party | none — safest by a distance |
| **Incompetech** (Kevin MacLeod) | CC BY 4.0 | low *if you credit exactly* |
| **Pixabay** | Pixabay Content Licence | low, no attribution needed |
| **Freesound** (SFX) | CC0 / CC BY | none if you filter to CC0 |
| **Free Music Archive** | mixed CC | verify per track |
| **Openverse** | CC0 / CC BY | verify per track |

Drop files in `assets/music/` and `assets/sfx/` with a `.json` sidecar:

```json
{
  "title": "Harbour Morning",
  "author": "Kevin MacLeod",
  "source": "Incompetech",
  "license": "CC BY 4.0",
  "url": "https://incompetech.com/...",
  "moods": ["warm", "seaside", "gentle"]
}
```

The pipeline picks a bed by mood, ducks it under dialogue (sidechain-style,
with 0.35 s ramps so it doesn't pump), and writes the exact credit lines into
the video description and the end credits. `npm run doctor` warns about any
file missing a sidecar, because a track you cannot prove is cleared is a track
you should not ship.

Sound effects can be fetched automatically, CC0 only:

```bash
npm run audio -- --fetch "door slam,seagulls,footsteps on gravel"
```

For images, [Pollinations](https://pollinations.ai) is the free keyless
fallback and is wired in already. Set `IMAGE_PROVIDER=pollinations` to force
the free path for a whole run.

---

## Monetization, honestly

The technical pipeline is the easy half. YouTube's July 2025 policy update
made "inauthentic content" — mass-produced or repetitive — ineligible for
monetization, and a channel of formulaic AI output is precisely the target.

What this pipeline does for you:

- **Originality gate** blocks a script that repeats a previous episode
- **Human review sheet** blocks a public upload until a person signs off
- **Structural variance checks** stop every episode having the same shape
- **Licence tracking** with automatic attribution keeps the audio clean
- **8+ minute runtime** by default, so mid-roll ads are available at all
- **Real chapters and captions**, which hold watch time on long videos

What it cannot do for you:

- **Make it good.** The self-critique scores 1–10 and blocks below 7 by
  default, but a model grading its own homework is a floor, not a standard.
  Watch the episode.
- **Make it yours.** The review sheet asks you to make at least one edit of
  your own. That is not ceremony. A channel that is a *show* which uses
  automation survives review; a channel that is automation output does not.
- **Declare "made for kids".** `metadata.madeForKids` is a legal declaration
  under COPPA and the default is `false`. Decide it deliberately.

On disclosure: YouTube's synthetic-content disclosure applies to *realistic*
altered content. Clearly stylised animation generally does not require it.
`--disclose` adds a disclosure paragraph anyway, which many creators prefer.

---

## Commands

```
npm run doctor                     what works, what's missing, how to fix it
npm run bible [--voices|--sources] the show at a glance
npm run smoke                      render path check, offline, zero API calls
npm test                           unit tests (Higgsfield client transport)

npm run script  -- --topic "…"     write + gate one episode
npm run art     -- --ep N          rigs, plates, Veo clips
npm run voice   -- --ep N          record every line
npm run lipsync -- --ep N          recompute mouth cues without re-recording
npm run audio   [--fetch "…"]      inspect / fetch the audio library
npm run build   -- --ep N          assemble the timeline
npm run render  -- --ep N          chunked render
npm run publish -- --ep N          listing, thumbnail, upload

npm run run     -- --topic "…"     all of it, end to end
npm run studio  -- --public-dir out/ep-001/public
```

Useful flags: `--force` (ignore caches), `--preview 60` (render 60s),
`--concurrency 6`, `--allow-fail` (bypass the originality gate),
`--dry-run` (publish without uploading).

`npm run smoke` is worth knowing about: it builds placeholder art and audio
with sharp, runs the *real* timeline builder and the *real* renderer, and
produces an MP4 — proving everything downstream of the Gemini calls is wired
correctly without spending a token.

---

## Troubleshooting

**Mouths in the wrong place** — edit `assets/rigs/<id>/anchors.json`, rerun
`npm run build`. No need to regenerate art.

**A character looks different between shots** — the reference sheet is the
anchor. Delete `assets/rigs/<id>/` and run `npm run art -- --force-rigs` to
rebuild the whole rig from a fresh reference.

**Lip-sync is mushy** — install Rhubarb. The estimator is a fallback.

**Render is slow** — raise `--concurrency` toward your core count, drop to
720p in the show bible for drafts, and use `--preview 60` while iterating.

**Render dies partway** — just rerun it. Chunks are cached.

**Originality gate keeps failing** — that is the gate working. Give it a real
`--topic` rather than letting it free-associate near a premise it has used.

**Gemini image quota exhausted** — backgrounds fall back to Pollinations
automatically. Character rigs cannot fall back; wait for the quota, or set a
paid key.

**Higgsfield returns 404 on submit** — the application id is wrong or has been
renamed. Ids are not stable; re-copy it from
[docs.higgsfield.ai](https://docs.higgsfield.ai/docs).

**Higgsfield job finishes as `nsfw`** — the prompt tripped their filter.
Rewrite the scene's `veoPrompt` or its background description.

---

## Layout

```
config/show.config.json   the entire show definition
src/
  core/                   types, config, Gemini client, WAV, exec
  script/                 outline → scenes, originality gate, ledger
  art/                    rigs, backgrounds, image + motion providers
                          (veo.ts, higgsfield.ts, motion.ts)
  voice/                  TTS providers, per-line recording
  lipsync/                Rhubarb wrapper + estimator
  audio/                  free source registry, licence tracking
  build/                  timeline assembly, Remotion public dir
  render/                 chunked render, browser detection
  publish/                metadata, chapters, thumbnail, YouTube
  cli/                    one file per command
remotion/src/             Root, Episode, Scene, Puppet, Captions, Music
out/ep-NNN/               everything generated for one episode
out/series-ledger.json    every episode ever made — the gate reads this
```
