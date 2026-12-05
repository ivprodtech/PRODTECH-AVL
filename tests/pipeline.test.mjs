import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/dsp/signals.js';
import { Pipeline } from '../src/workers/pipeline.js';

const sr = 48000;
function feed(pipe, chans, chunk = 512) {
  const n = chans[0].length;
  let t = 0;
  for (let i = 0; i < n; i += chunk) {
    pipe.processChunk(chans.map((c) => c.subarray(i, Math.min(n, i + chunk)).slice()), i, 0);
    t += chunk;
  }
}
function mk(extra = {}) {
  const out = [];
  const clock = { t: 1_000_000 };
  const pipe = new Pipeline({ sampleRate: sr, channels: [{ id: 'L', input: 0 }, { id: 'R', input: 1 }], ...extra }, (m) => out.push(m), () => clock.t);
  return { pipe, out, clock };
}
const events = (out) => out.filter((m) => m.type === 'events').flatMap((m) => m.events);

test('independent channels: artifact on L only is reported on L only, with timestamp and excerpt', () => {
  const { pipe, out } = mk();
  const bed = () => S.whiteNoise(sr, 6, S.dbToLin(-62), S.mulberry32(Math.random() * 1e6 | 0));
  const L = bed(), R = bed();
  S.addAt(L, S.broadbandClick(sr, 0.4), Math.round(sr * 3));
  feed(pipe, [L, R]);
  const ev = events(out).filter((e) => e.source === 'scp');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].channelId, 'L');
  assert.equal(ev[0].raw.type, 'SNAP');
  const ex = out.filter((m) => m.type === 'excerpt');
  assert.equal(ex.length, 1);
  assert.equal(ex[0].uid, ev[0].uid);
  const expectLen = Math.round(sr * 1.0);
  assert.ok(Math.abs(ex[0].samples.length - expectLen) < 64, `excerpt length ${ex[0].samples.length}`);
  // the click must sit inside the excerpt, ~pre-roll from the start
  let pk = 0, pi = 0; ex[0].samples.forEach((v, i) => { if (Math.abs(v) > pk) { pk = Math.abs(v); pi = i; } });
  assert.ok(pk > 0.2 && Math.abs(pi - sr * 0.6) < sr * 0.01, `peak at ${pi}`);
});

test('meter frames report peak/RMS and subscribed spectrum only', () => {
  const { pipe, out, clock } = mk();
  pipe.subscribe(['L']);
  const tone = S.sine(sr, 2, 1000, 0.5);
  const quiet = S.silence(sr, 2);
  // advance fake clock so frames are emitted
  for (let i = 0; i < tone.length; i += 512) { clock.t += 11; pipe.processChunk([tone.subarray(i, i + 512).slice(), quiet.subarray(i, i + 512).slice()], i, 0); }
  const frames = out.filter((m) => m.type === 'frame');
  assert.ok(frames.length > 20);
  const f = frames.at(-1);
  assert.ok(Math.abs(f.channels.L.peakDb - -6.02) < 0.5, `peak ${f.channels.L.peakDb}`);
  assert.ok(Math.abs(f.channels.L.rmsDb - -9.03) < 0.6, `rms ${f.channels.L.rmsDb}`);
  assert.ok(f.channels.L.spectrum, 'subscribed channel has spectrum');
  assert.equal(f.channels.R.spectrum, undefined);
  assert.ok(Math.abs(f.channels.L.spectrum.peakHz - 1000) < 5);
  assert.ok(Math.abs(f.channels.L.spectrum.peakDb - -6.02) < 0.5);
  assert.ok(f.channels.R.peakDb < -100);
});

test('dropout on one channel is detected as integrity event on that channel', () => {
  const { pipe, out } = mk();
  const base = S.pinkNoise(sr, 4, 0.1);
  const L = S.cutOut(base.slice(), Math.round(sr * 2), Math.round(sr * 2.3));
  feed(pipe, [L, base.slice()]);
  const ev = events(out).filter((e) => e.source === 'integrity');
  assert.ok(ev.some((e) => e.channelId === 'L' && e.raw.type === 'DROPOUT'), JSON.stringify(ev.map((e) => [e.channelId, e.raw.type])));
  assert.ok(!ev.some((e) => e.channelId === 'R' && e.raw.type === 'DROPOUT'));
});

test('stereo pair: one side lost is reported against the lost channel', () => {
  const { pipe, out, clock } = mk({ pairs: [{ a: 'L', b: 'R' }] });
  const a = S.pinkNoise(sr, 4, 0.1), b = S.cutOut(S.pinkNoise(sr, 4, 0.1, S.mulberry32(9)), Math.round(sr * 1), 4 * sr);
  for (let i = 0; i < a.length; i += 512) { clock.t += 11; pipe.processChunk([a.subarray(i, i + 512).slice(), b.subarray(i, i + 512).slice()], i, 0); }
  const ev = events(out);
  assert.ok(ev.some((e) => e.channelId === 'R' && e.raw.type === 'ONE_CHANNEL_LOST'), JSON.stringify(ev.map((e) => [e.channelId, e.raw.type])));
});

test('stream gap is flagged and does not create a false transient', () => {
  const { pipe, out } = mk();
  const bed = S.pinkNoise(sr, 4, 0.05);
  let n = 0;
  for (let i = 0; i < bed.length; i += 512) {
    const frame = i + (i >= sr * 2 ? 4096 : 0);   // 4096 frames lost at 2 s
    pipe.processChunk([bed.subarray(i, i + 512).slice(), bed.subarray(i, i + 512).slice()], frame, 0); n++;
  }
  assert.equal(out.filter((m) => m.type === 'gap').length, 1);
  assert.equal(events(out).filter((e) => e.source === 'scp').length, 0);
});

test('calibration returns thresholds above material that would have alerted', () => {
  const { pipe, out } = mk();
  pipe.startCalibration('L');
  const m = S.musicScene(sr, 20, 321).signal;
  feed(pipe, [m, m.slice()]);
  const res = pipe.finishCalibration('L');
  assert.ok(res.config.snapDb >= 20);
  assert.ok(res.analysedSeconds > 15);
  assert.ok(out.some((x) => x.type === 'calDone'));
});

test('record start/stop returns the exact samples captured', () => {
  const { pipe } = mk();
  const x = S.sine(sr, 1, 440, 0.3);
  pipe.startRecord(['L']);
  feed(pipe, [x, x.slice()]);
  const got = pipe.stopRecord(['L']);
  assert.equal(got.L.length, x.length);
  assert.ok(Math.abs(got.L[1000] - x[1000]) < 1e-6);
});

test('link comparator: receiver side silent while transmitter side has signal -> critical divergence', () => {
  const { pipe, out } = mk({ link: { a: 'L', b: 'R', windowMs: 1000 } });
  const tx = S.pinkNoise(sr, 6, 0.1);
  const rx = S.cutOut(tx, Math.round(sr * 3), tx.length);
  feed(pipe, [tx, rx]);
  const ev = events(out).filter((e) => e.source === 'link');
  assert.ok(ev.some((e) => e.raw.type === 'LINK_DIVERGENCE' && e.raw.severity === 'critical'), JSON.stringify(ev));
});

test('processing keeps far ahead of real time (2 channels, 16k spectrum subscribed)', () => {
  const { pipe } = mk();
  pipe.setChannels([{ id: 'L', input: 0, spectrum: { fftSize: 16384 } }, { id: 'R', input: 1 }]);
  pipe.subscribe(['L', 'R']);
  const m = S.musicScene(sr, 10, 5).signal;
  const t0 = performance.now(); feed(pipe, [m, m.slice()]); const ms = performance.now() - t0;
  assert.ok(ms < 10000 / 5, `${ms.toFixed(0)} ms for 10 s of audio`);
});
