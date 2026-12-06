// Application controller: owns storage, settings, engine, event log, alerts, RF state and sessions.
// Lives for the whole page lifetime, so data collection and persistence never depend on which view is open.
import { openStore } from '../core/db.js';
import { Settings, newChannelId, makeChannel } from '../core/settings.js';
import { EventLog, newId } from '../core/eventlog.js';
import { AlertManager } from '../core/alerts.js';
import { encodeWav, decodeWav } from '../core/wav.js';
import { AudioEngine, listInputDevices, friendlyError } from '../audio/engine.js';
import { AlertSound } from '../audio/alertsound.js';
import { Player } from '../audio/player.js';
import { MeasurementRunner } from '../core/measure.js';
import { DEFAULT_DETECTOR_CONFIG } from '../dsp/transient.js';
import { applyFeedback } from '../dsp/calibration.js';
import { BridgeProvider, ImportProvider } from '../rf/scanner.js';
import { ScanAccumulator } from '../rf/analysis.js';

export const SYSTEM_ID = '__system';

const deepMerge = (a, b) => {
  const o = { ...a };
  for (const k of Object.keys(b || {})) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && typeof a?.[k] === 'object' ? deepMerge(a[k], b[k]) : b[k];
  return o;
};

export class App extends EventTarget {
  async init() {
    this.store = await openStore('lyvn');
    this.settings = new Settings(this.store); await this.settings.load();
    this.eventlog = new EventLog(this.store); await this.eventlog.load();
    this.alerts = new AlertManager(this.settings.data.alerts);
    this.engine = new AudioEngine();
    this.sound = new AlertSound();
    this.player = new Player();
    this.runner = new MeasurementRunner(this.engine, this.player);
    this.alerts.onSound = (sev) => this.sound.play(sev, this.alerts.cfg.sound.volume);
    this.uidMap = new Map();
    this.live = null; this.perf = { load: 0, procMs: 0, maxProcMs: 0, chunkMs: 0, gaps: 0 };
    this.session = null; this.lastSessionSave = 0;
    this.levels = new Map(); this.flashes = new Map();
    this.rf = { provider: null, acc: null, status: 'UNAVAILABLE', sweeps: 0, lastSweepAt: 0 };
    this.devices = []; this.gapLast = 0;
    this._wire();
    this._recomputeLevels();
    window.addEventListener('pagehide', () => { this._endSession(); this.settings.flush(); });
    document.addEventListener('pointerdown', () => this.sound.unlock(), { once: true });
    return this;
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  on(type, fn) { this.addEventListener(type, fn); return () => this.removeEventListener(type, fn); }

  // ---------- wiring ----------
  _wire() {
    const e = this.engine;
    e.addEventListener('frame', (ev) => this._onFrame(ev.detail));
    e.addEventListener('events', (ev) => this._onEvents(ev.detail));
    e.addEventListener('excerpt', (ev) => this._onExcerpt(ev.detail));
    e.addEventListener('state', (ev) => { this.emit('state', ev.detail); });
    e.addEventListener('started', () => { this.emit('state', { state: 'running' }); });
    e.addEventListener('deviceLost', (ev) => this._system('DEVICE_LOST', 'critical', `Audio input lost: ${ev.detail.message} Monitoring is blind until it returns; reconnecting automatically.`));
    e.addEventListener('recovered', () => this._system('DEVICE_RECOVERED', 'info', 'Audio input recovered. Detectors re-learn the signal for about one second.'));
    e.addEventListener('gap', (ev) => { if (Date.now() - this.engine.startedAt < 3000) return;   // start-up settling is not a fault
      if (Date.now() - this.gapLast > 2000) { this.gapLast = Date.now(); this._system('STREAM_GAP', 'warning', `Audio stream discontinuity (${ev.detail.frames} frames missing). The processing pipeline was resynchronised.`); } });
    e.addEventListener('workerError', (ev) => this.emit('toast', { kind: 'error', msg: `DSP error: ${ev.detail.message}` }));
    e.addEventListener('devicesChanged', () => this.refreshDevices(false));
    this.eventlog.on((kind) => { this._recomputeLevels(); this.emit('log', { kind }); });
  }

  _system(type, severity, detail) {
    const ts = Date.now();
    const { record, isNew } = this.eventlog.ingest({ category: 'system', type, severity, detail }, { channelId: SYSTEM_ID, channel: 'System', sessionId: this.session?.id, ts, severity });
    if (isNew && record && severity !== 'info') this.alerts.notify(record);
    this.flash(SYSTEM_ID);
  }

  // ---------- monitoring lifecycle ----------
  engineOptions() {
    const s = this.settings.data, a = s.analysis;
    const channels = s.channels.filter((c) => c.enabled).map((c) => ({
      id: c.id, input: c.input, detector: c.detector || {}, integrity: { ...s.integrity, ...(c.integrity || {}) },
      spectrum: { fftSize: a.fftSize, window: a.window, averaging: a.averaging, holdDecay: a.holdDecay },
    }));
    const pairOk = s.pair.enabled && s.pair.a && s.pair.b && channels.some((c) => c.id === s.pair.a) && channels.some((c) => c.id === s.pair.b);
    const linkOk = s.link.enabled && s.link.a && s.link.b && s.link.a !== s.link.b;
    return {
      deviceId: s.audio.deviceId, deviceLabel: s.audio.deviceLabel, sampleRate: s.audio.sampleRate, channelCount: s.audio.channelCount, chunk: s.audio.chunk,
      channels, excerpt: s.audio.excerpt, fps: a.fps,
      link: linkOk ? { a: s.link.a, b: s.link.b, windowMs: 1000 } : null,
      pairs: pairOk ? [{ a: s.pair.a, b: s.pair.b, config: { silenceDb: s.integrity.silenceDb } }] : [],
    };
  }

  async start() {
    this.sound.unlock();
    try {
      await this.engine.start(this.engineOptions());
      this.engine.subscribe(this.subscribed || []);
      this._beginSession();
      this.emit('state', { state: 'running' });
    } catch (e) {
      this.emit('toast', { kind: 'error', msg: friendlyError(e), ms: 9000 });
      this.emit('state', { state: this.engine.state, error: friendlyError(e) });
    }
  }
  async stop() { await this.engine.stop(); this._endSession(); this.live = null; this.emit('frame', null); this.emit('state', { state: 'idle' }); }

  _beginSession() {
    const i = this.engine.info;
    this.session = { id: newId('S'), startedAt: Date.now(), endedAt: null, device: i.deviceLabel, sampleRate: i.sampleRate, inputChannels: i.inputChannels, chunk: i.chunk, channels: this.settings.data.channels.map((c) => c.name) };
    this.store.put('sessions', this.session).catch(() => {});
  }
  _endSession() {
    if (!this.session) return;
    this.session.endedAt = Date.now(); this.store.put('sessions', this.session).catch(() => {}); this.eventlog.flush();
    this.session = null;
  }
  get uptimeMs() { return this.session ? Date.now() - this.session.startedAt : 0; }

  async refreshDevices(requestPermission = true) {
    try { this.devices = await listInputDevices({ requestPermission }); } catch (e) { this.emit('toast', { kind: 'error', msg: friendlyError(e), ms: 8000 }); }
    this.emit('devices', this.devices); return this.devices;
  }

  subscribe(ids) { this.subscribed = ids; if (this.engine.running) this.engine.subscribe(ids); }

  // ---------- live frames ----------
  _onFrame(m) {
    this.live = m; this.perf = m.perf;
    const s = this.session; if (s && Date.now() - this.lastSessionSave > 30000) { this.lastSessionSave = Date.now(); s.endedAt = null; this.store.put('sessions', s).catch(() => {}); }
    this.emit('frame', m);
  }

  channelStatus(ch) {
    // Never show fabricated activity: only channels with a live pipeline report as active
    if (!ch.enabled) return 'DISABLED';
    if (!this.engine.running) return this.engine.state === 'recovering' ? 'DEVICE LOST' : 'OFFLINE';
    if (ch.input >= (this.engine.info?.inputChannels ?? 0)) return 'NO INPUT';
    const f = this.live?.channels[ch.id];
    if (!f) return 'STARTING';
    return f.calibrating ? 'CALIBRATING' : 'MONITORING';
  }

  // ---------- events ----------
  _onEvents(list) {
    for (const item of list) {
      const raw = item.raw, ch = this.settings.channel(item.channelId);
      const name = ch?.name || item.channelId;
      const isUpdate = !!raw.update;
      const sev = this.alerts.evaluate({ ...raw, category: raw.category || 'scp' }, item.channelId, item.ts, !isUpdate);
      const { record, isNew } = this.eventlog.ingest({ ...raw, category: raw.category || 'scp' }, { channelId: item.channelId, channel: name, sessionId: this.session?.id, ts: item.ts, severity: sev, excerptWanted: !!item.uid });
      if (record && item.uid && isNew) this.uidMap.set(item.uid, record.id);
      if (isNew && record) { this.alerts.notify(record); this.flash(item.channelId); }
    }
  }
  async _onExcerpt(m) {
    const id = this.uidMap.get(m.uid); this.uidMap.delete(m.uid);
    const rec = id && this.eventlog.byId.get(id); if (!rec) return;
    const wav = encodeWav(m.samples, m.sampleRate);
    const exId = newId('X');
    try {
      await this.store.put('excerpts', { id: exId, eventId: id, blob: new Blob([wav], { type: 'audio/wav' }), sampleRate: m.sampleRate, durationMs: (m.samples.length / m.sampleRate) * 1000, preMs: (m.preSamples / m.sampleRate) * 1000 });
      this.eventlog.setExcerpt(id, exId);
    } catch { /* storage full or blocked: event is still logged */ }
  }
  async replay(rec) {
    if (!rec.excerptId) { this.emit('toast', { kind: 'warn', msg: 'No audio excerpt was stored for this incident.' }); return; }
    const row = await this.store.get('excerpts', rec.excerptId);
    if (!row) { this.emit('toast', { kind: 'warn', msg: 'The audio excerpt is no longer available.' }); return; }
    const { samples, sampleRate } = decodeWav(new Uint8Array(await row.blob.arrayBuffer()));
    await this.player.play(samples, sampleRate, { gainDb: this.settings.data.audio.replayGainDb });
  }
  async excerptBlob(rec) { return rec.excerptId ? (await this.store.get('excerpts', rec.excerptId))?.blob : null; }

  flash(channelId) { this.flashes.set(channelId, performance.now()); }

  _recomputeLevels() {
    const ids = [...this.settings.data.channels.map((c) => c.id), SYSTEM_ID];
    this.levels = this.alerts.levels(this.eventlog.records, ids, Date.now());
  }
  get overallLevel() { return AlertManager.overall(this.levels); }
  get unacked() { let n = 0; for (const v of this.levels.values()) n += v.unacked; return n; }

  acknowledge(id) { this.eventlog.acknowledge(id); }
  acknowledgeAll(channelId = null) { return this.eventlog.acknowledgeAll((r) => !channelId || r.channelId === channelId); }
  silence(on) { this.alerts.silence(on); this.emit('silence', on); }
  testSound(sev) { this.sound.unlock(); this.sound.last = 0; return this.sound.play(sev, this.alerts.cfg.sound.volume); }

  // ---------- channels ----------
  addChannel(name = 'Spare 1', input = 0) { const c = makeChannel(name, input); this.settings.update((d) => { d.channels.push(c); }); this._pushChannels(); return c; }
  removeChannel(id) { this.settings.update((d) => { d.channels = d.channels.filter((c) => c.id !== id); if (d.pair.a === id || d.pair.b === id) d.pair.enabled = false; if (d.link.a === id) d.link.a = null; if (d.link.b === id) d.link.b = null; if (d.ui.selectedChannelId === id) d.ui.selectedChannelId = d.channels[0]?.id || null; }); this._pushChannels(); }
  moveChannel(id, dir) { this.settings.update((d) => { const i = d.channels.findIndex((c) => c.id === id), j = i + dir; if (i < 0 || j < 0 || j >= d.channels.length) return; [d.channels[i], d.channels[j]] = [d.channels[j], d.channels[i]]; }); }
  updateChannel(id, patch) { this.settings.update((d) => { const c = d.channels.find((x) => x.id === id); if (c) Object.assign(c, patch); }); if (patch.input !== undefined || patch.enabled !== undefined) this._pushChannels(); }
  _pushChannels() { if (this.engine.running) { const o = this.engineOptions(); this.engine.setChannels(o.channels); this.engine.setPairs(o.pairs); this.engine.setLink(o.link); this.engine.subscribe(this.subscribed || []); } this._recomputeLevels(); }
  effectiveDetector(id) { return deepMerge(DEFAULT_DETECTOR_CONFIG, this.settings.channel(id)?.detector || {}); }
  patchDetector(id, patch) { this.settings.update((d) => { const c = d.channels.find((x) => x.id === id); if (c) c.detector = deepMerge(c.detector || {}, patch); }); this.engine.configure(id, { detector: patch }); }
  resetDetector(id) { this.settings.update((d) => { const c = d.channels.find((x) => x.id === id); if (c) c.detector = {}; }); this.engine.configure(id, { detector: DEFAULT_DETECTOR_CONFIG }); }
  applyAnalysisSettings() {
    const a = this.settings.data.analysis;
    for (const c of this.settings.data.channels) this.engine.configure(c.id, { spectrum: { fftSize: a.fftSize, window: a.window, averaging: a.averaging, holdDecay: a.holdDecay } });
    this.engine.setFps(a.fps);
  }
  applyIntegrity() { const i = this.settings.data.integrity; for (const c of this.settings.data.channels) this.engine.configure(c.id, { integrity: { ...i, ...(c.integrity || {}) } }); this._pushChannels(); }
  applyAlerts() { this.alerts.setConfig(this.settings.data.alerts); this._recomputeLevels(); }

  // ---------- feedback & calibration ----------
  giveFeedback(rec, label) {
    this.eventlog.setFeedback(rec.id, label);
    if (rec.category !== 'scp' || !this.settings.channel(rec.channelId)) return 'Feedback saved.';
    const { patch, note } = applyFeedback(this.effectiveDetector(rec.channelId), rec, label);
    if (Object.keys(patch).length) this.patchDetector(rec.channelId, patch);
    return note;
  }
  startCalibration(id) { this.engine.calibrationStart(id); }
  async finishCalibration(id) { return this.engine.calibrationFinish(id); }
  applyCalibration(id, result) {
    this.patchDetector(id, result.config);
    this.settings.update((d) => { const c = d.channels.find((x) => x.id === id); if (c) c.calibratedAt = Date.now(); });
  }

  // ---------- measurements ----------
  async saveMeasurement(m) { await this.store.put('measurements', m); this.emit('measurements'); }
  async listMeasurements() { return (await this.store.all('measurements')).sort((a, b) => b.createdAt - a.createdAt); }
  async deleteMeasurement(id) { await this.store.delete('measurements', id); this.emit('measurements'); }

  // ---------- RF ----------
  rfDisconnect() { this.rf.provider?.disconnect(); this.rf = { provider: null, acc: null, status: 'UNAVAILABLE', sweeps: 0, lastSweepAt: 0 }; this.emit('rf'); }
  _rfAttach(p) {
    this.rf.provider?.disconnect();
    this.rf = { provider: p, acc: null, status: 'UNAVAILABLE', sweeps: 0, lastSweepAt: 0 };
    p.addEventListener('state', (e) => { this.rf.status = e.detail.state === 'connected' ? (this.rf.sweeps ? (p.live ? 'LIVE' : 'IMPORTED') : 'WAITING FOR DATA') : e.detail.state === 'error' ? 'ERROR' : 'UNAVAILABLE'; this.emit('rf'); });
    p.addEventListener('sweep', (e) => {
      const f = e.detail, n = f.power.length;
      if (!this.rf.acc || Math.abs(this.rf.acc.stepHz - f.stepHz) > 1 || Math.abs(this.rf.acc.startHz - f.startHz) > f.stepHz) this.rf.acc = new ScanAccumulator({ startHz: f.startHz, stopHz: f.startHz + (n - 1) * f.stepHz, stepHz: f.stepHz });
      this.rf.acc.add(f); this.rf.sweeps++; this.rf.lastSweepAt = Date.now(); this.rf.status = p.live ? 'LIVE' : 'IMPORTED';
      this.emit('rfsweep', f);
    });
  }
  async rfConnectBridge(url) { const p = new BridgeProvider(); this._rfAttach(p); await p.connect(url); this.emit('rf'); }
  rfImport(text) { const p = new ImportProvider(); this._rfAttach(p); const n = p.load(text); this.emit('rf'); return n; }
  async rfSaveScan(label) { if (!this.rf.acc?.sweeps) return null; const s = this.rf.acc.snapshot(label); s.source = this.rf.provider?.live ? 'live' : 'imported'; await this.store.put('scans', s); this.emit('rfscans'); return s; }
  async rfScans() { return (await this.store.all('scans')).sort((a, b) => b.createdAt - a.createdAt); }
  async rfDeleteScan(id) { await this.store.delete('scans', id); this.emit('rfscans'); }

  // ---------- data ----------
  async clearAllData() {
    await this.eventlog.clearAll();
    for (const s of ['sessions', 'measurements', 'scans']) await this.store.clear(s);
    this.emit('measurements'); this.emit('rfscans');
  }
}

export { newChannelId };
