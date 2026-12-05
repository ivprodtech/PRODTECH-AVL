// Canvas visualisations: SpectrumChart (live FFT), Waterfall, CurveChart (generic), Meter (DOM).
// Rendering is demand-driven (dirty flag + requestAnimationFrame), never on a timer.
import { FREQ_REGIONS } from '../dsp/spectrum.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function fitCanvas(canvas, dpr = Math.min(2, window.devicePixelRatio || 1)) {
  const r = canvas.getBoundingClientRect();
  const w = Math.max(10, Math.round(r.width)), h = Math.max(10, Math.round(r.height));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  return { w, h, dpr };
}

class Base {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.dirty = true; this.raf = 0; this.dead = false;
    this.ro = new ResizeObserver(() => this.invalidate());
    this.ro.observe(canvas);
  }
  invalidate() { this.dirty = true; if (!this.raf && !this.dead) this.raf = requestAnimationFrame(() => { this.raf = 0; if (this.dirty && !this.dead) { this.dirty = false; this.draw(); } }); }
  destroy() { this.dead = true; this.ro.disconnect(); cancelAnimationFrame(this.raf); }
}

const GRID_F = [20, 30, 50, 100, 200, 300, 500, 1000, 2000, 3000, 5000, 10000, 20000];
const fLabel = (f) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

/** Live FFT spectrum (dBFS vs Hz), log/linear, zoom + pan, region bands, peak marker, hold trace, cursor readout. */
export class SpectrumChart extends Base {
  constructor(canvas, opts = {}) {
    super(canvas);
    this.o = { fMin: 20, fMax: 20000, dbMin: -120, dbMax: 0, scale: 'log', regions: true, onRange: null, ...opts };
    this.data = null; this.cursor = null; this.frozen = false; this.drag = null;
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerleave', () => { this.cursor = null; this.invalidate(); });
    canvas.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    canvas.addEventListener('dblclick', () => this.setRange(20, 20000));
    canvas.addEventListener('pointerdown', (e) => { this.drag = { x: e.clientX, fMin: this.o.fMin, fMax: this.o.fMax }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointerup', () => { this.drag = null; });
  }
  set(opts) { Object.assign(this.o, opts); this.invalidate(); }
  setData(d) { this.data = d; this.invalidate(); }
  setRange(a, b) { this.o.fMin = a; this.o.fMax = b; this.o.onRange?.(a, b); this.invalidate(); }
  _pad() { return { l: 38, r: 8, t: 16, b: 18 }; }
  _fx(f, W) { const { fMin, fMax, scale } = this.o; return scale === 'log' ? Math.log(f / fMin) / Math.log(fMax / fMin) * W : (f - fMin) / (fMax - fMin) * W; }
  _xf(x, W) { const { fMin, fMax, scale } = this.o; return scale === 'log' ? fMin * (fMax / fMin) ** (x / W) : fMin + (x / W) * (fMax - fMin); }
  _move(e) {
    const r = this.canvas.getBoundingClientRect(), p = this._pad();
    this.cursor = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (this.drag) {
      const W = r.width - p.l - p.r, dx = e.clientX - this.drag.x;
      const { scale } = this.o; const span = this.drag.fMax / this.drag.fMin;
      let a, b;
      if (scale === 'log') { const k = span ** (-dx / W); a = this.drag.fMin * k; b = this.drag.fMax * k; }
      else { const k = -dx / W * (this.drag.fMax - this.drag.fMin); a = this.drag.fMin + k; b = this.drag.fMax + k; }
      if (a >= 10 && b <= (this.data?.sampleRate ?? 48000) / 2) this.setRange(a, b);
    }
    this.invalidate();
  }
  _wheel(e) {
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect(), p = this._pad(), W = r.width - p.l - p.r;
    const x = clamp(e.clientX - r.left - p.l, 0, W), fc = this._xf(x, W);
    const k = e.deltaY > 0 ? 1.25 : 0.8, nyq = (this.data?.sampleRate ?? 48000) / 2;
    let a, b;
    if (this.o.scale === 'log') { a = fc * (this.o.fMin / fc) ** k; b = fc * (this.o.fMax / fc) ** k; }
    else { a = fc - (fc - this.o.fMin) * k; b = fc + (this.o.fMax - fc) * k; }
    a = clamp(a, 10, nyq); b = clamp(b, 10, nyq);
    if (b / a < 1.2) return;
    this.setRange(a, b);
  }
  draw() {
    const { w, h, dpr } = fitCanvas(this.canvas), ctx = this.ctx, p = this._pad();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const W = w - p.l - p.r, H = h - p.t - p.b, { fMin, fMax, dbMin, dbMax } = this.o;
    const yOf = (db) => p.t + (1 - (clamp(db, dbMin, dbMax) - dbMin) / (dbMax - dbMin)) * H;
    ctx.font = '10px ui-monospace, Consolas, monospace';
    // regions
    if (this.o.regions) {
      FREQ_REGIONS.forEach((r, i) => {
        const x0 = this._fx(Math.max(r.lo, fMin), W), x1 = this._fx(Math.min(r.hi, fMax), W);
        if (r.hi <= fMin || r.lo >= fMax || x1 - x0 < 1) return;
        ctx.fillStyle = i % 2 ? 'rgba(120,150,200,0.045)' : 'rgba(120,150,200,0.085)';
        ctx.fillRect(p.l + x0, p.t, x1 - x0, H);
        if (x1 - x0 > 46) { ctx.fillStyle = 'rgba(160,178,205,0.55)'; ctx.textAlign = 'center'; ctx.fillText(r.name, p.l + (x0 + x1) / 2, p.t - 4); }
      });
    }
    // grid
    ctx.strokeStyle = css('--grid') || '#1b2331'; ctx.lineWidth = 1; ctx.fillStyle = css('--dim') || '#7f8ba0';
    ctx.textAlign = 'right';
    for (let db = Math.ceil(dbMin / 20) * 20; db <= dbMax; db += 20) {
      const y = Math.round(yOf(db)) + 0.5; ctx.beginPath(); ctx.moveTo(p.l, y); ctx.lineTo(p.l + W, y); ctx.stroke();
      ctx.fillText(String(db), p.l - 4, y + 3);
    }
    ctx.textAlign = 'center';
    const ticks = this.o.scale === 'log' ? GRID_F : (() => { const o = []; const step = 10 ** Math.floor(Math.log10((fMax - fMin) / 5)); for (let f = Math.ceil(fMin / step) * step; f <= fMax; f += step) o.push(Math.round(f)); return o; })();
    for (const f of ticks) {
      if (f < fMin || f > fMax) continue;
      const x = Math.round(p.l + this._fx(f, W)) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, p.t); ctx.lineTo(x, p.t + H); ctx.stroke();
      ctx.fillText(fLabel(f), x, h - 5);
    }
    ctx.save(); ctx.beginPath(); ctx.rect(p.l, p.t, W, H); ctx.clip();
    const d = this.data;
    if (d && d.db) {
      const bins = d.db.length, binHz = d.binHz;
      const trace = (arr, close) => {
        ctx.beginPath(); let started = false;
        for (let px = 0; px <= W; px++) {
          const f0 = this._xf(px, W), f1 = this._xf(px + 1, W);
          const k0 = f0 / binHz, k1 = f1 / binHz;
          let v;
          if (k1 - k0 < 1) { const k = (k0 + k1) / 2, i = Math.floor(k), t = k - i; if (i < 0 || i + 1 >= bins) continue; v = arr[i] + (arr[i + 1] - arr[i]) * t; }
          else { let m = -Infinity; const a = Math.max(1, Math.ceil(k0)), b = Math.min(bins - 1, Math.floor(k1)); for (let i = a; i <= b; i++) if (arr[i] > m) m = arr[i]; if (m === -Infinity) continue; v = m; }
          const y = yOf(v);
          if (!started) { ctx.moveTo(p.l + px, y); started = true; } else ctx.lineTo(p.l + px, y);
        }
        if (close && started) { ctx.lineTo(p.l + W, p.t + H); ctx.lineTo(p.l, p.t + H); ctx.closePath(); }
      };
      if (d.hold && this.o.showHold) { trace(d.hold, false); ctx.strokeStyle = 'rgba(255,176,32,0.8)'; ctx.lineWidth = 1; ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]); }
      trace(d.db, true);
      const g = ctx.createLinearGradient(0, p.t, 0, p.t + H); g.addColorStop(0, 'rgba(42,212,245,0.35)'); g.addColorStop(1, 'rgba(42,212,245,0.02)');
      ctx.fillStyle = g; ctx.fill();
      trace(d.db, false); ctx.strokeStyle = css('--accent') || '#2ad4f5'; ctx.lineWidth = 1.4; ctx.stroke();
      // peak marker
      if (d.peakHz > fMin && d.peakHz < fMax && d.peakDb > dbMin) {
        const x = p.l + this._fx(d.peakHz, W), y = yOf(d.peakDb);
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 3, 0, 6.3); ctx.fill();
      }
    }
    ctx.restore();
    // cursor
    const c = this.cursor;
    if (c && c.x >= p.l && c.x <= p.l + W && c.y >= p.t && c.y <= p.t + H) {
      const f = this._xf(c.x - p.l, W);
      let db = null;
      if (d?.db) { const k = f / d.binHz, i = Math.floor(k); if (i >= 0 && i + 1 < d.db.length) db = d.db[i] + (d.db[i + 1] - d.db[i]) * (k - i); }
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.beginPath(); ctx.moveTo(c.x + 0.5, p.t); ctx.lineTo(c.x + 0.5, p.t + H); ctx.stroke();
      const reg = FREQ_REGIONS.find((r) => f >= r.lo && f < r.hi);
      const txt = `${f >= 1000 ? (f / 1000).toFixed(2) + ' kHz' : f.toFixed(0) + ' Hz'}   ${db == null ? '' : db.toFixed(1) + ' dBFS'}   ${reg ? reg.name : ''}`;
      ctx.font = '11px ui-monospace, Consolas, monospace';
      const tw = ctx.measureText(txt).width + 12, tx = clamp(c.x + 10, p.l, p.l + W - tw);
      ctx.fillStyle = 'rgba(8,11,16,0.9)'; ctx.fillRect(tx, p.t + 4, tw, 18);
      ctx.fillStyle = '#e8eef8'; ctx.textAlign = 'left'; ctx.fillText(txt, tx + 6, p.t + 16);
    }
    if (!d) { ctx.fillStyle = css('--dim') || '#7f8ba0'; ctx.textAlign = 'center'; ctx.font = '12px system-ui'; ctx.fillText('No live signal — start monitoring', p.l + W / 2, p.t + H / 2); }
  }
}

const LUT = (() => {
  const stops = [[0, [5, 7, 13]], [0.18, [10, 30, 110]], [0.38, [0, 150, 196]], [0.58, [90, 220, 120]], [0.76, [255, 214, 64]], [0.9, [255, 84, 62]], [1, [255, 245, 240]]];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255; let k = 0; while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, c0] = stops[k], [t1, c1] = stops[k + 1], u = clamp((t - t0) / (t1 - t0), 0, 1);
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = c0[c] + (c1[c] - c0[c]) * u;
  }
  return lut;
})();

/** Scrolling spectrogram: frequency on X, time on Y (newest at top), colour = level. Keeps raw history so zoom re-renders exactly. */
export class Waterfall extends Base {
  constructor(canvas, opts = {}) {
    super(canvas);
    this.o = { fMin: 20, fMax: 20000, scale: 'log', seconds: 20, lo: -110, hi: -20, origin: 0, qLo: -130, qHi: 0, fmtF: null, ...opts };
    this.hist = []; this.maxRows = 2400; this.bins = 0; this.binHz = 0; this.sr = 48000;
    this.frozen = false; this.lastPush = 0; this.cursor = null; this.rowsPx = 0;
    this.img = null; this.off = document.createElement('canvas');
    canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); this.cursor = { x: e.clientX - r.left, y: e.clientY - r.top }; this.invalidate(); });
    canvas.addEventListener('pointerleave', () => { this.cursor = null; this.invalidate(); });
  }
  set(opts) { Object.assign(this.o, opts); this.full = true; this.invalidate(); }
  clear() { this.hist = []; this.full = true; this.invalidate(); }
  freeze(on) { this.frozen = on; }
  /** push one spectrum (Float32Array dBFS) at time tMs */
  push(db, binHz, sr, tMs) {
    if (this.frozen) return;
    if (db.length !== this.bins) { this.hist = []; this.bins = db.length; }
    this.binHz = binHz; this.sr = sr;
    const interval = (this.o.seconds * 1000) / Math.max(50, this.canvas.clientHeight || 200);
    if (tMs - this.lastPush < interval) return;
    this.lastPush = tMs;
    const q = new Uint8Array(db.length);
    const { qLo, qHi } = this.o, qs = qHi - qLo;
    for (let i = 0; i < db.length; i++) q[i] = Number.isFinite(db[i]) ? clamp(Math.round((db[i] - qLo) / qs * 255), 1, 255) : 0;
    this.hist.push({ t: tMs, q });
    if (this.hist.length > this.maxRows) this.hist.shift();
    this.invalidate();
  }
  _xf(x, W) { const { fMin, fMax, scale } = this.o; return scale === 'log' ? fMin * (fMax / fMin) ** (x / W) : fMin + (x / W) * (fMax - fMin); }
  _row(q, W, out, off) {
    const { lo, hi, qLo, qHi, origin } = this.o, qs = qHi - qLo, a = (lo - qLo) / qs * 255, b = (hi - qLo) / qs * 255;
    for (let x = 0; x < W; x++) {
      const k0 = (this._xf(x, W) - origin) / this.binHz, k1 = (this._xf(x + 1, W) - origin) / this.binHz;
      let v;
      if (k1 - k0 < 1) { const k = (k0 + k1) / 2, i = clamp(Math.floor(k), 0, q.length - 2); v = q[i] + (q[i + 1] - q[i]) * (k - i); }
      else { v = 0; const i0 = clamp(Math.ceil(k0), 0, q.length - 1), i1 = clamp(Math.floor(k1), 0, q.length - 1); for (let i = i0; i <= i1; i++) if (q[i] > v) v = q[i]; }
      const idx = clamp(Math.round((v - a) / (b - a) * 255), 0, 255) * 3, o = (off + x) * 4;
      out[o] = LUT[idx]; out[o + 1] = LUT[idx + 1]; out[o + 2] = LUT[idx + 2]; out[o + 3] = 255;
    }
  }
  draw() {
    const c = this.canvas, r = c.getBoundingClientRect(), W = Math.max(10, Math.round(r.width)), H = Math.max(10, Math.round(r.height));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; this.full = true; }
    const ctx = this.ctx;
    // Rows to show: map time -> pixel rows using the configured history length
    const pxPerSec = H / this.o.seconds, now = this.hist.length ? this.hist[this.hist.length - 1].t : 0;
    const img = ctx.createImageData(W, H);
    for (let i = 3; i < img.data.length; i += 4) { img.data[i - 3] = 5; img.data[i - 2] = 7; img.data[i - 1] = 13; img.data[i] = 255; }
    let j = this.hist.length - 1;
    for (let y = 0; y < H; y++) {
      const tAt = now - (y / pxPerSec) * 1000;
      while (j > 0 && this.hist[j].t > tAt) j--;
      if (!this.hist[j] || this.hist[j].t > tAt + 1000 / pxPerSec * 2) { if (this.hist[j] && this.hist[j].t > tAt) continue; }
      if (this.hist[j]) this._row(this.hist[j].q, W, img.data, y * W);
    }
    ctx.putImageData(img, 0, 0);
    // freq ticks along bottom edge
    ctx.font = '10px ui-monospace, Consolas, monospace'; ctx.fillStyle = 'rgba(220,230,245,0.75)'; ctx.textAlign = 'center';
    const tickList = this.o.scale === 'log' ? GRID_F : (() => { const o = [], step = 10 ** Math.floor(Math.log10((this.o.fMax - this.o.fMin) / 5)); for (let f = Math.ceil(this.o.fMin / step) * step; f <= this.o.fMax; f += step) o.push(f); return o; })();
    for (const f of tickList) {
      if (f < this.o.fMin || f > this.o.fMax) continue;
      const x = this.o.scale === 'log' ? Math.log(f / this.o.fMin) / Math.log(this.o.fMax / this.o.fMin) * W : (f - this.o.fMin) / (this.o.fMax - this.o.fMin) * W;
      ctx.fillRect(Math.round(x), H - 5, 1, 5); ctx.fillText(this.o.fmtF ? this.o.fmtF(f) : fLabel(f), x, H - 8);
    }
    ctx.textAlign = 'left'; ctx.fillText('now', 4, 11); ctx.fillText(`−${this.o.seconds}s`, 4, H - 20);
    if (this.cursor && this.hist.length) {
      const { x, y } = this.cursor, f = this._xf(x, W), tAt = now - (y / pxPerSec) * 1000;
      let row = null; for (let i = this.hist.length - 1; i >= 0; i--) if (this.hist[i].t <= tAt) { row = this.hist[i]; break; }
      const k = Math.round((f - this.o.origin) / this.binHz), qv = row && k >= 0 && k < row.q.length ? row.q[k] : 0, db = qv ? qv / 255 * (this.o.qHi - this.o.qLo) + this.o.qLo : null;
      const fs = this.o.fmtF ? this.o.fmtF(f) : (f >= 1000 ? (f / 1000).toFixed(2) + ' kHz' : f.toFixed(0) + ' Hz');
      const txt = `${fs}  ${db == null ? '' : db.toFixed(1) + (this.o.unit || ' dBFS')}  −${((now - tAt) / 1000).toFixed(1)} s`;
      ctx.font = '11px ui-monospace, Consolas, monospace';
      const tw = ctx.measureText(txt).width + 12, tx = clamp(x + 10, 0, W - tw), ty = clamp(y + 10, 0, H - 20);
      ctx.fillStyle = 'rgba(8,11,16,0.9)'; ctx.fillRect(tx, ty, tw, 18); ctx.fillStyle = '#e8eef8'; ctx.fillText(txt, tx + 6, ty + 13);
      ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
    }
  }
}

/** Generic multi-series curve chart (frequency response, RF spectrum, differences). */
export class CurveChart extends Base {
  constructor(canvas, opts = {}) {
    super(canvas);
    this.o = { xScale: 'log', xMin: 20, xMax: 20000, yMin: -20, yMax: 20, yUnit: 'dB', xFmt: (x) => (x >= 1000 ? `${x / 1000}k` : `${x}`), ticks: GRID_F, yStep: 5, ...opts };
    this.series = []; this.markers = []; this.regions = []; this.cursor = null;
    canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); this.cursor = { x: e.clientX - r.left, y: e.clientY - r.top }; this.invalidate(); });
    canvas.addEventListener('pointerleave', () => { this.cursor = null; this.invalidate(); });
  }
  set(opts) { Object.assign(this.o, opts); this.invalidate(); }
  setSeries(series, extra = {}) { this.series = series; Object.assign(this, { markers: extra.markers || [], regions: extra.regions || [] }); this.invalidate(); }
  _x(v, W) { const { xScale, xMin, xMax } = this.o; return xScale === 'log' ? Math.log(v / xMin) / Math.log(xMax / xMin) * W : (v - xMin) / (xMax - xMin) * W; }
  _v(x, W) { const { xScale, xMin, xMax } = this.o; return xScale === 'log' ? xMin * (xMax / xMin) ** (x / W) : xMin + x / W * (xMax - xMin); }
  draw() {
    const { w, h, dpr } = fitCanvas(this.canvas), ctx = this.ctx, p = { l: 44, r: 10, t: 14, b: 20 };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const W = w - p.l - p.r, H = h - p.t - p.b, { yMin, yMax } = this.o;
    const yOf = (v) => p.t + (1 - (clamp(v, yMin, yMax) - yMin) / (yMax - yMin)) * H;
    ctx.font = '10px ui-monospace, Consolas, monospace'; ctx.strokeStyle = css('--grid') || '#1b2331'; ctx.fillStyle = css('--dim') || '#7f8ba0';
    for (const r of this.regions) { const x0 = p.l + clamp(this._x(r.x0, W), 0, W), x1 = p.l + clamp(this._x(r.x1, W), 0, W); ctx.fillStyle = r.color || 'rgba(255,71,87,0.12)'; ctx.fillRect(x0, p.t, Math.max(1, x1 - x0), H); }
    ctx.fillStyle = css('--dim') || '#7f8ba0'; ctx.textAlign = 'right';
    for (let v = Math.ceil(yMin / this.o.yStep) * this.o.yStep; v <= yMax + 1e-9; v += this.o.yStep) {
      const y = Math.round(yOf(v)) + 0.5; ctx.beginPath(); ctx.moveTo(p.l, y); ctx.lineTo(p.l + W, y); ctx.stroke(); ctx.fillText(String(+v.toFixed(1)), p.l - 4, y + 3);
    }
    ctx.textAlign = 'center';
    for (const t of this.o.ticks) { if (t < this.o.xMin || t > this.o.xMax) continue; const x = Math.round(p.l + this._x(t, W)) + 0.5; ctx.beginPath(); ctx.moveTo(x, p.t); ctx.lineTo(x, p.t + H); ctx.stroke(); ctx.fillText(this.o.xFmt(t), x, h - 6); }
    if (yMin < 0 && yMax > 0) { ctx.strokeStyle = 'rgba(180,200,230,0.35)'; const y = Math.round(yOf(0)) + 0.5; ctx.beginPath(); ctx.moveTo(p.l, y); ctx.lineTo(p.l + W, y); ctx.stroke(); }
    ctx.save(); ctx.beginPath(); ctx.rect(p.l, p.t, W, H); ctx.clip();
    for (const s of this.series) {
      if (!s.x || !s.y) continue;
      ctx.beginPath(); let on = false;
      for (let i = 0; i < s.x.length; i++) {
        const yv = s.y[i];
        if (!Number.isFinite(yv) || s.x[i] < this.o.xMin * 0.999 || s.x[i] > this.o.xMax * 1.001) { on = false; continue; }
        const x = p.l + this._x(s.x[i], W), y = yOf(yv);
        if (!on) { ctx.moveTo(x, y); on = true; } else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = s.color || '#2ad4f5'; ctx.lineWidth = s.width || 1.6; ctx.setLineDash(s.dash || []); ctx.stroke(); ctx.setLineDash([]);
      if (s.fill) { ctx.lineTo(p.l + W, p.t + H); ctx.lineTo(p.l, p.t + H); ctx.closePath(); ctx.fillStyle = s.fill; ctx.fill(); }
    }
    for (const m of this.markers) { const x = p.l + this._x(m.x, W); ctx.strokeStyle = m.color || 'rgba(255,176,32,0.8)'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x, p.t); ctx.lineTo(x, p.t + H); ctx.stroke(); ctx.setLineDash([]); if (m.label) { ctx.fillStyle = m.color || '#ffb020'; ctx.textAlign = 'left'; ctx.fillText(m.label, x + 3, p.t + 10); } }
    ctx.restore();
    const c = this.cursor;
    if (c && c.x >= p.l && c.x <= p.l + W && c.y >= p.t && c.y <= p.t + H && this.series.length) {
      const xv = this._v(c.x - p.l, W);
      const lines = [this.o.xFmt === undefined ? String(xv) : (this.o.cursorFmt ? this.o.cursorFmt(xv) : xv.toFixed(xv < 100 ? 2 : 0))];
      for (const s of this.series) {
        if (!s.x) continue;
        let bi = 0, bd = Infinity; for (let i = 0; i < s.x.length; i++) { const d = Math.abs(Math.log(s.x[i] / xv)); if (d < bd) { bd = d; bi = i; } }
        if (Number.isFinite(s.y[bi])) lines.push(`${s.label || ''} ${s.y[bi].toFixed(1)} ${this.o.yUnit}`);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.beginPath(); ctx.moveTo(c.x + 0.5, p.t); ctx.lineTo(c.x + 0.5, p.t + H); ctx.stroke();
      ctx.font = '11px ui-monospace, Consolas, monospace';
      const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 12, th = lines.length * 14 + 6, tx = clamp(c.x + 10, p.l, p.l + W - tw);
      ctx.fillStyle = 'rgba(8,11,16,0.92)'; ctx.fillRect(tx, p.t + 4, tw, th); ctx.fillStyle = '#e8eef8'; ctx.textAlign = 'left';
      lines.forEach((l, i) => ctx.fillText(l, tx + 6, p.t + 17 + i * 14));
    }
    if (!this.series.length && this.o.empty) { ctx.fillStyle = css('--dim') || '#7f8ba0'; ctx.textAlign = 'center'; ctx.font = '12px system-ui'; ctx.fillText(this.o.empty, p.l + W / 2, p.t + H / 2); }
  }
}

/** Horizontal level meter: RMS bar, peak tick and decaying peak-hold, −60..0 dBFS. */
export class Meter {
  constructor({ min = -60, max = 0, vertical = false } = {}) {
    this.min = min; this.max = max; this.hold = -200; this.holdAt = 0;
    this.el = document.createElement('div'); this.el.className = 'meter' + (vertical ? ' vertical' : '');
    this.rms = document.createElement('div'); this.rms.className = 'rms';
    this.pk = document.createElement('div'); this.pk.className = 'pk';
    this.hd = document.createElement('div'); this.hd.className = 'hd';
    const scale = document.createElement('div'); scale.className = 'scale';
    for (const t of [-60, -48, -36, -24, -12, -6, 0]) { const s = document.createElement('i'); s.style.left = `${this._p(t) * 100}%`; scale.append(s); }
    this.el.append(this.rms, this.pk, this.hd, scale);
  }
  _p(db) { return clamp((db - this.min) / (this.max - this.min), 0, 1); }
  set(peakDb, rmsDb, now = performance.now()) {
    if (peakDb >= this.hold) { this.hold = peakDb; this.holdAt = now; } else if (now - this.holdAt > 1500) this.hold = Math.max(peakDb, this.hold - 0.02 * (now - this.holdAt - 1500) / 16);
    this.rms.style.clipPath = `inset(0 ${(1 - this._p(rmsDb)) * 100}% 0 0)`;
    this.pk.style.left = `${this._p(peakDb) * 100}%`;
    this.hd.style.left = `${this._p(this.hold) * 100}%`;
    this.el.classList.toggle('clip', peakDb >= -0.5);
  }
  idle() { this.rms.style.clipPath = 'inset(0 100% 0 0)'; this.pk.style.left = '0%'; this.hd.style.left = '0%'; this.hold = -200; this.el.classList.remove('clip'); }
}
