import test from 'node:test';
import assert from 'node:assert/strict';
import { noiseFloor, findPeaks, ScanAccumulator, compareScans, BAND_902_928 } from '../src/rf/analysis.js';
import { RtlPowerParser, ImportProvider, RFProvider } from '../src/rf/scanner.js';

// Synthetic *test vectors* for the maths only. The application never fabricates RF data.
const mk = (n, base = -80, peaks = {}) => Float32Array.from({ length: n }, (_, i) => base + (peaks[i] ?? 0) + Math.sin(i) * 0.5);

test('noise floor is robust to narrow peaks; peaks are found and separated', () => {
  const p = mk(1000, -80, { 300: 30, 301: 25, 700: 20 });
  assert.ok(Math.abs(noiseFloor(p) - -80) < 1.5);
  const pk = findPeaks(p, 902e6, 25e3); assert.equal(pk.length, 2);
  assert.ok(Math.abs(pk[0].hz - (902e6 + 300 * 25e3)) <= 25e3);
});

test('accumulator: occupancy and interference regions', () => {
  const acc = new ScanAccumulator({ startHz: 902e6, stopHz: 902e6 + 999 * 25e3, stepHz: 25e3 });
  for (let s = 0; s < 20; s++) acc.add({ t: s, startHz: 902e6, stepHz: 25e3, power: mk(1000, -80, s % 2 ? { 400: 25, 401: 25 } : {}) });
  assert.equal(acc.sweeps, 20); assert.ok(Math.abs(acc.occupancy()[400] - 0.5) < 0.01);
  const regs = acc.interferenceRegions(); assert.equal(regs.length, 1);
  assert.ok(regs[0].loHz <= 902e6 + 400 * 25e3 && regs[0].hiHz >= 902e6 + 401 * 25e3); assert.ok(regs[0].aboveFloorDb > 20);
});

test('compareScans reports rise where the second scan is hotter', () => {
  const mkScan = (extra) => { const a = new ScanAccumulator({ startHz: 902e6, stopHz: 902e6 + 99 * 25e3, stepHz: 25e3 }); a.add({ t: 0, startHz: 902e6, stepHz: 25e3, power: mk(100, -80, extra) }); return a.snapshot(); };
  const d = compareScans(mkScan({}), mkScan({ 50: 15 })); assert.ok(d.overlap && d.maxRiseDb > 14);
  assert.equal(compareScans(mkScan({}), { ...mkScan({}), startHz: 1e9, stopHz: 1.1e9 }).overlap, false);
});

test('rtl_power parser merges hops into a sweep and rejects junk', () => {
  const p = new RtlPowerParser(), out = [];
  const lines = ['2026-01-01, 10:00:00, 902000000, 903000000, 250000, 100, -70.0, -71.0, -72.0, -73.0',
    '2026-01-01, 10:00:00, 903000000, 904000000, 250000, 100, -60.0, -61.0, -62.0, -63.0',
    '2026-01-01, 10:00:01, 902000000, 903000000, 250000, 100, -70.0, -71.0, -72.0, -73.0', 'garbage', ''];
  for (const l of lines) { const f = p.push(l); if (f) out.push(f); } const f = p.flush(); if (f) out.push(f);
  assert.equal(out.length, 2); assert.equal(out[0].power.length, 8); assert.equal(out[0].power[4], -60);
});

test('ImportProvider is never LIVE and reports bad files', () => {
  const ip = new ImportProvider(); assert.equal(ip.live, false);
  assert.equal(ip.load('not a scan'), 0); assert.equal(ip.state, 'error');
  const ok = new ImportProvider(), seen = []; ok.addEventListener('sweep', (e) => seen.push(e.detail));
  assert.equal(ok.load('2026-01-01, 10:00:00, 902000000, 903000000, 250000, 100, -70, -71, -72, -73'), 1); assert.equal(seen.length, 1);
});

test('base provider is not live and the band is the 902–928 MHz variant', () => {
  assert.equal(new RFProvider('x', 'x').live, false); assert.equal(BAND_902_928.startHz, 902e6);
});
