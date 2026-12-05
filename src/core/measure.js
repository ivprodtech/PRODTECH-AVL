// Frequency-response measurement orchestration: play stimulus, record the selected capture channels simultaneously,
// then compute the response. DSP lives in dsp/freqresponse.js; this file only sequences hardware I/O.
import { generateStimulus, measureResponse, STIMULI } from '../dsp/freqresponse.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class MeasurementRunner {
  constructor(engine, player) { this.engine = engine; this.player = player; this.busy = false; this.abort = false; }

  /**
   * Play the stimulus and record `recordIds` (logical channel ids) at the same time.
   * Returns { stim, sampleRate, captures: { [channelId]: Float32Array } }.
   */
  async capture({ kind, seconds = 10, level = -20, recordIds, outputGainDb = 0, onProgress = () => {} }) {
    if (this.busy) throw new Error('A measurement is already running');
    if (!this.engine.running) throw new Error('Start monitoring first: the measurement records through the live audio input.');
    this.busy = true; this.abort = false;
    try {
      const sr = this.engine.sampleRate;
      const stim = generateStimulus(kind, sr, { seconds, level });
      this.engine.recordStart(recordIds);
      await sleep(300);
      const t0 = performance.now();
      const { done, durationS } = await this.player.play(stim.signal, sr, { gainDb: outputGainDb, sampleRateForCtx: sr });
      const tick = setInterval(() => onProgress(Math.min(1, (performance.now() - t0) / 1000 / durationS)), 100);
      await Promise.race([done, new Promise((r) => { this._abortR = r; })]);
      clearInterval(tick);
      await sleep(700);                       // let the tail finish arriving
      const rec = await this.engine.recordStop(recordIds);
      onProgress(1);
      if (this.abort) throw new Error('Measurement cancelled');
      return { stim, sampleRate: rec.sampleRate, captures: rec.data };
    } finally { this.busy = false; this.player.stop(); }
  }
  cancel() { this.abort = true; this.player.stop(); this._abortR?.(); }

  /**
   * ref source: 'channel' (simultaneous capture of the reference), 'digital' (the generated stimulus itself),
   * 'stored' (a previous loopback capture of the same stimulus).
   */
  static compute({ cap, kind, measId, refMode, refId, stored, smoothingOct = 6, normalize = '1k' }) {
    const meas = cap.captures[measId];
    if (!meas) throw new Error('The measured channel was not recorded');
    let ref;
    if (refMode === 'channel') ref = cap.captures[refId];
    else if (refMode === 'stored') ref = stored;
    else ref = cap.stim.signal;
    if (!ref) throw new Error('No reference signal available for the chosen reference mode');
    const segment = STIMULI.find((s) => s.id === kind)?.seg || 16384;
    return measureResponse(ref, meas, cap.sampleRate, { segment, smoothingOct, normalize, stimulusKind: kind });
  }
}
