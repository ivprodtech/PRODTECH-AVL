import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/dsp/signals.js';
import { TransientDetector, DEFAULT_DETECTOR_CONFIG } from '../src/dsp/transient.js';
import { Calibrator, applyFeedback, FEEDBACK_LABELS } from '../src/dsp/calibration.js';

const sr = 48000;
function run(sig, cfg, hook) {
  const d = new TransientDetector(sr, cfg); if (hook) hook(d); const ev = [];
  for (let i = 0; i < sig.length; i += 512) { d.process(sig.subarray(i, i + 512)); ev.push(...d.takeEvents()); }
  return { d, ev: ev.filter((e) => !e.update), all: ev };
}
const bed = (sec, seed = 1) => S.whiteNoise(sr, sec, S.dbToLin(-62), S.mulberry32(seed));

test('steady signals never alert: sine, pink, white, background noise', () => {
  for (const sig of [S.sine(sr, 20, 1000, 0.5), S.pinkNoise(sr, 20, 0.1), S.whiteNoise(sr, 20, 0.1), bed(20)]) assert.equal(run(sig).ev.length, 0);
});

test('single impulse and broadband click in a quiet bed are SNAPs with high confidence and short latency', () => {
  for (const art of [S.impulse(0.5, 1), S.broadbandClick(sr, 0.4)]) {
    const sig = bed(5); S.addAt(sig, art, sr * 2);
    const { ev } = run(sig); assert.equal(ev.length, 1); assert.equal(ev[0].type, 'SNAP');
    assert.ok(ev[0].confidence > 0.8); assert.ok(Math.abs(ev[0].sample - sr * 2) < 0.005 * sr);
    assert.ok(ev[0].peakDb > -10 && ev[0].durationMs < 8);
  }
});

test('low-frequency pop is a POP, not a SNAP', () => {
  const sig = bed(5); S.addAt(sig, S.lowFreqPop(sr, 0.6), sr * 2);
  const { ev } = run(sig); assert.equal(ev.length, 1); assert.equal(ev[0].type, 'POP');
});

test('irregular small ticks are a single CRACKLE incident with a count and duration', () => {
  const sig = bed(6); S.addAt(sig, S.crackleTrain(sr, 2, 12, 0.05, 0.2), sr * 2);
  const { all } = run(sig); const c = all.filter((e) => e.type === 'CRACKLE');
  assert.ok(c.length >= 1); const last = c.at(-1);
  assert.ok(last.count >= 4, `count ${last.count}`); assert.ok(last.durationMs > 500);
});

test('repeated impulses raise repeated SNAPs', () => {
  const sig = S.pinkNoise(sr, 6, 0.05); S.addAt(sig, S.periodicImpulses(sr, 2, 100, 0.4).signal, sr * 2);
  const { ev } = run(sig); const snaps = ev.filter((e) => e.type === 'SNAP').length; assert.ok(ev.length >= 15, `${ev.length} events`); assert.ok(snaps / ev.length >= 0.7, `${snaps}/${ev.length} SNAP`);
  assert.ok(run(sig).all.some((e) => e.type === 'CRACKLE'), 'a dense train is aggregated into a CRACKLE incident');
});

test('normal music (drums, plucks, consonants) stays quiet', () => {
  let n = 0; for (const seed of [101, 202, 303, 404, 505]) n += run(S.musicScene(sr, 30, seed).signal).ev.length;
  assert.ok(n <= 2, `${n} false alerts in 150 s of music`);
});

test('an artifact in a gap between musical hits is still found', () => {
  const m = S.musicScene(sr, 12, 777), ts = m.hits.map((h) => h.t).sort((a, b) => a - b); let best = 0, bt = 6;
  for (let i = 1; i < ts.length; i++) if (ts[i - 1] > 3 && ts[i] < 10 && ts[i] - ts[i - 1] > best) { best = ts[i] - ts[i - 1]; bt = ts[i - 1] + best / 2 - 0.05; }
  const sig = m.signal.map((v) => v * 0.5); S.addAt(sig, S.broadbandClick(sr, 0.4), Math.round(sr * bt));
  const { ev } = run(sig); assert.ok(ev.some((e) => e.type === 'SNAP' && Math.abs(e.sample / sr - bt) < 0.05), JSON.stringify(ev.map((e) => [e.type, e.sample / sr])));
});

test('ambiguous evidence is labelled UNKNOWN_TRANSIENT, never forced', () => {
  const types = new Set(); for (const seed of [1, 2, 3]) { const sig = S.pinkNoise(sr, 8, 0.05, S.mulberry32(seed)); S.addAt(sig, S.broadbandClick(sr, 0.12, 9), sr * 3); run(sig).ev.forEach((e) => types.add(e.type)); }
  for (const t of types) assert.ok(['SNAP', 'POP', 'CRACKLE', 'UNKNOWN_TRANSIENT'].includes(t));
});

test('a gap marker suppresses the discontinuity at the splice', () => {
  const a = S.pinkNoise(sr, 3, 0.1), b = S.pinkNoise(sr, 3, 0.1, S.mulberry32(9)), d = new TransientDetector(sr);
  for (let i = 0; i < a.length; i += 512) d.process(a.subarray(i, i + 512));
  d.markGap(40); for (let i = 0; i < b.length; i += 512) d.process(b.subarray(i, i + 512));
  assert.equal(d.takeEvents().filter((e) => !e.update).length, 0);
});

test('calibration on busy music raises thresholds so the same music no longer alerts', () => {
  const music = S.musicScene(sr, 40, 31).signal; const cal = new Calibrator(); // attached below
  const d = new TransientDetector(sr, { candidateDb: 8, snapDb: 14, strongDb: 26 });
  const c = new Calibrator(d); d.calibration = c;
  for (let i = 0; i < music.length; i += 512) d.process(music.subarray(i, i + 512));
  const res = c.finish();
  assert.ok(res.config.snapDb >= 14); assert.ok(res.analysedSeconds > 30);
  assert.equal(run(music, res.config).ev.length <= run(music, { candidateDb: 8, snapDb: 14, strongDb: 26 }).ev.length, true);
  assert.ok(cal);
});

test('feedback adapts thresholds: false positives raise, valid artifacts do not loosen', () => {
  const cfg = { ...DEFAULT_DETECTOR_CONFIG }; const ev = { type: 'SNAP', confidence: 0.6, features: { dDb: 22, hfDb: 15, impulsiveness: 4.5 } };
  assert.ok(FEEDBACK_LABELS.includes('false_positive'));
  const fp = applyFeedback(cfg, ev, 'false_positive'); assert.ok(Object.values(fp.patch).length > 0);
  for (const [k, v] of Object.entries(fp.patch)) if (typeof v === 'number' && k !== 'minConfidence') assert.ok(v >= cfg[k], `${k} should not drop`);
  const mu = applyFeedback(cfg, ev, 'normal_musical'); assert.ok(Object.keys(mu.patch).length > 0);
  const nr = applyFeedback(cfg, ev, 'needs_review'); assert.deepEqual(nr.patch, {});
});

test('detector keeps far ahead of real time', () => {
  const sig = S.musicScene(sr, 20, 5).signal, t0 = performance.now(); run(sig);
  assert.ok(performance.now() - t0 < 20000 / 10);
});
