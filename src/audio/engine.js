// Audio engine (main thread): device selection, getUserMedia, AudioContext + AudioWorklet, DSP worker wiring,
// disconnect detection and automatic recovery. All analysis happens in the worker; this file only moves messages.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function listInputDevices({ requestPermission = true } = {}) {
  if (!navigator.mediaDevices?.enumerateDevices) throw new Error('This browser has no media device API. Use Chrome or Edge over HTTPS or localhost.');
  let devs = await navigator.mediaDevices.enumerateDevices();
  const noLabels = devs.filter((d) => d.kind === 'audioinput').every((d) => !d.label);
  if (requestPermission && noLabels) {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });   // labels are only exposed after a permission grant
    s.getTracks().forEach((t) => t.stop());
    devs = await navigator.mediaDevices.enumerateDevices();
  }
  return devs.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications').map((d) => ({ deviceId: d.deviceId, label: d.label || 'Audio input', groupId: d.groupId }));
}

export class AudioEngine extends EventTarget {
  constructor() {
    super();
    this.state = 'idle';           // idle | starting | running | recovering | error
    this.error = null;
    this.ctx = null; this.stream = null; this.node = null; this.worker = null; this.src = null;
    this.opts = null; this.info = null;
    this.startedAt = 0; this.lastFrameAt = 0; this.wake = null;
    this.wanted = false; this._recoverTimer = null; this._watchdog = null;
    this._recWaiters = []; this._calWaiters = new Map();
    this.sub = [];
    this._onDeviceChange = () => this._deviceChanged();
  }

  _set(state, error = null) { this.state = state; this.error = error; this._emit('state', { state, error }); }
  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /**
   * opts: { deviceId, sampleRate, channelCount, chunk, channels:[{id,input,detector,integrity,spectrum}], excerpt, link, pairs }
   */
  async start(opts) {
    await this.stop(true);
    this.opts = { chunk: 512, sampleRate: 48000, channelCount: 2, ...opts };
    this.wanted = true;
    await this._open();
  }

  async _open() {
    const o = this.opts;
    this._set('starting');
    try {
      if (!window.isSecureContext) throw new Error('Audio capture needs a secure context (HTTPS or http://localhost).');
      if (!window.AudioWorklet && !(window.AudioContext && AudioContext.prototype.audioWorklet !== undefined)) { /* feature check below */ }
      const audio = {
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: { ideal: o.channelCount }, sampleRate: { ideal: o.sampleRate }, latency: { ideal: 0 },
      };
      if (o.deviceId) audio.deviceId = { exact: o.deviceId };
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio }); }
      catch (e) {
        if (e.name === 'OverconstrainedError' && o.deviceId) { // saved device id no longer valid: try by label
          const devs = await listInputDevices({ requestPermission: false });
          const m = devs.find((d) => o.deviceLabel && d.label === o.deviceLabel);
          if (!m) throw e;
          audio.deviceId = { exact: m.deviceId }; stream = await navigator.mediaDevices.getUserMedia({ audio });
        } else throw e;
      }
      const track = stream.getAudioTracks()[0];
      const ts = track.getSettings();
      const ctx = new AudioContext({ sampleRate: ts.sampleRate || o.sampleRate, latencyHint: 'interactive' });
      if (ctx.state === 'suspended') await ctx.resume();
      const sr = ctx.sampleRate;
      const nCh = Math.max(1, ts.channelCount || 1);
      await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
      const worker = new Worker(new URL('../workers/dsp-worker.js', import.meta.url), { type: 'module' });
      const node = new AudioWorkletNode(ctx, 'lyvn-capture', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: nCh, channelCountMode: 'explicit', channelInterpretation: 'discrete',
        processorOptions: { channels: nCh, chunk: o.chunk },
      });
      const mc = new MessageChannel();
      node.port.postMessage({ type: 'port', port: mc.port1 }, [mc.port1]);
      worker.postMessage({ type: 'port', port: mc.port2 }, [mc.port2]);
      worker.onmessage = (e) => this._fromWorker(e.data);
      worker.onerror = (e) => this._emit('workerError', { message: e.message });
      const usable = o.channels.map((c) => ({ ...c })).filter((c) => c.input < nCh);
      worker.postMessage({ type: 'init', config: { sampleRate: sr, channels: usable, excerpt: o.excerpt, link: o.link, pairs: (o.pairs || []).map((p) => ({ ...p })) } });
      worker.postMessage({ type: 'subscribe', ids: this.sub });
      if (o.fps) worker.postMessage({ type: 'frameRate', fps: o.fps });

      const src = ctx.createMediaStreamSource(stream);
      const mute = ctx.createGain(); mute.gain.value = 0;   // keeps the graph pulled without any output
      src.connect(node); node.connect(mute); mute.connect(ctx.destination);

      track.onended = () => this._lost('The audio device stopped delivering audio (unplugged or disabled).');
      track.onmute = () => this._emit('trackMute', { muted: true });
      track.onunmute = () => this._emit('trackMute', { muted: false });
      ctx.onstatechange = () => { this._emit('ctxState', { state: ctx.state }); if (ctx.state === 'suspended' || ctx.state === 'interrupted') ctx.resume().catch(() => {}); };
      navigator.mediaDevices.addEventListener?.('devicechange', this._onDeviceChange);

      Object.assign(this, { ctx, stream, node, worker, src });
      this.info = {
        deviceId: ts.deviceId || o.deviceId, deviceLabel: track.label, sampleRate: sr, requestedRate: o.sampleRate, trackRate: ts.sampleRate,
        resampled: ts.sampleRate && ts.sampleRate !== sr, inputChannels: nCh, chunk: o.chunk, chunkMs: (o.chunk / sr) * 1000,
        baseLatencyMs: (ctx.baseLatency || 0) * 1000, constraints: { echoCancellation: ts.echoCancellation, noiseSuppression: ts.noiseSuppression, autoGainControl: ts.autoGainControl },
      };
      this.startedAt = Date.now(); this.lastFrameAt = Date.now();
      this._watchdog = setInterval(() => this._watch(), 1000);
      try { this.wake = await navigator.wakeLock?.request('screen'); } catch { this.wake = null; }
      this._set('running');
      this._emit('started', this.info);
    } catch (e) {
      await this._teardown();
      this._set('error', friendly(e));
      if (this.wanted && e.name !== 'NotAllowedError') this._scheduleRecover();
      throw e;
    }
  }

  _fromWorker(m) {
    switch (m.type) {
      case 'frame': this.lastFrameAt = Date.now(); this._emit('frame', m); break;
      case 'events': this._emit('events', m.events); break;
      case 'excerpt': this._emit('excerpt', m); break;
      case 'recDone': { const w = this._recWaiters.shift(); if (w) w(m); break; }
      case 'calDone': { const w = this._calWaiters.get(m.channelId); if (w) { this._calWaiters.delete(m.channelId); w(m.result); } break; }
      case 'gap': this._emit('gap', m); break;
      case 'noInput': this._emit('noInput', m); break;
      case 'error': this._emit('workerError', m); break;
      default: break;
    }
  }

  _watch() {
    if (this.state !== 'running') return;
    if (Date.now() - this.lastFrameAt > 3000) this._lost('No audio data has arrived for 3 seconds.');
    else if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  _deviceChanged() {
    if (!this.wanted) return;
    if (this.state === 'recovering' || this.state === 'error') { clearTimeout(this._recoverTimer); this._recoverTimer = setTimeout(() => this._tryRecover(), 300); }
    else this._emit('devicesChanged', {});
  }

  async _lost(msg) {
    if (!this.wanted || this.state === 'recovering') return;
    this._emit('deviceLost', { message: msg, at: Date.now() });
    await this._teardown();
    this._set('recovering', msg);
    this._scheduleRecover();
  }
  _scheduleRecover(ms = 1500) { clearTimeout(this._recoverTimer); this._recoverTimer = setTimeout(() => this._tryRecover(), ms); }
  async _tryRecover() {
    if (!this.wanted) return;
    try { await this._open(); this._emit('recovered', { at: Date.now() }); }
    catch (e) { if (this.wanted) { this._set('recovering', friendly(e)); this._scheduleRecover(2000); } }
  }

  async _teardown() {
    clearInterval(this._watchdog); this._watchdog = null;
    navigator.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
    try { this.wake?.release(); } catch { /* ignore */ } this.wake = null;
    try { if (this.stream) { for (const t of this.stream.getTracks()) { t.onended = null; t.stop(); } } } catch { /* ignore */ }
    try { this.worker?.terminate(); } catch { /* ignore */ }
    try { this.node?.disconnect(); this.src?.disconnect(); } catch { /* ignore */ }
    try { if (this.ctx && this.ctx.state !== 'closed') { this.ctx.onstatechange = null; await this.ctx.close(); } } catch { /* ignore */ }
    this.ctx = this.stream = this.node = this.worker = this.src = null;
  }

  async stop(silent = false) {
    this.wanted = false; clearTimeout(this._recoverTimer);
    await this._teardown();
    this.info = null;
    if (!silent) { this._set('idle'); this._emit('stopped', {}); } else this.state = 'idle';
  }

  get running() { return this.state === 'running'; }
  get sampleRate() { return this.ctx?.sampleRate || this.info?.sampleRate || 48000; }
  _post(m) { this.worker?.postMessage(m); }

  setChannels(list) { if (this.opts) this.opts.channels = list; const n = this.info?.inputChannels ?? 99; this._post({ type: 'channels', channels: list.filter((c) => c.input < n) }); }
  configure(id, patch) { this._post({ type: 'configure', id, patch }); }
  subscribe(ids) { this.sub = ids; this._post({ type: 'subscribe', ids }); }
  setFps(fps) { if (this.opts) this.opts.fps = fps; this._post({ type: 'frameRate', fps }); }
  setExcerpt(e) { if (this.opts) this.opts.excerpt = e; this._post({ type: 'excerpt', excerpt: e }); }
  setLink(link) { if (this.opts) this.opts.link = link; this._post({ type: 'link', link }); }
  setPairs(pairs) { if (this.opts) this.opts.pairs = pairs; this._post({ type: 'pairs', pairs }); }
  resetHold(id) { this._post({ type: 'resetHold', id }); }
  resetDetector(id) { this._post({ type: 'resetDetector', id }); }
  setChunk(n) { if (this.opts) this.opts.chunk = n; this.node?.port.postMessage({ type: 'chunk', size: n }); if (this.info) { this.info.chunk = n; this.info.chunkMs = (n / this.sampleRate) * 1000; } }

  calibrationStart(id) { this._post({ type: 'calStart', id }); }
  calibrationFinish(id) { return new Promise((res) => { this._calWaiters.set(id, res); this._post({ type: 'calFinish', id }); }); }

  recordStart(ids) { this._post({ type: 'recStart', ids }); }
  recordStop(ids) { return new Promise((res) => { this._recWaiters.push(res); this._post({ type: 'recStop', ids }); }); }
}

function friendly(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError') return 'Microphone permission was denied. Allow audio input for this site in the browser address bar, then press Start again.';
  if (n === 'NotFoundError') return 'No audio input device was found. Check the USB connection of the interface.';
  if (n === 'NotReadableError') return 'The audio device is busy or blocked (another app may have exclusive control of it).';
  if (n === 'OverconstrainedError') return 'The selected device does not support the requested settings (sample rate / channels).';
  return (e && e.message) || String(e);
}
export { friendly as friendlyError, sleep };
