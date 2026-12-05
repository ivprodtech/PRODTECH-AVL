// Audible alerts. Uses its own AudioContext (default output) — independent of capture, so silencing/muting it
// never touches analysis or logging. Browsers need one user gesture before sound can play; call unlock() from a click.

export class AlertSound {
  constructor() { this.ctx = null; this.volume = 0.35; this.last = 0; }
  unlock() {
    try {
      this.ctx ||= new AudioContext({ latencyHint: 'interactive' });
      if (this.ctx.state === 'suspended') this.ctx.resume();
    } catch { /* no audio output available */ }
    return !!this.ctx;
  }
  get ready() { return !!this.ctx && this.ctx.state === 'running'; }
  play(severity = 'warning', volume = this.volume) {
    if (!this.ctx || this.ctx.state !== 'running') return false;
    const now = performance.now();
    if (now - this.last < (severity === 'critical' ? 500 : 1500)) return false;   // debounce bursts
    this.last = now;
    const t0 = this.ctx.currentTime + 0.01;
    const pattern = severity === 'critical' ? [[880, 0], [660, 0.16], [880, 0.32], [660, 0.48]] : [[520, 0]];
    for (const [f, dt] of pattern) this._beep(f, t0 + dt, severity === 'critical' ? 0.12 : 0.2, volume);
    return true;
  }
  _beep(freq, t, dur, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'square'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol * 0.5, t + 0.008); g.gain.setValueAtTime(vol * 0.5, t + dur - 0.02); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g); g.connect(this.ctx.destination); o.start(t); o.stop(t + dur + 0.02);
  }
}
