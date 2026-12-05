# Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| “Audio capture needs a secure context” | Open via HTTPS (GitHub Pages) or `http://localhost:8080` (`npm start`), not a file:// URL or a LAN IP. |
| No devices / empty names | Press **Find devices** and allow microphone permission; labels are hidden until permission is granted. |
| Channel shows NO INPUT | The selected device has fewer inputs than the channel mapping. Pick the UMC202HD and 2 input channels. |
| Constant CLIPPING | Transmitter headphone level too high. Lower it at the source; see docs/HARDWARE.md. |
| OVERLOAD warnings | Peaks near full scale. Reduce level; not escalated by repetition. |
| Too many false SNAPs on music | Run calibration with clean programme; mark false positives; raise thresholds in Settings. |
| Real artifacts not detected | Artifacts far below programme level are masked (see VALIDATION.md). Reduce programme level for a test, or lower thresholds. |
| STREAM_GAP events | USB/CPU hiccup. Close heavy tabs, use a direct USB port, raise the analysis buffer, avoid power-saving. |
| Capture stops after sleep or unplug | LYVN reconnects automatically when the device returns; if not, press Stop then Start. |
| Hum or tones in the response curve | Ground loop; use balanced cables or a DI, check coherence in the curve (low coherence = unreliable). |
| Frequency response warns of weak correlation | Reference and measurement not connected, or level too low. Check wiring and stimulus level. |
| RF page says UNAVAILABLE | Expected without a scanner. Connect an RTL-SDR via `npm run rf-bridge`, or import an `rtl_power` CSV. |
| Settings/log vanished | Private windows and cleared site data wipe IndexedDB; LYVN falls back to memory and the Dashboard shows Storage: memory. |
