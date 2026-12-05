// Live spectrum analyzer: windowed FFT -> dBFS, power averaging, peak hold, band distribution.
import { getFFT, makeWindow, windowStats, toDb } from './fft.js';

export const FFT_SIZES = [1024, 2048, 4096, 8192, 16384];

export const FREQ_REGIONS = [
  { id: 'sub',     name: 'Sub-bass',  lo: 20,   hi: 60 },
  { id: 'bass',    name: 'Bass',      lo: 60,   hi: 250 },
  { id: 'lowmid',  name: 'Low mids',  lo: 250,  hi: 500 },
  { id: 'mid',     name: 'Midrange',  lo: 500,  hi: 2000 },
  { id: 'highmid', name: 'High mids', lo: 2000, hi: 6000 },
  { id: 'high',    name: 'High',      lo: 6000, hi: 20000 },
];

export function regionForFrequency(hz) {
  for (const r of FREQ_REGIONS) if (hz >= r.lo && hz < r.hi) return r;
  return hz < FREQ_REGIONS[0].lo ? FREQ_REGIONS[0] : FREQ_REGIONS[FREQ_REGIONS.length - 1];
}

const RING = 32768;

export class SpectrumAnalyzer {
  constructor({ sampleRate = 48000, fftSize = 4096, window = 'hann', averaging = 0.5, holdDecay = 0 } = {}) {
    this.sampleRate = sampleRate;
    this.ring = new Float32Array(RING);
    this.pos = 0;
    this.filled = 0;
    this.averaging = averaging;
    this.holdDecay = holdDecay; // dB per second, 0 = hold until reset
    this.lastCompute = 0;
    this._configure(fftSize, window);
  }

  _configure(fftSize, window) {
    this.fftSize = fftSize;
    this.windowType = window;
    this.fft = getFFT(fftSize);
    this.win = makeWindow(window, fftSize);
    const st = windowStats(this.win);
    this.scale = 2 / st.sum;
    this.enbw = st.enbw;
    this.re = new Float64Array(fftSize);
    this.im = new Float64Array(fftSize);
    const bins = fftSize / 2 + 1;
    this.avgPower = new Float64Array(bins);
    this.db = new Float32Array(bins);
    this.hold = new Float32Array(bins).fill(-200);
    this.primed = false;
    this.binHz = this.sampleRate / fftSize;
  }

  setConfig({ fftSize, window, averaging, holdDecay }) {
    if (averaging !== undefined) this.averaging = Math.min(0.98, Math.max(0, averaging));
    if (holdDecay !== undefined) this.holdDecay = holdDecay;
    const fs = fftSize ?? this.fftSize, w = window ?? this.windowType;
    if (fs !== this.fftSize || w !== this.windowType) this._configure(fs, w);
  }

  resetHold() { this.hold.fill(-200); }

  push(samples) {
    const ring = this.ring;
    let p = this.pos;
    for (let i = 0; i < samples.length; i++) {
      ring[p] = samples[i];
      p = (p + 1) & (RING - 1);
    }
    this.pos = p;
    this.filled = Math.min(RING, this.filled + samples.length);
  }

  /** Compute a spectrum frame from the most recent fftSize samples, or null if not enough data yet. */
  compute(nowMs = 0) {
    const N = this.fftSize;
    if (this.filled < N) return null;
    const { re, im, win, ring } = this;
    let p = (this.pos - N) & (RING - 1);
    for (let i = 0; i < N; i++) {
      re[i] = ring[p] * win[i];
      im[i] = 0;
      p = (p + 1) & (RING - 1);
    }
    this.fft.forward(re, im);
    const bins = N / 2 + 1, sc2 = this.scale * this.scale;
    const a = this.primed ? this.averaging : 0;
    const dt = this.lastCompute ? (nowMs - this.lastCompute) / 1000 : 0;
    this.lastCompute = nowMs;
    const decay = this.holdDecay * dt;
    let peakIdx = 1, peakVal = -Infinity;
    for (let k = 0; k < bins; k++) {
      const pw = (re[k] * re[k] + im[k] * im[k]) * sc2;
      const ap = a * this.avgPower[k] + (1 - a) * pw;
      this.avgPower[k] = ap;
      const d = 10 * Math.log10(ap + 1e-20);
      this.db[k] = d;
      let h = this.hold[k];
      if (decay > 0) h -= decay;
      this.hold[k] = d > h ? d : h;
      if (k > 0 && d > peakVal) { peakVal = d; peakIdx = k; }
    }
    this.primed = true;

    // Parabolic interpolation of the peak in dB domain
    let peakHz = peakIdx * this.binHz, peakDb = peakVal;
    if (peakIdx > 1 && peakIdx < bins - 1) {
      const y0 = this.db[peakIdx - 1], y1 = this.db[peakIdx], y2 = this.db[peakIdx + 1];
      const den = y0 - 2 * y1 + y2;
      if (den < 0) {
        const off = 0.5 * (y0 - y2) / den;
        peakHz = (peakIdx + off) * this.binHz;
        peakDb = y1 - 0.25 * (y0 - y2) * off;
      }
    }

    // Region distribution: band mean-square (dBFS RMS) and share of total
    const regions = [];
    let total = 0;
    for (const r of FREQ_REGIONS) {
      const lo = Math.max(1, Math.round(r.lo / this.binHz)), hi = Math.min(bins - 1, Math.round(r.hi / this.binHz));
      let s = 0;
      for (let k = lo; k < hi; k++) s += this.avgPower[k];
      const ms = (0.5 * s) / this.enbw;
      regions.push({ id: r.id, name: r.name, lo: r.lo, hi: r.hi, db: 10 * Math.log10(ms + 1e-20), ms });
      total += ms;
    }
    for (const r of regions) r.pct = total > 0 ? (100 * r.ms) / total : 0;

    return {
      sampleRate: this.sampleRate, fftSize: N, binHz: this.binHz,
      db: this.db, hold: this.hold, peakHz, peakDb, regions,
      window: this.windowType,
    };
  }
}

/** One-shot magnitude spectrum in dBFS of an array (used by tests and offline tools). */
export function magnitudeSpectrumDb(x, fftSize, window = 'hann') {
  const a = new SpectrumAnalyzer({ fftSize, window, averaging: 0 });
  a.push(x.subarray(Math.max(0, x.length - fftSize)));
  a.filled = Math.max(a.filled, fftSize);
  return a.compute(0);
}
export { toDb };
