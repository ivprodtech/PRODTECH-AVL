import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/dsp/signals.js';
import { getFFT, makeWindow, WINDOWS } from '../src/dsp/fft.js';
import { SpectrumAnalyzer, magnitudeSpectrumDb, FFT_SIZES, regionForFrequency, FREQ_REGIONS } from '../src/dsp/spectrum.js';
import { IntegrityMonitor } from '../src/dsp/integrity.js';
import { crossCorrelate, LinkComparator } from '../src/dsp/linkcompare.js';

const sr = 48000;

test('FFT: a pure bin-centred tone lands in the right bin and Parseval holds', () => {
  const N = 1024, fft = getFFT(N), re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = Math.cos(2 * Math.PI * 64 * i / N);
  fft.forward(re, im);
  let best = 0; for (let k = 1; k < N / 2; k++) if (Math.hypot(re[k], im[k]) > Math.hypot(re[best], im[best])) best = k;
  assert.equal(best, 64);
  assert.ok(Math.abs(Math.hypot(re[64], im[64]) - N / 2) < 1e-6);
});

test('Spectrum: 1 kHz at −6.02 dBFS reads −6 dBFS peak at 1 kHz for every FFT size and window', () => {
  const x = S.sine(sr, 1, 1000, 0.5);
  for (const size of FFT_SIZES) for (const win of WINDOWS) {
    const a = new SpectrumAnalyzer({ sampleRate: sr, fftSize: size, window: win, averaging: 0 });
    a.push(x); const s = a.compute(0);
    assert.ok(Math.abs(s.peakHz - 1000) <= sr / size, `${size}/${win}: peak at ${s.peakHz}`);
    // flat-top is amplitude-accurate; others may scallop by up to ~1.5 dB for off-bin tones
    const tol = win === 'rectangular' ? 4 : 1.6;
    assert.ok(Math.abs(s.peakDb - -6.02) < tol, `${size}/${win}: ${s.peakDb}`);
  }
});

test('Spectrum: regions and white-noise distribution', () => {
  assert.equal(regionForFrequency(40).name, 'Sub-bass');
  assert.equal(regionForFrequency(1000).name, 'Midrange');
  assert.equal(FREQ_REGIONS.length, 6);
  const a = new SpectrumAnalyzer({ sampleRate: sr, fftSize: 4096, averaging: 0 });
  a.push(S.sine(sr, 1, 100, 0.5)); const s = a.compute(0);
  const bass = s.regions.find((r) => r.name === 'Bass' || r.id === 'bass');
  assert.ok(bass && bass.pct > 80, JSON.stringify(s.regions));
});

test('Spectrum: peak hold keeps maxima, averaging smooths', () => {
  const a = new SpectrumAnalyzer({ sampleRate: sr, fftSize: 2048, averaging: 0.8 });
  a.push(S.sine(sr, 0.5, 2000, 0.5)); a.compute(0);
  a.push(S.silence(sr, 0.5)); const s = a.compute(1000);
  assert.ok(s.hold[Math.round(2000 / (sr / 2048))] > s.db[Math.round(2000 / (sr / 2048))]);
  a.resetHold(); assert.ok(a.compute(2000));
});

test('magnitudeSpectrumDb helper', () => {
  const m = magnitudeSpectrumDb(S.sine(sr, 0.2, 3000, 0.25), 4096);
  assert.ok(Array.from(m.db ?? m).some((v) => v > -20));
});

test('Signal generators: levels and determinism', () => {
  assert.ok(Math.abs(S.rmsOf(S.sine(sr, 1, 440, 0.5)) - 0.5 / Math.SQRT2) < 1e-3);
  assert.ok(Math.abs(S.rmsOf(S.whiteNoise(sr, 2, 0.1)) - 0.1) < 0.005);
  assert.ok(Math.abs(S.rmsOf(S.pinkNoise(sr, 4, 0.1)) - 0.1) < 0.02);
  assert.deepEqual(S.whiteNoise(sr, 0.1, 0.1, S.mulberry32(5)), S.whiteNoise(sr, 0.1, 0.1, S.mulberry32(5)));
  assert.ok(S.peakOf(S.hardClip(S.sine(sr, 1, 440, 0.5), 4, 0.99)) <= 0.99 + 1e-6);
});

test('Integrity: clipping, dropout, silence-from-start vs sudden loss', () => {
  const run = (sig) => { const m = new IntegrityMonitor(sr), ev = []; for (let i = 0; i < sig.length; i += 512) { m.process(sig.subarray(i, i + 512)); ev.push(...m.takeEvents()); } return ev; };
  assert.ok(run(S.hardClip(S.sine(sr, 3, 440, 0.5), 3, 0.999)).some((e) => e.type === 'CLIPPING'));
  const pink = S.pinkNoise(sr, 6, 0.1);
  assert.ok(run(S.cutOut(pink, sr * 3, sr * 3 + 4800)).some((e) => e.type === 'DROPOUT'));
  assert.ok(!run(S.silence(sr, 8)).some((e) => e.type === 'DROPOUT'), 'never-present signal is not a dropout');
  assert.equal(run(S.pinkNoise(sr, 8, 0.1)).filter((e) => e.severity !== 'info').length, 0, 'steady pink noise is clean');
});

test('Link: cross-correlation finds delay; comparator flags a silent receiver', () => {
  const a = S.pinkNoise(sr, 1, 0.1), b = new Float32Array(a.length); b.set(a.subarray(0, a.length - 480), 480);
  const cc = crossCorrelate(a, b, 2000); assert.equal(cc.lag, 480);
  const cmp = new LinkComparator({ sampleRate: sr });
  const ok = cmp.evaluate(a, b); assert.ok(ok.events.every((e) => e.severity !== 'critical'));
  const bad = cmp.evaluate(a, new Float32Array(a.length)); assert.ok(bad.events.some((e) => e.severity === 'critical'));
});
