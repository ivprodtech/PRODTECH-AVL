import { h, fmtDb, fmtDur, select, toast, download, confirmDialog, typeLabel } from '../dom.js';
import { incidentTable, incidentActions } from '../components.js';
import { toCSV, toJSON, sessionSummary, fmtTime } from '../../core/eventlog.js';
import { SYSTEM_ID } from '../appstate.js';

export default function eventsView(app) {
  const f = { from: '', to: '', channelId: '', type: '', severity: '', minConfidence: 0, ack: '' };
  const tableBox = h('div'), count = h('span', { class: 'hint' }), detail = h('div');
  const toTs = (v) => (v ? new Date(v).getTime() : 0);
  const filtered = () => app.eventlog.filter({ from: toTs(f.from), to: toTs(f.to), channelId: f.channelId, type: f.type, severity: f.severity, minConfidence: f.minConfidence, ack: f.ack });
  const render = () => {
    const rows = filtered();
    count.textContent = `${rows.length} of ${app.eventlog.records.length} incidents`;
    tableBox.replaceChildren(incidentTable(app, rows, { limit: 500, maxH: '56vh', actions: incidentActions(app, { feedback: true }), onSelect: showDetail }));
  };
  const showDetail = async (r) => {
    const fe = r.features ? Object.entries(r.features).map(([k, v]) => `${k}: ${typeof v === 'number' ? +v.toFixed(2) : v}`).join(' · ') : '';
    const blob = await app.excerptBlob(r);
    detail.replaceChildren(h('div', { class: 'card' }, h('header', null, h('h3', null, `${typeLabel(r.type)} — ${r.channel}`), h('span', { class: 'mono hint' }, r.id)), h('div', { class: 'body' },
      h('dl', { class: 'kv' }, ...[['Time', fmtTime(r.ts, true)], ['Severity', r.severity], ['Peak', r.peakDb != null ? `${fmtDb(r.peakDb)} dBFS` : '—'], ['RMS', r.rmsDb != null ? `${fmtDb(r.rmsDb)} dBFS` : '—'], ['Duration', fmtDur(r.durationMs)], ['Confidence', r.confidence != null ? `${Math.round(r.confidence * 100)}%` : '—'], ['Frequency region', r.region || '—'], ['Occurrences', r.count ?? '—'], ['Acknowledged', r.ack ? new Date(r.ackAt).toLocaleTimeString() : 'no'], ['Feedback', r.feedback || '—'], ['Session', r.sessionId || '—']].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, String(v))])),
      r.detail ? h('p', { class: 'hint' }, r.detail) : null, fe ? h('p', { class: 'hint mono' }, fe) : null,
      h('div', { class: 'controls' }, r.excerptId ? h('button', { class: 'btn', onclick: () => app.replay(r) }, '▶ Replay excerpt') : h('span', { class: 'hint' }, 'No audio excerpt stored'), blob ? h('button', { class: 'btn', onclick: () => download(`lyvn-${r.id}.wav`, blob) }, 'Download WAV') : null, h('button', { class: 'btn', onclick: () => detail.replaceChildren() }, 'Close')))));
  };
  const chans = () => [['', 'All channels'], ...app.settings.data.channels.map((c) => [c.id, c.name]), [SYSTEM_ID, 'System']];
  const mk = (label, key, opts) => select({ label, options: opts, value: f[key], onChange: (v) => { f[key] = key === 'minConfidence' ? +v : v; render(); } });
  const inp = (label, key, type = 'datetime-local') => h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), h('input', { class: 'inp', type, value: f[key], onchange: (e) => { f[key] = e.target.value; render(); } }));

  const exportCSV = () => { const r = filtered(); if (!r.length) return toast('Nothing to export for this filter', 'warn'); download(`lyvn-incidents-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`, toCSV(r), 'text/csv'); };
  const exportJSON = () => download(`lyvn-events-${Date.now()}.json`, toJSON(filtered(), { filter: f }), 'application/json');
  const exportSummary = async () => {
    const sessions = (await app.store.all('sessions')).sort((a, b) => b.startedAt - a.startedAt);
    const s = app.session || sessions[0]; const rows = s ? app.eventlog.filter({ sessionId: s.id }) : app.eventlog.records;
    download(`lyvn-session-summary-${Date.now()}.json`, JSON.stringify(sessionSummary(s, rows), null, 2), 'application/json');
  };
  const el = h('div', { class: 'page' },
    h('h2', null, 'Event History', h('small', null, 'Every detected event is stored locally (IndexedDB) and survives page reloads')),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Filters'), count), h('div', { class: 'body' }, h('div', { class: 'controls' },
      inp('From', 'from'), inp('To', 'to'), mk('Channel', 'channelId', chans()),
      mk('Event type', 'type', [['', 'All types'], 'SNAP', 'CRACKLE', 'POP', 'UNKNOWN_TRANSIENT', 'DROPOUT', 'CLIPPING', 'OVERLOAD', 'SILENCE', 'LEVEL_STEP', 'NOISE_FLOOR_SHIFT', 'LR_IMBALANCE', 'ONE_CHANNEL_LOST', 'LINK_DIVERGENCE', 'DEVICE_LOST', 'STREAM_GAP']),
      mk('Severity', 'severity', [['', 'All'], 'critical', 'warning', 'info']),
      mk('Min. confidence', 'minConfidence', [[0, 'Any'], [0.5, '≥ 50%'], [0.7, '≥ 70%'], [0.85, '≥ 85%']]),
      mk('Acknowledgement', 'ack', [['', 'All'], ['unacked', 'Unacknowledged'], ['acked', 'Acknowledged']]),
      h('button', { class: 'btn', onclick: () => { Object.assign(f, { from: '', to: '', channelId: '', type: '', severity: '', minConfidence: 0, ack: '' }); render(); el.querySelectorAll('select').forEach((s) => { s.selectedIndex = 0; }); el.querySelectorAll('input.inp').forEach((i) => { i.value = ''; }); } }, 'Clear filters')))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Incidents'), h('span', { style: { flex: 1 } }),
      h('button', { class: 'btn', onclick: () => { const n = app.acknowledgeAll(); toast(`${n} incident${n === 1 ? '' : 's'} acknowledged`, 'ok'); } }, 'Acknowledge all'),
      h('button', { class: 'btn', onclick: async () => { const n = app.eventlog.records.filter((r) => r.ack).length; if (!n) return toast('No acknowledged incidents to clear', 'warn'); if (await confirmDialog({ title: 'Clear acknowledged incidents?', body: `${n} acknowledged incident(s) and their audio excerpts will be deleted. Unacknowledged ones are kept.`, confirm: 'Clear acknowledged', danger: true })) { await app.eventlog.clearAcknowledged(); } } }, 'Clear acknowledged'),
      h('button', { class: 'btn primary', onclick: exportCSV }, 'Export CSV'), h('button', { class: 'btn', onclick: exportJSON }, 'Export JSON'), h('button', { class: 'btn', onclick: exportSummary }, 'Session summary')),
      h('div', { class: 'body' }, tableBox)),
    detail);
  render();
  return { el, onLog() { render(); }, destroy() {} };
}
