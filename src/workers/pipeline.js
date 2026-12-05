// Per-channel DSP pipeline + multi-channel coordinator. Pure JS (no worker globals) so it is unit-testable in Node.
// Used by dsp-worker.js; the worker only adds message plumbing.

import { SpectrumAnalyzer } from '../dsp/spectrum.js';
import { TransientDetector } from '../dsp/transient.js';
import { IntegrityMonitor, PairMonitor } from '../dsp/integrity.js';
import { LinkComparator } from '../dsp/linkcompare.js';
import { Calibrator } from '../dsp/calibration.js';

const db20 = (x) => 20 * Math.log10(Math.max(x, 1e-9));
const RING_SECONDS = 4;

export class ChannelPipe {
  constructor(spec, sampleRate) {
    this.id = spec.id; this.input = spec.input; this.sr = sampleRate;
    this.det = new TransientDetector(sampleRate, spec.detector || {});
    this.integ = new IntegrityMonitor(sampleRate, spec.integrity || {});
    this.spec = new SpectrumAnalyzer({ sampleRate, ...(spec.spectrum || {}) });
    this.wantSpec = false;
    this.ring = new Float32Array(Math.round(sampleRate * RING_SECONDS)); this.rpos = 0; this.total = 0;
    this.peak = 0; this.rmsPow = 0; this.hold = 0;
    this.acc100 = 0; this.n100 = 0;       // 100 ms level accumulator for pair monitor
    this.cal = null; this.rec = null;
    this.linkBuf = null;
  }
  setConfig(patch) {
    if (patch.detector) this.det.setConfig(patch.detector);
    if (patch.integrity) this.integ.setConfig(patch.integrity);
    if (patch.spectrum) this.spec.setConfig(patch.spectrum);
  }
  process(x) {
    const n = x.length;
    let pk = this.peak, ss = 0;
    for (let i = 0; i < n; i++) { const v = x[i], a = v < 0 ? -v : v; if (a > pk) pk = a; ss += v * v; }
    this.peak = pk;
    // ~300 ms RMS integration
    const alpha = 1 - Math.exp(-n / (0.3 * this.sr));
    this.rmsPow += alpha * (ss / n - this.rmsPow);
    this.acc100 += ss; this.n100 += n;
    if (this.wantSpec) this.spec.push(x);
    this.det.process(x);
    this.integ.process(x);
    // raw ring for excerpts
    const ring = this.ring, R = ring.length; let p = this.rpos;
    for (let i = 0; i < n; i++) { ring[p] = x[i]; if (++p === R) p = 0; }
    this.rpos = p; this.total += n;
    if (this.rec) this.rec.push(x.slice());
    if (this.linkBuf) this.linkBuf.push(x.slice());
  }
  /** Copy samples [from, to) of absolute index space out of the ring (clamped to what is still available). */
  extract(from, to) {
    const R = this.ring.length;
    from = Math.max(from, this.total - R); to = Math.min(to, this.total);
    const len = Math.max(0, to - from), out = new Float32Array(len);
    for (let i = 0; i < len; i++) out[i] = this.ring[(((from + i) % R) + R) % R];
    return out;
  }
  takeMeter() {
    const peakDb = db20(this.peak); this.peak = 0;
    this.hold = Math.max(this.hold * 0.999, 0);
    return { peakDb, rmsDb: 10 * Math.log10(Math.max(this.rmsPow, 1e-18)) };
  }
  take100() { const v = this.n100 ? 10 * Math.log10(Math.max(this.acc100 / this.n100, 1e-18)) : -140; this.acc100 = 0; this.n100 = 0; return v; }
}

export class Pipeline {
  /**
   * @param {object} o { sampleRate, channels:[{id,input,detector,integrity,spectrum}], excerpt:{enabled,preMs,postMs}, link, pairs }
   * @param {(msg:object)=>void} emit  outbound messages (events, excerpt, calDone, recDone, frame)
   */
  constructor(o, emit, now = () => Date.now()) {
    this.sr = o.sampleRate; this.emit = emit; this.now = now;
    this.pipes = new Map();
    this.excerpt = { enabled: true, preMs: 600, postMs: 400, ...(o.excerpt || {}) };
    this.pending = []; this.uid = 0;
    this.lastFrame = -1; this.nextFrame = null;
    this.frameEvery = 33; this.lastFrameAt = 0;
    this.link = null; this.linkCmp = null; this.pairs = []; this.pairMons = [];
    this.busyMs = 0; this.winStart = now(); this.load = 0; this.lastProcMs = 0; this.maxProcMs = 0;
    this.chunksIn = 0; this.gaps = 0; this.firstChunkAt = 0;
    this.setChannels(o.channels || []);
    this.setLink(o.link); this.setPairs(o.pairs || []);
    this.subscribed = new Set();
  }

  setChannels(list) {
    const next = new Map();
    for (const c of list) {
      let p = this.pipes.get(c.id);
      if (!p || p.input !== c.input) p = new ChannelPipe(c, this.sr); else p.setConfig(c);
      next.set(c.id, p);
    }
    this.pipes = next;
    for (const p of next.values()) p.wantSpec = this.subscribed ? this.subscribed.has(p.id) : false;
  }
  configure(id, patch) { this.pipes.get(id)?.setConfig(patch); }
  subscribe(ids) { this.subscribed = new Set(ids); for (const p of this.pipes.values()) p.wantSpec = this.subscribed.has(p.id); }
  setExcerpt(e) { this.excerpt = { ...this.excerpt, ...e }; }

  setLink(link) {
    this.link = link && link.a && link.b && link.a !== link.b ? { windowMs: 1000, ...link } : null;
    this.linkCmp = this.link ? new LinkComparator({ sampleRate: this.sr }) : null;
    this.linkStatus = null;
    for (const p of this.pipes.values()) p.linkBuf = null;
  }
  setPairs(pairs) { this.pairs = pairs; this.pairMons = pairs.map((p) => new PairMonitor(p.config || {})); this.lastPair = this.now(); }

  startCalibration(id) { const p = this.pipes.get(id); if (!p) return false; p.cal = new Calibrator(p.det); p.det.calibration = p.cal; return true; }
  finishCalibration(id) {
    const p = this.pipes.get(id); if (!p || !p.cal) return null;
    const res = p.cal.finish(); p.det.calibration = null; p.cal = null;
    this.emit({ type: 'calDone', channelId: id, result: res }); return res;
  }
  startRecord(ids) { for (const id of ids) { const p = this.pipes.get(id); if (p) p.rec = []; } }
  stopRecord(ids) {
    const out = {};
    for (const id of ids) {
      const p = this.pipes.get(id); if (!p || !p.rec) continue;
      const len = p.rec.reduce((a, b) => a + b.length, 0), buf = new Float32Array(len); let o = 0;
      for (const c of p.rec) { buf.set(c, o); o += c.length; }
      out[id] = buf; p.rec = null;
    }
    this.emit({ type: 'recDone', sampleRate: this.sr, data: out }); return out;
  }

  /** A gap in the sample stream (dropped buffers / device hiccup). */
  markGap(frames = 0) {
    this.gaps++;
    for (const p of this.pipes.values()) p.det.markGap(40);
    this.emit({ type: 'gap', frames });
  }

  /** Process one chunk: data = array indexed by input channel. */
  processChunk(data, frame = null, noInput = 0) {
    const t0 = performance.now();
    const n = data[0].length;
    if (frame !== null && this.nextFrame !== null && frame !== this.nextFrame) this.markGap(frame - this.nextFrame);
    if (frame !== null) this.nextFrame = frame + n;
    if (noInput > 0) this.emit({ type: 'noInput', blocks: noInput });
    this.chunksIn++;
    const wall = this.now();
    if (!this.firstChunkAt) this.firstChunkAt = wall;

    const evs = [];
    for (const p of this.pipes.values()) {
      const x = data[p.input]; if (!x) continue;
      p.process(x);
      for (const e of p.det.takeEvents()) evs.push(this._wrap(p, e, 'scp', p.det.n, wall));
      for (const e of p.integ.takeEvents()) evs.push(this._wrap(p, e, 'integrity', p.integ.n, wall));
    }
    this._link(wall, evs);
    this._pairs(wall, evs);
    if (evs.length) this.emit({ type: 'events', events: evs });
    this._excerpts();

    const dt = performance.now() - t0;
    this.lastProcMs = dt; if (dt > this.maxProcMs) this.maxProcMs = dt; this.busyMs += dt;
    const w = this.now();
    if (w - this.winStart >= 1000) { this.load = this.busyMs / (w - this.winStart); this.busyMs = 0; this.winStart = w; this.maxProcMsReported = this.maxProcMs; this.maxProcMs = 0; }
    if (w - this.lastFrameAt >= this.frameEvery) { this.lastFrameAt = w; this.emitFrame(n); }
  }

  _wrap(p, raw, source, procN, wall) {
    const ageMs = ((procN - (raw.sample ?? procN)) / this.sr) * 1000;
    const ev = { uid: null, channelId: p.id, source, raw, ts: Math.round(wall - Math.max(0, ageMs)) };
    const newIncident = !raw.update;
    const wantsClip = this.excerpt.enabled && newIncident && (source === 'scp' || ['DROPOUT', 'CLIPPING'].includes(raw.type));
    if (wantsClip) {
      ev.uid = `w${++this.uid}`;
      const at = p.total - (procN - (raw.sample ?? procN));
      this.pending.push({ uid: ev.uid, channelId: p.id, at, due: at + Math.round((this.excerpt.postMs / 1000) * this.sr) });
    }
    return ev;
  }

  _excerpts() {
    if (!this.pending.length) return;
    const keep = [];
    for (const x of this.pending) {
      const p = this.pipes.get(x.channelId);
      if (!p) continue;
      if (p.total >= x.due) {
        const pre = Math.round((this.excerpt.preMs / 1000) * this.sr);
        const samples = p.extract(x.at - pre, x.due);
        this.emit({ type: 'excerpt', uid: x.uid, channelId: x.channelId, sampleRate: this.sr, samples, preSamples: Math.min(pre, x.at) });
      } else keep.push(x);
    }
    this.pending = keep;
  }

  _link(wall, evs) {
    const L = this.link; if (!L) return;
    const a = this.pipes.get(L.a), b = this.pipes.get(L.b); if (!a || !b) return;
    // pipes append to linkBuf; collect fixed windows
    if (!a.linkBuf) { a.linkBuf = []; b.linkBuf = []; }
    const need = Math.round((L.windowMs / 1000) * this.sr);
    const lenA = a.linkBuf.reduce((s, c) => s + c.length, 0), lenB = b.linkBuf.reduce((s, c) => s + c.length, 0);
    if (lenA >= need && lenB >= need) {
      const flat = (arr) => { const o = new Float32Array(need); let k = 0; for (const c of arr) { const m = Math.min(c.length, need - k); o.set(c.subarray(0, m), k); k += m; if (k >= need) break; } return o; };
      const wa = flat(a.linkBuf), wb = flat(b.linkBuf);
      a.linkBuf = []; b.linkBuf = [];
      const r = this.linkCmp.evaluate(wa, wb);
      this.linkStatus = { ...r, events: undefined, a: L.a, b: L.b, at: wall };
      for (const e of r.events) evs.push({ uid: null, channelId: L.b, source: 'link', raw: { category: 'link', ...e, durationMs: L.windowMs }, ts: wall });
    }
  }

  _pairs(wall, evs) {
    if (!this.pairs.length || wall - this.lastPair < 100) return;
    const dt = wall - this.lastPair; this.lastPair = wall;
    this.pairs.forEach((pr, i) => {
      const a = this.pipes.get(pr.a), b = this.pipes.get(pr.b); if (!a || !b) return;
      const la = a.take100(), lb = b.take100();
      for (const e of this.pairMons[i].push(la, lb, dt)) {
        const lost = e.which === 'A' ? pr.a : e.which === 'B' ? pr.b : pr.a;
        evs.push({ uid: null, channelId: lost, source: 'integrity', raw: { category: 'integrity', ...e }, ts: wall });
      }
    });
  }

  emitFrame(chunkN) {
    const channels = {};
    for (const p of this.pipes.values()) {
      const m = p.takeMeter();
      const d = p.det.live;
      const c = {
        peakDb: m.peakDb, rmsDb: m.rmsDb,
        live: { dDb: d.dDb, hfDb: d.hfDb, impulsive: d.impulsive, noiseFloorDb: d.noiseFloorDb, ddBaseDb: d.ddBaseDb, hopRmsDb: d.hopRmsDb },
        stats: { ...p.det.stats },
        integ: { presence: p.integ.presence, state: p.integ.state, levelDb: p.integ.levelDb, avgDb: p.integ.avgLevelDb, clipping: p.integ.status.clipping, overload: p.integ.status.overload, clipTotal: p.integ.clipCount },
        calibrating: !!p.cal,
      };
      if (p.wantSpec) {
        const s = p.spec.compute(this.now());
        if (s) c.spectrum = { db: s.db.slice(), hold: s.hold.slice(), peakHz: s.peakHz, peakDb: s.peakDb, regions: s.regions.map((r) => ({ id: r.id, db: r.db, pct: r.pct })), binHz: s.binHz, fftSize: s.fftSize, sampleRate: s.sampleRate };
      }
      channels[p.id] = c;
    }
    this.emit({
      type: 'frame', t: this.now(), channels, link: this.linkStatus,
      perf: { load: this.load, procMs: this.lastProcMs, maxProcMs: this.maxProcMsReported || 0, chunkMs: (chunkN / this.sr) * 1000, chunks: this.chunksIn, gaps: this.gaps },
    });
  }

  resetHold(id) { const p = this.pipes.get(id); if (p) p.spec.resetHold(); }
  resetDetector(id) { const p = this.pipes.get(id); if (p) { p.det.reset(); p.integ.reset(); } }
}
