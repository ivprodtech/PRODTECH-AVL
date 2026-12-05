import test from 'node:test';
import assert from 'node:assert/strict';
import { generateStimulus, estimateDelay, measureResponse, deviationStats, compareCurves, interpAt, curveToCSV, serializeMeasurement, deserializeMeasurement } from '../src/dsp/freqresponse.js';
import { Biquad, filterArray } from '../src/dsp/biquad.js';

const sr = 48000;
const chain = (x) => filterArray([Biquad.highpass(sr, 100), Biquad.lowpass(sr, 8000)], x);
const delayBy = (x, n) => { const y = new Float32Array(x.length + n); y.set(x, n); return y; };

for (const kind of ['log-sweep', 'lin-sweep', 'pink']) {
  test(`recovers a known filter within 1 dB and the delay: ${kind}`, () => {
    const st = generateStimulus(kind, sr, { seconds: kind === 'pink' ? 20 : 8 });
    const meas = delayBy(chain(st.signal), 777);
    const r = measureResponse(st.signal, meas, sr, { stimulusKind: kind });
    assert.ok(Math.abs(r.delayMs - 777 / sr * 1000) < 0.1, `delay ${r.delayMs}`);
    const st2 = deviationStats(r);
    const expect = (f) => { // analytic butterworth magnitudes
      const hp = 1 / Math.sqrt(1 + (100 / f) ** 4), lp = 1 / Math.sqrt(1 + (f / 8000) ** 4);
      return 20 * Math.log10(hp * lp);
    };
    for (const f of [200, 1000, 3000, 6000]) assert.ok(Math.abs(interpAt(r.freqs, r.magDb, f) - (expect(f) - expect(1000))) < 1, `${f} Hz`);
    assert.ok(Math.abs(st2.lowCornerHz - 100) < 25, `low corner ${st2.lowCornerHz}`);
    assert.ok(Math.abs(st2.highCornerHz - 8000) < 1500, `high corner ${st2.highCornerHz}`);
  });
}

test('identical reference and measurement is flat', () => {
  const st = generateStimulus('log-sweep', sr, { seconds: 6 });
  const r = measureResponse(st.signal, st.signal, sr); const s = deviationStats(r);
  assert.ok(s.maxDb < 0.5 && s.minDb > -0.5); assert.deepEqual(r.warnings, []);
});

test('bad captures produce warnings instead of a confident curve', () => {
  const st = generateStimulus('log-sweep', sr, { seconds: 6 });
  const clipped = Float32Array.from(st.signal, (v) => Math.max(-1, Math.min(1, v * 40)));
  assert.ok(measureResponse(st.signal, clipped, sr).warnings.some((w) => /clipp/i.test(w)));
  const noise = new Float32Array(st.signal.length).map(() => (Math.random() - 0.5) * 0.001);
  assert.ok(measureResponse(st.signal, noise, sr).warnings.length > 0);
});

test('delay estimate sign, compare, CSV and serialization', () => {
  const st = generateStimulus('pink', sr, { seconds: 4 });
  assert.equal(estimateDelay(st.signal, delayBy(st.signal, 300), sr).lag, 300);
  const a = measureResponse(st.signal, st.signal, sr), b = measureResponse(st.signal, filterArray([Biquad.lowpass(sr, 5000)], st.signal), sr);
  const c = compareCurves(a, b); assert.ok(c.maxAbsDb > 3); assert.equal(c.freqs.length, a.freqs.length);
  assert.match(curveToCSV(a), /^frequency_hz,magnitude_db,coherence/);
  const back = deserializeMeasurement(JSON.parse(JSON.stringify(serializeMeasurement(b, { name: 'x' }))));
  assert.equal(back.name, 'x'); assert.ok(Math.abs(interpAt(back.freqs, back.magDb, 8000) - interpAt(b.freqs, b.magDb, 8000)) < 0.01);
});

test('unknown stimulus is rejected', () => assert.throws(() => generateStimulus('nope', sr)));
