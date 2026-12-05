// SNAP / CRACKLE / POP transient detection and classification.
//
// Pipeline (per channel, per 1 ms hop):
//   1. Per-hop features: RMS, peak, max |second difference| (waveform-discontinuity measure),
//      impulsiveness (crest factor of the discontinuity signal), 4 kHz high-passed RMS (HF energy),
//      150 Hz low-passed RMS (LF energy), plus a small STFT (spectral flux, broadband fraction, centroid).
//   2. Adaptive baselines (asymmetric EMAs, frozen during an event) provide the local noise/signal
//      environment, so thresholds are expressed as dB-above-local-baseline, not fixed amplitudes.
//   3. A candidate is raised by either a sample-level discontinuity (path A) or a sharp HF burst (path B).
//   4. After a short look-ahead window the candidate is characterised (duration, sustain, LF/HF balance,
//      excursion, flux) and gated: events that last long or leave sustained energy behind are treated as
//      normal musical transients and suppressed (counted, never alerted).
//   5. Surviving events are classified SNAP / POP / micro-disturbance (feeds CRACKLE) / UNKNOWN_TRANSIENT,
//      each with a confidence score. Low confidence => UNKNOWN_TRANSIENT, never a guess.
//
// The detector reports acoustic/electrical *symptoms*. It cannot determine the physical cause of an artifact.

import { FFT, makeWindow } from './fft.js';
import { Biquad } from './biquad.js';

export const DEFAULT_DETECTOR_CONFIG = {
  hopMs: 1,
  warmupMs: 800,
  lookaheadMs: 20,
  refractoryMs: 3,
  hfCutoffHz: 4000,
  lfCutoffHz: 150,
  baselineUpTauMs: 1500,
  baselineDownTauMs: 400,
  baselineGrowClamp: 3,
  // Absolute guards
  minPeakDb: -60,          // ignore anything whose peak is below this
  minAboveNoiseDb: 12,     // and anything less than this far above the measured noise floor
  // Candidate / classification thresholds (dB above local baseline unless noted)
  candidateDb: 13,         // path A: discontinuity (micro-disturbance level)
  impulsiveMin: 3.8,       // path A: crest factor of 2nd-difference within the hop (linear)
  microHfDb: 15,           // path B: HF burst ratio (micro-disturbance level)
  snapDb: 20,              // path A: discontinuity to qualify as SNAP
  snapHfDb: 22,            // path B: HF burst ratio to qualify as SNAP
  strongDb: 32,            // discontinuity so strong it overrides the sustain gate
  snapMinHfDb: 12,         // path A alone also needs this much HF excess (or a big excursion): LF-weighted onsets with weak HF are instrument attacks
  snapMaxDurMs: 8,
  // Musical-transient gate
  musicalMinDurMs: 12,     // HF burst longer than this => musical (drums, consonants, cymbals)
  sustainGateDb: 4,        // energy left behind (after vs before) above this => musical
  // POP
  popLfHfDb: 3,            // excess LF energy must exceed excess HF energy by at least this (a POP is LF-weighted; clicks are not)
  popLfDb: 10,             // 150 Hz-low-passed energy must exceed its own local baseline by this much
  popExcursionDb: 12,      // peak above local RMS
  popMinPeakDb: -40,
  // CRACKLE
  crackle: { minCount: 4, gapMs: 400, maxWindowMs: 3000, cvMin: 0.25, criticalCount: 12 },
  minConfidence: 0.5,
  repeatSnapWindowMs: 2000,
  repeatSnapCount: 3,
};

export const EVENT_TYPES = ['SNAP', 'CRACKLE', 'POP', 'UNKNOWN_TRANSIENT'];

const HOPS = 256;          // ring of hop history
const HMASK = HOPS - 1;
const FLUX_N = 256;
const FLUX_EVERY = 4;      // hops between STFT frames
const FRAMES = 64;

const db20 = (x) => 20 * Math.log10(Math.max(x, 1e-12));
const db10 = (x) => 10 * Math.log10(Math.max(x, 1e-24));
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function merge(base, patch) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const k of Object.keys(patch || {})) {
    out[k] = patch[k] && typeof patch[k] === 'object' && !Array.isArray(patch[k]) && typeof base[k] === 'object'
      ? merge(base[k], patch[k]) : patch[k];
  }
  return out;
}

export class TransientDetector {
  constructor(sampleRate, config = {}) {
    this.sr = sampleRate;
    this.cfg = merge(DEFAULT_DETECTOR_CONFIG, config);
    this.hop = Math.max(8, Math.round(sampleRate * this.cfg.hopMs / 1000));
    this.hopMs = (this.hop / sampleRate) * 1000;
    this.hp = Biquad.highpass(sampleRate, this.cfg.hfCutoffHz);
    this.lp = Biquad.lowpass(sampleRate, this.cfg.lfCutoffHz);
    // STFT for spectral flux
    this.fft = new FFT(FLUX_N);
    this.fwin = makeWindow('hann', FLUX_N);
    this.fre = new Float64Array(FLUX_N); this.fim = new Float64Array(FLUX_N);
    this.fring = new Float32Array(FLUX_N); this.fpos = 0;
    this.prevMag = new Float64Array(FLUX_N / 2); this.hasPrevMag = false;
    this.frames = Array.from({ length: FRAMES }, () => ({ end: -1, flux: 0, bb: 0, centroid: 0 }));
    this.frameIdx = 0;
    this.fluxBase = 0.2;
    // hop history
    this.H = {
      ms: new Float64Array(HOPS), hf: new Float64Array(HOPS), lf: new Float64Array(HOPS),
      peak: new Float64Array(HOPS), ddMax: new Float64Array(HOPS), ddRms: new Float64Array(HOPS),
      ddIdx: new Float64Array(HOPS), peakIdx: new Float64Array(HOPS),
    };
    this.reset();
  }

  reset() {
    this.n = 0;               // absolute sample index
    this.hopIdx = 0;
    this.hc = 0;
    this.z1 = 0; this.z2 = 0;
    this.hp.reset(); this.lp.reset();
    this.sumSq = 0; this.peak = 0; this.peakIdx = 0; this.ddSq = 0; this.ddMax = 0; this.ddIdx = 0; this.hfSq = 0; this.lfSq = 0;
    this.ddBase = 1e-5; this.hfBase = 1e-5; this.lfBase = 1e-5;
    this.upDd = 0; this.upHf = 0; this.upLf = 0;
    this.pending = null;
    this.refractory = 0;
    this.blank = 0;
    this.noiseFloorDb = -120;
    this.noiseBlockMs = 0; this.noiseBlockCount = 0; this.noiseRing = new Float64Array(100).fill(0); this.noiseRingN = 0; this.noiseRingPos = 0;
    this.events = [];
    this.stats = { candidates: 0, suppressedMusical: 0, snap: 0, pop: 0, crackle: 0, unknown: 0, micro: 0, microDropped: 0 };
    this.calibration = null;
    this.tracker = new CrackleTracker(this);
    this.recentSnaps = [];
    this.live = { dDb: -120, impulsive: 0, hfDb: -120, noiseFloorDb: -120, ddBaseDb: -120, hfBaseDb: -120, hopRmsDb: -120 };
    this.frameIdx = 0;
    for (const f of this.frames) f.end = -1;
    this.hasPrevMag = false;
  }

  /** Call after a gap in the sample stream so filter state / baselines are not corrupted by the splice. */
  markGap(blankMs = 30) {
    this.z1 = 0; this.z2 = 0; this.hp.reset(); this.lp.reset();
    this.blank = Math.ceil(blankMs / this.hopMs);
    this.pending = null;
    this.hc = 0; this.sumSq = 0; this.peak = 0; this.ddSq = 0; this.ddMax = 0; this.hfSq = 0; this.lfSq = 0;
  }

  setConfig(patch) {
    this.cfg = merge(this.cfg, patch);
    if (patch.hfCutoffHz) this.hp = Biquad.highpass(this.sr, this.cfg.hfCutoffHz);
    if (patch.lfCutoffHz) this.lp = Biquad.lowpass(this.sr, this.cfg.lfCutoffHz);
  }

  takeEvents() { const e = this.events; this.events = []; return e; }

  process(x) {
    const hp = this.hp, lp = this.lp, fring = this.fring;
    let z1 = this.z1, z2 = this.z2;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const a = v < 0 ? -v : v;
      this.sumSq += v * v;
      if (a > this.peak) { this.peak = a; this.peakIdx = this.n; }
      const dd = v - 2 * z1 + z2;
      z2 = z1; z1 = v;
      const ad = dd < 0 ? -dd : dd;
      this.ddSq += dd * dd;
      if (ad > this.ddMax) { this.ddMax = ad; this.ddIdx = this.n; }
      const h = hp.process(v); this.hfSq += h * h;
      const l = lp.process(v); this.lfSq += l * l;
      fring[this.fpos] = v; this.fpos = (this.fpos + 1) & (FLUX_N - 1);
      this.n++;
      if (++this.hc === this.hop) {
        this.z1 = z1; this.z2 = z2;
        this._hop();
        this.hc = 0;
      }
    }
    this.z1 = z1; this.z2 = z2;
  }

  // ---- STFT frame: spectral flux, broadband fraction, centroid ----
  _flux() {
    const re = this.fre, im = this.fim, w = this.fwin;
    let p = this.fpos;
    for (let i = 0; i < FLUX_N; i++) { re[i] = this.fring[p] * w[i]; im[i] = 0; p = (p + 1) & (FLUX_N - 1); }
    this.fft.forward(re, im);
    const half = FLUX_N / 2, prev = this.prevMag;
    let pos = 0, den = 1e-9, inc = 0, wsum = 0, msum = 1e-12;
    for (let k = 1; k < half; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const d = m - prev[k];
      if (this.hasPrevMag) {
        if (d > 0) pos += d;
        den += prev[k];
        if (m > 3 * prev[k] + 1e-7) inc++;
      }
      wsum += m * k; msum += m;
      prev[k] = m;
    }
    const f = this.frames[this.frameIdx++ & (FRAMES - 1)];
    f.end = this.n;
    f.flux = this.hasPrevMag ? pos / den : 0;
    f.bb = this.hasPrevMag ? inc / (half - 1) : 0;
    f.centroid = (wsum / msum) * (this.sr / FLUX_N);
    this.hasPrevMag = true;
    // flux baseline (slow, clamped)
    if (!this.pending) this.fluxBase += 0.02 * (Math.min(f.flux, this.fluxBase * 3 + 0.01) - this.fluxBase);
  }

  _hop() {
    const hop = this.hop, H = this.H;
    const h = this.hopIdx++, s = h & HMASK;
    const ms = this.sumSq / hop;
    const rms = Math.sqrt(ms), ddRms = Math.sqrt(this.ddSq / hop), hfRms = Math.sqrt(this.hfSq / hop), lfRms = Math.sqrt(this.lfSq / hop);
    H.ms[s] = ms; H.hf[s] = hfRms; H.lf[s] = lfRms; H.peak[s] = this.peak; H.ddMax[s] = this.ddMax; H.ddRms[s] = ddRms;
    H.ddIdx[s] = this.ddIdx; H.peakIdx[s] = this.peakIdx;
    const peak = this.peak, ddMax = this.ddMax, ddIdx = this.ddIdx;
    this.sumSq = 0; this.peak = 0; this.ddSq = 0; this.ddMax = 0; this.hfSq = 0; this.lfSq = 0;

    if (h % FLUX_EVERY === 0 && this.n >= FLUX_N) this._flux();
    this._noiseFloor(rms);

    const cfg = this.cfg;
    const warm = h < Math.ceil(cfg.warmupMs / this.hopMs);
    if (warm) {
      const a = h === 0 ? 1 : 0.05;
      this.ddBase += a * (ddRms - this.ddBase); this.hfBase += a * (hfRms - this.hfBase); this.lfBase += a * (lfRms - this.lfBase);
      return;
    }
    if (this.blank > 0) { this.blank--; this._updateBaselines(ddRms, hfRms, lfRms); return; }

    const ddBase = Math.max(this.ddBase, 1e-6), hfBase = Math.max(this.hfBase, 1e-6);
    const dDb = db20(ddMax / ddBase);
    const imp = ddMax / Math.max(ddRms, 1e-12);
    const hfDb = db20(hfRms / hfBase);
    const peakDb = db20(peak);
    this.live = { dDb, impulsive: imp, hfDb, noiseFloorDb: this.noiseFloorDb, ddBaseDb: db20(ddBase), hfBaseDb: db20(hfBase), hopRmsDb: db20(rms) };

    if (this.calibration) this.calibration.observeHop({ dDb, imp, hfDb, peakDb });

    const candidate = (peakDb >= cfg.minPeakDb && peakDb >= this.noiseFloorDb + cfg.minAboveNoiseDb) &&
      ((dDb >= cfg.candidateDb && imp >= cfg.impulsiveMin) || hfDb >= cfg.microHfDb);

    if (this.pending) {
      const p = this.pending;
      if (candidate && h >= p.h + 2) p.extras.push({ sample: ddIdx, dDb: Math.max(dDb, hfDb) });
      if (h >= p.finalizeAt) this._finalize(p, h);
    } else if (this.refractory > 0) {
      this.refractory--;
      this._updateBaselines(ddRms, hfRms, lfRms);
    } else if (candidate) {
      this.stats.candidates++;
      this.pending = {
        h, sample: ddMax >= 0 ? ddIdx : this.n, ddBase, hfBase, lfBase: Math.max(this.lfBase, 1e-6),
        dDb, imp, hfDbAtHop: hfDb, extras: [], finalizeAt: h + Math.ceil(cfg.lookaheadMs / this.hopMs),
      };
    } else {
      this._updateBaselines(ddRms, hfRms, lfRms);
    }
    this.tracker.tick(this.n);
  }

  _updateBaselines(ddRms, hfRms, lfRms) {
    const cfg = this.cfg, hopMs = this.hopMs;
    const aUp = 1 - Math.exp(-hopMs / cfg.baselineUpTauMs), aDn = 1 - Math.exp(-hopMs / cfg.baselineDownTauMs);
    const aFast = 1 - Math.exp(-hopMs / 100);
    const g = cfg.baselineGrowClamp;
    const upd = (base, v, upKey) => {
      if (v > base) {
        this[upKey] = v > 2 * base ? this[upKey] + 1 : 0;
        if (this[upKey] > 30) return base + aFast * (v - base);
        return base + aUp * (Math.min(v, base * g) - base);
      }
      this[upKey] = 0;
      return base + aDn * (v - base);
    };
    this.ddBase = upd(this.ddBase, ddRms, 'upDd');
    this.hfBase = upd(this.hfBase, hfRms, 'upHf');
    this.lfBase = upd(this.lfBase, lfRms, 'upLf');
  }

  _noiseFloor(rms) {
    // Minimum-statistics noise floor: min hop-RMS per 100 ms block, tracked over the last 10 s.
    this.noiseBlockMs += this.hopMs;
    const cur = this.noiseBlockCount === 0 ? rms : Math.min(this.noiseCur, rms);
    this.noiseCur = cur; this.noiseBlockCount++;
    if (this.noiseBlockMs >= 100) {
      this.noiseRing[this.noiseRingPos] = this.noiseCur;
      this.noiseRingPos = (this.noiseRingPos + 1) % 100;
      this.noiseRingN = Math.min(100, this.noiseRingN + 1);
      let m = Infinity;
      for (let i = 0; i < this.noiseRingN; i++) if (this.noiseRing[i] < m) m = this.noiseRing[i];
      this.noiseFloorDb = db20(m);
      this.noiseBlockMs = 0; this.noiseBlockCount = 0;
    }
  }

  _frameAfter(sample) {
    let best = null;
    for (const f of this.frames) {
      if (f.end >= sample + 16 && f.end <= sample + FLUX_N + 8 * this.hop && (!best || f.flux > best.flux)) best = f;
    }
    return best;
  }

  _finalize(p, hNow) {
    const cfg = this.cfg, H = this.H, hopMs = this.hopMs;
    this.pending = null;
    this.refractory = Math.ceil(cfg.refractoryMs / hopMs);
    const e = p.h, at = (i) => (i) & HMASK;
    const lastHop = hNow;

    // before / after context
    const b0 = Math.max(0, e - 24), b1 = e - 3;
    let msB = 0, nB = 0;
    for (let i = b0; i <= b1; i++) { msB += H.ms[at(i)]; nB++; }
    msB = nB >= 4 ? msB / nB : H.ms[at(Math.max(0, e - 1))];
    let msA = 0, nA = 0;
    for (let i = e + 3; i <= lastHop; i++) { msA += H.ms[at(i)]; nA++; }
    msA = nA > 0 ? msA / nA : msB;
    const sustainDb = db10((msA + 1e-14) / (msB + 1e-14));
    const localRmsDb = db10(msB + 1e-14);

    // run lengths of HF and LF energy above baseline
    const hfThr = p.hfBase * 2.5, lfThr = p.lfBase * 2.5;
    const run = (arr, thr) => {
      let c = e;
      let best = -1;
      for (const i of [e, e - 1, e + 1]) { if (i >= 0 && arr[at(i)] > thr) { best = i; break; } }
      if (best < 0) return 0;
      let s = best; while (s - 1 >= e - 1 && arr[at(s - 1)] > thr) s--;
      let t = best; while (t + 1 <= lastHop && arr[at(t + 1)] > thr) t++;
      return t - s + 1;
    };
    const hfRun = run(H.hf, hfThr), lfRun = run(H.lf, lfThr);
    let hfE = 0, lfE = 0, hfMax = 0, lfMax = 0, peakWin = 0, peakWinHop = e;
    for (let i = Math.max(0, e - 1); i <= Math.min(lastHop, e + 8); i++) {
      // excess energy above the local baseline, so sustained program material does not masquerade as LF/HF content of the event
      hfE += Math.max(0, H.hf[at(i)] ** 2 - p.hfBase ** 2); lfE += Math.max(0, H.lf[at(i)] ** 2 - p.lfBase ** 2);
      if (i <= e + 2 && H.hf[at(i)] > hfMax) hfMax = H.hf[at(i)];
      if (H.lf[at(i)] > lfMax) lfMax = H.lf[at(i)];
    }
    const pw = Math.min(lastHop, e + Math.max(2, hfRun));
    for (let i = Math.max(0, e - 1); i <= pw; i++) if (H.peak[at(i)] > peakWin) { peakWin = H.peak[at(i)]; peakWinHop = i; }
    let wms = 0, wn = 0;
    for (let i = Math.max(0, e - 2); i <= Math.min(lastHop, e + 10); i++) { wms += H.ms[at(i)]; wn++; }
    const rmsDb = db10(wms / Math.max(1, wn) + 1e-14);
    let cms = 0, cn = 0;
    for (let i = Math.max(0, e - 1); i <= Math.min(lastHop, e + 1); i++) { cms += H.ms[at(i)]; cn++; }
    const peakDb = db20(peakWin);
    const crestDb = peakDb - db10(cms / Math.max(1, cn) + 1e-14);
    const hfDb = db20(hfMax / p.hfBase);
    const lfDb = db20(lfMax / p.lfBase);
    const lfHfDb = lfE + hfE > 1e-9 ? db10((lfE + 1e-20) / (hfE + 1e-20)) : -20;
    const excursionDb = peakDb - localRmsDb;
    const fr = this._frameAfter(p.sample);
    const fluxDb = fr ? db20((fr.flux + 1e-6) / (this.fluxBase + 1e-6)) : 0;
    const bb = fr ? fr.bb : 0;
    const centroid = fr ? fr.centroid : 0;

    const pathA = p.dDb >= cfg.candidateDb && p.imp >= cfg.impulsiveMin;
    const strengthA = pathA ? p.dDb : -Infinity;
    const durationMs = Math.max(1, Math.max(hfRun, lfRun > hfRun && lfHfDb >= cfg.popLfHfDb ? Math.min(lfRun, 60) : 0)) * hopMs;
    const hfDurMs = Math.max(1, hfRun) * hopMs;

    const features = {
      dDb: +p.dDb.toFixed(1), lfDb: +lfDb.toFixed(1), impulsiveness: +p.imp.toFixed(2), hfDb: +hfDb.toFixed(1), lfHfDb: +lfHfDb.toFixed(1),
      excursionDb: +excursionDb.toFixed(1), sustainDb: +sustainDb.toFixed(1), crestDb: +crestDb.toFixed(1),
      fluxDb: +fluxDb.toFixed(1), broadband: +bb.toFixed(2), centroidHz: Math.round(centroid), noiseFloorDb: +this.noiseFloorDb.toFixed(1),
      hfDurationMs: +hfDurMs.toFixed(1),
    };
    const sampleStart = Math.min(p.sample, Math.round(H.peakIdx[at(peakWinHop)]));

    // ---- musical-transient gate ----
    const lfDominant = lfHfDb >= cfg.popLfHfDb && lfDb >= cfg.popLfDb;
    const strongA = p.dDb >= cfg.strongDb && p.imp >= cfg.impulsiveMin;
    const longBurst = hfDurMs > cfg.musicalMinDurMs;
    const leavesEnergy = sustainDb >= cfg.sustainGateDb && !strongA && !lfDominant;
    if (this.calibration) this.calibration.observeCandidate({ features, peakDb });
    if (longBurst || leavesEnergy) {
      // A suppressed musical transient must not leak its internal sub-peaks into the CRACKLE tracker.
      this.stats.suppressedMusical++;
      return;
    }

    // Low-frequency-weighted onset with little HF excess and a modest peak excursion: a kick/bass/pluck attack, not an artifact.
    const snapBEarly = hfDb >= cfg.snapHfDb || (p.dDb >= cfg.snapDb + 6 && hfDb >= cfg.microHfDb && hfDurMs <= cfg.snapMaxDurMs);
    if (pathA && !snapBEarly && hfDb < cfg.snapMinHfDb && excursionDb < cfg.popExcursionDb) { this.stats.suppressedMusical++; return; }

    const evBase = { sample: sampleStart, peakDb: +peakDb.toFixed(1), rmsDb: +rmsDb.toFixed(1), localRmsDb: +localRmsDb.toFixed(1), durationMs: +durationMs.toFixed(1), features };

    // ---- classification ----
    const isPop = pathA && p.dDb >= cfg.snapDb && lfDominant && excursionDb >= cfg.popExcursionDb && peakDb >= cfg.popMinPeakDb;
    const snapA = pathA && p.dDb >= cfg.snapDb;
    // SNAP via HF burst: strong HF excess, or a strong sample-level discontinuity that is also an HF burst (short broadband clicks have low 'impulsiveness' because they span several samples)
    const snapB = hfDb >= cfg.snapHfDb || (p.dDb >= cfg.snapDb + 6 && hfDb >= cfg.microHfDb && hfDurMs <= cfg.snapMaxDurMs);
    let ev = null, micro = false;

    if (isPop) {
      const m = (this.popMargins(p.dDb, lfHfDb, excursionDb, peakDb)) ;
      ev = { ...evBase, type: 'POP', confidence: this._conf(m, 0.40) };
    } else if ((snapA || snapB) && hfDurMs <= cfg.snapMaxDurMs) {
      const mArr = [];
      if (snapA) mArr.push((p.dDb - cfg.snapDb) / 12, (p.imp - cfg.impulsiveMin) / 3);
      if (snapB) mArr.push((hfDb - cfg.snapHfDb) / 12);
      mArr.push((bb - 0.2) / 0.4, (peakDb - this.noiseFloorDb - cfg.minAboveNoiseDb) / 25, (cfg.snapMaxDurMs - hfDurMs) / cfg.snapMaxDurMs);
      // Positive evidence from flux supports "sudden broadband energy"
      mArr.push(fluxDb / 20);
      ev = { ...evBase, type: 'SNAP', confidence: this._conf(mArr, 0.40) };
    } else if (pathA || hfDb >= cfg.microHfDb) {
      if (snapA || snapB) {
        // strong but not short enough for a SNAP and not a POP: genuinely ambiguous
        ev = { ...evBase, type: 'UNKNOWN_TRANSIENT', confidence: 0.4 };
      } else {
        micro = true;
      }
    }

    if (micro) {
      this.stats.micro++;
      this.tracker.add({ sample: sampleStart, dDb: Math.max(p.dDb, hfDb), peakDb, strong: false, features });
      this._flushExtras(p, sampleStart, null);
      return;
    }
    if (!ev) { this._flushExtras(p, sampleStart, null); return; }

    if (ev.confidence < cfg.minConfidence && ev.type !== 'UNKNOWN_TRANSIENT') {
      ev.type = 'UNKNOWN_TRANSIENT';
    }
    if (ev.type === 'UNKNOWN_TRANSIENT') this.stats.unknown++;
    else if (ev.type === 'SNAP') this.stats.snap++;
    else if (ev.type === 'POP') this.stats.pop++;

    if (ev.type === 'SNAP') {
      // repetition awareness
      const w = cfg.repeatSnapWindowMs / 1000 * this.sr;
      this.recentSnaps = this.recentSnaps.filter((s) => ev.sample - s < w);
      this.recentSnaps.push(ev.sample);
      ev.repeated = this.recentSnaps.length >= cfg.repeatSnapCount;
      ev.repeatCount = this.recentSnaps.length;
      this.tracker.add({ sample: ev.sample, dDb: p.dDb, peakDb, strong: true, features });
    }
    ev.frequencyRegion = regionOf(ev.type === 'POP' ? 120 : centroid || 0);
    ev.detectedAtSample = this.n;
    this.events.push(ev);
    this._flushExtras(p, sampleStart, ev);
  }

  popMargins(dDb, lfHfDb, exc, peakDb) {
    const c = this.cfg;
    return [(dDb - c.snapDb) / 12, (lfHfDb - c.popLfHfDb) / 15, (exc - c.popExcursionDb) / 20, (peakDb - c.popMinPeakDb) / 25];
  }

  _conf(margins, base) {
    const m = margins.reduce((a, b) => a + b, 0) / margins.length;
    return +clamp01(base + (1 - base) * Math.tanh(1.5 * m)).toFixed(3);
  }

  _flushExtras(p, firstSample, ev) {
    // Additional impulsive hops inside the look-ahead window count towards crackle clustering.
    for (const x of p.extras) {
      if (x.sample - firstSample < 8) continue;
      this.tracker.add({ sample: x.sample, dDb: x.dDb, peakDb: -40, strong: false, features: null });
    }
  }

  /** Called by the CrackleTracker to emit a cluster event. */
  _emitCrackle(ev) { this.events.push(ev); }
}

function regionOf(hz) {
  const R = [[20, 60, 'sub'], [60, 250, 'bass'], [250, 500, 'lowmid'], [500, 2000, 'mid'], [2000, 6000, 'highmid'], [6000, 1e9, 'high']];
  for (const [lo, hi, id] of R) if (hz >= lo && hz < hi) return id;
  return 'sub';
}

/** Clusters micro-disturbances (and SNAPs) into CRACKLE incidents with start/update semantics. */
class CrackleTracker {
  constructor(det) { this.det = det; this.reset(); }
  reset() { this.items = []; this.announced = null; this.lastUpdate = 0; }
  add(it) {
    const c = this.det.cfg.crackle;
    if (this.items.length && it.sample - this.items[this.items.length - 1].sample > c.gapMs / 1000 * this.det.sr) this._close();
    this.items.push(it);
    this._maybeEmit(it.sample);
  }
  tick(nowSample) {
    if (!this.items.length) return;
    const c = this.det.cfg.crackle;
    const last = this.items[this.items.length - 1].sample;
    if (nowSample - last > c.gapMs / 1000 * this.det.sr) this._close();
  }
  stats() {
    const it = this.items, n = it.length;
    const sr = this.det.sr;
    const dur = Math.max(1, (it[n - 1].sample - it[0].sample) / sr * 1000);
    let cv = 0;
    if (n >= 3) {
      const iv = []; for (let i = 1; i < n; i++) iv.push(it[i].sample - it[i - 1].sample);
      const mean = iv.reduce((a, b) => a + b, 0) / iv.length;
      const sd = Math.sqrt(iv.reduce((a, b) => a + (b - mean) ** 2, 0) / iv.length);
      cv = mean > 0 ? sd / mean : 0;
    }
    const peakDb = Math.max(...it.map((x) => x.peakDb));
    const meanD = it.reduce((a, b) => a + b.dDb, 0) / n;
    return { count: n, dur, cv, peakDb, meanD };
  }
  _maybeEmit(nowSample) {
    const c = this.det.cfg.crackle, n = this.items.length;
    if (n < c.minCount) return;
    const st = this.stats();
    const sr = this.det.sr;
    if (st.dur > c.maxWindowMs) { this._close(); return; }
    const margins = [(n - c.minCount) / 6, (st.cv - c.cvMin) / 0.5, (st.meanD - this.det.cfg.candidateDb) / 15];
    const conf = this.det._conf(margins, 0.42);
    const type = conf >= this.det.cfg.minConfidence ? 'CRACKLE' : 'UNKNOWN_TRANSIENT';
    const upd = { count: st.count, durationMs: +st.dur.toFixed(1), peakDb: +st.peakDb.toFixed(1), irregularity: +st.cv.toFixed(2), confidence: conf };
    if (!this.announced) {
      this.announced = { sample: this.items[0].sample, type };
      this.lastUpdate = nowSample;
      this.det.stats[type === 'CRACKLE' ? 'crackle' : 'unknown']++;
      this.det._emitCrackle({
        type, sample: this.items[0].sample, peakDb: upd.peakDb, rmsDb: null, durationMs: upd.durationMs,
        confidence: conf, count: st.count, irregularity: upd.irregularity, ongoing: true, clusterStart: true,
        features: { meanDDb: +st.meanD.toFixed(1), crackleCount: st.count },
        frequencyRegion: 'high', detectedAtSample: this.det.n,
      });
    } else if (nowSample - this.lastUpdate >= 0.25 * sr) {
      this.lastUpdate = nowSample;
      this.det._emitCrackle({ ...upd, type: this.announced.type, sample: this.announced.sample, update: true, ongoing: true, detectedAtSample: this.det.n });
    }
  }
  _close() {
    if (this.announced) {
      const st = this.stats();
      this.det._emitCrackle({
        update: true, ongoing: false, type: this.announced.type, sample: this.announced.sample, count: st.count,
        durationMs: +st.dur.toFixed(1), peakDb: +st.peakDb.toFixed(1), irregularity: +st.cv.toFixed(2), detectedAtSample: this.det.n,
        confidence: this.det._conf([(st.count - this.det.cfg.crackle.minCount) / 6, (st.cv - this.det.cfg.crackle.cvMin) / 0.5, (st.meanD - this.det.cfg.candidateDb) / 15], 0.42),
      });
    } else if (this.items.length) {
      this.det.stats.microDropped += this.items.filter((i) => !i.strong).length;
    }
    this.items = []; this.announced = null;
  }
}
