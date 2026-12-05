// Application settings: defaults, channel model, persistence in the `kv` store.
import { DEFAULT_ALERT_CONFIG } from './alerts.js';

export const CHANNEL_LABEL_SUGGESTIONS = ['Vocal 1', 'Vocal 2', 'Guitar', 'Bass', 'Keys', 'Drums', 'Spare 1', 'Spare 2'];
export const CHUNK_SIZES = [128, 256, 512, 1024, 2048, 4096];

let cid = 0;
export const newChannelId = () => `ch-${Date.now().toString(36)}-${(cid++).toString(36)}`;

export function makeChannel(name, input, extra = {}) {
  return { id: newChannelId(), name, input, enabled: true, detector: {}, integrity: {}, ...extra };
}

export function defaultSettings() {
  const l = makeChannel('IEM Mix L', 0), r = makeChannel('IEM Mix R', 1);
  return {
    version: 1,
    audio: { deviceId: '', deviceLabel: '', sampleRate: 48000, channelCount: 2, chunk: 512, excerpt: { enabled: true, preMs: 600, postMs: 400 }, replayGainDb: -12 },
    channels: [l, r],
    pair: { enabled: true, a: l.id, b: r.id },
    link: { enabled: false, a: null, b: null },
    analysis: { fftSize: 4096, window: 'hann', averaging: 0.6, hold: false, holdDecay: 0, scale: 'log', fMin: 20, fMax: 20000, dbMin: -120, dbMax: 0, fps: 30, waterfallSeconds: 20, waterfallRange: [-110, -20] },
    alerts: structuredClone(DEFAULT_ALERT_CONFIG),
    integrity: { silenceDb: -65, minDropoutMs: 20, clipLevel: 0.999, overloadDb: -1 },
    ui: { selectedChannelId: l.id, page: 'dashboard' },
  };
}

function mergeDeep(base, patch) {
  if (Array.isArray(base) || !base || typeof base !== 'object') return patch === undefined ? base : patch;
  const out = { ...base };
  for (const k of Object.keys(patch || {})) out[k] = k in base && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? mergeDeep(base[k], patch[k]) : patch[k];
  return out;
}

export class Settings {
  constructor(store) { this.store = store; this.data = defaultSettings(); this.listeners = new Set(); this._t = null; }
  async load() {
    try {
      const row = await this.store.get('kv', 'settings');
      if (row?.value) this.data = mergeDeep(defaultSettings(), row.value);
      if (!this.data.channels.length) this.data.channels = defaultSettings().channels;
    } catch { /* defaults */ }
    return this.data;
  }
  save() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.store.put('kv', { key: 'settings', value: this.data }).catch(() => {}), 200);
  }
  flush() { clearTimeout(this._t); return this.store.put('kv', { key: 'settings', value: this.data }).catch(() => {}); }
  update(fn) { fn(this.data); this.save(); for (const l of this.listeners) l(this.data); }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  channel(id) { return this.data.channels.find((c) => c.id === id); }
  async kvGet(key) { return (await this.store.get('kv', key))?.value; }
  kvSet(key, value) { return this.store.put('kv', { key, value }); }
}
