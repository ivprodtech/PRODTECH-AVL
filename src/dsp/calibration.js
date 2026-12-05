// Calibration (baseline learning from known-good audio) and feedback-driven threshold adaptation.

export const FEEDBACK_LABELS = ['valid_artifact', 'normal_musical', 'false_positive', 'needs_review'];

const BOUNDS = {
  candidateDb: [10, 40], snapDb: [14, 55], strongDb: [24, 70], microHfDb: [10, 40], snapHfDb: [14, 50], minConfidence: [0.35, 0.8],
};
const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

/**
 * Collects statistics while the engineer plays NORMAL program material.
 * Anything the detector would have flagged during calibration is, by definition, a false positive,
 * so thresholds are raised to sit above everything observed (plus a safety margin).
 */
export class Calibrator {
  constructor(detector, { marginDb = 3 } = {}) {
    this.det = detector;
    this.marginDb = marginDb;
    this.hist = new Uint32Array(200);       // dDb histogram, 0.5 dB bins from 0..100 dB, impulsive hops only
    this.histHf = new Uint32Array(200);
    this.hops = 0; this.impulsiveHops = 0;
    this.maxD = -Infinity; this.maxHf = -Infinity;
    this.observed = [];
    this.startedAt = Date.now();
    this.noiseFloorDb = -120;
  }
  observeHop({ dDb, imp, hfDb }) {
    this.hops++;
    if (imp >= this.det.cfg.impulsiveMin) {
      this.impulsiveHops++;
      const b = Math.min(199, Math.max(0, Math.round(dDb * 2)));
      this.hist[b]++;
    }
    const bh = Math.min(199, Math.max(0, Math.round(hfDb * 2)));
    this.histHf[bh]++;
    this.noiseFloorDb = this.det.noiseFloorDb;
  }
  observeCandidate({ features, peakDb }) {
    this.observed.push({ ...features, peakDb });
    this.maxD = Math.max(this.maxD, features.dDb);
    this.maxHf = Math.max(this.maxHf, features.hfDb);
  }
  quantile(h, q) {
    let tot = 0; for (const v of h) tot += v;
    if (!tot) return null;
    let acc = 0; const target = tot * q;
    for (let i = 0; i < h.length; i++) { acc += h[i]; if (acc >= target) return i / 2; }
    return (h.length - 1) / 2;
  }
  /** Returns the suggested config patch and a human-readable summary. Does not modify the detector. */
  finish() {
    const cfg = this.det.cfg;
    const p999 = this.quantile(this.hist, 0.999);
    const p999hf = this.quantile(this.histHf, 0.999);
    const suggestion = {};
    const notes = [];
    if (this.hops < 5000) notes.push(`Only ${(this.hops * this.det.hopMs / 1000).toFixed(1)} s of audio was analysed — play at least 30–60 s of representative material for a reliable baseline.`);
    let candidateDb = cfg.candidateDb, microHfDb = cfg.microHfDb;
    if (p999 !== null) candidateDb = Math.max(cfg.candidateDb, p999 + this.marginDb);
    if (p999hf !== null) microHfDb = Math.max(cfg.microHfDb, p999hf + this.marginDb);
    let snapDb = Math.max(cfg.snapDb, candidateDb + 6);
    let snapHfDb = Math.max(cfg.snapHfDb, microHfDb + 5);
    if (this.observed.length) {
      // Anything that reached classification during calibration would have raised an alert.
      const maxObsD = Math.max(...this.observed.map((o) => o.dDb));
      const maxObsHf = Math.max(...this.observed.map((o) => o.hfDb));
      const alerting = this.observed.filter((o) => o.hfDurationMs <= cfg.snapMaxDurMs);
      if (alerting.length) {
        snapDb = Math.max(snapDb, Math.max(...alerting.map((o) => o.dDb)) + this.marginDb);
        snapHfDb = Math.max(snapHfDb, Math.max(...alerting.map((o) => o.hfDb)) + this.marginDb);
        notes.push(`${alerting.length} short transient(s) in the calibration material would have triggered alerts; thresholds were raised above them.`);
      }
      void maxObsD; void maxObsHf;
    }
    suggestion.candidateDb = clamp(+candidateDb.toFixed(1), BOUNDS.candidateDb);
    suggestion.microHfDb = clamp(+microHfDb.toFixed(1), BOUNDS.microHfDb);
    suggestion.snapDb = clamp(Math.max(+snapDb.toFixed(1), suggestion.candidateDb + 4), BOUNDS.snapDb);
    suggestion.snapHfDb = clamp(+snapHfDb.toFixed(1), BOUNDS.snapHfDb);
    suggestion.strongDb = clamp(Math.max(cfg.strongDb, suggestion.snapDb + 8), BOUNDS.strongDb);
    return {
      config: suggestion,
      noiseFloorDb: this.noiseFloorDb,
      suggestedSilenceDb: Math.min(-40, Math.round(this.noiseFloorDb + 10)),
      analysedSeconds: +(this.hops * this.det.hopMs / 1000).toFixed(1),
      impulsiveHops: this.impulsiveHops,
      observedCandidates: this.observed.length,
      p999DiscontinuityDb: p999, p999HfDb: p999hf,
      notes,
    };
  }
}

/**
 * Applies engineer feedback to the detector thresholds. Returns { patch, note }.
 * Adjustments are deliberately small (<= 3 dB per label) and bounded so a few mistaken labels cannot
 * cripple detection. `needs_review` never changes anything.
 */
export function applyFeedback(cfg, event, label) {
  const f = event.features || {};
  const patch = {};
  let note = 'No threshold change.';
  const bump = (key, target, maxStep = 3) => {
    const cur = cfg[key];
    const next = clamp(cur + Math.min(maxStep, Math.max(0, target - cur)), BOUNDS[key]);
    if (next !== cur) patch[key] = +next.toFixed(1);
  };
  const drop = (key, target, maxStep = 2) => {
    const cur = cfg[key];
    const next = clamp(cur - Math.min(maxStep, Math.max(0, cur - target)), BOUNDS[key]);
    if (next !== cur) patch[key] = +next.toFixed(1);
  };
  if (label === 'false_positive' || label === 'normal_musical') {
    if (event.type === 'SNAP' || event.type === 'POP') {
      if (f.dDb !== undefined) bump('snapDb', f.dDb + 1.5);
      if (f.hfDb !== undefined) bump('snapHfDb', f.hfDb + 1.5);
      if (event.confidence !== undefined) bump('minConfidence', Math.min(0.8, event.confidence + 0.02), 0.03);
    } else if (event.type === 'UNKNOWN_TRANSIENT') {
      if (f.dDb !== undefined) bump('candidateDb', f.dDb + 1);
      if (f.hfDb !== undefined) bump('microHfDb', f.hfDb + 1);
    } else if (event.type === 'CRACKLE') {
      const c = cfg.crackle || {};
      patch.crackle = { ...c, minCount: Math.min(12, (c.minCount || 4) + 1) };
      bump('candidateDb', cfg.candidateDb + 1, 1);
    }
    if (label === 'normal_musical' && f.sustainDb !== undefined && f.sustainDb > 0 && f.sustainDb < cfg.sustainGateDb) {
      patch.sustainGateDb = +Math.max(1, f.sustainDb - 0.5).toFixed(1);
    }
    note = Object.keys(patch).length ? 'Thresholds raised so similar events are no longer flagged.' : 'Thresholds already at their limit.';
  } else if (label === 'valid_artifact') {
    if (event.type === 'UNKNOWN_TRANSIENT') {
      const next = clamp(cfg.minConfidence - 0.03, BOUNDS.minConfidence);
      if (next !== cfg.minConfidence) patch.minConfidence = +next.toFixed(2);
    } else if ((event.type === 'SNAP' || event.type === 'POP') && (event.confidence ?? 1) < 0.7) {
      drop('snapDb', cfg.snapDb - 1);
    }
    note = Object.keys(patch).length ? 'Sensitivity increased slightly for similar events.' : 'Confirmed; thresholds unchanged.';
  }
  return { patch, note };
}
