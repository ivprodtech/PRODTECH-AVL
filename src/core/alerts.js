// Alert policy: maps detector/integrity events to a severity, and tracks per-channel NORMAL / WARNING / CRITICAL state.
// Silencing the alert SOUND never disables detection or logging — sound is only a side effect of a new alert.

export const DEFAULT_ALERT_CONFIG = {
  severity: { SNAP: 'critical', POP: 'critical', CRACKLE: 'warning', UNKNOWN_TRANSIENT: 'warning' },
  minConfidenceCritical: 0.6,    // SNAP/POP below this confidence are shown as WARNING, not CRITICAL
  crackleCriticalCount: 12,      // a crackle incident with at least this many disturbances is CRITICAL
  escalate: { count: 3, windowMs: 10000 },  // N warnings (any type) on one channel within the window escalate to CRITICAL
  latch: true,                   // alert stays until acknowledged
  holdMs: 60000,                 // when not latching: how long an unacknowledged event keeps the channel in alert
  sound: { enabled: true, volume: 0.35, criticalOnly: false },
};

export const SEVERITY_RANK = { normal: 0, info: 0, warning: 1, critical: 2 };
export const LEVEL_NAME = ['NORMAL', 'WARNING', 'CRITICAL'];

/** Pure severity decision for a detector/integrity event. */
export function severityFor(ev, cfg = DEFAULT_ALERT_CONFIG) {
  if (ev.category && ev.category !== 'scp') return ev.severity || 'warning';
  let sev = cfg.severity[ev.type] || 'warning';
  if ((ev.type === 'SNAP' || ev.type === 'POP') && sev === 'critical' && (ev.confidence ?? 1) < cfg.minConfidenceCritical) sev = 'warning';
  if (ev.type === 'SNAP' && ev.repeated) sev = 'critical';
  if (ev.type === 'CRACKLE' && (ev.count || 0) >= cfg.crackleCriticalCount) sev = 'critical';
  return sev;
}

export class AlertManager {
  constructor(config = {}) {
    this.cfg = { ...DEFAULT_ALERT_CONFIG, ...config, severity: { ...DEFAULT_ALERT_CONFIG.severity, ...(config.severity || {}) },
      escalate: { ...DEFAULT_ALERT_CONFIG.escalate, ...(config.escalate || {}) }, sound: { ...DEFAULT_ALERT_CONFIG.sound, ...(config.sound || {}) } };
    this.silenced = false;
    this.recent = new Map();        // channelId -> [ts of recent warnings]
    this.listeners = new Set();
    this.onSound = null;            // (severity) => void, set by the UI
  }
  setConfig(patch) { this.cfg = { ...this.cfg, ...patch, severity: { ...this.cfg.severity, ...(patch.severity || {}) }, escalate: { ...this.cfg.escalate, ...(patch.escalate || {}) }, sound: { ...this.cfg.sound, ...(patch.sound || {}) } }; }

  /** Decide severity incl. escalation by repetition. `isNew` false for crackle updates (no re-escalation / no sound). */
  evaluate(ev, channelId, ts, isNew = true) {
    let sev = severityFor(ev, this.cfg);
    if (isNew && sev === 'warning' && ev.type !== 'OVERLOAD') {   // gain-staging warnings are not escalated by repetition
      const arr = (this.recent.get(channelId) || []).filter((t) => ts - t <= this.cfg.escalate.windowMs);
      arr.push(ts); this.recent.set(channelId, arr);
      if (arr.length >= this.cfg.escalate.count) sev = 'critical';
    }
    return sev;
  }

  /** Notify of a new alert-worthy record (drives sound). Detection/logging are unaffected by `silenced`. */
  notify(record) {
    if (this.silenced || !this.cfg.sound.enabled) return;
    if (this.cfg.sound.criticalOnly && record.severity !== 'critical') return;
    if (record.severity === 'info') return;
    if (this.onSound) this.onSound(record.severity);
  }
  silence(on = true) { this.silenced = on; }

  /** Channel level derived from the event records (single source of truth). */
  levels(records, channelIds, now = Date.now()) {
    const out = new Map(channelIds.map((id) => [id, { level: 0, unacked: 0, last: null, count: 0 }]));
    for (const r of records) {
      if (r.ack || r.severity === 'info') continue;
      const st = out.get(r.channelId); if (!st) continue;
      if (!this.cfg.latch && now - r.ts > this.cfg.holdMs) continue;
      st.unacked++;
      st.level = Math.max(st.level, SEVERITY_RANK[r.severity] || 0);
      if (!st.last || r.ts > st.last.ts) st.last = r;
    }
    return out;
  }
  static overall(levels) { let m = 0; for (const v of levels.values()) m = Math.max(m, v.level); return m; }
}
