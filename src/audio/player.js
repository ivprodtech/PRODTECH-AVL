// Playback: incident-excerpt replay (level-limited — engineers may be wearing IEMs) and measurement stimulus output.

export class Player {
  constructor() { this.ctx = null; this.src = null; this.sinkId = ''; }

  async _ctx(sampleRate) {
    if (!this.ctx || (sampleRate && this.ctx.sampleRate !== sampleRate)) {
      try { await this.ctx?.close(); } catch { /* ignore */ }
      this.ctx = new AudioContext(sampleRate ? { sampleRate, latencyHint: 'interactive' } : { latencyHint: 'interactive' });
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.sinkId && this.ctx.setSinkId) { try { await this.ctx.setSinkId(this.sinkId); } catch { /* keep default */ } }
    return this.ctx;
  }
  static async outputDevices() {
    const d = await navigator.mediaDevices.enumerateDevices();
    return d.filter((x) => x.kind === 'audiooutput').map((x) => ({ deviceId: x.deviceId, label: x.label || 'Audio output' }));
  }
  static get canSelectOutput() { return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype; }
  setSink(id) { this.sinkId = id || ''; }

  /** Play mono Float32 samples. gainDb is applied digitally (default −12 dB to protect ears). Resolves when finished. */
  async play(samples, sampleRate, { gainDb = -12, sampleRateForCtx } = {}) {
    this.stop();
    const ctx = await this._ctx(sampleRateForCtx ?? sampleRate);
    const buf = ctx.createBuffer(1, samples.length, sampleRate);
    buf.getChannelData(0).set(samples);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = 10 ** (gainDb / 20);
    src.connect(g); g.connect(ctx.destination);
    this.src = src;
    const startAt = ctx.currentTime + 0.05;
    const done = new Promise((res) => { src.onended = () => { if (this.src === src) this.src = null; res(); }; });
    src.start(startAt);
    return { done, startedAt: startAt, durationS: samples.length / sampleRate };
  }
  stop() { try { this.src?.stop(); } catch { /* already stopped */ } this.src = null; }
  get playing() { return !!this.src; }
}
