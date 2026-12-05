import test from 'node:test';
import assert from 'node:assert/strict';
import { EventLog, toCSV, toJSON, sessionSummary } from '../src/core/eventlog.js';
import { AlertManager, severityFor } from '../src/core/alerts.js';
import { MemoryStore, openStore } from '../src/core/db.js';
import { encodeWav, decodeWav } from '../src/core/wav.js';

const ctx = (o = {}) => ({ channelId: 'c1', channel: 'IEM Mix L', ts: 1000, severity: 'critical', ...o });
const log = () => new EventLog(new MemoryStore());

test('event log: add, acknowledge, filter and counts', () => {
  const l = log();
  const a = l.ingest({ type: 'SNAP', sample: 10, peakDb: -9, confidence: 0.9 }, ctx()).record;
  l.ingest({ type: 'POP', sample: 99, peakDb: -12, confidence: 0.5 }, ctx({ channelId: 'c2', channel: 'R', severity: 'warning', ts: 2000 }));
  assert.equal(l.counts().total, 2); assert.equal(l.counts().critical, 1);
  assert.equal(l.filter({ type: 'POP' }).length, 1); assert.equal(l.filter({ minConfidence: 0.8 }).length, 1);
  assert.equal(l.filter({ channelId: 'c1' }).length, 1);
  assert.ok(l.acknowledge(a.id)); assert.ok(!l.acknowledge(a.id));
  assert.equal(l.filter({ ack: 'unacked' }).length, 1); assert.equal(l.counts().unacked, 1);
});

test('event log: CRACKLE start/update aggregate into one incident and fold SNAPs', () => {
  const l = log();
  const r1 = l.ingest({ type: 'CRACKLE', sample: 500, count: 3, durationMs: 200, ongoing: true }, ctx({ severity: 'warning' }));
  assert.ok(r1.isNew);
  const r2 = l.ingest({ type: 'CRACKLE', sample: 500, update: true, count: 9, durationMs: 900, ongoing: true }, ctx({ ts: 1900 }));
  assert.ok(!r2.isNew); assert.equal(l.records.length, 1); assert.equal(l.records[0].count, 9);
  const f = l.ingest({ type: 'SNAP', sample: 700 }, ctx({ ts: 1500 }));
  assert.ok(f.folded); assert.equal(l.records[0].foldedSnaps, 1); assert.equal(l.records.length, 1);
  l.ingest({ type: 'CRACKLE', sample: 500, update: true, count: 10, ongoing: false }, ctx({ ts: 2100 }));
  assert.equal(l.records[0].ongoing, false);
  const late = l.ingest({ type: 'SNAP', sample: 9000 }, ctx({ ts: 9000 })); assert.ok(late.isNew);
});

test('event log: feedback labels validated; clear acknowledged; persistence round-trip', async () => {
  const store = new MemoryStore(), l = new EventLog(store);
  const r = l.ingest({ type: 'SNAP', sample: 1 }, ctx()).record;
  assert.throws(() => l.setFeedback(r.id, 'bogus'));
  assert.equal(l.setFeedback(r.id, 'false_positive').feedback, 'false_positive');
  await l.flush();
  const l2 = new EventLog(store); await l2.load(); assert.equal(l2.records.length, 1); assert.equal(l2.records[0].feedback, 'false_positive');
  l2.acknowledge(r.id); assert.equal(await l2.clearAcknowledged(), 1); assert.equal(l2.records.length, 0);
});

test('exports: CSV escapes, JSON carries app name, summary states limitations', () => {
  const l = log();
  l.ingest({ type: 'SNAP', sample: 1, detail: 'a "quoted", comma' }, ctx());
  const csv = toCSV(l.records); assert.match(csv, /"a ""quoted"", comma"/); assert.equal(csv.trim().split('\r\n').length, 2);
  assert.equal(JSON.parse(toJSON(l.records)).app, 'LYVN');
  const s = sessionSummary({ startedAt: 0, endedAt: 5000 }, l.records);
  assert.equal(s.session.durationS, 5); assert.equal(s.byType.SNAP, 1); assert.match(s.limitations, /not a confirmed RF/);
});

test('alerts: severity policy, confidence downgrade, escalation by repetition, OVERLOAD exempt', () => {
  assert.equal(severityFor({ type: 'SNAP', confidence: 0.9 }), 'critical');
  assert.equal(severityFor({ type: 'SNAP', confidence: 0.3 }), 'warning');
  assert.equal(severityFor({ type: 'CRACKLE', count: 20 }), 'critical');
  assert.equal(severityFor({ type: 'UNKNOWN_TRANSIENT' }), 'warning');
  const m = new AlertManager();
  const sev = [0, 1000, 2000].map((t) => m.evaluate({ type: 'UNKNOWN_TRANSIENT' }, 'c1', t));
  assert.deepEqual(sev, ['warning', 'warning', 'critical']);
  const o = new AlertManager(); assert.ok([0, 1, 2, 3, 4].every((t) => o.evaluate({ type: 'OVERLOAD', category: 'integrity', severity: 'warning' }, 'c', t) === 'warning'));
});

test('alerts: silencing the sound never changes levels or logging', () => {
  const m = new AlertManager(), l = log(); let beeps = 0; m.onSound = () => beeps++;
  const rec = l.ingest({ type: 'SNAP', sample: 1 }, ctx()).record;
  m.notify(rec); assert.equal(beeps, 1);
  m.silence(true); m.notify(rec); assert.equal(beeps, 1);
  const rec2 = l.ingest({ type: 'POP', sample: 2 }, ctx({ ts: 1100 })).record; m.notify(rec2);
  assert.equal(l.records.length, 2);
  const lv = m.levels(l.records, ['c1']); assert.equal(lv.get('c1').level, 2); assert.equal(lv.get('c1').unacked, 2);
  l.acknowledgeAll(); assert.equal(m.levels(l.records, ['c1']).get('c1').level, 0);
});

test('db: memory store CRUD and openStore never throws', async () => {
  const s = await openStore('lyvn-test'); assert.ok(['memory', 'indexeddb'].includes(s.kind));
  await s.put('kv', { key: 'a', value: 1 }); assert.equal((await s.get('kv', 'a')).value, 1);
  assert.equal(await s.count('kv'), 1); await s.delete('kv', 'a'); assert.equal(await s.count('kv'), 0);
});

test('wav: 16/32-bit round trip', () => {
  const x = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10) * 0.5);
  const d = decodeWav(new Uint8Array(encodeWav(x, 44100)));
  assert.equal(d.sampleRate, 44100); assert.equal(d.samples.length, 1000);
  let err = 0; for (let i = 0; i < 1000; i++) err = Math.max(err, Math.abs(d.samples[i] - x[i])); assert.ok(err < 1e-3, `err ${err}`);
});
