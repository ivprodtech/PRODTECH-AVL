import { h, fmtDb, fmtHz, select, slider, toggle } from '../dom.js';
import { SpectrumChart, Waterfall } from '../charts.js';
import { regionBars } from '../components.js';
import { FREQ_REGIONS } from '../../dsp/spectrum.js';

export default function spectrumView(app) {
  const s = app.settings, A = () => s.data.analysis;
  const specCanvas = h('canvas', { class: 'view chart-lg' }), wfCanvas = h('canvas', { class: 'view chart-lg' });
  const a = A();
  const chart = new SpectrumChart(specCanvas, { fMin: a.fMin, fMax: a.fMax, dbMin: a.dbMin, dbMax: a.dbMax, scale: a.scale, showHold: a.hold, onRange: (lo, hi) => { s.update((d) => { d.analysis.fMin = lo; d.analysis.fMax = hi; }); wf.set({ fMin: lo, fMax: hi }); syncRange(); } });
  const wf = new Waterfall(wfCanvas, { fMin: a.fMin, fMax: a.fMax, scale: a.scale, seconds: a.waterfallSeconds, lo: a.waterfallRange[0], hi: a.waterfallRange[1] });
  let frozen = false;
  const sel = () => s.data.ui.selectedChannelId || s.data.channels[0]?.id;
  const set = (fn) => { s.update((d) => fn(d.analysis)); app.applyAnalysisSettings(); };
  const peak = h('b', { class: 'mono' }, '—'), peakAmp = h('b', { class: 'mono' }, '—'), binInfo = h('span', { class: 'hint mono' });
  const regs = regionBars(FREQ_REGIONS);
  const fMin = h('input', { class: 'inp mono', type: 'number', style: { width: '90px' }, min: 10, max: 24000 }), fMax = h('input', { class: 'inp mono', type: 'number', style: { width: '90px' }, min: 20, max: 24000 });
  const syncRange = () => { fMin.value = Math.round(A().fMin); fMax.value = Math.round(A().fMax); };
  const applyRange = () => { const lo = +fMin.value, hi = +fMax.value; if (lo >= 10 && hi > lo * 1.2) { chart.setRange(lo, hi); } };
  fMin.onchange = fMax.onchange = applyRange; syncRange();
  const chSel = select({ label: 'Channel', options: s.data.channels.map((c) => [c.id, c.name]), value: sel(), onChange: (v) => { s.update((d) => { d.ui.selectedChannelId = v; }); app.subscribe([v]); wf.clear(); chart.setData(null); } });
  const freeze = h('button', { class: 'btn', onclick: () => { frozen = !frozen; wf.freeze(frozen); freeze.classList.toggle('on', frozen); freeze.textContent = frozen ? '❚❚ Frozen — resume' : 'Freeze'; } }, 'Freeze');
  const sizes = [1024, 2048, 4096, 8192, 16384];
  const regBtns = FREQ_REGIONS.map((r) => h('button', { class: 'btn small', title: `Zoom to ${r.name}`, onclick: () => { chart.setRange(r.lo, r.hi); wf.set({ fMin: r.lo, fMax: r.hi }); syncRange(); } }, r.name));
  const el = h('div', { class: 'page' },
    h('h2', null, 'Audio Spectrum', h('small', null, 'Live FFT of the captured transmitter headphone output')),
    h('div', { class: 'card' }, h('div', { class: 'body' }, h('div', { class: 'controls' },
      chSel,
      select({ label: 'FFT size', options: sizes.map((n) => [n, `${n}`]), value: a.fftSize, onChange: (v) => set((x) => { x.fftSize = +v; }) }),
      select({ label: 'Window', options: [['hann', 'Hann'], ['blackman', 'Blackman'], ['blackman-harris', 'Blackman-Harris'], ['flattop', 'Flat-top (amplitude accurate)'], ['rectangular', 'Rectangular']], value: a.window, onChange: (v) => set((x) => { x.window = v; }) }),
      slider({ label: 'Averaging', min: 0, max: 0.95, step: 0.05, value: a.averaging, fmt: (v) => (v === 0 ? 'off' : v.toFixed(2)), onInput: (v) => set((x) => { x.averaging = v; }) }),
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Frequency axis'), h('div', { class: 'seg' }, ['log', 'lin'].map((k) => { const b = h('button', { class: a.scale === k ? 'on' : '', onclick: () => { s.update((d) => { d.analysis.scale = k; }); chart.set({ scale: k }); wf.set({ scale: k }); b.parentNode.childNodes.forEach((n) => n.classList.toggle('on', n === b)); } }, k === 'log' ? 'Logarithmic' : 'Linear'); return b; }))),
      toggle({ label: 'Peak hold', checked: a.hold, onChange: (v) => { s.update((d) => { d.analysis.hold = v; }); chart.set({ showHold: v }); } }),
      h('button', { class: 'btn small', onclick: () => app.engine.resetHold(sel()) }, 'Reset hold'),
      freeze)),
      h('div', { class: 'body', style: { paddingTop: 0 } }, h('div', { class: 'controls' }, h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Zoom (Hz)'), h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, fMin, '–', fMax)), h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Regions'), h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, regBtns, h('button', { class: 'btn small', onclick: () => { chart.setRange(20, 20000); wf.set({ fMin: 20, fMax: 20000 }); syncRange(); } }, 'Full'))), h('span', { class: 'hint' }, 'Mouse wheel zooms, drag pans, double-click resets.')))),
    h('div', { class: 'grid split' },
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'FFT spectrum'), h('span', { style: { flex: 1 } }), h('span', { class: 'hint' }, 'Peak'), peak, h('span', { class: 'hint' }, '·'), peakAmp, binInfo), h('div', { class: 'body' }, specCanvas)),
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Frequency distribution')), h('div', { class: 'body' }, regs.el))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Waterfall'), select({ label: '', options: [[5, '5 s'], [10, '10 s'], [20, '20 s'], [60, '60 s'], [120, '2 min']], value: a.waterfallSeconds, onChange: (v) => { s.update((d) => { d.analysis.waterfallSeconds = +v; }); wf.set({ seconds: +v }); } }), slider({ label: 'Floor', min: -130, max: -40, step: 5, value: a.waterfallRange[0], unit: 'dB', onInput: (v) => { s.update((d) => { d.analysis.waterfallRange[0] = v; }); wf.set({ lo: v }); } }), slider({ label: 'Ceiling', min: -60, max: 0, step: 5, value: a.waterfallRange[1], unit: 'dB', onInput: (v) => { s.update((d) => { d.analysis.waterfallRange[1] = v; }); wf.set({ hi: v }); } })), h('div', { class: 'body' }, wfCanvas, h('p', { class: 'hint' }, 'Frequency on X, time on Y (newest at top), colour = level. Hover to inspect any point.'))));
  app.subscribe([sel()].filter(Boolean));
  return {
    el,
    onFrame(m) {
      const c = m?.channels?.[sel()]?.spectrum; if (!c) return;
      binInfo.textContent = ` · ${c.fftSize} pt · ${c.binHz.toFixed(2)} Hz/bin`;
      if (frozen) return;
      chart.setData({ db: c.db, hold: c.hold, binHz: c.binHz, peakHz: c.peakHz, peakDb: c.peakDb, sampleRate: c.sampleRate });
      wf.push(c.db, c.binHz, c.sampleRate, m.t); regs.update(c.regions);
      peak.textContent = fmtHz(c.peakHz); peakAmp.textContent = `${fmtDb(c.peakDb)} dBFS`;
    },
    destroy() { chart.destroy(); wf.destroy(); },
  };
}
