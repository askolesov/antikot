# antikot

A reverse alarm clock for a cat that yowls at night. A tablet lies in the room and listens. The YAMNet sound
classifier, running right in the browser, recognises the cat. When the cat **yowls** (loud and repeated), the tablet
plays a short hiss. Quiet meowing is left alone. Every cat episode is saved as a clip (WAV + JSON with the model's
scores), so the thresholds can be tuned on real nights.

```
iPad (Safari)                                     server (python3 server.py)
┌───────────────────────────────┐     https       ┌──────────────────────────────┐
│ mic → AudioWorklet            │ ──────────────▶ │ serves the page and model    │
│ → 120 s ring buffer           │  PUT clips      │ stores clips → data/clips    │
│ → YAMNet (TF.js, WebGL)       │  POST log       │ night log → data/log.jsonl   │
│ → decide: record / hiss       │  POST status    │ settings ↔ data/config.json  │
│ → IndexedDB clip queue        │ ◀────────────── │ reload command               │
└───────────────────────────────┘  GET settings   └──────────────────────────────┘
                                                        ▲  /remote.html
                                                  phone (remote control)
```

Recognition runs on the tablet; no audio stream crosses the network. If the server is down, clips queue up on the
tablet and are sent when it comes back.

## Quick start

Needs `python3` ≥ 3.9 (the server is stdlib only) and `openssl` on PATH for the self-signed certificate.

```bash
python3 server.py                 # macOS: caffeinate -i python3 server.py, so the laptop does not sleep
```

The server prints its addresses: `https://<hostname>.local:8443` or `https://<IP>:8443` for the tablet, the same plus
`/remote.html` for the phone. On the first run it creates `certs/` (certificate and private key, never committed).
Browsers give the microphone only to a secure page; `localhost` counts, so for a local test
`NO_TLS=1 PORT=8080 python3 server.py` and `http://localhost:8080` also work.

### On the iPad

1. Open the address and accept the certificate warning: "Show Details" → "visit this website".
2. Wait for the green pill "model: webgl, self-test 0.99". Below 0.5 the page falls back to the CPU backend.
3. "aA" in the address bar → "Website Settings" → "Microphone" → "Allow", or every reload asks again.
4. Turn off Auto-Lock and keep the iPad on the charger.
5. "Start", then "Dim the screen". The page holds a Wake Lock; if the screen turns off, Safari stops the microphone.

### Remote control on the phone (`/remote.html`)

- Shows whether the iPad is listening, when it last checked in, the last cat score, the level, the clip queue and the
  Wake Lock.
- The same sliders as on the iPad. A change goes to the server and the iPad applies it within ~10 s, without a reload
  ("iPad applied ✓").
- "Reload the iPad" (tap twice), needed only after a code update. After a reload the page tries to resume listening; if
  Safari will not start audio without a tap, the remote shows "Waiting for a tap" and the iPad a red "Tap the screen".

### Journal (the "Journal" tab, or `index.html#journal`)

The server's clips: listen and label them Yowl / Meow / Not a cat / Unclear. Labels go into the clip's JSON (`label`,
`labeledAt`).

## Deploying on Kubernetes

`deploy/` holds a Dockerfile and Kustomize manifests for a single-node k3s cluster: Traefik terminates TLS with its
default self-signed certificate, an IP allow-list keeps it on the home LAN and Tailscale (the server has no auth), and
the records live in a `local-path` volume.

- Release: tag `vX.Y.Z` → GitHub Actions builds `ghcr.io/askolesov/antikot:X.Y.Z` → set `newTag` in
  `deploy/k8s/kustomization.yaml` → `make deploy`.
- **Recordings never go to git** (`data/` and `samples/` are ignored). `make backup` copies them from the cluster to the
  NAS (adds and updates, never deletes).

## How the detector works

| Step | What happens |
|---|---|
| Capture | `getUserMedia` with echo cancellation, noise suppression and AGC off. `AudioContext` at 16 kHz (own resampler if the browser refuses). 120 s ring buffer. |
| Window | Every 0.48 s YAMNet looks at the last 0.975 s (15 600 samples). |
| Gain for the model | The iPad microphone is very quiet: yowling −52…−60 dB, meowing −68…−80 dB, where YAMNet hears "Silence". So a copy of the window is boosted to ≈ −30 dB, by at most +30 dB. **Do not turn it off**: without it a real yowl scores ≈ 0, with it 0.9–1.0. Clips keep the raw audio. |
| "Cat" | `max(Cat, Meow, Caterwaul)` (class indices 76, 78, 80) ≥ `thr` (0.6). |
| Recording a clip | An episode starts at the first cat hit; the clip takes 3 s before, at least 8 s after, plus 4 s after the last hit, 60 s at most. Saved if YAMNet heard the cat at least `saveMinHits` (1) times. |
| Hissing | Only **loud** hits count: the raw window level ≥ `soundMinDb` (−62 dB). The hiss plays once there are `needHits` (3) of them within `hitWin` (8) s. At least `cooldown` (15) s between hisses, at most `maxSounds` (3) per episode. |
| Spectral rule | Energy in 400–3000 Hz > 70 %, tonal spectrum (flatness < 0.15), 8 dB above the background, ≥ 4 sub-windows. Computed and written to the JSON but **not used** by default: it fires on voices and breathing. |

From the start of a continuous loud yowl to the hiss takes about 1.5–2 s: three 0.48 s windows plus inference.

## Settings

All in [web/spec.js](web/spec.js), shared by the iPad page and the remote. Stored on the device in `localStorage`
(`antikot.settings.v11`) and centrally in `data/config.json`.

| Key | Default | Meaning |
|---|---|---|
| `mode` | `deter` | `deter`: hiss; `observe`: only record |
| `sound` | `hiss` | `hiss`, `clap`, `tone` (18 kHz), `custom` (own file, kept in IndexedDB) |
| `volume` | 0.7 | sound volume (quadratic) |
| `soundMinDb` | −62 | hiss only on windows louder than this (raw level) |
| `needHits` / `hitWin` | 3 / 8 | how many loud hits within how many seconds |
| `thr` | 0.6 | YAMNet cat threshold |
| `maxGain` | 30 | max gain for the model, dB |
| `cooldown` / `maxSounds` | 15 / 3 | pause between hisses, limit per episode |
| `detector` | `yamnet` | what starts a clip: `yamnet`, `or` (YAMNet or the rule), `and` |
| `minDb` | −90 | minimum level for a hit to count at all |
| `saveMinHits` | 1 | save a clip with ≥ N hits or if a sound played |
| `pre` / `minAfter` / `tail` / `maxLen` | 3 / 8 / 4 / 60 | clip lengths, s |
| `saveCands`, `candMin`, `loudDb` | `no`, 0.15, 25 | "candidates": doubtful sounds, not saved by default |

After changing defaults in `spec.js`, bump the `antikot.settings.vN` key suffix in `app.js`, or devices keep their
saved values.

## Data

`data/clips/<id>.wav`: 16 kHz, mono, 16-bit, raw audio without the gain. Ids look like `20261221-024055-eggy`; test
runs get a `test-` prefix.

`data/clips/<id>.json`, main fields:

| Field | What |
|---|---|
| `startedAt` | local time of the trigger |
| `triggerAtSec`, `lastHitAtSec`, `durationSec` | seconds from the clip start |
| `maxCat`, `maxCaterwaul`, `maxDb`, `floorDb` | maxima over the episode |
| `sounds[]` | `{atSec, sound, volume, played}` |
| `outcome`, `catAfterSoundSec` | `stopped` or `continued` after the first hiss |
| `frames[]` | per window: `t` (centre, s), `cat`, `catc`, `meow`, `cw`, `hiss`, `speech`, `db` (raw), `floor`, `gain`, `band`, `flat`, `pf`, `tonal`, `rule`, `yam`, `hit`, `top` (YAMNet top 3) |
| `settings`, `model` | settings and model self-test at clip time |
| `label`, `labeledAt` | label from the journal |

`data/log.jsonl`: start, stop, per-minute stats (`minute`), hisses, events, page visibility, Wake Lock, microphone
restarts, applied remote settings.

`data/config.json`: `{version, settings, reload, from}`.

## Server API

| Method and path | What it does |
|---|---|
| `GET /` and static files from `web/` | page, model, libraries |
| `PUT /api/clips/<id>.wav` and `.json` | upload a clip |
| `GET /api/clips/<id>.wav` and `.json` | read a clip |
| `GET /api/events` | clip metadata without `frames` |
| `POST /api/label/<id>` | `{label, note}` |
| `POST /api/log` | an array of log entries |
| `GET` / `POST /api/config` | settings; POST merges `settings` and sets a new `version` |
| `POST /api/reload` | ask the page to reload |
| `GET` / `POST /api/status` | the iPad's last status (in memory only) |
| `GET /api/ping` | health check |

## Analysis tools

Scripts declare their dependencies inline ([PEP 723](https://peps.python.org/pep-0723/)); run them with
[uv](https://docs.astral.sh/uv/):

```bash
uv run tools/night_report.py 2026-12-21T00:30 2026-12-21T11:00 reports/night_2026-12-21.png
uv run tools/analyze.py samples/cat_yowl_16k.wav reports/spectrogram.png
uv run tools/yamnet_check.py samples/cat_yowl_16k.wav
```

- `night_report.py`: chart of a night: the level of every hit, yowling vs meowing, hisses, activity per 10 minutes.
- `analyze.py`: spectrogram and the spectral rule for a WAV.
- `yamnet_check.py`: reference YAMNet (TensorFlow, Python) on a WAV, to compare with the browser.

Convert a recording to 16 kHz WAV on macOS: `afconvert -f WAVE -d LEI16@16000 -c 1 in.m4a out.wav`.

Testing on a recording right in the browser: "Settings → Test on a recording" runs a file through the same detector
without the microphone; its clips get the `test-` prefix.

## Layout

```
server.py            HTTPS server (stdlib): clips, log, settings, status
web/index.html       the iPad page: Night / Journal
web/app.js           capture, YAMNet, decisions, clips, sound, queue, remote control
web/spec.js          settings and their descriptions (shared with the remote)
web/remote.html      phone remote
web/worklet.js       AudioWorklet that hands over raw samples
web/model/           YAMNet for TF.js (tfhub google/tfjs-model/yamnet/tfjs/1), class map, selftest.wav
web/vendor/tf.min.js TensorFlow.js 4.22.0 (local, so the night does not depend on the internet)
tools/               offline analysis
reports/             spectrogram, YAMNet breakdown, night chart
deploy/              Dockerfile and k8s manifests
docs/TUNING.md       what we learned and why the thresholds are what they are
data/, samples/      recordings — local only, never in git
```

## Known limits

- The page loads from the server. If the tab reloads while the server is down, it will not open. A service worker
  does not help: it does not register over a self-signed certificate.
- The IndexedDB clip queue is bound to the page's address. Always open the same address.
- Level thresholds depend on where the iPad lies. After moving it, recheck `soundMinDb`.
- The server keeps the iPad's status in memory only: after a server restart the remote shows "has not checked in yet"
  until the next status (every 10 s).
