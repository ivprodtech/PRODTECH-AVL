import { h, fmtHz, select, slider, toast, download, confirmDialog } from '../dom.js';
import { CurveChart } from '../charts.js';
import { STIMULI, deviationStats, compareCurves, curveToCSV, serializeMeasurement, deserializeMeasurement } from '../../dsp/freqresponse.js';
import { MeasurementRunner } from '../../core/measure.js';
import { Player } from '../../audio/player.js';
import { newId } from '../../core/eventlog.js';

const COLORS = ['#2ad4f5', '#ffb020', '#b6a6ff', '#31d27c', '#ff7b86', '#6aa8ff'];

export default function freqResponseView(app) {
  const s = app.settings, ch = s.data.channels;
  const cfg = { kind: 'log-sweep', seconds: 10, level: -20, measId: ch[0]?.id, refId: ch[1]?.id, refMode: 'channel', smoothing: 6, normalize: '1k', outGain: 0 };
  let current = null, lastCap = null, storedRef = null, saved = [], overlay = new Set(), cmpA = null, cmpB = null, kindForStored = null;
  const canvas = h('canvas', { class: 'view chart-lg' }), diffCanvas = h('canvas', { class: 'view chart-sm' });
  const chart = new CurveChart(canvas, { yMin: -20, yMax: 10, empty: 'Run a measurement to see the response' });
  const diffChart = new CurveChart(diffCanvas, { yMin: -6, yMax: 6, yStep: 2, empty: 'Select two saved measurements to compare' });
  const status = h('div', { class: 'hint' }), prog = h('progress', { max: 1, value: 0, style: { width: '100%', display: 'none' } });
  const stats = h('div'), warns = h('div'), savedBox = h('div'), diffInfo = h('div', { class: 'hint' });
  const run = h('button', { class: 'btn go' }, '▶ Run measurement'), cancel = h('button', { class: 'btn', disabled: true }, 'Cancel'), capRef = h('button', { class: 'btn' }, 'Capture loopback reference');
  const runner = app.runner;

  const chOpts = () => ch.map((c) => [c.id, c.name]);
  const controls = h('div');
  const renderControls = () => {
    controls.replaceChildren(h('div', { class: 'controls' },
      select({ label: 'Test signal', options: STIMULI.map((x) => [x.id, x.name]), value: cfg.kind, onChange: (v) => { cfg.kind = v; } }),
      select({ label: 'Duration', options: [[5, '5 s'], [10, '10 s'], [20, '20 s'], [30, '30 s']], value: cfg.seconds, onChange: (v) => { cfg.seconds = +v; } }),
      slider({ label: 'Stimulus level', min: -50, max: -6, step: 1, value: cfg.level, unit: 'dBFS', onInput: (v) => { cfg.level = v; } }),
      select({ label: 'Measured channel (transmitter headphone out)', options: chOpts(), value: cfg.measId, onChange: (v) => { cfg.measId = v; } }),
      select({ label: 'Reference', options: [['channel', 'Simultaneous capture (second input)'], ['stored', 'Stored loopback capture'], ['digital', 'Digital stimulus (no interface correction)']], value: cfg.refMode, onChange: (v) => { cfg.refMode = v; renderControls(); } }),
      cfg.refMode === 'channel' ? select({ label: 'Reference channel (before transmitter)', options: chOpts(), value: cfg.refId, onChange: (v) => { cfg.refId = v; } }) : null,
      select({ label: 'Smoothing', options: [[3, '1/3 octave'], [6, '1/6 octave'], [12, '1/12 octave'], [24, '1/24 octave']], value: cfg.smoothing, onChange: (v) => { cfg.smoothing = +v; if (lastCap) compute(); } }),
      select({ label: 'Normalise', options: [['1k', 'to 1 kHz'], ['mean', 'to mean 100 Hz–10 kHz'], ['none', 'none (absolute gain)']], value: cfg.normalize, onChange: (v) => { cfg.normalize = v; if (lastCap) compute(); } }),
      Player.canSelectOutput ? h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'Test-signal output'), h('select', { class: 'inp', id: 'outsel', onchange: (e) => app.player.setSink(e.target.value) }, h('option', { value: '' }, 'System default'))) : null,
      slider({ label: 'Output trim', min: -30, max: 0, step: 1, value: cfg.outGain, unit: 'dB', onInput: (v) => { cfg.outGain = v; } })),
      h('div', { class: 'controls', style: { marginTop: '10px' } }, cfg.refMode === 'stored' ? capRef : null, run, cancel), prog, status);
    if (Player.canSelectOutput) Player.outputDevices().then((d) => { const o = controls.querySelector('#outsel'); if (o) d.forEach((x) => o.append(h('option', { value: x.deviceId }, x.label))); }).catch(() => {});
  };

  const needLive = () => { if (!app.engine.running) { toast('Start monitoring first — the measurement records through the live audio input.', 'warn'); return false; } return true; };
  const safety = async () => confirmDialog({ title: 'Before the test signal plays', body: h('div', null, h('p', null, 'The test signal sweeps 20 Hz–20 kHz and will come out of the selected output device.'), h('p', null, h('b', null, 'Take the in-ear monitors out or unplug the bodypack headphones.'), ' Start with the output trim low and raise it only if the capture is too quiet. Safe level into the XTUGA input is a line-level signal at roughly −20 dBFS.')), confirm: 'Play test signal' });
  const progress = (p) => { prog.value = p; };
  const busy = (b) => { run.disabled = b; capRef.disabled = b; cancel.disabled = !b; prog.style.display = b ? '' : 'none'; };

  async function capture(ids) {
    busy(true); status.textContent = 'Playing and recording…';
    try { return await runner.capture({ kind: cfg.kind, seconds: cfg.seconds, level: cfg.level, recordIds: ids, outputGainDb: cfg.outGain, onProgress: progress }); }
    finally { busy(false); }
  }
  capRef.onclick = async () => {
    if (!needLive() || !(await safety())) return;
    try { const cap = await capture([cfg.measId]); storedRef = cap.captures[cfg.measId]; kindForStored = cfg.kind; status.textContent = 'Loopback reference stored. Now connect the transmitter path and press Run measurement.'; toast('Reference captured', 'ok'); }
    catch (e) { status.textContent = e.message; toast(e.message, 'error'); }
  };
  run.onclick = async () => {
    if (!needLive()) return;
    if (cfg.refMode === 'channel' && cfg.refId === cfg.measId) { toast('Choose two different channels for simultaneous capture.', 'warn'); return; }
    if (cfg.refMode === 'stored' && (!storedRef || kindForStored !== cfg.kind)) { toast('Capture a loopback reference with this same test signal first.', 'warn'); return; }
    if (!(await safety())) return;
    try { lastCap = await capture(cfg.refMode === 'channel' ? [cfg.measId, cfg.refId] : [cfg.measId]); compute(); }
    catch (e) { status.textContent = e.message; toast(e.message, 'error'); }
  };
  cancel.onclick = () => runner.cancel();

  function compute() {
    try {
      const r = MeasurementRunner.compute({ cap: lastCap, kind: cfg.kind, measId: cfg.measId, refMode: cfg.refMode, refId: cfg.refId, stored: storedRef, smoothingOct: cfg.smoothing, normalize: cfg.normalize });
      current = { r, meta: { id: newId('M'), createdAt: Date.now(), name: '', stimulus: cfg.kind, refMode: cfg.refMode, level: cfg.level, channel: ch.find((c) => c.id === cfg.measId)?.name, device: app.engine.info?.deviceLabel || '', session: app.session?.id || null } };
      status.textContent = `Done — delay ${r.delayMs.toFixed(2)} ms, ${r.segments} averages.`;
      render();
    } catch (e) { status.textContent = e.message; toast(e.message, 'error'); }
  }

  const render = () => {
    const series = [];
    if (current) series.push({ x: current.r.freqs, y: current.r.magDb, color: COLORS[0], label: 'Current', width: 2 });
    let i = 1; for (const m of saved) if (overlay.has(m.id)) { const d = deserializeMeasurement(m); series.push({ x: d.freqs, y: d.magDb, color: COLORS[i++ % COLORS.length], label: m.name || m.channel, width: 1.4 }); }
    chart.setSeries(series, { regions: [] });
    stats.replaceChildren(); warns.replaceChildren();
    if (current) {
      const st = deviationStats(current.r), r = current.r;
      stats.append(h('div', { class: 'grid cols-2' },
        h('dl', { class: 'kv' }, ...[['Gain at 1 kHz (raw)', `${r.gainAt1kDb?.toFixed(2)} dB`], ['Max deviation', `${st.maxDb.toFixed(1)} dB @ ${fmtHz(st.maxHz)}`], ['Min deviation', `${st.minDb.toFixed(1)} dB @ ${fmtHz(st.minHz)}`], ['RMS deviation', `${st.rmsDb?.toFixed(2)} dB`], ['−3 dB low corner', st.lowCornerHz ? fmtHz(st.lowCornerHz) : 'below 20 Hz'], ['−3 dB high corner', st.highCornerHz ? fmtHz(st.highCornerHz) : 'above 20 kHz'], ['Alignment delay', `${r.delayMs.toFixed(2)} ms`], ['Capture peak', `${r.measPeakDb.toFixed(1)} dBFS`]].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
        h('div', null, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Band', 'Mean deviation'].map((t) => h('th', null, t)))), h('tbody', null, st.bands.map((b) => h('tr', null, h('td', null, `${b.name} (${fmtHz(b.lo)}–${fmtHz(b.hi)})`), h('td', { class: 'num' }, b.meanDb == null ? '—' : `${b.meanDb > 0 ? '+' : ''}${b.meanDb.toFixed(1)} dB`))))))));
      for (const w of r.warnings) warns.append(h('div', { class: 'note warn' }, w));
      warns.append(h('div', { class: 'note' }, 'This is the response between the two capture points, including the audio interface and the transmitter’s headphone-output stage. It does not measure the RF link or the bodypack receiver.'));
    }
    saveRow.style.display = current ? '' : 'none';
  };

  const nameInp = h('input', { class: 'inp', placeholder: 'Name (e.g. “Sound check, Sat”)' });
  const saveRow = h('div', { class: 'controls', style: { display: 'none', marginTop: '8px' } }, nameInp,
    h('button', { class: 'btn primary', onclick: async () => { const m = serializeMeasurement(current.r, { ...current.meta, name: nameInp.value.trim() || `${current.meta.channel} ${new Date().toLocaleString()}` }); await app.saveMeasurement(m); nameInp.value = ''; toast('Measurement saved', 'ok'); } }, 'Save measurement'),
    h('button', { class: 'btn', onclick: () => download(`lyvn-response-${Date.now()}.csv`, curveToCSV(current.r), 'text/csv') }, 'Export CSV'),
    h('button', { class: 'btn', onclick: () => download(`lyvn-response-${Date.now()}.json`, JSON.stringify(serializeMeasurement(current.r, current.meta), null, 2), 'application/json') }, 'Export JSON'));

  const renderSaved = () => {
    savedBox.replaceChildren();
    if (!saved.length) { savedBox.append(h('div', { class: 'empty' }, 'No saved measurements.')); return; }
    savedBox.append(h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Overlay', 'A', 'B', 'Name', 'Date', 'Signal', 'Ref.', ''].map((t) => h('th', null, t)))),
      h('tbody', null, saved.map((m) => h('tr', null,
        h('td', null, h('input', { type: 'checkbox', checked: overlay.has(m.id), onchange: (e) => { e.target.checked ? overlay.add(m.id) : overlay.delete(m.id); render(); } })),
        h('td', null, h('input', { type: 'radio', name: 'cmpA', checked: cmpA === m.id, onchange: () => { cmpA = m.id; diff(); } })),
        h('td', null, h('input', { type: 'radio', name: 'cmpB', checked: cmpB === m.id, onchange: () => { cmpB = m.id; diff(); } })),
        h('td', null, m.name), h('td', { class: 'mono' }, new Date(m.createdAt).toLocaleString()), h('td', null, m.stimulus), h('td', null, m.refMode),
        h('td', null, h('button', { class: 'btn small', onclick: () => download(`${(m.name || 'response').replace(/\W+/g, '_')}.csv`, curveToCSV(deserializeMeasurement(m)), 'text/csv') }, 'CSV'), ' ', h('button', { class: 'btn small danger', onclick: async () => { await app.deleteMeasurement(m.id); } }, 'Delete')))))));
  };
  const diff = () => {
    const A = saved.find((m) => m.id === cmpA), B = saved.find((m) => m.id === cmpB);
    if (!A || !B) { diffChart.setSeries([]); diffInfo.textContent = ''; return; }
    const d = compareCurves(deserializeMeasurement(A), deserializeMeasurement(B));
    diffChart.setSeries([{ x: d.freqs, y: d.diffDb, color: '#ff7b86', label: 'B − A', width: 2 }]);
    diffInfo.textContent = `B − A: max |difference| ${d.maxAbsDb.toFixed(2)} dB, RMS ${d.rmsDb?.toFixed(2)} dB. Differences below ~1 dB are usually within normal measurement repeatability.`;
  };
  const load = async () => { saved = await app.listMeasurements(); renderSaved(); render(); diff(); };
  const off = app.on('measurements', load); load(); renderControls();

  const el = h('div', { class: 'page' },
    h('h2', null, 'Frequency Response', h('small', null, 'Reference-vs-measured transfer function — separate from the live FFT')),
    h('div', { class: 'note' }, h('b', null, 'Wiring for a simultaneous measurement: '), 'UMC202HD output → splitter → (a) XTUGA transmitter audio input and (b) UMC202HD input 2 (reference). XTUGA headphone output → UMC202HD input 1 (measured). Assign the two inputs to channels on the Channel Monitoring page. Without a second input, use a stored loopback reference or the digital stimulus (these cannot correct for the interface’s own response).'),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Measurement setup')), h('div', { class: 'body' }, controls)),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Response curve (dB re reference)')), h('div', { class: 'body' }, canvas, saveRow, warns)),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Gain deviation')), h('div', { class: 'body' }, stats, !current ? h('div', { class: 'hint' }, 'Statistics appear after a measurement.') : null)),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Saved measurements & session comparison')), h('div', { class: 'body' }, savedBox, h('div', { style: { marginTop: '10px' } }, diffCanvas, diffInfo))));
  return { el, destroy() { off(); chart.destroy(); diffChart.destroy(); runner.busy && runner.cancel(); } };
}
