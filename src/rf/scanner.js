// RF scanner hardware-abstraction layer.
//
// A provider turns *real* spectrum measurements from some device into sweep frames:
//   { t, startHz, stepHz, power: Float32Array(dB) }
// The audio interface (e.g. Behringer UMC202HD) cannot scan RF and is never an RF provider.
// With no provider connected the RF module reports UNAVAILABLE and shows nothing.
//
// Included providers:
//   - BridgeProvider   : live sweeps from the local `tools/rtl-power-bridge.mjs` (RTL-SDR via rtl_power) over Server-Sent Events.
//   - ImportProvider   : replays a recorded scan file (rtl_power CSV). Clearly labelled IMPORTED, never LIVE.
// Add hardware by subclassing RFProvider and emitting 'sweep' events.

export class RFProvider extends EventTarget {
  constructor(id, name) {
    super();
    this.id = id; this.name = name;
    this.state = 'disconnected';   // disconnected | connecting | connected | error
    this.live = false;             // true only for genuine real-time hardware
    this.info = {};                // { device, unit: 'dBm' | 'dB (uncalibrated)', note }
    this.error = null;
  }
  _set(state, error = null) { this.state = state; this.error = error; this.dispatchEvent(new CustomEvent('state', { detail: { state, error } })); }
  _sweep(frame) { this.dispatchEvent(new CustomEvent('sweep', { detail: frame })); }
  async connect() { throw new Error('not implemented'); }
  disconnect() { this._set('disconnected'); }
}

/** Parser for `rtl_power` CSV: date, time, hz_low, hz_high, hz_step, samples, dB, dB, ... (one line per hop; a sweep = all hops sharing a timestamp). */
export class RtlPowerParser {
  constructor() { this.cur = null; }
  /** Feed one line. Returns a completed sweep frame, or null. */
  push(line) {
    const p = line.trim().split(',').map((s) => s.trim());
    if (p.length < 7) return null;
    const lo = Number(p[2]), hi = Number(p[3]), step = Number(p[4]);
    const vals = p.slice(6).map(Number);
    if (![lo, hi, step].every(Number.isFinite) || step <= 0 || !vals.length || vals.some((v) => !Number.isFinite(v))) return null;
    const stamp = `${p[0]} ${p[1]}`;
    let done = null;
    if (this.cur && (this.cur.stamp !== stamp || lo <= this.cur.lastLo)) done = this._finish();
    if (!this.cur) this.cur = { stamp, step, startHz: lo, lastLo: lo, chunks: [], t: Date.parse(`${p[0]}T${p[1]}`) || Date.now() };
    this.cur.lastLo = lo;
    this.cur.chunks.push({ lo, vals });
    return done;
  }
  flush() { return this._finish(); }
  _finish() {
    const c = this.cur; this.cur = null;
    if (!c || !c.chunks.length) return null;
    c.chunks.sort((a, b) => a.lo - b.lo);
    const startHz = c.chunks[0].lo;
    const last = c.chunks[c.chunks.length - 1];
    const n = Math.round((last.lo - startHz) / c.step) + last.vals.length;
    const power = new Float32Array(n).fill(NaN);
    for (const ch of c.chunks) { const off = Math.round((ch.lo - startHz) / c.step); for (let i = 0; i < ch.vals.length && off + i < n; i++) power[off + i] = ch.vals[i]; }
    return { t: c.t, startHz, stepHz: c.step, power };
  }
}

export class BridgeProvider extends RFProvider {
  constructor(url = 'http://127.0.0.1:8787/stream') { super('bridge', 'Local RTL-SDR bridge'); this.url = url; this.live = true; this.es = null; }
  async connect(url) {
    if (url) this.url = url;
    this.disconnect(); this._set('connecting');
    await new Promise((resolve, reject) => {
      const es = new EventSource(this.url); this.es = es;
      const to = setTimeout(() => { es.close(); this._set('error', 'No response from the bridge. Is `npm run rf-bridge` running?'); reject(new Error('timeout')); }, 5000);
      es.addEventListener('hello', (e) => { clearTimeout(to); try { this.info = JSON.parse(e.data); } catch { this.info = {}; } this._set('connected'); resolve(); });
      es.addEventListener('sweep', (e) => {
        try { const m = JSON.parse(e.data); this._sweep({ t: m.t, startHz: m.startHz, stepHz: m.stepHz, power: Float32Array.from(m.power, (v) => (v == null ? NaN : v)) }); } catch { /* ignore malformed */ }
      });
      es.addEventListener('scanner-error', (e) => { this._set('error', e.data); });
      es.onerror = () => { if (this.state === 'connecting') { clearTimeout(to); this._set('error', 'Cannot reach the bridge at ' + this.url); reject(new Error('unreachable')); } else if (this.state === 'connected') this._set('error', 'Bridge connection lost'); };
    }).catch(() => {});
  }
  disconnect() { if (this.es) { this.es.close(); this.es = null; } if (this.state !== 'disconnected') this._set('disconnected'); }
}

export class ImportProvider extends RFProvider {
  constructor() { super('import', 'Imported scan file'); this.live = false; this.info = { unit: 'dB (as recorded)', note: 'Recorded data, not a live measurement' }; }
  /** Parse rtl_power CSV text and emit every sweep. Returns the number of sweeps. */
  load(text) {
    const parser = new RtlPowerParser(); let n = 0;
    this._set('connected');
    for (const line of text.split(/\r?\n/)) { const f = parser.push(line); if (f) { this._sweep(f); n++; } }
    const f = parser.flush(); if (f) { this._sweep(f); n++; }
    if (!n) this._set('error', 'No rtl_power sweeps found in that file');
    return n;
  }
}
