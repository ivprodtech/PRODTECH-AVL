// Incident log: ingestion (with CRACKLE start/update aggregation), acknowledgement, feedback, filtering, export.
import { FEEDBACK_LABELS } from '../dsp/calibration.js';

let seq = 0;
export const newId = (prefix = 'E') => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export const CSV_COLUMNS = ['id', 'time', 'channel', 'type', 'severity', 'peakDb', 'rmsDb', 'durationMs', 'confidence', 'region', 'count', 'acknowledged', 'feedback', 'excerpt', 'detail'];

const pad = (n, w = 2) => String(n).padStart(w, '0');
export function fmtTime(ts, withDate = false) {
  const d = new Date(ts);
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  return withDate ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${t}` : t;
}

export class EventLog {
  constructor(store, { maxMemory = 20000 } = {}) {
    this.store = store;
    this.records = [];                 // newest last
    this.byId = new Map();
    this.open = new Map();             // `${channelId}:${sample}` -> record (ongoing crackle incidents)
    this.maxMemory = maxMemory;
    this.listeners = new Set();
    this._writes = Promise.resolve();
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(kind, rec) { for (const fn of this.listeners) fn(kind, rec); }
  _persist(rec) { this._writes = this._writes.then(() => this.store.put('events', rec)).catch(() => {}); return this._writes; }
  flush() { return this._writes; }

  async load() {
    const all = await this.store.all('events');
    all.sort((a, b) => a.ts - b.ts);
    this.records = all.slice(-this.maxMemory);
    this.byId = new Map(this.records.map((r) => [r.id, r]));
  }

  /**
   * Add a raw detector/integrity event.
   * ctx: { channelId, channel, sessionId, ts, severity, excerptWanted }
   * Returns { record, isNew, folded }.
   */
  ingest(raw, ctx) {
    const key = `${ctx.channelId}:${raw.sample}`;
    // CRACKLE updates: merge into the open incident
    if (raw.type === 'CRACKLE' || (raw.update && this.open.has(key))) {
      const existing = this.open.get(key);
      if (existing) {
        existing.count = raw.count ?? existing.count;
        existing.durationMs = raw.durationMs ?? existing.durationMs;
        if (raw.peakDb !== undefined && raw.peakDb > (existing.peakDb ?? -200) && raw.peakDb > -39) existing.peakDb = raw.peakDb;
        existing.confidence = raw.confidence ?? existing.confidence;
        existing.irregularity = raw.irregularity ?? existing.irregularity;
        if (ctx.severity && (ctx.severity === 'critical')) existing.severity = 'critical';
        if (raw.ongoing === false) { this.open.delete(key); existing.ongoing = false; }
        this._persist(existing); this._emit('update', existing);
        return { record: existing, isNew: false, folded: false };
      }
      if (raw.update) return { record: null, isNew: false, folded: false };  // update for an incident we never saw start
    }
    // SNAPs that occur inside an open CRACKLE incident on the same channel are folded into it.
    if (raw.type === 'SNAP' && !raw.repeated) {
      for (const rec of this.open.values()) {
        if (rec.channelId === ctx.channelId && ctx.ts - rec.ts <= (rec.durationMs || 0) + 600) {
          rec.foldedSnaps = (rec.foldedSnaps || 0) + 1; this._persist(rec); this._emit('update', rec);
          return { record: rec, isNew: false, folded: true };
        }
      }
    }
    const rec = {
      id: newId('E'), ts: ctx.ts, channelId: ctx.channelId, channel: ctx.channel, sessionId: ctx.sessionId || null,
      category: raw.category || 'scp', type: raw.type, severity: ctx.severity || 'warning',
      peakDb: raw.peakDb ?? null, rmsDb: raw.rmsDb ?? null, durationMs: raw.durationMs ?? null, confidence: raw.confidence ?? null,
      region: raw.frequencyRegion || null, count: raw.count ?? null, irregularity: raw.irregularity ?? null,
      features: raw.features || null, detail: raw.detail || null, repeated: !!raw.repeated,
      ongoing: !!raw.ongoing, excerptId: null, excerptWanted: !!ctx.excerptWanted,
      ack: false, ackAt: null, feedback: null, feedbackAt: null,
    };
    this.records.push(rec); this.byId.set(rec.id, rec);
    if (this.records.length > this.maxMemory) { const r = this.records.shift(); this.byId.delete(r.id); }
    if (raw.ongoing && (raw.type === 'CRACKLE' || raw.clusterStart)) this.open.set(key, rec);
    this._persist(rec); this._emit('add', rec);
    return { record: rec, isNew: true, folded: false };
  }

  setExcerpt(id, excerptId) { const r = this.byId.get(id); if (r) { r.excerptId = excerptId; this._persist(r); this._emit('update', r); } }

  acknowledge(id, now = Date.now()) {
    const r = this.byId.get(id); if (!r || r.ack) return false;
    r.ack = true; r.ackAt = now; this._persist(r); this._emit('update', r); return true;
  }
  acknowledgeAll(filter = () => true, now = Date.now()) { let n = 0; for (const r of this.records) if (!r.ack && filter(r) && this.acknowledge(r.id, now)) n++; return n; }

  /** Remove acknowledged incidents from the log. */
  async clearAcknowledged() {
    const gone = this.records.filter((r) => r.ack);
    this.records = this.records.filter((r) => !r.ack);
    for (const r of gone) { this.byId.delete(r.id); await this.store.delete('events', r.id); if (r.excerptId) await this.store.delete('excerpts', r.excerptId); }
    this._emit('reset'); return gone.length;
  }
  async clearAll() {
    this.records = []; this.byId.clear(); this.open.clear();
    await this.flush(); await this.store.clear('events'); await this.store.clear('excerpts'); this._emit('reset');
  }

  setFeedback(id, label, now = Date.now()) {
    if (!FEEDBACK_LABELS.includes(label)) throw new Error(`Unknown feedback label: ${label}`);
    const r = this.byId.get(id); if (!r) return null;
    r.feedback = label; r.feedbackAt = now; this._persist(r); this._emit('update', r); return r;
  }

  filter(f = {}) {
    const q = this.records.filter((r) => {
      if (f.from && r.ts < f.from) return false;
      if (f.to && r.ts > f.to) return false;
      if (f.channelId && r.channelId !== f.channelId) return false;
      if (f.type && r.type !== f.type) return false;
      if (f.severity && r.severity !== f.severity) return false;
      if (f.minConfidence != null && f.minConfidence > 0 && (r.confidence ?? 0) < f.minConfidence) return false;
      if (f.ack === 'acked' && !r.ack) return false;
      if (f.ack === 'unacked' && r.ack) return false;
      if (f.category && r.category !== f.category) return false;
      if (f.sessionId && r.sessionId !== f.sessionId) return false;
      return true;
    });
    return q;
  }

  counts(sinceTs = 0) {
    const c = { total: 0, critical: 0, warning: 0, unacked: 0, byType: {} };
    for (const r of this.records) {
      if (r.ts < sinceTs || r.severity === 'info') continue;
      c.total++; if (r.severity === 'critical') c.critical++; else if (r.severity === 'warning') c.warning++;
      if (!r.ack) c.unacked++;
      c.byType[r.type] = (c.byType[r.type] || 0) + 1;
    }
    return c;
  }
}

const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function toCSV(records) {
  const rows = [CSV_COLUMNS.join(',')];
  for (const r of records) {
    rows.push([r.id, fmtTime(r.ts, true), r.channel, r.type, r.severity, r.peakDb, r.rmsDb, r.durationMs, r.confidence, r.region, r.count,
      r.ack ? 'yes' : 'no', r.feedback || '', r.excerptId || '', r.detail || ''].map(csvCell).join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

export function toJSON(records, meta = {}) {
  return JSON.stringify({ app: 'LYVN', exportedAt: new Date().toISOString(), ...meta, events: records }, null, 2);
}

export function sessionSummary(session, records) {
  const byType = {}, byChannel = {}, bySeverity = { critical: 0, warning: 0, info: 0 };
  let peak = -Infinity;
  for (const r of records) {
    byType[r.type] = (byType[r.type] || 0) + 1;
    (byChannel[r.channel] ||= { total: 0, critical: 0 }).total++;
    if (r.severity === 'critical') byChannel[r.channel].critical++;
    bySeverity[r.severity] = (bySeverity[r.severity] || 0) + 1;
    if (r.peakDb != null && r.peakDb > peak && r.peakDb > -39) peak = r.peakDb;
  }
  const end = session?.endedAt || Date.now();
  return {
    app: 'LYVN', session: session ? { ...session, durationS: Math.round((end - session.startedAt) / 1000) } : null,
    totals: { events: records.length, ...bySeverity, acknowledged: records.filter((r) => r.ack).length, feedback: records.filter((r) => r.feedback).length },
    byType, byChannel, highestPeakDb: Number.isFinite(peak) ? peak : null,
    limitations: 'Audio-only monitoring at the transmitter headphone output. Events indicate audio symptoms at the capture point, not a confirmed RF or hardware cause.',
  };
}
