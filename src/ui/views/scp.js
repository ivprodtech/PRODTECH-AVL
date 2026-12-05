import { h, fmtDb, select, slider, toggle, toast, confirmDialog } from '../dom.js';
import { incidentTable, incidentActions, feedbackSelect } from '../components.js';
import { DEFAULT_DETECTOR_CONFIG } from '../../dsp/transient.js';

const TYPES = [
  ['SNAP', 'Sudden, very short transient with a sharp amplitude change and broadband energy.'],
  ['CRACKLE', 'A run of short, irregular transient disturbances; the incident counts the individual events.'],
  ['POP', 'A prominent, low-frequency-weighted excursion that stands out from the local signal level.'],
  ['UNKNOWN_TRANSIENT', 'Abnormal but not confidently any of the above. Review it rather than trusting a guess.'],
];

export default function scpView(app) {
  const s = app.settings;
  const sel = () => s.data.ui.selectedChannelId || s.data.channels[0]?.id;
  const bars = {};
  const bar = (key, label, max, marks = []) => {
    const fill = h('i'), val = h('span', null, '—');
    const el = h('div', { class: 'dbar' }, fill, marks.map((m, i) => { const u = h('u', { class: m.cls || '' }); u.dataset.k = i; return u; }), val);
    bars[key] = { fill, val, max, el, marks, label };
    return h('div', null, h('div', { class: 'hint' }, label), el);
  };
  const live = h('div', { class: 'grid cols-2' },
    bar('dDb', 'Waveform discontinuity above local baseline (dB)', 50, [{ k: 'candidateDb' }, { k: 'snapDb', cls: 'c' }]),
    bar('hfDb', 'High-frequency burst above baseline (dB)', 40, [{ k: 'microHfDb' }, { k: 'snapHfDb', cls: 'c' }]),
    bar('impulsive', 'Impulsiveness (crest of 2nd difference)', 12, [{ k: 'impulsiveMin', cls: 'c' }]),
    bar('floor', 'Local noise floor (dBFS, −100…−40)', 60, []));
  const counters = h('div', { class: 'kpis' }), statsK = {};
  for (const [k, l] of [['candidates', 'Candidates examined'], ['suppressedMusical', 'Passed as musical'], ['SNAP', 'SNAP'], ['CRACKLE', 'CRACKLE'], ['POP', 'POP'], ['UNKNOWN_TRANSIENT', 'UNKNOWN']]) { const b = h('b', null, '0'); statsK[k] = b; counters.append(h('div', { class: 'kpi' }, h('small', null, l), b)); }
  const thresholdBox = h('div', { class: 'controls' });
  const D = (k) => app.effectiveDetector(sel())[k];
  const sl = (k, label, min, max, step, unit = 'dB') => slider({ label, min, max, step, value: D(k), unit, onInput: (v) => { app.patchDetector(sel(), { [k]: v }); updateMarks(); } });
  const renderThresholds = () => {
    thresholdBox.replaceChildren(
      sl('candidateDb', 'Candidate level', 6, 30, 0.5), sl('snapDb', 'SNAP discontinuity', 10, 45, 0.5), sl('snapHfDb', 'SNAP HF burst', 10, 40, 0.5), sl('microHfDb', 'Micro HF burst', 8, 30, 0.5),
      sl('strongDb', 'Strong override', 20, 50, 0.5), sl('snapMaxDurMs', 'SNAP max duration', 2, 20, 1, 'ms'), sl('musicalMinDurMs', 'Musical burst ≥', 6, 40, 1, 'ms'),
      sl('sustainGateDb', 'Sustain gate', 0, 12, 0.5), sl('popLfHfDb', 'POP LF/HF dominance', -6, 15, 0.5), sl('popLfDb', 'POP LF excursion', 3, 25, 0.5), sl('popExcursionDb', 'POP peak excursion', 4, 30, 1),
      slider({ label: 'Minimum confidence', min: 0.2, max: 0.9, step: 0.05, value: D('minConfidence'), onInput: (v) => app.patchDetector(sel(), { minConfidence: v }) }),
      slider({ label: 'CRACKLE min. events', min: 3, max: 10, step: 1, value: D('crackle').minCount, onInput: (v) => app.patchDetector(sel(), { crackle: { ...D('crackle'), minCount: v } }) }));
  };
  const updateMarks = () => { for (const b of Object.values(bars)) b.marks.forEach((m, i) => { b.el.querySelector(`u[data-k="${i}"]`).style.left = `${Math.min(100, D(m.k) / b.max * 100)}%`; }); };

  const chSel = select({ label: 'Channel', options: s.data.channels.map((c) => [c.id, c.name]), value: sel(), onChange: (v) => { s.update((d) => { d.ui.selectedChannelId = v; }); renderThresholds(); updateMarks(); renderCal(); } });
  // calibration
  const calBox = h('div');
  let calResult = null;
  const renderCal = () => {
    const id = sel(), calibrating = app.live?.channels?.[id]?.calibrating, c = s.channel(id);
    calBox.replaceChildren(...[
      h('p', { class: 'hint' }, 'Play normal programme material (the band, a representative rehearsal) with no known faults and capture 30–60 seconds. The detector learns how busy your normal signal is and raises its thresholds above it.'),
      h('div', { class: 'controls' },
        !calibrating ? h('button', { class: 'btn primary', disabled: !app.engine.running, onclick: () => { calResult = null; app.startCalibration(id); renderCal(); } }, '● Start calibration') : h('button', { class: 'btn stop', onclick: async () => { calResult = await app.finishCalibration(id); renderCal(); } }, '■ Finish & analyse'),
        h('button', { class: 'btn', onclick: async () => { if (await confirmDialog({ title: 'Reset thresholds?', body: 'Restore the default detection thresholds for this channel.', confirm: 'Reset', danger: true })) { app.resetDetector(id); renderThresholds(); updateMarks(); } } }, 'Reset to defaults'),
        c?.calibratedAt ? h('span', { class: 'pill' }, `calibrated ${new Date(c.calibratedAt).toLocaleString()}`) : h('span', { class: 'pill' }, 'default thresholds')),
      calibrating ? h('div', { class: 'note warn' }, 'Calibrating — events from this channel are still logged, but alerts keep their normal behaviour. Press Finish when you have enough material.') : null,
      calResult ? h('div', { class: 'note ok' },
        h('div', null, h('b', null, `Analysed ${calResult.analysedSeconds?.toFixed?.(0) ?? '?'} s`), ` · noise floor ${fmtDb(calResult.noiseFloorDb)} dBFS`),
        h('div', { class: 'mono' }, Object.entries(calResult.config).map(([k, v]) => `${k} ${typeof v === 'number' ? v : JSON.stringify(v)}`).join(' · ')),
        (calResult.notes || []).map((n) => h('div', null, '• ', n)),
        h('div', { class: 'controls', style: { marginTop: '8px' } }, h('button', { class: 'btn primary', onclick: () => { app.applyCalibration(id, calResult); toast('Calibration applied to this channel', 'ok'); calResult = null; renderThresholds(); updateMarks(); renderCal(); } }, 'Apply thresholds'), h('button', { class: 'btn', onclick: () => { calResult = null; renderCal(); } }, 'Discard'))) : null].filter(Boolean));
  };

  const recent = h('div');
  const renderRecent = () => recent.replaceChildren(incidentTable(app, app.eventlog.records.filter((r) => r.category === 'scp' && r.channelId === sel()), { limit: 15, maxH: '360px', actions: (r) => incidentActions(app, { feedback: true })(r) }));
  renderThresholds(); updateMarks(); renderCal(); renderRecent();

  const el = h('div', { class: 'page' },
    h('h2', null, 'Snap / Crackle / Pop Detection', h('small', null, 'Adaptive transient classifier with confidence scores')),
    h('div', { class: 'card' }, h('div', { class: 'body' }, h('div', { class: 'controls' }, chSel))),
    h('div', { class: 'grid cols-2' }, TYPES.map(([t, d]) => h('div', { class: 'kpi' }, h('small', null, h('span', { class: `ty ${t}` }, t.replace('_', ' '))), h('div', { class: 'sub', style: { marginTop: '4px' } }, d)))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Live detector state')), h('div', { class: 'body' }, live, h('div', { style: { height: '10px' } }), counters)),
    h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Calibration')), h('div', { class: 'body' }, calBox)),
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'How decisions are made')), h('div', { class: 'body hint' },
        h('p', null, 'A candidate must stand out from the ', h('i', null, 'local'), ' baseline (not one fixed level) in waveform discontinuity or high-frequency burst energy. It is then checked against musical behaviour: a long HF burst (drums, cymbals, consonants) or energy that continues afterwards is treated as music and ignored.'),
        h('p', null, 'Survivors are classified by duration, LF/HF balance, crest factor and repetition, and get a confidence score. If the evidence is mixed the label is UNKNOWN TRANSIENT rather than a guess.'),
        h('p', null, 'The detector reports an ', h('b', null, 'audio symptom'), ' at the capture point. It cannot tell you the physical cause (RF, cable, battery, interface, source).')))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Thresholds (this channel)'), h('span', { class: 'hint' }, 'Marked on the bars above. Higher = fewer detections.')), h('div', { class: 'body' }, thresholdBox)),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Recent detections — mark them to teach the detector'), h('span', { class: 'hint' }, 'Normal musical transient / false positive raise thresholds; Valid artifact keeps or tightens them.')), h('div', { class: 'body' }, recent)));
  return {
    el,
    onFrame(m) {
      const f = m?.channels?.[sel()]; if (!f) return;
      const L = f.live, set = (k, v, txt) => { const b = bars[k]; b.fill.style.width = `${Math.max(0, Math.min(100, v / b.max * 100))}%`; b.val.textContent = txt; };
      set('dDb', L.dDb, `${L.dDb.toFixed(1)} dB`); set('hfDb', L.hfDb, `${L.hfDb.toFixed(1)} dB`); set('impulsive', L.impulsive, L.impulsive.toFixed(1)); set('floor', L.noiseFloorDb + 100, `${fmtDb(L.noiseFloorDb)} dBFS`);
      for (const [k, b] of Object.entries(statsK)) { const v = f.stats[{ SNAP: 'snap', CRACKLE: 'crackle', POP: 'pop', UNKNOWN_TRANSIENT: 'unknown' }[k] ?? k]; if (v !== undefined) b.textContent = String(v); }
    },
    onLog() { renderRecent(); },
    destroy() {},
  };
}
