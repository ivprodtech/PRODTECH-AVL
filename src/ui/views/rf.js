import { h, fmtMHz, select, slider, toast, download } from '../dom.js';
import { CurveChart, Waterfall } from '../charts.js';
import { findPeaks, noiseFloor, compareScans, BAND_902_928 } from '../../rf/analysis.js';

export default function rfView(app) {
  let saved = [], cmpA = null, cmpB = null, url = 'http://127.0.0.1:8787/stream', occDb = 10;
  const spCanvas = h('canvas', { class: 'view chart-h' }), wfCanvas = h('canvas', { class: 'view chart-h' }), cmpCanvas = h('canvas', { class: 'view chart-sm' });
  const mhz = (x) => `${x}`;
  const chart = new CurveChart(spCanvas, { xScale: 'lin', xMin: 902, xMax: 928, yMin: -100, yMax: 0, yStep: 10, yUnit: 'dB', ticks: [], xFmt: mhz, cursorFmt: (x) => `${x.toFixed(3)} MHz`, empty: 'RF monitoring UNAVAILABLE' });
  const cmpChart = new CurveChart(cmpCanvas, { xScale: 'lin', xMin: 902, xMax: 928, yMin: -10, yMax: 10, yStep: 5, ticks: [], xFmt: mhz, cursorFmt: (x) => `${x.toFixed(3)} MHz`, empty: 'Select two saved scans to compare' });
  const wf = new Waterfall(wfCanvas, { scale: 'lin', origin: 0, qLo: -140, qHi: 40, lo: -90, hi: -20, unit: ' dB', fmtF: (f) => (f / 1e6).toFixed(f % 1e6 === 0 ? 0 : 2), seconds: 60 });
  const statusBox = h('div'), body = h('div'), peaksBox = h('div'), intBox = h('div'), savedBox = h('div');
  const ticksFor = (lo, hi) => { const step = (hi - lo) > 12 ? 2 : (hi - lo) > 4 ? 1 : 0.5, o = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) o.push(+v.toFixed(3)); return o; };
  let lastGrid = null;

  const connectUI = () => {
    const urlInp = h('input', { class: 'inp mono', value: url, style: { width: '260px' }, oninput: (e) => { url = e.target.value; } });
    const file = h('input', { type: 'file', accept: '.csv,.txt', style: { display: 'none' }, onchange: async (e) => { const f = e.target.files[0]; if (!f) return; const n = app.rfImport(await f.text()); toast(n ? `Imported ${n} sweeps (recorded data, shown as IMPORTED)` : 'No rtl_power sweeps found in that file', n ? 'ok' : 'error'); e.target.value = ''; } });
    return h('div', { class: 'controls' },
      h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Local scanner bridge'), urlInp),
      h('button', { class: 'btn primary', onclick: () => app.rfConnectBridge(url) }, 'Connect bridge'),
      h('button', { class: 'btn', onclick: () => file.click() }, 'Import rtl_power CSV…'), file,
      app.rf.provider ? h('button', { class: 'btn', onclick: () => app.rfDisconnect() }, 'Disconnect') : null);
  };

  const render = () => {
    const rf = app.rf, p = rf.provider;
    const live = rf.status === 'LIVE', imported = rf.status === 'IMPORTED';
    statusBox.replaceChildren(h('div', { class: 'controls' },
      h('span', { class: `chip ${live ? 'ok' : imported ? 'warn' : rf.status === 'ERROR' ? 'crit' : 'off'}` }, h('span', { class: 'dot' }), `RF ${rf.status}`),
      p ? h('span', { class: 'hint' }, `${p.name}${p.info?.device ? ` · ${p.info.device}` : ''}${p.info?.unit ? ` · ${p.info.unit}` : ''}${p.error ? ` · ${p.error}` : ''}`) : null,
      rf.acc ? h('span', { class: 'hint mono' }, `${rf.acc.sweeps} sweeps · ${fmtMHz(rf.acc.startHz)}–${fmtMHz(rf.acc.stopHz)} MHz · ${(rf.acc.stepHz / 1e3).toFixed(1)} kHz/bin`) : null),
      connectUI());
    body.style.display = rf.acc ? '' : 'none';
    unavail.style.display = rf.acc ? 'none' : '';
    if (rf.acc) { saveBtn.disabled = false; }
  };
  const unavail = h('div', { class: 'card' }, h('div', { class: 'unavail' }, h('b', { class: 'big' }, 'UNAVAILABLE'),
    h('div', null, 'No RF scanner is connected, so LYVN shows no RF data. It will never invent measurements.'),
    h('div', { class: 'hint', style: { maxWidth: '640px', textAlign: 'left' } },
      h('p', null, 'The Behringer UMC202HD is an audio interface and cannot scan RF. To see the 902–928 MHz band you need a real scanner:'),
      h('ol', null, h('li', null, 'RTL-SDR dongle (covers 902–928 MHz) + the free ', h('code', null, 'rtl_power'), ' tool, run through ', h('code', null, 'npm run rf-bridge'), ' on the same PC, then press Connect bridge.'), h('li', null, 'Any other scanner that can write rtl_power-style CSV (use Import to view recordings), or add a provider in ', h('code', null, 'src/rf/scanner.js'), '.')),
      h('p', null, 'Regulatory note: monitoring is receive-only. LYVN does not pick or recommend transmit frequencies; check your local spectrum rules and the equipment’s authorization before changing any transmitter frequency.'))));

  const saveBtn = h('button', { class: 'btn primary', disabled: true, onclick: async () => { const s = await app.rfSaveScan(`Scan ${new Date().toLocaleString()}`); if (s) toast('Scan saved', 'ok'); } }, 'Save scan');
  const resetBtn = h('button', { class: 'btn', onclick: () => { app.rf.acc?.reset(); wf.clear(); } }, 'Reset hold / averages');
  const analysis = () => {
    const acc = app.rf.acc; if (!acc) return;
    acc.occupancyDb = occDb;
    const live = acc.live, floor = noiseFloor(live), peaks = findPeaks(live, acc.startHz, acc.stepHz, { thresholdDb: 10 });
    peaksBox.replaceChildren(peaks.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Frequency (MHz)', 'Level (dB)', 'Above floor'].map((t) => h('th', null, t)))), h('tbody', null, peaks.map((p) => h('tr', null, h('td', { class: 'mono' }, fmtMHz(p.hz)), h('td', { class: 'num' }, p.db.toFixed(1)), h('td', { class: 'num' }, `+${p.aboveFloorDb.toFixed(1)} dB`))))) : h('div', { class: 'empty' }, 'No peaks above the noise floor in the latest sweep.'));
    const regs = acc.interferenceRegions();
    intBox.replaceChildren(regs.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Region (MHz)', 'Peak', 'Occupancy', 'Above floor'].map((t) => h('th', null, t)))), h('tbody', null, regs.map((r) => h('tr', null, h('td', { class: 'mono' }, `${fmtMHz(r.loHz)} – ${fmtMHz(r.hiHz)}`), h('td', { class: 'num' }, r.peakDb.toFixed(1)), h('td', { class: 'num' }, `${Math.round(r.maxOccupancy * 100)}%`), h('td', { class: 'num' }, `+${r.aboveFloorDb.toFixed(0)} dB`))))) : h('div', { class: 'empty' }, 'No occupied or elevated regions found yet.'));
    return floor;
  };
  const draw = () => {
    const acc = app.rf.acc; if (!acc) { chart.setSeries([]); return; }
    const x = Float64Array.from({ length: acc.bins }, (_, i) => (acc.startHz + i * acc.stepHz) / 1e6);
    const floor = noiseFloor(acc.live);
    const vals = [...acc.maxHold].filter(Number.isFinite), lo = Math.floor((Math.min(floor - 10, ...vals.slice(0, 1)) ) / 10) * 10, hi = Math.ceil((Math.max(...vals)) / 10) * 10 + 10;
    if (!lastGrid || lastGrid.lo !== acc.startHz || lastGrid.hi !== acc.stopHz) { lastGrid = { lo: acc.startHz, hi: acc.stopHz }; chart.set({ xMin: acc.startHz / 1e6, xMax: acc.stopHz / 1e6, ticks: ticksFor(acc.startHz / 1e6, acc.stopHz / 1e6) }); cmpChart.set({ xMin: acc.startHz / 1e6, xMax: acc.stopHz / 1e6, ticks: ticksFor(acc.startHz / 1e6, acc.stopHz / 1e6) }); wf.set({ fMin: acc.startHz, fMax: acc.stopHz, origin: acc.startHz }); }
    chart.set({ yMin: Math.max(-140, lo), yMax: hi });
    const avg = acc.average(), occ = acc.occupancy();
    chart.setSeries([
      { x, y: acc.maxHold, color: 'rgba(255,176,32,0.9)', label: 'Max hold', width: 1, dash: [3, 2] },
      { x, y: avg, color: '#6aa8ff', label: 'Average', width: 1.2 },
      { x, y: acc.live, color: '#2ad4f5', label: 'Live', width: 1.6 },
      { x, y: new Float32Array(acc.bins).fill(floor), color: 'rgba(125,138,160,0.7)', label: 'Noise floor', width: 1, dash: [6, 4] },
    ]);
  };
  let frames = 0;
  const sweepOff = app.on('rfsweep', (e) => { const f = e.detail; wf.push(f.power, f.stepHz, 0, f.t); if (++frames % 2 === 0) { draw(); analysis(); } });
  const rfOff = app.on('rf', () => { render(); draw(); analysis(); });

  const loadSaved = async () => { saved = await app.rfScans(); renderSaved(); };
  const renderSaved = () => {
    savedBox.replaceChildren(saved.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['A', 'B', 'Label', 'Date', 'Source', 'Sweeps', 'Band', ''].map((t) => h('th', null, t)))),
      h('tbody', null, saved.map((m) => h('tr', null,
        h('td', null, h('input', { type: 'radio', name: 'rA', checked: cmpA === m.id, onchange: () => { cmpA = m.id; diff(); } })), h('td', null, h('input', { type: 'radio', name: 'rB', checked: cmpB === m.id, onchange: () => { cmpB = m.id; diff(); } })),
        h('td', null, m.label), h('td', { class: 'mono' }, new Date(m.createdAt).toLocaleString()), h('td', null, m.source), h('td', { class: 'num' }, m.sweeps), h('td', { class: 'mono' }, `${fmtMHz(m.startHz)}–${fmtMHz(m.stopHz)}`),
        h('td', null, h('button', { class: 'btn small', onclick: () => download(`lyvn-scan-${m.id}.json`, JSON.stringify(m), 'application/json') }, 'JSON'), ' ', h('button', { class: 'btn small danger', onclick: () => app.rfDeleteScan(m.id) }, 'Delete')))))) : h('div', { class: 'empty' }, 'No saved scans.'));
  };
  const diff = () => {
    const A = saved.find((m) => m.id === cmpA), B = saved.find((m) => m.id === cmpB); if (!A || !B) return cmpChart.setSeries([]);
    const d = compareScans(A, B); if (!d.overlap) { toast('The two scans do not overlap in frequency.', 'warn'); return; }
    cmpChart.setSeries([{ x: Float64Array.from(d.diff, (_, i) => (d.startHz + i * d.stepHz) / 1e6), y: Float32Array.from(d.diff, (v) => (v == null ? NaN : v)), color: '#ff7b86', label: 'B − A', width: 1.6 }]);
  };
  const offScans = app.on('rfscans', loadSaved); loadSaved(); render(); draw(); analysis();

  const el = h('div', { class: 'page' },
    h('h2', null, 'RF Spectrum', h('small', null, `${BAND_902_928.label} — separate from the audio FFT`)),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Scanner')), h('div', { class: 'body' }, statusBox)),
    unavail,
    h('div', { style: { display: 'contents' } }, body),
  );
  body.append(
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Live RF spectrum'), h('span', { style: { flex: 1 } }), saveBtn, resetBtn), h('div', { class: 'body' }, spCanvas,
      h('div', { class: 'legend', style: { marginTop: '6px' } }, [['#2ad4f5', 'Live'], ['#6aa8ff', 'Average'], ['#ffb020', 'Max hold'], ['#7d8aa0', 'Noise floor']].map(([c, t]) => h('span', null, h('i', { style: { background: c } }), t)), h('span', null, 'Levels are relative dB unless the scanner is calibrated to dBm.')))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'RF waterfall')), h('div', { class: 'body' }, wfCanvas)),
    h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Detected RF peaks')), h('div', { class: 'body' }, peaksBox)),
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Frequency occupancy & possible interference'), slider({ label: 'Occupied when above floor by', min: 5, max: 25, step: 1, value: occDb, unit: 'dB', onInput: (v) => { occDb = v; } })), h('div', { class: 'body' }, intBox, h('p', { class: 'hint' }, 'Regions that are repeatedly occupied or elevated are flagged as possible interference. They may also be legitimate transmitters (including your own).')))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Scan history & comparison')), h('div', { class: 'body' }, savedBox, h('div', { style: { marginTop: '10px' } }, cmpCanvas))));
  return { el, destroy() { sweepOff(); rfOff(); offScans(); chart.destroy(); cmpChart.destroy(); wf.destroy(); } };
}
