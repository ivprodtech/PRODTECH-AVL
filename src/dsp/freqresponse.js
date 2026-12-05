// Frequency-response measurement: stimulus generation, alignment, Welch H1 transfer-function estimate,
// fractional-octave smoothing, deviation statistics and curve comparison.
//
// What this measures: the magnitude response between two capture points (reference -> measured), including
// everything in between (interface DAC/ADC, the transmitter's headphone-output stage, cabling...).
// What it does NOT measure: the RF link or the bodypack receiver, unless a second capture point is placed there.

import { getFFT, makeWindow } from './fft.js';
import { crossCorrelate } from './linkcompare.js';
import { logSweep, linSweep, pinkNoise, mulberry32, dbToLin } from './signals.js';

export const STIMULI = [
  { id: 'log-sweep', name: 'Logarithmic sine sweep', seg: 32768 },
  { id: 'lin-sweep', name: 'Linear sine sweep', seg: 32768 },
  { id: 'pink', name: 'Pink noise', seg: 16384 },
];

/** Stimulus with lead-in/out silence so the capture can start before and stop after the signal. */
export function generateStimulus(kind, sampleRate, { seconds = 10, level = -20, f1 = 20, f2 = 20000, lead = 0.5, tail = 1.0 } = {}) {
  const amp = dbToLin(level);
  let core;
  if (kind === 'log-sweep') core = logSweep(sampleRate, seconds, f1, f2, amp);
  else if (kind === 'lin-sweep') core = linSweep(sampleRate, seconds, f1, f2, amp);
  else if (kind === 'pink') {
    core = pinkNoise(sampleRate, seconds, 1, mulberry32(2024));
    let pk = 0; for (const v of core) pk = Math.max(pk, Math.abs(v));
    // target RMS = level, but never exceed a -3 dBFS peak
    let ss = 0; for (const v of core) ss += v * v; const rms = Math.sqrt(ss / core.length) || 1;
    const g = Math.min(amp / rms, 0.7 / (pk || 1));
    for (let i = 0; i < core.length; i++) core[i] *= g;
    const f = Math.round(0.02 * sampleRate);
    for (let i = 0; i < f; i++) { const w = 0.5 - 0.5 * Math.cos(Math.PI * i / f); core[i] *= w; core[core.length - 1 - i] *= w; }
  } else throw new Error(`Unknown stimulus: ${kind}`);
  const l = Math.round(lead * sampleRate), t = Math.round(tail * sampleRate);
  const out = new Float32Array(l + core.length + t);
  out.set(core, l);
  return { signal: out, leadSamples: l, coreSamples: core.length, durationS: out.length / sampleRate };
}

/** Estimate how many samples `meas` lags `ref` (positive => meas is later). */
export function estimateDelay(ref, meas, sampleRate, maxMs = 1000) {
  const maxLag = Math.min(Math.round(sampleRate * maxMs / 1000), Math.max(ref.length, meas.length) - 1);
  const cc = crossCorrelate(ref, meas, maxLag);
  return { lag: cc.lag, coeff: cc.coeff, ms: cc.lag / sampleRate * 1000 };
}

/** Fractional-octave smoothing of power (|H|²) onto a log grid. */
function logGrid(f1, f2, perOctave) {
  const n = Math.floor(Math.log2(f2 / f1) * perOctave) + 1;
  const f = new Float64Array(n);
  for (let i = 0; i < n; i++) f[i] = f1 * 2 ** (i / perOctave);
  return f;
}

/**
 * Measure the magnitude response of `meas` relative to `ref` (both mono Float32Array at `sampleRate`).
 * Returns freqs (Hz), magDb (relative to ref, smoothed), coherence, delay, and quality warnings.
 */
export function measureResponse(ref, meas, sampleRate, opts = {}) {
  const { segment = 32768, smoothingOct = 6, f1 = 20, f2 = 20000, normalize = '1k', maxDelayMs = 1000, perOctave = 24 } = opts;
  const warnings = [];
  const d = estimateDelay(ref, meas, sampleRate, maxDelayMs);
  if (d.coeff < 0.2) warnings.push(`Weak correlation between reference and measurement (${d.coeff.toFixed(2)}). Check the connections and levels; alignment may be unreliable.`);
  let a = ref, b = meas;
  if (d.lag >= 0) b = meas.subarray(d.lag); else a = ref.subarray(-d.lag);
  const L = Math.min(a.length, b.length);
  a = a.subarray(0, L); b = b.subarray(0, L);

  const N = Math.min(segment, 2 ** Math.floor(Math.log2(Math.max(1024, L / 2))));
  const fft = getFFT(N), win = makeWindow('hann', N);
  const bins = N / 2 + 1;
  const pxx = new Float64Array(bins), pyy = new Float64Array(bins), pxyR = new Float64Array(bins), pxyI = new Float64Array(bins);
  const xr = new Float64Array(N), xi = new Float64Array(N), yr = new Float64Array(N), yi = new Float64Array(N);
  let segs = 0;
  const hop = N / 2;
  for (let s = 0; s + N <= L; s += hop) {
    let e = 0;
    for (let i = 0; i < N; i++) { const w = win[i]; xr[i] = a[s + i] * w; yr[i] = b[s + i] * w; xi[i] = 0; yi[i] = 0; e += xr[i] * xr[i]; }
    if (e < 1e-12) continue;
    fft.forward(xr, xi); fft.forward(yr, yi);
    for (let k = 0; k < bins; k++) {
      pxx[k] += xr[k] * xr[k] + xi[k] * xi[k];
      pyy[k] += yr[k] * yr[k] + yi[k] * yi[k];
      // Pxy = conj(X) * Y
      pxyR[k] += xr[k] * yr[k] + xi[k] * yi[k];
      pxyI[k] += xr[k] * yi[k] - xi[k] * yr[k];
    }
    segs++;
  }
  if (segs < 1) throw new Error('Capture too short or silent: no usable analysis segments');

  let maxPxx = 0; for (let k = 1; k < bins; k++) if (pxx[k] > maxPxx) maxPxx = pxx[k];
  const h2 = new Float64Array(bins), coh = new Float64Array(bins), valid = new Uint8Array(bins);
  for (let k = 1; k < bins; k++) {
    if (pxx[k] > maxPxx * 1e-9) {
      valid[k] = 1;
      h2[k] = (pxyR[k] * pxyR[k] + pxyI[k] * pxyI[k]) / (pxx[k] * pxx[k]);       // |H1|²
      coh[k] = Math.min(1, (pxyR[k] * pxyR[k] + pxyI[k] * pxyI[k]) / (pxx[k] * pyy[k] + 1e-300));
    }
  }
  const binHz = sampleRate / N;
  const top = Math.min(f2, sampleRate * 0.45);
  const grid = logGrid(f1, top, perOctave);
  const half = 2 ** (1 / (2 * smoothingOct));
  const magDb = new Float32Array(grid.length), coherence = new Float32Array(grid.length);
  let cnt = 0;
  for (let i = 0; i < grid.length; i++) {
    const lo = grid[i] / half, hi = grid[i] * half;
    let k0 = Math.max(1, Math.floor(lo / binHz)), k1 = Math.min(bins - 1, Math.ceil(hi / binHz));
    if (k1 < k0) k1 = k0;
    let s = 0, c = 0, n = 0;
    for (let k = k0; k <= k1; k++) if (valid[k]) { s += h2[k]; c += coh[k]; n++; }
    if (n === 0) { magDb[i] = NaN; coherence[i] = 0; continue; }
    magDb[i] = 10 * Math.log10(s / n + 1e-30); coherence[i] = c / n; cnt++;
  }
  if (cnt < grid.length * 0.5) warnings.push('Stimulus did not cover most of the 20 Hz–20 kHz range; parts of the curve are missing.');

  const rms = (x) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / (x.length || 1)); };
  const peak = (x) => { let p = 0; for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > p) p = v; } return p; };
  const refRmsDb = 20 * Math.log10(Math.max(rms(a), 1e-9)), measRmsDb = 20 * Math.log10(Math.max(rms(b), 1e-9));
  const measPeakDb = 20 * Math.log10(Math.max(peak(b), 1e-9));
  if (measPeakDb >= -0.5) warnings.push('The measured capture reached full scale (clipping). Reduce the stimulus level or the interface gain and repeat.');
  if (measRmsDb < -70) warnings.push('The measured capture is very quiet; noise may dominate. Increase the stimulus level or input gain.');
  if (opts.stimulusKind === 'pink' && segs < 8) warnings.push('Few averages; use a longer pink-noise capture for a stable curve.');

  const rawDb = Float32Array.from(magDb);
  const ref1k = interpAt(grid, magDb, 1000);
  let offset = 0;
  if (normalize === '1k' && Number.isFinite(ref1k)) offset = ref1k;
  else if (normalize === 'mean') { let s = 0, n = 0; for (let i = 0; i < grid.length; i++) if (Number.isFinite(magDb[i]) && grid[i] >= 100 && grid[i] <= 10000) { s += magDb[i]; n++; } offset = n ? s / n : 0; }
  for (let i = 0; i < magDb.length; i++) magDb[i] -= offset;

  return {
    sampleRate, freqs: grid, magDb, rawDb, coherence, delayMs: d.ms, delayCoeff: d.coeff, segments: segs,
    gainAt1kDb: ref1k, normalize, offsetDb: offset, refRmsDb, measRmsDb, measPeakDb, smoothingOct, warnings,
  };
}

/** Linear interpolation of a curve at `f` in log-frequency. NaN outside the grid. */
export function interpAt(freqs, vals, f) {
  const n = freqs.length;
  if (f < freqs[0] || f > freqs[n - 1]) return NaN;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (freqs[m] <= f) lo = m; else hi = m; }
  const t = (Math.log(f) - Math.log(freqs[lo])) / (Math.log(freqs[hi]) - Math.log(freqs[lo]));
  const a = vals[lo], b = vals[hi];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.isFinite(a) ? a : b;
  return a + (b - a) * t;
}

/** Gain-deviation statistics over a band, relative to the curve's own 1 kHz level (or `refDb`). */
export function deviationStats(curve, { lo = 20, hi = 20000, refDb } = {}) {
  const { freqs, magDb } = curve;
  const ref = refDb ?? interpAt(freqs, magDb, 1000);
  let max = -Infinity, min = Infinity, maxF = 0, minF = 0, s2 = 0, n = 0;
  for (let i = 0; i < freqs.length; i++) {
    if (freqs[i] < lo || freqs[i] > hi || !Number.isFinite(magDb[i])) continue;
    const d = magDb[i] - ref;
    if (d > max) { max = d; maxF = freqs[i]; }
    if (d < min) { min = d; minF = freqs[i]; }
    s2 += d * d; n++;
  }
  // -3 dB corners relative to the 1 kHz level
  let lowCorner = null, highCorner = null;
  const i1k = freqs.findIndex((f) => f >= 1000);
  for (let i = i1k; i >= 0; i--) if (Number.isFinite(magDb[i]) && magDb[i] - ref <= -3) { lowCorner = freqs[i]; break; }
  for (let i = i1k; i < freqs.length; i++) if (Number.isFinite(magDb[i]) && magDb[i] - ref <= -3) { highCorner = freqs[i]; break; }
  const bands = [[20, 60, 'Sub-bass'], [60, 250, 'Bass'], [250, 500, 'Low mids'], [500, 2000, 'Midrange'], [2000, 6000, 'High mids'], [6000, 20000, 'High']].map(([a, b, name]) => {
    let s = 0, c = 0;
    for (let i = 0; i < freqs.length; i++) if (freqs[i] >= a && freqs[i] < b && Number.isFinite(magDb[i])) { s += magDb[i] - ref; c++; }
    return { name, lo: a, hi: b, meanDb: c ? s / c : null };
  });
  return { refDb: ref, maxDb: max, maxHz: maxF, minDb: min, minHz: minF, rmsDb: n ? Math.sqrt(s2 / n) : null, lowCornerHz: lowCorner, highCornerHz: highCorner, bands };
}

/** Difference (b − a) of two curves evaluated on a's grid. */
export function compareCurves(a, b) {
  const diff = new Float32Array(a.freqs.length);
  let maxAbs = 0, s2 = 0, n = 0;
  for (let i = 0; i < a.freqs.length; i++) {
    const bv = interpAt(b.freqs, b.magDb, a.freqs[i]);
    const d = Number.isFinite(bv) && Number.isFinite(a.magDb[i]) ? bv - a.magDb[i] : NaN;
    diff[i] = d;
    if (Number.isFinite(d)) { maxAbs = Math.max(maxAbs, Math.abs(d)); s2 += d * d; n++; }
  }
  return { freqs: a.freqs, diffDb: diff, maxAbsDb: maxAbs, rmsDb: n ? Math.sqrt(s2 / n) : null };
}

export function curveToCSV(m) {
  const rows = ['frequency_hz,magnitude_db,coherence'];
  for (let i = 0; i < m.freqs.length; i++) rows.push(`${m.freqs[i].toFixed(2)},${Number.isFinite(m.magDb[i]) ? m.magDb[i].toFixed(3) : ''},${(m.coherence?.[i] ?? 0).toFixed(3)}`);
  return rows.join('\r\n') + '\r\n';
}

/** Plain-object (JSON/IndexedDB friendly) form of a measurement result. */
export function serializeMeasurement(m, meta = {}) {
  return { ...meta, sampleRate: m.sampleRate, freqs: Array.from(m.freqs), magDb: Array.from(m.magDb, (v) => (Number.isFinite(v) ? +v.toFixed(3) : null)),
    coherence: Array.from(m.coherence, (v) => +v.toFixed(3)), delayMs: m.delayMs, gainAt1kDb: m.gainAt1kDb, normalize: m.normalize, smoothingOct: m.smoothingOct,
    refRmsDb: m.refRmsDb, measRmsDb: m.measRmsDb, measPeakDb: m.measPeakDb, warnings: m.warnings };
}
export function deserializeMeasurement(o) {
  return { ...o, freqs: Float64Array.from(o.freqs), magDb: Float32Array.from(o.magDb, (v) => (v == null ? NaN : v)), coherence: Float32Array.from(o.coherence || []) };
}
