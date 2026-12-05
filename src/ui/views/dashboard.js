import { h, fmtDb, fmtClock } from '../dom.js';
import { SpectrumChart, Waterfall } from '../charts.js';
import { ChannelTile, incidentTable, incidentActions, regionBars, captureControls } from '../components.js';
import { FREQ_REGIONS } from '../../dsp/spectrum.js';
import { LEVEL_NAME } from '../../core/alerts.js';

export default function dashboard(app) {
  const s = app.settings;
  const kp = (label) => { const b = h('b', null, '—'), sub = h('div', { class: 'sub' }); const el = h('div', { class: 'kpi' }, h('small', null, label), b, sub); return { el, b, sub, set(v, subtxt = '', cls = '') { b.textContent = v; sub.textContent = subtxt; el.className = `kpi ${cls}`; } }; };
  const K = { sys: kp('System status'), input: kp('Audio input'), chans: kp('Active channels'), rate: kp('Sample rate'), dev: kp('Input device'), load: kp('Processing load'), inc: kp('Incidents (all)'), alert: kp('Alert status'), up: kp('Monitoring uptime') };
  const alertBar = h('div');
  const tilesBox = h('div', { class: 'tiles' });
  let tiles = [];
  const buildTiles = () => {
    tiles.forEach((t) => t.destroy()); tilesBox.replaceChildren();
    tiles = s.data.channels.map((ch) => { const t = new ChannelTile(app, ch, { onSelect: (id) => { s.update((d) => { d.ui.selectedChannelId = id; }); selectCh(); tiles.forEach((x) => x.refresh()); } }); tilesBox.append(t.el); return t; });
    if (!tiles.length) tilesBox.append(h('div', { class: 'empty' }, 'No channels configured. Add one under Channel Monitoring.'));
  };
  const selId = () => s.data.ui.selectedChannelId || s.data.channels[0]?.id;
  const specCanvas = h('canvas', { class: 'view chart-h' }), wfCanvas = h('canvas', { class: 'view chart-sm' });
  const a = s.data.analysis;
  const chart = new SpectrumChart(specCanvas, { fMin: a.fMin, fMax: a.fMax, scale: a.scale, showHold: a.hold });
  const wf = new Waterfall(wfCanvas, { fMin: a.fMin, fMax: a.fMax, scale: a.scale, seconds: a.waterfallSeconds, lo: a.waterfallRange[0], hi: a.waterfallRange[1] });
  const chName = h('span', { class: 'pill' }), peakTxt = h('span', { class: 'mono' }, '—');
  const regs = regionBars(FREQ_REGIONS);
  const selectCh = () => { app.subscribe([selId()].filter(Boolean)); chName.textContent = s.channel(selId())?.name || '—'; wf.clear(); chart.setData(null); };
  const incBox = h('div'), diag = h('dl', { class: 'kv' });
  const capture = captureControls(app);
  const capCard = h('div', { class: 'card' }, h('header', null, h('h3', null, 'Audio capture')), h('div', { class: 'body' }, capture.el,
    h('p', { class: 'hint', style: { margin: '8px 0 0' } }, 'Choose the Behringer UMC202HD (the XTUGA transmitter headphone output feeds its input). Capture is raw: AGC, echo cancellation and noise suppression are requested off. Start monitoring needs one click so the browser can grant audio access.')));

  const renderInc = () => { incBox.replaceChildren(incidentTable(app, app.eventlog.records.filter((r) => r.severity !== 'info' || r.category === 'system'), { limit: 12, compact: false, maxH: '330px', actions: incidentActions(app) })); };
  const renderTop = () => {
    const eng = app.engine, st = eng.state, running = eng.running, info = eng.info;
    const lvl = app.overallLevel, counts = app.eventlog.counts(app.session?.startedAt || 0);
    K.sys.set(st === 'recovering' ? 'DEVICE LOST' : running ? LEVEL_NAME[lvl] : 'OFFLINE', running ? 'monitoring' : st === 'error' ? 'see message' : 'not monitoring', running ? ['ok', 'warn', 'crit'][lvl] : st === 'recovering' ? 'crit' : '');
    K.input.set(running ? 'CAPTURING' : st === 'recovering' ? 'RECONNECTING' : st === 'starting' ? 'STARTING' : st === 'error' ? 'ERROR' : 'INACTIVE', running ? `${info.inputChannels} ch · ${info.chunk} fr buffer` : eng.error || '', running ? 'ok' : st === 'error' || st === 'recovering' ? 'crit' : '');
    const active = s.data.channels.filter((c) => app.channelStatus(c) === 'MONITORING').length;
    K.chans.set(`${active} / ${s.data.channels.length}`, active ? 'receiving live audio' : 'none active');
    K.rate.set(running ? `${(info.sampleRate / 1000).toFixed(1)} kHz` : '—', info?.resampled ? `device ${info.trackRate} Hz → resampled` : running ? 'native' : '');
    K.dev.set(running ? info.deviceLabel.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/i, '') : (s.data.audio.deviceLabel || 'not selected'));
    K.dev.b.style.fontSize = '12px'; K.dev.b.title = K.dev.b.textContent;
    const p = app.perf; K.load.set(running ? `${(p.load * 100).toFixed(1)} %` : '—', running ? `${p.procMs.toFixed(2)} ms / ${p.chunkMs.toFixed(1)} ms chunk` : '', running && p.load > 0.6 ? 'crit' : running && p.load > 0.3 ? 'warn' : running ? 'ok' : '');
    K.inc.set(String(counts.total), `${counts.critical} critical · ${counts.warning} warning`);
    K.alert.set(app.unacked ? `${app.unacked} UNACKED` : 'CLEAR', app.alerts.silenced ? 'sound silenced' : 'sound armed', app.unacked ? (lvl === 2 ? 'crit' : 'warn') : 'ok');
    K.up.set(app.session ? fmtClock(app.uptimeMs) : '00:00:00');
    alertBar.replaceChildren();
    if (app.unacked && app.overallLevel === 2) alertBar.append(h('div', { class: 'alertbar' }, h('b', null, 'CRITICAL'), h('span', null, `${app.unacked} unacknowledged incident${app.unacked > 1 ? 's' : ''}`), h('span', { style: { flex: 1 } }), h('button', { class: 'btn', onclick: () => app.acknowledgeAll() }, 'Acknowledge all'), h('button', { class: `btn ${app.alerts.silenced ? 'on' : ''}`, onclick: () => { app.silence(!app.alerts.silenced); renderTop(); } }, app.alerts.silenced ? 'Sound silenced' : 'Silence sound')));
    diag.replaceChildren(...[
      ['Capture', running ? 'active' : st], ['Audio context', eng.ctx?.state || '—'], ['Chunk latency', running ? `${info.chunkMs.toFixed(1)} ms` : '—'],
      ['Worker time / chunk', running ? `${p.procMs.toFixed(2)} ms (max ${p.maxProcMs.toFixed(2)})` : '—'], ['Stream gaps', String(p.gaps ?? 0)],
      ['AGC / EC / NS', running ? [info.constraints.autoGainControl, info.constraints.echoCancellation, info.constraints.noiseSuppression].map((v) => (v === false ? 'off' : v === true ? 'ON' : '?')).join(' / ') : '—'],
      ['Storage', app.store.kind], ['Secure context', window.isSecureContext ? 'yes' : 'NO'],
    ].flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
  };

  const el = h('div', { class: 'page' },
    alertBar,
    h('div', { class: 'kpis' }, Object.values(K).map((k) => k.el)),
    capCard,
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Channel monitoring')), h('div', { class: 'body' }, tilesBox)),
    h('div', { class: 'grid split' },
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Live FFT spectrum'), chName, h('span', { class: 'sp', style: { flex: 1 } }), h('span', { class: 'hint' }, 'peak'), peakTxt), h('div', { class: 'body' }, specCanvas)),
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Frequency distribution')), h('div', { class: 'body' }, regs.el, h('p', { class: 'hint' }, 'Share of spectral energy per region of the selected channel.')))),
    h('div', { class: 'grid split' },
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'Spectrum waterfall')), h('div', { class: 'body' }, wfCanvas)),
      h('div', { class: 'card' }, h('header', null, h('h3', null, 'System diagnostics')), h('div', { class: 'body' }, diag))),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Recent incidents')), h('div', { class: 'body' }, incBox)));

  buildTiles(); selectCh(); renderInc(); renderTop();
  const timer = setInterval(() => { renderTop(); capture.render(); tiles.forEach((t) => t.refresh()); }, 1000);
  return {
    el,
    onFrame(m) {
      tiles.forEach((t) => t.update(m));
      const c = m?.channels?.[selId()]?.spectrum;
      if (c) { chart.setData({ db: c.db, hold: c.hold, binHz: c.binHz, peakHz: c.peakHz, peakDb: c.peakDb, sampleRate: c.sampleRate }); wf.push(c.db, c.binHz, c.sampleRate, m.t); regs.update(c.regions); peakTxt.textContent = `${c.peakHz.toFixed(0)} Hz @ ${fmtDb(c.peakDb)} dBFS`; }
    },
    onLog() { tiles.forEach((t) => t.refresh()); renderInc(); renderTop(); },
    onSettings() { buildTiles(); selectCh(); },
    destroy() { clearInterval(timer); chart.destroy(); wf.destroy(); tiles.forEach((t) => t.destroy()); },
  };
}
