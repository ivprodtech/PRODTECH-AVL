# Hardware guide

## Signal chain
```
XTUGA 2080 transmitter ──(6.35 mm headphone out)──► UMC202HD input 1 (L) / input 2 (R)  ──USB──► PC (LYVN)
```
LYVN observes the audio the transmitter was *given* and is about to send. It does not see RF.

## Connections
- Use a stereo 6.35 mm TRS to two mono TS/TRS cables (or a stereo-to-dual-mono splitter) into the UMC202HD's combo inputs. Set **Line** (not Mic), **48 V phantom OFF**.
- The headphone output is a power amplifier. Turn the transmitter's headphone level **down first**, then raise until LYVN peaks about −12 dBFS on programme. If the interface clips (LYVN shows CLIPPING), reduce the transmitter level or insert a passive attenuator/DI; do not use the interface gain alone to fix a hot signal.
- Keep the capture lead short and away from the antenna.

## Two-point comparison (optional, recommended)
Add a second capture from the **bodypack receiver's output** (on another interface or input) and enable *link comparison* in Settings. LYVN cross-correlates the two, estimates the delay, and flags a silent, distorted or dropped receiver side. This is the only way this application can observe damage introduced by the RF link, and it still measures audio, not RF.

## Frequency-response wiring
Split the stimulus: UMC output → (splitter) → XTUGA audio input **and** UMC input 2 as the reference. XTUGA headphone out → UMC input 1 as the measurement. LYVN aligns the two by cross-correlation and reports a smoothed H1 magnitude with coherence. The measured curve includes the transmitter's input stage, any limiter/compression, and the headphone amplifier; it is not the earpiece response.

## RF scanner (optional)
An RTL-SDR (or similar) with a suitable antenna, scanning 902–928 MHz. Treat results as relative unless the receiver is calibrated. Frequency selection is subject to your region's rules; consult the regulator and the manufacturer.

## Safety
The frequency-response and sweep tests send audio toward in-ear monitors. Remove the earpieces before running them.
