// End-to-end comparison of two capture points (e.g. transmitter-side vs bodypack-receiver-side headphone outputs).
// Estimates the delay between them by FFT cross-correlation, the normalised similarity (0..1), and the level offset,
// then flags divergence: receiver side silent while transmitter side carries signal, or similarity collapsing
// relative to its own learned baseline.
//
// What this proves: the two monitoring points differ. What it does NOT prove: the physical cause
// (RF, receiver, cable, interface...). Treat it as evidence to narrow a search, not a verdict.

import { getFFT, nextPow2 } from './fft.js';

export function crossCorrelate(a, b, maxLagSamples) {
  const n = Math.max(a.length, b.length);
  const size = nextPow2(2 * n);
  const fft = getFFT(size);
  const ar = new Float64Array(size), ai = new Float64Array(size), br = new Float64Array(size), bi = new Float64Array(size);
  let ea = 0, eb = 0;
  for (let i = 0; i < a.length; i++) { ar[i] = a[i]; ea += a[i] * a[i]; }
  for (let i = 0; i < b.length; i++) { br[i] = b[i]; eb += b[i] * b[i]; }
  fft.forward(ar, ai); fft.forward(br, bi);
  // R_ab(lag) = sum a[n] * b[n + lag]  =>  IFFT( conj(A) * B )
  for (let k = 0; k < size; k++) {
    const re = ar[k] * br[k] + ai[k] * bi[k];
    const im = ar[k] * bi[k] - ai[k] * br[k];
    ar[k] = re; ai[k] = im;
  }
  fft.inverse(ar, ai);
  let best = -Infinity, bestLag = 0;
  for (let lag = -maxLagSamples; lag <= maxLagSamples; lag++) {
    const v = ar[(lag + size) % size];
    if (v > best) { best = v; bestLag = lag; }
  }
  const norm = Math.sqrt(ea * eb) || 1;
  return { lag: bestLag, coeff: Math.max(0, Math.min(1, best / norm)), energyA: ea, energyB: eb };
}

export class LinkComparator {
  constructor({ sampleRate = 48000, maxDelayMs = 250, absMinCoeff = 0.3, dropMargin = 0.25, silenceDb = -65 } = {}) {
    Object.assign(this, { sampleRate, maxDelayMs, absMinCoeff, dropMargin, silenceDb });
    this.baseline = null; this.windows = 0; this.badCount = 0; this.last = null;
  }

  /** a = reference side (e.g. TX), b = comparison side (e.g. RX); equal-length, frame-aligned windows. */
  evaluate(a, b) {
    const rms = (x) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / x.length); };
    const ra = rms(a), rb = rms(b);
    const dbA = 20 * Math.log10(Math.max(ra, 1e-7)), dbB = 20 * Math.log10(Math.max(rb, 1e-7));
    const out = { levelADb: dbA, levelBDb: dbB, levelDiffDb: dbB - dbA, status: 'OK', events: [] };
    if (dbA <= this.silenceDb) { out.status = 'REFERENCE_SILENT'; this.last = out; return out; }
    if (dbB <= this.silenceDb) {
      out.status = 'COMPARISON_SILENT';
      out.events.push({ type: 'LINK_DIVERGENCE', severity: 'critical', detail: 'Receiver-side input is silent while transmitter-side input carries signal' });
      this.last = out; return out;
    }
    const lagMax = Math.round(this.sampleRate * this.maxDelayMs / 1000);
    const cc = crossCorrelate(a, b, lagMax);
    out.delayMs = (cc.lag / this.sampleRate) * 1000;
    out.coeff = cc.coeff;
    this.windows++;
    if (this.baseline === null) this.baseline = cc.coeff;
    else if (this.windows <= 6 || cc.coeff >= this.baseline - this.dropMargin) this.baseline += 0.2 * (cc.coeff - this.baseline);
    const low = cc.coeff < this.absMinCoeff || (this.windows > 3 && cc.coeff < this.baseline - this.dropMargin);
    if (low) {
      if (++this.badCount >= 2) {
        out.status = 'DIVERGING';
        out.events.push({ type: 'LINK_DIVERGENCE', severity: 'warning', detail: `Similarity between the two capture points dropped to ${cc.coeff.toFixed(2)} (typical ≈ ${this.baseline.toFixed(2)})` });
        this.badCount = 0;
      }
    } else this.badCount = 0;
    out.baseline = this.baseline;
    this.last = out;
    return out;
  }
}
