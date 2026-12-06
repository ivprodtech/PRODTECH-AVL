// LYVN entry point: shell (top bar + navigation), router, global shortcuts.
import { App } from './appstate.js';
import { h, fmtClock, toast, $ } from './dom.js';
import { LEVEL_NAME } from '../core/alerts.js';
import { showIntro } from './onboarding.js';

const ICON = {
  dashboard: 'M3 3h7v7H3zM14 3h7v4h-7zM14 10h7v11h-7zM3 13h7v8H3z',
  channels: 'M4 20V10M10 20V4M16 20v-8M22 20V8',
  spectrum: 'M2 18l4-8 3 5 4-11 3 9 2-4 4 9',
  response: 'M3 4v16h18M6 16c3-9 6-9 8-3s4 3 7-5',
  scp: 'M13 2L4 14h7l-1 8 9-12h-7z',
  rf: 'M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12v8',
  events: 'M4 5h16M4 10h16M4 15h10M4 20h7',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM3 12h3m12 0h3M12 3v3m0 12v3',
};
const icon = (k) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICON[k]); s.append(p); return s; };

const ROUTES = [
  ['dashboard', 'Dashboard', () => import('./views/dashboard.js')],
  ['channels', 'Channel Monitoring', () => import('./views/channels.js')],
  ['spectrum', 'Audio Spectrum', () => import('./views/spectrum.js')],
  ['response', 'Frequency Response', () => import('./views/freqresponse.js')],
  ['scp', 'Snap/Crackle/Pop', () => import('./views/scp.js')],
  ['rf', 'RF Spectrum', () => import('./views/rf.js')],
  ['events', 'Event History', () => import('./views/events.js')],
  ['settings', 'System Settings', () => import('./views/settings.js')],
];

async function boot() {
  const root = document.getElementById('app');
  const app = new App();
  try { await app.init(); } catch (e) { root.textContent = `LYVN failed to start: ${e.message}`; throw e; }
  window.lyvn = app;   // handy for debugging in the console

  const logo = h('div', { class: 'logo', title: 'LYVN' },
    h('div', { html: '<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#0f1620" stroke="#2ad4f5" stroke-opacity=".5"/><path d="M3 17h4l3-9 5 17 4-14 3 6h7" fill="none" stroke="#2ad4f5" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>' }), 'LYVN');
  const conn = h('span', { class: 'chip off' }, h('span', { class: 'dot' }), h('span', { class: 'ct' }, 'OFFLINE'));
  const stat = (label, cls = '') => { const b = h('b', null, '—'); return { el: h('div', { class: `tstat ${cls}` }, h('small', null, label), b), b }; };
  const tDev = stat('Input device', 'hide-s'), tLoad = stat('DSP load', 'hide-s'), tTime = stat('Session'), tAlert = stat('Alerts');
  const silenceBtn = h('button', { class: 'btn', title: 'Mute alert sounds (detection and logging continue) — M', onclick: () => app.silence(!app.alerts.silenced) }, 'Silence sound');
  const ackBtn = h('button', { class: 'btn', title: 'Acknowledge all alerts — Shift+A', onclick: () => app.acknowledgeAll() }, 'Acknowledge');
  const wallBtn = h('button', { class: 'btn', title: 'Full-screen monitoring mode — F', onclick: () => toggleWall() }, '⛶ Full screen');
  const guideBtn = h('button', { class: 'btn', title: 'Setup guide — ?', onclick: () => showIntro({ force: true }) }, '? Setup guide');
  const startBtn = h('button', { class: 'btn go', onclick: () => (['running', 'recovering', 'starting'].includes(app.engine.state) ? app.stop() : app.start()) }, '▶ START');
  const top = h('header', { class: 'top' }, logo, conn, tDev.el, tLoad.el, tTime.el, tAlert.el, h('span', { class: 'spacer' }), guideBtn, silenceBtn, ackBtn, wallBtn, startBtn);

  const badge = h('span', { class: 'badge', style: { display: 'none' } });
  const links = ROUTES.map(([id, label]) => { const a = h('a', { href: `#/${id}`, 'data-id': id, title: label }, icon(id), h('span', null, label)); if (id === 'events') a.append(badge); return a; });
  const nav = h('nav', { class: 'side' }, links, h('div', { class: 'foot' }, 'Analysis aid only.', h('br'), 'Not a replacement for the direct IEM monitoring path.'));
  const main = h('main');
  root.append(top, nav, main);

  let current = null, token = 0;
  async function go() {
    const id = (location.hash.replace('#/', '') || 'dashboard').split('?')[0];
    const route = ROUTES.find((r) => r[0] === id) || ROUTES[0];
    const my = ++token;
    links.forEach((a) => a.classList.toggle('active', a.dataset.id === route[0]));
    const mod = await route[2]();
    if (my !== token) return;
    current?.destroy?.(); app.subscribe([]);
    current = mod.default(app);
    main.replaceChildren(current.el); main.scrollTop = 0;
    app.settings.update((d) => { d.ui.page = route[0]; });
    if (app.live) current.onFrame?.(app.live);
    document.title = `${route[1]} · LYVN`;
  }
  window.addEventListener('hashchange', go);

  app.on('frame', (e) => current?.onFrame?.(e.detail));
  app.on('log', () => { current?.onLog?.(); renderTop(); });
  app.on('state', () => renderTop());
  app.on('toast', (e) => toast(e.detail.msg, e.detail.kind, e.detail.ms));
  app.on('silence', () => renderTop());
  app.on('devices', () => {});

  function renderTop() {
    const eng = app.engine, st = eng.state, lvl = app.overallLevel, info = eng.info;
    const cls = st === 'running' ? (lvl === 2 ? 'crit' : lvl === 1 ? 'warn' : 'ok') : st === 'recovering' || st === 'error' ? 'crit' : st === 'starting' ? 'warn' : 'off';
    conn.className = `chip ${cls}`;
    conn.querySelector('.ct').textContent = st === 'running' ? `LIVE · ${LEVEL_NAME[lvl]}` : st === 'recovering' ? 'DEVICE LOST — RECONNECTING' : st === 'starting' ? 'STARTING…' : st === 'error' ? 'ERROR' : 'OFFLINE';
    tDev.b.textContent = info ? info.deviceLabel.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/i, '') : (app.settings.data.audio.deviceLabel || 'not selected');
    const p = app.perf; tLoad.b.textContent = st === 'running' ? `${(p.load * 100).toFixed(0)}% · ${p.procMs.toFixed(1)} ms` : '—';
    tTime.b.textContent = app.session ? fmtClock(app.uptimeMs) : '00:00:00';
    tAlert.b.textContent = app.unacked ? `${app.unacked} unacked` : 'clear'; tAlert.b.style.color = app.unacked ? (lvl === 2 ? 'var(--crit)' : 'var(--warn)') : 'var(--ok)';
    silenceBtn.classList.toggle('on', app.alerts.silenced); silenceBtn.textContent = app.alerts.silenced ? 'Sound silenced' : 'Silence sound';
    ackBtn.disabled = !app.unacked;
    const active = ['running', 'recovering', 'starting'].includes(st);
    startBtn.textContent = active ? '■ STOP' : '▶ START'; startBtn.className = `btn ${active ? 'stop' : 'go'}`;
    badge.style.display = app.unacked ? '' : 'none'; badge.textContent = String(app.unacked);
    badge.style.background = lvl === 2 ? 'var(--crit)' : 'var(--warn)';
  }
  setInterval(renderTop, 1000); renderTop();

  function toggleWall(force) {
    const on = force ?? !document.body.classList.contains('wall');
    document.body.classList.toggle('wall', on);
    wallBtn.textContent = on ? '⛶ Exit full screen' : '⛶ Full screen';
    if (on) document.documentElement.requestFullscreen?.().catch(() => {}); else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && document.body.classList.contains('wall')) toggleWall(false); });
  window.addEventListener('keydown', (e) => {
    if (document.body.classList.contains('intro-open') || e.target.closest?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '?') showIntro({ force: true });
    else if (e.key === 'f' || e.key === 'F') toggleWall();
    else if (e.key === 'm' || e.key === 'M') app.silence(!app.alerts.silenced);
    else if (e.key === 'A') app.acknowledgeAll();
    else if (e.key === 'Escape' && document.body.classList.contains('wall')) toggleWall(false);
  });

  await go();
  showIntro();   // first launch only; reopen with the Setup guide button or ?
  if (app.settings.data.audio.deviceId || localStorage.getItem('lyvn-welcomed')) app.refreshDevices(false);
  if (!window.isSecureContext) toast('Audio capture needs HTTPS or http://localhost. Open LYVN from GitHub Pages or `npm start`.', 'error', 12000);
  if (!navigator.mediaDevices || !window.AudioWorklet) toast('This browser lacks the audio APIs LYVN needs. Use current Chrome or Edge.', 'error', 12000);
  try { localStorage.setItem('lyvn-welcomed', '1'); } catch { /* storage blocked */ }
}
boot();
