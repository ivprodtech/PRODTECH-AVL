// Audio signal-integrity monitoring: presence, silence, dropout, clipping, overload,
// level steps, noise-floor shifts and stereo imbalance.
//
// IMPORTANT: everything here is a statement about the audio at the capture point only.
// A dropout seen at the transmitter's headphone output does not by itself prove an RF fault.

export const DEFAULT_INTEGRITY_CONFIG = {
  silenceDb: -65,           // block level below this = silent
  minDropoutMs: 20,         // abrupt loss must last at least this long
  abruptMs: 30,             // fall from signal to silence faster than this = unexpected
  presentMarginDb: 20,      // signal must have been this far above the silence threshold beforehand
  silenceMs: 1500,          // gradual fade followed by this much silence => SILENCE notice
  clipLevel: 0.999,
  clipRunMin: 3,
  overloadDb: -1,
  zeroRunMin: 24,           // consecutive exact-zero samples (digital mute / dropped buffer)
  levelStepDb: 15, levelStepHoldMs: 500, levelStepRearmMs: 10000,
  noiseShiftDb: 12, noiseShiftHoldMs: 8000,
  enable: { dropout: true, clipping: true, overload: true, levelStep: true, noiseShift: true, zeroRun: true },
};

const BLOCK_MS = 10;
const db10 = (x) => 10 * Math.log10(Math.max(x, 1e-14));

export class IntegrityMonitor {
  constructor(sampleRate, config = {}) {
    this.sr = sampleRate;
    this.cfg = { ...DEFAULT_INTEGRITY_CONFIG, ...config, enable: { ...DEFAULT_INTEGRITY_CONFIG.enable, ...(config.enable || {}) } };
    this.blockN = Math.round(sampleRate * BLOCK_MS / 1000);
    this.reset();
  }

  reset() {
    this.n = 0; this.bc = 0; this.sumSq = 0; this.peak = 0;
    this.clipRun = 0; this.clipCount = 0; this.zeroRun = 0; this.zeroCount = 0;
    this.hist = new Float64Array(64).fill(-140); this.hp = 0; this.blocks = 0;
    this.state = 'NO_SIGNAL';  // NO_SIGNAL | OK | LOSS | FADE | SILENT
    this.everPresent = false;
    this.lossStartBlock = 0; this.lossAnnounced = false; this.lossPreDb = -140; this.lossEventKey = 0;
    this.silentBlocks = 0; this.recoverBlocks = 0;
    this.shortPow = 0; this.longPow = 0; this.stepBlocks = 0; this.stepRearm = 0;
    this.nfRing = new Float64Array(200).fill(-140); this.nfPos = 0; this.nfN = 0; this.nfRef = null; this.nfShiftBlocks = 0; this.nfRefTick = 0;
    this.lastClipEmit = -1e9; this.lastOverloadEmit = -1e9; this.lastZeroEmit = -1e9;
    this.overBlocks = 0;
    this.levelDb = -140; this.peakDb = -140; this.avg100Pow = 0;
    this.events = [];
    this.status = { clipping: false, overload: false };
    this.clipHoldBlocks = 0;
  }

  setConfig(patch) {
    this.cfg = { ...this.cfg, ...patch, enable: { ...this.cfg.enable, ...(patch.enable || {}) } };
  }

  takeEvents() { const e = this.events; this.events = []; return e; }

  process(x) {
    const c = this.cfg;
    for (let i = 0; i < x.length; i++) {
      const v = x[i], a = v < 0 ? -v : v;
      this.sumSq += v * v;
      if (a > this.peak) this.peak = a;
      if (a >= c.clipLevel) { if (++this.clipRun === c.clipRunMin) this.clipCount++; } else this.clipRun = 0;
      if (a <= 1e-9) { if (++this.zeroRun === c.zeroRunMin) this.zeroCount++; } else this.zeroRun = 0;
      this.n++;
      if (++this.bc === this.blockN) { this._block(); this.bc = 0; }
    }
  }

  _ev(type, severity, extra = {}) {
    this.events.push({ category: 'integrity', type, severity, sample: this.n, ...extra });
  }

  _block() {
    const c = this.cfg, en = c.enable;
    const pow = this.sumSq / this.blockN;
    const db = db10(pow);
    const pkDb = 20 * Math.log10(Math.max(this.peak, 1e-7));
    const clips = this.clipCount, zeros = this.zeroCount;
    this.sumSq = 0; this.peak = 0; this.clipCount = 0; this.zeroCount = 0;
    this.blocks++;
    const b = this.blocks;
    const H = this.hist, HN = H.length;
    H[b % HN] = db;
    this.levelDb = db; this.peakDb = pkDb;
    this.avg100Pow += 0.1 * (pow - this.avg100Pow);
    const at = (k) => H[((b - k) % HN + HN) % HN];
    const silent = db < c.silenceDb;
    const sinceStartMs = b * BLOCK_MS;

    // ---- clipping / overload ----
    if (clips > 0 && en.clipping) {
      this.clipHoldBlocks = 30;
      this.status.clipping = true;
      if (sinceStartMs - this.lastClipEmit > 1000) {
        this.lastClipEmit = sinceStartMs;
        this._ev('CLIPPING', 'critical', { peakDb: +pkDb.toFixed(1), rmsDb: +db.toFixed(1), count: clips, durationMs: BLOCK_MS,
          detail: `${clips} clipped run(s) of ≥${c.clipRunMin} full-scale samples in 10 ms` });
      }
    } else if (this.clipHoldBlocks > 0 && --this.clipHoldBlocks === 0) this.status.clipping = false;
    if (pkDb >= c.overloadDb && clips === 0 && en.overload) {
      if (++this.overBlocks >= 3 && sinceStartMs - this.lastOverloadEmit > 15000) {
        this.lastOverloadEmit = sinceStartMs;
        this._ev('OVERLOAD', 'warning', { peakDb: +pkDb.toFixed(1), rmsDb: +db.toFixed(1), durationMs: this.overBlocks * BLOCK_MS,
          detail: `Input peak within ${(-c.overloadDb).toFixed(0)} dB of full scale — reduce interface gain` });
      }
      this.status.overload = true;
    } else { if (pkDb < c.overloadDb) this.overBlocks = 0; this.status.overload = this.overBlocks >= 3; }

    if (zeros > 0 && en.zeroRun && sinceStartMs - this.lastZeroEmit > 500 && this.everPresent) {
      this.lastZeroEmit = sinceStartMs;
      this._ev('ZERO_RUN', 'warning', { peakDb: -140, count: zeros, durationMs: BLOCK_MS,
        detail: `${zeros} run(s) of ≥${c.zeroRunMin} consecutive exact-zero samples (digital mute or dropped buffer)` });
    }

    // ---- presence / dropout state machine ----
    if (!silent) {
      this.silentBlocks = 0;
      if (this.state === 'LOSS') {
        if (++this.recoverBlocks >= 2) {
          const durMs = (b - this.lossStartBlock - 1) * BLOCK_MS;
          if (this.lossAnnounced) this.events.push({ category: 'integrity', update: true, key: this.lossEventKey, type: 'DROPOUT', ongoing: false, durationMs: durMs, sample: this.n });
          this.state = 'OK'; this.recoverBlocks = 0; this.lossAnnounced = false;
        }
      } else {
        this.recoverBlocks = 0;
        if (this.state !== 'OK') this.state = 'OK';
      }
      this.everPresent = true;
    } else {
      this.recoverBlocks = 0;
      this.silentBlocks++;
      if (this.state === 'OK') {
        // Transition into silence — was it abrupt?
        let pre = -140;
        for (let k = 4; k <= 40; k++) pre = Math.max(pre, at(k));
        if (pre >= c.silenceDb + c.presentMarginDb) {
          let k = 1;
          while (k < 40 && at(k) < pre - 12) k++;
          const fallMs = k * BLOCK_MS;
          if (fallMs <= c.abruptMs && en.dropout) { this.state = 'LOSS'; this.lossStartBlock = b; this.lossPreDb = pre; this.lossAnnounced = false; }
          else this.state = 'FADE';
        } else this.state = 'SILENT';
      }
      if (this.state === 'LOSS' && !this.lossAnnounced && (b - this.lossStartBlock + 1) * BLOCK_MS >= c.minDropoutMs) {
        this.lossAnnounced = true;
        this.lossEventKey = ++IntegrityMonitor._k;
        this._ev('DROPOUT', 'critical', {
          key: this.lossEventKey, ongoing: true, peakDb: +this.lossPreDb.toFixed(1), rmsDb: +db.toFixed(1),
          durationMs: (b - this.lossStartBlock + 1) * BLOCK_MS,
          detail: `Signal fell from ≈${this.lossPreDb.toFixed(0)} dBFS to below ${c.silenceDb} dBFS within ${c.abruptMs} ms — abrupt, so unlikely to be an intentional fade`,
        });
        this.events[this.events.length - 1].sample = (this.lossStartBlock - 1) * this.blockN;
      }
      if (this.state === 'FADE' && this.silentBlocks * BLOCK_MS >= c.silenceMs) {
        this.state = 'SILENT';
        this._ev('SILENCE', 'warning', { peakDb: +pkDb.toFixed(1), rmsDb: +db.toFixed(1), durationMs: c.silenceMs,
          detail: 'Signal faded out gradually and has stayed silent — probably intentional, check if unexpected' });
      }
    }

    // ---- level step ----
    if (!silent && en.levelStep) {
      this.shortPow += 0.067 * (pow - this.shortPow);       // ~150 ms
      this.longPow += 0.00125 * (pow - this.longPow);       // ~8 s
      if (this.blocks < 300) this.longPow = this.shortPow;
      const diff = db10(this.shortPow) - db10(this.longPow);
      if (this.stepRearm > 0) this.stepRearm--;
      else if (Math.abs(diff) >= c.levelStepDb) {
        if (++this.stepBlocks * BLOCK_MS >= c.levelStepHoldMs) {
          this._ev('LEVEL_STEP', 'warning', { peakDb: +pkDb.toFixed(1), rmsDb: +db.toFixed(1), durationMs: this.stepBlocks * BLOCK_MS,
            detail: `Level changed by ${diff > 0 ? '+' : ''}${diff.toFixed(1)} dB versus the 8 s average` });
          this.stepBlocks = 0; this.longPow = this.shortPow; this.stepRearm = c.levelStepRearmMs / BLOCK_MS;
        }
      } else this.stepBlocks = 0;
    }

    // ---- noise-floor shift (min statistics over 2 s vs a slow reference) ----
    this.nfRing[this.nfPos] = db; this.nfPos = (this.nfPos + 1) % 200; this.nfN = Math.min(200, this.nfN + 1);
    if (en.noiseShift && this.nfN === 200 && b % 10 === 0 && !silent) {
      let m = 1e9; for (let i = 0; i < 200; i++) if (this.nfRing[i] < m) m = this.nfRing[i];
      if (this.nfRef === null) this.nfRef = m;
      const d = m - this.nfRef;
      if (Math.abs(d) >= c.noiseShiftDb) {
        this.nfShiftBlocks += 10;
        if (this.nfShiftBlocks * BLOCK_MS >= c.noiseShiftHoldMs) {
          this._ev('NOISE_FLOOR_SHIFT', d > 0 ? 'warning' : 'info',   // a rising floor can be hiss/interference; a falling one is usually just a quieter arrangement
           { peakDb: +pkDb.toFixed(1), rmsDb: +m.toFixed(1), durationMs: this.nfShiftBlocks * BLOCK_MS,
            detail: `Noise floor moved ${d > 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(1)} dB (now ≈${m.toFixed(0)} dBFS)` });
          this.nfRef = m; this.nfShiftBlocks = 0;
        }
      } else { this.nfShiftBlocks = 0; this.nfRef += 0.002 * d; }
    }
  }

  get avgLevelDb() { return db10(this.avg100Pow); }
  get presence() { return this.state === 'OK' ? 'PRESENT' : this.state === 'NO_SIGNAL' ? 'NO SIGNAL' : this.state === 'LOSS' ? 'SIGNAL LOSS' : 'SILENT'; }
}
IntegrityMonitor._k = 0;

/** Stereo pair watcher: L/R imbalance and single-sided loss. Feed with ~100 ms level readings. */
export class PairMonitor {
  constructor({ imbalanceDb = 6, silenceDb = -65, holdMs = 3000, oneSidedMs = 500 } = {}) {
    Object.assign(this, { imbalanceDb, silenceDb, holdMs, oneSidedMs });
    this.acc = 0; this.n = 0; this.t = 0; this.lostMs = 0; this.lastEmit = -1e9; this.events = [];
  }
  push(aDb, bDb, dtMs = 100) {
    this.t += dtMs;
    const aOn = aDb > this.silenceDb, bOn = bDb > this.silenceDb;
    const out = [];
    if ((aOn && !bOn && aDb > this.silenceDb + 20) || (bOn && !aOn && bDb > this.silenceDb + 20)) {
      this.lostMs += dtMs;
      if (this.lostMs >= this.oneSidedMs && this.t - this.lastEmit > 5000) {
        this.lastEmit = this.t;
        out.push({ type: 'ONE_CHANNEL_LOST', severity: 'critical', detail: `${aOn ? 'Right' : 'Left'} channel is silent while the other carries signal`, which: aOn ? 'B' : 'A' });
      }
      this.acc = 0; this.n = 0;
    } else {
      this.lostMs = 0;
      if (aOn && bOn) {
        this.acc += aDb - bDb; this.n++;
        if (this.n * dtMs >= this.holdMs) {
          const mean = this.acc / this.n;
          if (Math.abs(mean) >= this.imbalanceDb && this.t - this.lastEmit > 10000) {
            this.lastEmit = this.t;
            out.push({ type: 'LR_IMBALANCE', severity: 'warning', detail: `Left is ${mean > 0 ? '+' : ''}${mean.toFixed(1)} dB relative to right (3 s average)`, deltaDb: +mean.toFixed(1) });
          }
          this.acc = 0; this.n = 0;
        }
      }
    }
    return out;
  }
}
