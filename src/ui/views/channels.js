import { h, select, toggle, confirmDialog } from '../dom.js';
import { ChannelTile } from '../components.js';
import { CHANNEL_LABEL_SUGGESTIONS } from '../../core/settings.js';

export default function channelsView(app) {
  const s = app.settings;
  const tilesBox = h('div', { class: 'tiles' }), mgmt = h('div'), links = h('div');
  let tiles = [];
  const inputs = () => Math.max(2, app.engine.info?.inputChannels || 2, s.data.audio.channelCount);
  const buildTiles = () => { tiles = s.data.channels.map((ch) => { const t = new ChannelTile(app, ch, { onSelect: (id) => { s.update((d) => { d.ui.selectedChannelId = id; }); tiles.forEach((x) => x.refresh()); } }); return t; }); tilesBox.replaceChildren(...tiles.map((t) => t.el)); };
  const dl = h('datalist', { id: 'ch-labels' }, CHANNEL_LABEL_SUGGESTIONS.map((l) => h('option', { value: l })));
  const renderMgmt = () => {
    const chans = s.data.channels;
    mgmt.replaceChildren(h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, ['#', 'Label', 'Input', 'Monitoring', 'Status', 'Order', ''].map((t) => h('th', null, t)))),
      h('tbody', null, chans.map((c, i) => h('tr', null,
        h('td', { class: 'mono' }, `CH${i + 1}`),
        h('td', null, h('input', { class: 'inp', value: c.name, list: 'ch-labels', maxLength: 32, 'aria-label': 'Channel name', onchange: (e) => { app.updateChannel(c.id, { name: e.target.value.trim() || c.name }); tiles.forEach((t) => t.refresh()); renderLinks(); } })),
        h('td', null, h('select', { class: 'inp', onchange: (e) => app.updateChannel(c.id, { input: +e.target.value }) }, Array.from({ length: Math.max(inputs(), c.input + 1) }, (_, n) => h('option', { value: n, selected: n === c.input }, `Input ${n + 1}${n >= inputs() ? ' (not on device)' : ''}`)))),
        h('td', null, h('input', { type: 'checkbox', checked: c.enabled, 'aria-label': 'Enable monitoring', onchange: (e) => { app.updateChannel(c.id, { enabled: e.target.checked }); tiles.forEach((t) => t.refresh()); } })),
        h('td', null, app.channelStatus(c)),
        h('td', null, h('button', { class: 'btn small', disabled: i === 0, onclick: () => { app.moveChannel(c.id, -1); rebuild(); } }, '↑'), ' ', h('button', { class: 'btn small', disabled: i === chans.length - 1, onclick: () => { app.moveChannel(c.id, 1); rebuild(); } }, '↓')),
        h('td', null, h('button', { class: 'btn small danger', onclick: async () => { if (await confirmDialog({ title: `Remove “${c.name}”?`, body: 'The channel stops being monitored. Its past incidents stay in the event history.', confirm: 'Remove', danger: true })) { app.removeChannel(c.id); rebuild(); } } }, 'Remove')))))),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px', alignItems: 'center' } },
        h('button', { class: 'btn primary', onclick: () => { app.addChannel(CHANNEL_LABEL_SUGGESTIONS[s.data.channels.length % CHANNEL_LABEL_SUGGESTIONS.length], Math.min(s.data.channels.length, inputs() - 1)); rebuild(); } }, '+ Add channel'),
        h('span', { class: 'hint' }, 'A channel is a label bound to one physical input. A channel bound to an input the device does not have shows NO INPUT and is never reported as active. The UMC202HD has 2 analog inputs; add more interfaces later for more channels.')));
  };
  const renderLinks = () => {
    const chans = s.data.channels, opts = [['', '— none —'], ...chans.map((c) => [c.id, c.name])];
    links.replaceChildren(h('div', { class: 'grid cols-2' },
      h('div', null, h('h4', null, 'Stereo pair (left / right)'),
        h('p', { class: 'hint' }, 'Watches two channels together for left/right imbalance and for one side dropping out.'),
        toggle({ label: 'Monitor as a stereo pair', checked: s.data.pair.enabled, onChange: (v) => { s.update((d) => { d.pair.enabled = v; }); app.engine.running && app._pushChannels(); } }),
        h('div', { class: 'controls' }, select({ label: 'Left', options: opts, value: s.data.pair.a || '', onChange: (v) => { s.update((d) => { d.pair.a = v || null; }); app._pushChannels(); } }), select({ label: 'Right', options: opts, value: s.data.pair.b || '', onChange: (v) => { s.update((d) => { d.pair.b = v || null; }); app._pushChannels(); } }))),
      h('div', null, h('h4', null, 'End-to-end link comparison'),
        h('p', { class: 'hint' }, 'Optional second capture point: feed the bodypack receiver’s headphone output into another input, then compare transmitter-side and receiver-side audio once per second. Needs two capture points; with only the transmitter output connected, leave this off.'),
        toggle({ label: 'Compare transmitter vs receiver', checked: s.data.link.enabled, onChange: (v) => { s.update((d) => { d.link.enabled = v; }); app._pushChannels(); } }),
        h('div', { class: 'controls' }, select({ label: 'Transmitter side', options: opts, value: s.data.link.a || '', onChange: (v) => { s.update((d) => { d.link.a = v || null; }); app._pushChannels(); } }), select({ label: 'Receiver side', options: opts, value: s.data.link.b || '', onChange: (v) => { s.update((d) => { d.link.b = v || null; }); app._pushChannels(); } })),
        h('div', { class: 'hint', id: 'linkstat' }))));
  };
  const rebuild = () => { buildTiles(); renderMgmt(); renderLinks(); };
  rebuild();
  const el = h('div', { class: 'page' }, dl,
    h('h2', null, 'Channel Monitoring', h('small', null, 'Independent FFT, peak/RMS, detection, log, alert state and calibration per channel')),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Overview')), h('div', { class: 'body' }, tilesBox)),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Channels')), h('div', { class: 'body' }, mgmt)),
    h('div', { class: 'card' }, h('header', null, h('h3', null, 'Pairing and link diagnostics')), h('div', { class: 'body' }, links)),
    h('div', { class: 'note' }, 'Capture point: the XTUGA transmitter’s 6.35 mm headphone output. Problems seen here exist at that point; they do not by themselves prove an RF fault, and a clean signal here does not prove the bodypack receives a clean signal.'));
  const timer = setInterval(() => { renderMgmt(); const st = app.live?.link; const t = el.querySelector('#linkstat'); if (t) t.textContent = st ? `Last comparison: ${st.status.replace(/_/g, ' ').toLowerCase()}${st.delayMs != null ? ` · delay ${st.delayMs.toFixed(1)} ms` : ''}${st.coeff != null ? ` · similarity ${st.coeff.toFixed(2)}` : ''} · level difference ${st.levelDiffDb.toFixed(1)} dB` : ''; }, 2000);
  return { el, onFrame(m) { tiles.forEach((t) => t.update(m)); }, onLog() { tiles.forEach((t) => t.refresh()); }, destroy() { clearInterval(timer); } };
}
