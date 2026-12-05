# LYVN

Real-time audio and signal-integrity monitoring for wireless in-ear monitor (IEM) systems. LYVN listens to the **headphone output of your IEM transmitter** through an audio interface and tells you, per channel and with timestamps, when it hears **SNAP**, **CRACKLE**, **POP**, dropouts, clipping or channel imbalance. It runs entirely in the browser: no backend, no accounts, no data leaves your machine. Everything is stored in IndexedDB.

Reference setup: XTUGA 2080 (902–928 MHz) → Behringer UMC202HD → Windows PC, Chrome or Edge.

> **What LYVN can and cannot tell you.** Capturing the transmitter's headphone jack observes the audio *before* it is modulated and sent over the air. A clean capture there does **not** prove the RF link is clean, and a detected artifact is a symptom, not a diagnosis. To compare against what the performer actually hears, add a second capture from the bodypack receiver output (see [docs/HARDWARE.md](docs/HARDWARE.md)); LYVN then flags differences between the two. RF spectrum needs a real scanner (e.g. an RTL-SDR); the audio interface cannot measure RF, and without a scanner the RF page says **UNAVAILABLE** and shows nothing.
>
> **Validation status.** The detector is validated only on synthetic signals ([docs/VALIDATION.md](docs/VALIDATION.md)). It has **not** been validated against real hardware and must not be treated as production-ready until you have run it against your own rig and calibrated it.

## Quick start

Requires Node 20+ only for the tiny local server and tests; the app itself has no dependencies and no build step.

```bash
git clone <your-repo-url> lyvn && cd lyvn
npm start            # serves http://localhost:8080
```

Or push to GitHub and enable **Settings → Pages → Source: GitHub Actions**; the included workflow publishes the app over HTTPS (needed for microphone access).

### Connect the UMC202HD and start monitoring
1. Wire the transmitter's 6.35 mm headphone out to UMC202HD input 1 (and the R side to input 2 if you use separate channels). Set the interface's input to **Line**, gain low, **48 V off**. See [docs/HARDWARE.md](docs/HARDWARE.md).
2. Open LYVN in Chrome or Edge. On **Dashboard** press **Find devices**, allow microphone access, and pick **UMC202HD** (the XTUGA signal arrives on its inputs, not on a device called XTUGA).
3. Choose 48 kHz, 2 input channels, and press **▶ START MONITORING**. Set gain so peaks reach about −12 dBFS on programme.
4. Name the channels in **System Settings → Channels** (e.g. “IEM Mix L”). Each channel is analysed independently.

### Calibrate
Open **Snap / Crackle / Pop**, press **Start calibration** and play typical, *clean* programme for 1–2 minutes. LYVN learns the level and transient statistics of your material and raises thresholds so normal musical attacks are not reported. Mark events as *Valid artifact*, *Normal musical transient*, *False positive* or *Needs review*; thresholds adapt to your feedback.

### Run a frequency-response test
Open **Frequency Response**. Choose a log sweep (best for a single clean curve) or pink noise (averaged, tolerant of noise), a reference mode and a level, then **Run measurement**. For a true reference, send the same stimulus to a second input; otherwise LYVN uses a stored loopback or the digital stimulus. Results can be exported (CSV), saved, and compared against saved measurements. Keep the level conservative: the test plays audio into your IEM chain, so **take the earpieces out first**.

### Interpreting detections
| Label | Meaning | Typical audible cause (not a diagnosis) |
|---|---|---|
| **SNAP** | Short, sharp, high-frequency-rich transient | Digital click, momentary RF hit, connector/cable fault |
| **CRACKLE** | Several irregular small transients in quick succession, aggregated into one incident | Marginal RF link, noisy cable or jack, failing contact |
| **POP** | Short transient with dominant low-frequency energy | Level step, DC/switching thump, mute/unmute |
| **UNKNOWN TRANSIENT** | Abnormal, but the evidence is ambiguous | Reported honestly rather than forced into a class |

Every event carries a confidence score, peak and RMS level, duration, frequency region, and a short audio excerpt for replay. Alerts are NORMAL / WARNING / CRITICAL; an alert stays until acknowledged. **Silencing the alert sound never stops detection or logging.**

### Other pages
Dashboard (all channels), Channel Monitoring (single channel, large), Audio Spectrum (FFT 1024–16384, windows, averaging, peak hold, zoom, waterfall), RF Spectrum, Event History (filters, CSV/JSON/session-summary export), System Settings. Shortcuts: **F** full screen, **M** mute alert sound, **Shift+A** acknowledge all.

### RF scanning (optional, needs hardware)
LYVN does not fabricate RF data. With an RTL-SDR and `rtl_power` installed, run `npm run rf-bridge` and connect from the RF page, or import a recorded `rtl_power` CSV (clearly labelled IMPORTED). Values are relative dB unless you calibrate. Check your local regulations and the licensing of any frequency you consider; LYVN shows what is occupied, it does not recommend frequencies.

## Development
```bash
npm test          # 50 tests (node --test)
npm run check     # syntax + import graph
npm run validate  # regenerates docs/VALIDATION.md from synthetic signals
```
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md). MIT licensed.
