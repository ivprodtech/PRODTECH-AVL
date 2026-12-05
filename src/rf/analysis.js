// RF scan analysis: noise floor, peak finding, occupancy, interference regions, scan comparison.
// Pure functions + an accumulator. Inputs always come from a real scanner or an imported scan file — nothing here invents data.
//
// A "sweep frame" is { t (ms epoch), startHz, stepHz, power: Float32Array (dB; dBm only if the provider says it is calibrated) }.

export const BAND_902_928 = { startHz: 902e6, stopHz: 928e6, label: '902–928 MHz (XTUGA 2080 variant)' };

export function percentile(arr, q) {
  const v = Array.from(arr).filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  return v[Math.min(v.length - 1, Math.max(0, Math.floor(q * (v.length - 1))))];
}

/** Robust noise-floor estimate: a low percentile of the bins (wide scans are mostly empty spectrum). */
export function noiseFloor(power) { return percentile(power, 0.25); }

export function findPeaks(power, startHz, stepHz, { thresholdDb = 10, minSeparationHz = 100e3, max = 12 } = {}) {
  const floor = noiseFloor(power);
  const sep = Math.max(1, Math.round(minSeparationHz / stepHz));
  const cands = [];
  for (let i = 1; i < power.length - 1; i++) {
    const v = power[i];
    if (v >= floor + thresholdDb && v >= power[i - 1] && v > power[i + 1]) cands.push(i);
  }
  cands.sort((a, b) => power[b] - power[a]);
  const out = [];
  for (const i of cands) {
    if (out.some((o) => Math.abs(o.idx - i) < sep)) continue;
    out.push({ idx: i, hz: startHz + i * stepHz, db: power[i], aboveFloorDb: power[i] - floor });
    if (out.length >= max) break;
  }
  return out.sort((a, b) => a.hz - b.hz);
}

/** Accumulates sweeps on a fixed grid: live, average (power), max-hold, and per-bin occupancy counts. */
export class ScanAccumulator {
  constructor({ startHz, stopHz, stepHz }) {
    this.startHz = startHz; this.stopHz = stopHz; this.stepHz = stepHz;
    this.bins = Math.max(1, Math.round((stopHz - startHz) / stepHz) + 1);
    this.reset();
  }
  reset() {
    this.live = new Float32Array(this.bins).fill(NaN);
    this.maxHold = new Float32Array(this.bins).fill(-Infinity);
    this.sumPow = new Float64Array(this.bins); this.nAvg = new Uint32Array(this.bins);
    this.over = new Uint32Array(this.bins);  // sweeps where the bin exceeded floor + occupancyDb
    this.sweeps = 0; this.firstT = null; this.lastT = null; this.floorDb = NaN; this.occupancyDb = 10;
  }
  add(frame) {
    const { startHz, stepHz, power, t } = frame;
    const floorNow = noiseFloor(power);
    for (let i = 0; i < power.length; i++) {
      const hz = startHz + i * stepHz;
      const j = Math.round((hz - this.startHz) / this.stepHz);
      if (j < 0 || j >= this.bins) continue;
      const v = power[i]; if (!Number.isFinite(v)) continue;
      this.live[j] = v;
      if (v > this.maxHold[j]) this.maxHold[j] = v;
      this.sumPow[j] += 10 ** (v / 10); this.nAvg[j]++;
      if (v >= floorNow + this.occupancyDb) this.over[j]++;
    }
    this.sweeps++; this.firstT ??= t; this.lastT = t;
    this.floorDb = Number.isFinite(this.floorDb) ? this.floorDb + 0.1 * (floorNow - this.floorDb) : floorNow;
  }
  average() { const o = new Float32Array(this.bins); for (let i = 0; i < this.bins; i++) o[i] = this.nAvg[i] ? 10 * Math.log10(this.sumPow[i] / this.nAvg[i]) : NaN; return o; }
  occupancy() { const o = new Float32Array(this.bins); for (let i = 0; i < this.bins; i++) o[i] = this.nAvg[i] ? this.over[i] / this.nAvg[i] : 0; return o; }
  hzAt(i) { return this.startHz + i * this.stepHz; }

  /** Contiguous regions that are repeatedly occupied or strongly elevated: *possible* interference (not a diagnosis). */
  interferenceRegions({ minOccupancy = 0.25, elevatedDb = 12, gapHz = 50e3, minWidthHz = 0 } = {}) {
    const occ = this.occupancy(), floor = this.floorDb, flag = new Uint8Array(this.bins);
    for (let i = 0; i < this.bins; i++) if (occ[i] >= minOccupancy || (this.maxHold[i] >= floor + elevatedDb && this.sweeps <= 3)) flag[i] = 1;
    const gap = Math.max(1, Math.round(gapHz / this.stepHz));
    const regions = [];
    let s = -1, last = -1;
    const close = () => {
      if (s < 0) return;
      let pk = -Infinity, oc = 0;
      for (let i = s; i <= last; i++) { pk = Math.max(pk, this.maxHold[i]); oc = Math.max(oc, occ[i]); }
      const w = (last - s + 1) * this.stepHz;
      if (w >= minWidthHz) regions.push({ loHz: this.hzAt(s), hiHz: this.hzAt(last), peakDb: pk, maxOccupancy: oc, aboveFloorDb: pk - floor });
      s = -1;
    };
    for (let i = 0; i < this.bins; i++) {
      if (flag[i]) { if (s < 0) s = i; last = i; } else if (s >= 0 && i - last > gap) close();
    }
    close();
    return regions;
  }

  snapshot(label = '') {
    return {
      id: `S-${Date.now().toString(36)}`, label, createdAt: Date.now(), startHz: this.startHz, stopHz: this.stopHz, stepHz: this.stepHz,
      sweeps: this.sweeps, floorDb: this.floorDb, avg: Array.from(this.average(), (v) => (Number.isFinite(v) ? +v.toFixed(2) : null)),
      maxHold: Array.from(this.maxHold, (v) => (Number.isFinite(v) ? +v.toFixed(2) : null)), occupancy: Array.from(this.occupancy(), (v) => +v.toFixed(3)),
    };
  }
}

/** Compare two stored scans (b − a on the average trace) over their overlap. */
export function compareScans(a, b) {
  const lo = Math.max(a.startHz, b.startHz), hi = Math.min(a.stopHz, b.stopHz);
  if (hi <= lo) return { overlap: false, diff: [], startHz: lo, stepHz: a.stepHz };
  const diff = [];
  for (let hz = lo; hz <= hi; hz += a.stepHz) {
    const ia = Math.round((hz - a.startHz) / a.stepHz), ib = Math.round((hz - b.startHz) / b.stepHz);
    const va = a.avg[ia], vb = b.avg[ib];
    diff.push(va == null || vb == null ? null : vb - va);
  }
  const nums = diff.filter((v) => v != null);
  return { overlap: true, startHz: lo, stopHz: hi, stepHz: a.stepHz, diff, maxRiseDb: nums.length ? Math.max(...nums) : null, maxFallDb: nums.length ? Math.min(...nums) : null };
}
