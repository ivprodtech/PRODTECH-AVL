// Tiny promise wrapper over IndexedDB with an in-memory fallback (used in tests, private windows, or when IDB is blocked).
// Stores: kv (settings), events, excerpts (audio blobs), measurements (frequency response), sessions, scans (RF).

export const STORES = ['kv', 'events', 'excerpts', 'measurements', 'sessions', 'scans'];
const KEYPATH = { kv: 'key' };           // all other stores use `id`
const kp = (s) => KEYPATH[s] || 'id';

export class MemoryStore {
  constructor() { this.kind = 'memory'; this.data = Object.fromEntries(STORES.map((s) => [s, new Map()])); }
  async get(s, k) { return this.data[s].get(k); }
  async put(s, v) { this.data[s].set(v[kp(s)], v); return v[kp(s)]; }
  async delete(s, k) { this.data[s].delete(k); }
  async all(s) { return [...this.data[s].values()]; }
  async clear(s) { if (s) this.data[s].clear(); else for (const m of Object.values(this.data)) m.clear(); }
  async count(s) { return this.data[s].size; }
}

export class IdbStore {
  constructor(db) { this.kind = 'indexeddb'; this.db = db; }
  static open(name = 'lyvn', version = 1) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: kp(s) });
      };
      req.onsuccess = () => resolve(new IdbStore(req.result));
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
  }
  _tx(s, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(s, mode);
      const st = tx.objectStore(s);
      let out;
      try { out = fn(st); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  get(s, k) { return this._tx(s, 'readonly', (st) => st.get(k)); }
  put(s, v) { return this._tx(s, 'readwrite', (st) => st.put(v)); }
  delete(s, k) { return this._tx(s, 'readwrite', (st) => st.delete(k)); }
  all(s) { return this._tx(s, 'readonly', (st) => st.getAll()); }
  count(s) { return this._tx(s, 'readonly', (st) => st.count()); }
  async clear(s) {
    for (const n of (s ? [s] : STORES)) await this._tx(n, 'readwrite', (st) => st.clear());
  }
}

/** Open the best available store. Never throws: falls back to memory (and reports it via `.kind`). */
export async function openStore(name = 'lyvn') {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('no indexedDB');
    return await IdbStore.open(name);
  } catch (e) {
    const m = new MemoryStore();
    m.fallbackReason = String(e && e.message || e);
    return m;
  }
}
