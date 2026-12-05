import { h, select, slider, toggle, toast, confirmDialog, download } from '../dom.js';
import { captureControls } from '../components.js';
import { defaultSettings } from '../../core/settings.js';

export default function settingsView(app) {
  const S = app.settings, D = () => S.data;
  const cap = captureControls(app);
  const num = (label, get, set, { min, max, step = 1, unit = '' }) => slider({ label, min, max, step, value: get(), unit, onInput: set });
  const sevOpts = [['critical', 'Critical'], ['warning', 'Warning']];
  const A = () => D().alerts;
  const alertSet = (fn) => { S.update((d) => fn(d.alerts)); app.applyAlerts(); };
  const intSet = (fn) => { S.update((d) => fn(d.integrity)); app.applyIntegrity(); };
  const storage = h('dl', { class: 'kv' });
  const renderStorage = async () => {
    const counts = {}; for (const k of ['events', 'excerpts', 'measurements', 'sessions', 'scans']) counts[k] = await app.store.count(k);
    let est = ''; try { const e = await navigator.storage?.estimate(); if (e) est = `${(e.usage / 1048576).toFixed(1)} MB of ${(e.quota / 1073741824).toFixed(1)} GB`; } catch { /* unsupported */ }
    storage.replaceChildren(...[['Backend', app.store.kind + (app.store.fallbackReason ? ` (fallback: ${app.store.fallbackReason})` : '')], ['Incidents', counts.events], ['Audio excerpts', counts.excerpts], ['Measurements', counts.measurements], ['Sessions', counts.sessions], ['RF scans', counts.scans], ['Browser storage used', est || 'n/a']].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, String(v))]));
  };
  renderStorage();
  const el = h('div', { class: 'page' },
    h('h2', null, 'System Settings'),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Audio input')), h('div', { class: 'body' }, cap.el,
      h('div', { class: 'controls', style: { marginTop: '12px' } },
        toggle({ label: 'Capture audio excerpts for incidents', checked: D().audio.excerpt.enabled, onChange: (v) => { S.update((d) => { d.audio.excerpt.enabled = v; }); app.engine.setExcerpt(D().audio.excerpt); } }),
        num('Pre-roll', () => D().audio.excerpt.preMs, (v) => { S.update((d) => { d.audio.excerpt.preMs = v; }); app.engine.setExcerpt(D().audio.excerpt); }, { min: 100, max: 1500, step: 50, unit: 'ms' }),
        num('Post-roll', () => D().audio.excerpt.postMs, (v) => { S.update((d) => { d.audio.excerpt.postMs = v; }); app.engine.setExcerpt(D().audio.excerpt); }, { min: 100, max: 1500, step: 50, unit: 'ms' }),
        num('Replay level', () => D().audio.replayGainDb, (v) => S.update((d) => { d.audio.replayGainDb = v; }), { min: -40, max: 0, unit: 'dB' })),
      h('p', { class: 'hint' }, 'Changing device, sample rate or channel count takes effect the next time monitoring starts. Analysis is always on the raw input; nothing here changes the audio path. Replay is level-limited by default so an artifact never blasts a headphone.'))),
    h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Alert severity')), h('div', { class: 'body' }, h('div', { class: 'controls' },
        ...['SNAP', 'POP', 'CRACKLE', 'UNKNOWN_TRANSIENT'].map((t) => select({ label: t.replace('_', ' '), options: sevOpts, value: A().severity[t], onChange: (v) => alertSet((a) => { a.severity[t] = v; }) })),
        num('Critical needs confidence ≥', () => A().minConfidenceCritical, (v) => alertSet((a) => { a.minConfidenceCritical = v; }), { min: 0.3, max: 0.95, step: 0.05 }),
        num('CRACKLE critical at count', () => A().crackleCriticalCount, (v) => alertSet((a) => { a.crackleCriticalCount = v; }), { min: 4, max: 40 }),
        num('Escalate after warnings', () => A().escalate.count, (v) => alertSet((a) => { a.escalate.count = v; }), { min: 2, max: 10 }),
        num('…within', () => A().escalate.windowMs / 1000, (v) => alertSet((a) => { a.escalate.windowMs = v * 1000; }), { min: 2, max: 60, unit: 's' }),
        toggle({ label: 'Latch alerts until acknowledged', checked: A().latch, onChange: (v) => alertSet((a) => { a.latch = v; }) })))),
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Alert sound')), h('div', { class: 'body' }, h('div', { class: 'controls' },
        toggle({ label: 'Audible alerts', checked: A().sound.enabled, onChange: (v) => alertSet((a) => { a.sound.enabled = v; }) }),
        toggle({ label: 'Critical only', checked: A().sound.criticalOnly, onChange: (v) => alertSet((a) => { a.sound.criticalOnly = v; }) }),
        num('Volume', () => A().sound.volume, (v) => alertSet((a) => { a.sound.volume = v; }), { min: 0.05, max: 1, step: 0.05 }),
        h('button', { class: 'btn', onclick: () => app.testSound('warning') }, 'Test warning'), h('button', { class: 'btn', onclick: () => app.testSound('critical') }, 'Test critical')),
        h('p', { class: 'hint' }, 'Silencing sound (top bar) mutes only the beeps. Detection and logging keep running. The sound plays on the system default output — keep it off any IEM feed.')))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Signal-integrity thresholds')), h('div', { class: 'body' }, h('div', { class: 'controls' },
      num('Silence below', () => D().integrity.silenceDb, (v) => intSet((i) => { i.silenceDb = v; }), { min: -100, max: -30, unit: 'dBFS' }),
      num('Min. dropout length', () => D().integrity.minDropoutMs, (v) => intSet((i) => { i.minDropoutMs = v; }), { min: 5, max: 500, unit: 'ms' }),
      num('Overload above', () => D().integrity.overloadDb, (v) => intSet((i) => { i.overloadDb = v; }), { min: -12, max: 0, step: 0.5, unit: 'dBFS' })),
      h('p', { class: 'hint' }, 'A dropout seen at the transmitter headphone output is a problem at that monitoring point. It does not by itself show that the RF link caused it. The detector separates sudden signal loss from silence that fades in; the calibration page suggests a silence level from your noise floor.'))),
    h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Storage')), h('div', { class: 'body' }, storage,
        h('div', { class: 'controls', style: { marginTop: '10px' } },
          h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog({ title: 'Delete all LYVN data?', body: 'This permanently removes every incident, audio excerpt, saved measurement, RF scan and session from this browser. Settings are kept.', confirm: 'Delete everything', danger: true, typed: 'DELETE' })) { await app.clearAllData(); renderStorage(); toast('All data deleted', 'ok'); } } }, 'Clear all data…'),
          h('button', { class: 'btn', onclick: () => download('lyvn-settings.json', JSON.stringify(D(), null, 2), 'application/json') }, 'Export settings'),
          h('button', { class: 'btn', onclick: async () => { if (await confirmDialog({ title: 'Reset all settings?', body: 'Channels, thresholds and calibration go back to defaults. Incident history is kept.', confirm: 'Reset', danger: true })) { S.update((d) => { Object.assign(d, defaultSettings()); }); app.alerts.setConfig(D().alerts); toast('Settings reset — reload to apply everywhere', 'ok'); } } }, 'Reset settings')))),
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'About LYVN')), h('div', { class: 'body hint' },
        h('p', null, 'LYVN analyses audio captured through the browser. Hardware path: XTUGA 2080 transmitter headphone output → Behringer UMC202HD → Windows PC.'),
        h('p', null, h('b', null, 'Limits: '), 'Audio monitoring shows what is present at the capture point. It cannot see RF, cannot prove what the bodypack receives, and cannot determine the physical cause of an artifact. The detector is validated on synthetic signals only until you calibrate and verify it against your own recordings. This is an analysis tool, not a replacement for the direct IEM monitoring path.'),
        h('p', null, 'Latency shown on the dashboard is analysis latency (buffer + processing), not zero.')))));
  const t = setInterval(() => { cap.render(); }, 4000);
  return { el, destroy() { clearInterval(t); } };
}
