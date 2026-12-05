# Architecture

Dependency-free vanilla ES modules; no build step. Static hosting is enough.

```
getUserMedia (AGC/echo/NS off) → AudioContext → AudioWorklet "lyvn-capture"
        │ raw Float32 chunks over a MessagePort (UI thread bypassed)
        ▼
dsp-worker.js (module Worker) → Pipeline
   per channel: meters · SpectrumAnalyzer (only if subscribed) · TransientDetector · IntegrityMonitor · 4 s raw ring
   cross-channel: PairMonitor (L/R) · LinkComparator (TX vs RX)
        │ frames (~30/s) + events + excerpts
        ▼
UI thread: App controller → AlertManager → EventLog → IndexedDB (kv, events, excerpts, measurements, sessions, scans)
        └─ views: dashboard, channels, spectrum, freqresponse, scp, rf, events, settings
```

- `src/dsp/` pure, testable signal processing (FFT, spectrum, transient detector, integrity, calibration, frequency response, link comparison). No DOM, no Web Audio.
- `src/workers/pipeline.js` runs the DSP; it is plain JS so Node tests exercise exactly what the worker runs.
- `src/audio/` engine (device, recovery, watchdog, wake lock), alert sound, replay player.
- `src/core/` storage, event log, alert policy, settings, measurement runner, WAV codec.
- `src/rf/` provider abstraction. No provider connected ⇒ UNAVAILABLE. Providers only ever forward real device data or clearly labelled imported files.
- `src/ui/` canvas charts, hash router, components.

## Detector
Per channel: high-pass-filtered level is compared with a local baseline (dB discontinuity), then scored on impulsiveness, excess high- vs low-frequency energy over baseline, duration and sustain. Musical-burst and sustain gates suppress normal attacks. Events are SNAP / POP / UNKNOWN_TRANSIENT; irregular repeated small events aggregate into one CRACKLE incident. Thresholds adapt via calibration (statistics of clean programme) and user feedback. Stream gaps detected by frame counters are marked so the splice is never reported as a snap.

## Recovery
Track end, watchdog timeout or a device-change event restarts capture automatically and logs a STREAM_GAP / DEVICE event.

## Alerts
Severity policy (confidence downgrade, crackle-count and repetition escalation), latching until acknowledged. Sound is a side effect of notification only; detection and logging are independent of it.
