// Shared UI components: channel tiles, incident table, capture controls, region bars.
import { h, fmtDb, fmtDur, typeLabel, SEV_CLASS, select, toast } from './dom.js';
import { Meter } from './charts.js';
import { fmtTime } from '../core/eventlog.js';
import { LEVEL_NAME } from '../core/alerts.js';
import { SYSTEM_ID } from './appstate.js';
import { CHUNK_SIZES } from '../core/settings.js';

const LEVEL_CLASS = ['ok', 'warn', 'crit'];

export class ChannelTile {
  constructor(app, ch, { onSelect, big = false } = {}) {
    this.app = app; this.ch = ch;
    this.meter = new Meter();
    this.nName = h('span', { class: 'name', title: 'Click to select' });
    this.nId = h('span', { class: 'cid mono' });
    this.nLevel = h('span', { class: 'state ok' }, 'NORMAL');
    this.nStatus = h('span', { class: 'state' }, 'OFFLINE');
    this.nPeak = h('b', null, '—'); this.nRms = h('b', null, '—'); this.nPres = h('b', null, '—'); this.nCount = h('b', null, '0');
    this.nLast = h('div', { class: 'last' });
    this.ackBtn = h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); app.acknowledgeAll(ch.id); } }, 'Acknowledge');
    this.el = h('div', { class: 'tile off', tabindex: 0, onclick: () => onSelect?.(ch.id), onkeydown: (e) => { if (e.key === 'Enter') onSelect?.(ch.id); } },
      h('div', { class: 'row' }, this.nName, h('span', { class: 'sp' }), this.nLevel),
      h('div', { class: 'row' }, this.nId, h('span', { class: 'sp' }), this.nStatus),
      this.meter.el,
      h('div', { class: 'nums' }, h('span', null, 'PEAK ', this.nPeak, ' dBFS'), h('span', null, 'RMS ', this.nRms, ' dBFS'), h('span', null, this.nPres)),
      h('div', { class: 'row' }, h('span', { class: 'nums' }, h('span', null, 'INCIDENTS (5 min) ', this.nCount)), h('span', { class: 'sp' }), this.ackBtn),
      this.nLast);
    this.refresh();
  }
  setChannel(ch) { this.ch = ch; this.refresh(); }
  update(frame) {
    const f = frame?.channels?.[this.ch.id];
    if (!f) { this.meter.idle(); this.nPeak.textContent = this.nRms.textContent = '—'; this.nPres.textContent = ''; return; }
    this.meter.set(f.peakDb, f.rmsDb);
    this.nPeak.textContent = fmtDb(f.peakDb); this.nRms.textContent = fmtDb(f.rmsDb);
    const pres = f.integ.clipping ? 'CLIPPING' : f.integ.presence;
    this.nPres.textContent = pres; this.nPres.style.color = pres === 'PRESENT' ? 'var(--ok)' : pres === 'CLIPPING' || pres === 'SIGNAL LOSS' ? 'var(--crit)' : 'var(--dim)';
  }
  refresh() {
    const { app, ch } = this;
    const idx = app.settings.data.channels.findIndex((c) => c.id === ch.id);
    this.nName.textContent = ch.name;
    this.nId.textContent = `CH${idx + 1} · IN${ch.input + 1}`;
    const st = app.channelStatus(ch);
    this.nStatus.textContent = st; this.nStatus.className = `state ${st === 'MONITORING' ? 'ok' : st === 'DEVICE LOST' ? 'crit' : st === 'CALIBRATING' ? 'warn' : ''}`;
    const lv = app.levels.get(ch.id) || { level: 0, unacked: 0, last: null };
    const recent = app.eventlog.records.filter((r) => r.channelId === ch.id && r.severity !== 'info' && Date.now() - r.ts < 300000).length;
    const live = st === 'MONITORING' || st === 'CALIBRATING';
    this.el.className = `tile ${lv.level === 2 ? 'crit' : lv.level === 1 ? 'warn' : live ? '' : 'off'}${app.settings.data.ui.selectedChannelId === ch.id ? ' sel' : ''}${performance.now() - (app.flashes.get(ch.id) || -1e9) < 1600 ? ' flash' : ''}`;
    this.nLevel.textContent = LEVEL_NAME[lv.level]; this.nLevel.className = `state ${LEVEL_CLASS[lv.level]}`;
    this.nCount.textContent = String(recent);
    this.ackBtn.style.display = lv.unacked ? '' : 'none';
    this.ackBtn.textContent = `Acknowledge (${lv.unacked})`;
    this.nLast.replaceChildren();
    if (lv.last) this.nLast.append(h('b', null, typeLabel(lv.last.type)), ` ${fmtTime(lv.last.ts)} · ${lv.last.peakDb != null ? fmtDb(lv.last.peakDb) + ' dBFS · ' : ''}${lv.last.confidence != null ? Math.round(lv.last.confidence * 100) + '% conf' : lv.last.detail || ''}`);
    else this.nLast.textContent = live ? 'No abnormal events' : st === 'NO INPUT' ? 'This input is not present on the selected device' : '';
  }
  destroy() { /* no listeners to release */ }
}

/** Incident table. opts: { limit, compact, onSelect, feedback } */
export function incidentTable(app, records, opts = {}) {
  const rows = [...records].reverse().slice(0, opts.limit || 200);
  if (!rows.length) return h('div', { class: 'empty' }, 'No incidents recorded.');
  const head = ['Timestamp', 'Channel', 'Event', 'Peak', ...(opts.compact ? [] : ['RMS', 'Duration', 'Conf.', 'Region']), 'Status', ''];
  return h('div', { class: 'scroll', style: opts.maxH ? { maxHeight: opts.maxH } : null },
    h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, head.map((t, i) => h('th', { class: ['Peak', 'RMS', 'Duration', 'Conf.'].includes(t) ? 'num' : '' }, t)))),
      h('tbody', null, rows.map((r) => {
        const sc = SEV_CLASS[r.severity] || 'info';
        const tds = [
          h('td', { class: 'mono' }, fmtTime(r.ts)),
          h('td', null, r.channel),
          h('td', null, h('span', { class: `ty ${r.type}` }, typeLabel(r.type)), r.count && r.type === 'CRACKLE' ? h('span', { class: 'hint' }, ` ×${r.count}${r.foldedSnaps ? ` (+${r.foldedSnaps} snaps)` : ''}`) : null, r.ongoing ? h('span', { class: 'pill', style: { marginLeft: '6px' } }, 'ongoing') : null),
          h('td', { class: 'num' }, r.peakDb != null ? `${fmtDb(r.peakDb, 0)} dBFS` : '—'),
        ];
        if (!opts.compact) tds.push(
          h('td', { class: 'num' }, r.rmsDb != null ? `${fmtDb(r.rmsDb, 0)}` : '—'),
          h('td', { class: 'num' }, fmtDur(r.durationMs)),
          h('td', { class: 'num' }, r.confidence != null ? `${Math.round(r.confidence * 100)}%` : '—'),
          h('td', null, r.region || '—'));
        tds.push(h('td', null, h('span', { class: `sev ${sc}` }, r.severity.toUpperCase()), r.ack ? h('span', { class: 'hint' }, ' ack') : null));
        tds.push(h('td', null, opts.actions ? opts.actions(r) : null));
        const tr = h('tr', { class: `${r.ack ? 'acked' : 'unacked'} ${sc}`, onclick: () => opts.onSelect?.(r) }, tds);
        return tr;
      }))));
}

export function incidentActions(app, { feedback = false } = {}) {
  return (r) => h('div', { style: { display: 'flex', gap: '4px', alignItems: 'center' } },
    !r.ack && r.severity !== 'info' ? h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); app.acknowledge(r.id); } }, 'Ack') : null,
    r.excerptId ? h('button', { class: 'btn small', title: 'Replay captured audio (level-limited)', onclick: (e) => { e.stopPropagation(); app.replay(r); } }, '▶ Replay') : null,
    feedback && r.category === 'scp' ? feedbackSelect(app, r) : null);
}

export const FEEDBACK_NAMES = { valid_artifact: 'Valid artifact', normal_musical: 'Normal musical transient', false_positive: 'False positive', needs_review: 'Needs review' };
export function feedbackSelect(app, r) {
  const sel = h('select', { class: 'inp', style: { padding: '2px 4px', fontSize: '11.5px' }, onclick: (e) => e.stopPropagation(), title: 'Mark this event — thresholds adapt to your feedback' },
    h('option', { value: '' }, r.feedback ? FEEDBACK_NAMES[r.feedback] : 'Mark as…'),
    Object.entries(FEEDBACK_NAMES).map(([k, v]) => h('option', { value: k, selected: r.feedback === k }, v)));
  sel.onchange = () => { if (sel.value) toast(app.giveFeedback(r, sel.value), 'ok'); };
  return sel;
}

export function regionBars(regions) {
  const box = h('div', { class: 'regions' });
  const rows = (regions || []).map((r) => {
    const bar = h('i'), val = h('span', null, '—');
    box.append(h('div', { class: 'reg' }, h('span', null, r.name || r.id), h('div', { class: 'bar' }, bar), val));
    return { bar, val };
  });
  return { el: box, update(regs) { regs.forEach((r, i) => { if (!rows[i]) return; rows[i].bar.style.width = `${Math.min(100, r.pct).toFixed(1)}%`; rows[i].val.textContent = `${r.db <= -119 ? '−∞' : r.db.toFixed(0)} dB`; }); } };
}

/** Device picker + sample rate + Start/Stop. Used on the dashboard and in settings. */
export function captureControls(app) {
  const s = app.settings.data.audio;
  const box = h('div', { class: 'controls' });
  const render = () => {
    const devs = app.devices;
    const selDev = h('select', { class: 'inp', style: { minWidth: '260px' }, 'aria-label': 'Audio input device' },
      h('option', { value: '' }, devs.length ? 'System default input' : 'Press “Find devices” to list inputs'),
      devs.map((d) => h('option', { value: d.deviceId, selected: d.deviceId === s.deviceId }, d.label)));
    selDev.onchange = () => { const d = devs.find((x) => x.deviceId === selDev.value); app.settings.update((x) => { x.audio.deviceId = selDev.value; x.audio.deviceLabel = d?.label || ''; }); };
    const rate = select({ label: 'Sample rate', options: [[44100, '44.1 kHz'], [48000, '48 kHz']], value: s.sampleRate, onChange: (v) => app.settings.update((x) => { x.audio.sampleRate = +v; }) });
    const chs = select({ label: 'Input channels', options: [[1, 'Mono (1)'], [2, 'Stereo (2)']], value: s.channelCount, onChange: (v) => app.settings.update((x) => { x.audio.channelCount = +v; }) });
    const buf = select({ label: 'Analysis buffer', options: CHUNK_SIZES.map((n) => [n, `${n} frames`]), value: s.chunk, onChange: (v) => { app.settings.update((x) => { x.audio.chunk = +v; }); if (app.engine.running) app.engine.setChunk(+v); }, hint: 'Smaller = lower latency, more CPU' });
    const run = app.engine.state === 'running' || app.engine.state === 'recovering' || app.engine.state === 'starting';
    const find = h('button', { class: 'btn', onclick: async () => { await app.refreshDevices(true); render(); } }, 'Find devices');
    const go = h('button', { class: `btn ${run ? 'stop' : 'go'}`, onclick: () => (run ? app.stop() : app.start()) }, run ? '■ STOP MONITORING' : '▶ START MONITORING');
    box.replaceChildren(h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Audio input device'), selDev), find, rate, chs, buf, go);
  };
  render();
  return { el: box, render };
}
export { SYSTEM_ID };
