// Synthetic test-signal generators. Used ONLY by unit tests, the validation harness and the
// frequency-response stimulus. They are never fed to the live dashboard as if they were captured audio.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gauss(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const N = (sr, sec) => Math.round(sr * sec);
export const dbToLin = (db) => 10 ** (db / 20);

export function silence(sr, sec) { return new Float32Array(N(sr, sec)); }

export function sine(sr, sec, f, amp = 0.5, phase = 0) {
  const x = new Float32Array(N(sr, sec));
  const w = 2 * Math.PI * f / sr;
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin(w * i + phase);
  return x;
}

export function whiteNoise(sr, sec, rmsAmp = 0.1, rng = mulberry32(1)) {
  const x = new Float32Array(N(sr, sec));
  for (let i = 0; i < x.length; i++) x[i] = rmsAmp * gauss(rng);
  return x;
}

/** Pink noise (Paul Kellet's economy filter), scaled to the requested RMS. */
export function pinkNoise(sr, sec, rmsAmp = 0.1, rng = mulberry32(2)) {
  const x = new Float32Array(N(sr, sec));
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, ss = 0;
  for (let i = 0; i < x.length; i++) {
    const w = gauss(rng);
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    x[i] = v; ss += v * v;
  }
  const g = rmsAmp / Math.sqrt(ss / x.length || 1);
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

export function mix(...sigs) {
  const len = Math.max(...sigs.map((s) => s.length));
  const out = new Float32Array(len);
  for (const s of sigs) for (let i = 0; i < s.length; i++) out[i] += s[i];
  return out;
}

/** Add `src` into `dst` starting at sample `at` (in place). */
export function addAt(dst, src, at, gain = 1) {
  for (let i = 0; i < src.length; i++) {
    const j = at + i;
    if (j >= 0 && j < dst.length) dst[j] += src[i] * gain;
  }
  return dst;
}

export function scale(x, g) { const y = new Float32Array(x.length); for (let i = 0; i < x.length; i++) y[i] = x[i] * g; return y; }
export function rmsOf(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / (x.length || 1)); }
export function peakOf(x) { let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return p; }

// ---------- Artifact generators ----------

/** 1–3 sample impulse (a digital "tick"). */
export function impulse(amp = 0.5, samples = 1) {
  const x = new Float32Array(samples);
  for (let i = 0; i < samples; i++) x[i] = i % 2 === 0 ? amp : -amp * 0.6;
  return x;
}

/** Short windowed white-noise burst, 1–2 ms (a broadband click). */
export function broadbandClick(sr, amp = 0.4, ms = 1.5, rng = mulberry32(7)) {
  const n = Math.max(4, Math.round(sr * ms / 1000));
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin(Math.PI * (i + 0.5) / n) * Math.sign(rng() - 0.5) * (0.6 + 0.4 * rng());
  return x;
}

/** Abrupt-onset damped low-frequency thump (an AC-coupling style pop). */
export function lowFreqPop(sr, amp = 0.6, f = 55, decayMs = 45, sec = 0.25) {
  const n = N(sr, sec);
  const x = new Float32Array(n);
  const tau = decayMs / 1000;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    x[i] = amp * Math.cos(2 * Math.PI * f * t + 0.6) * Math.exp(-t / tau);
  }
  return x;
}

/** Poisson random small impulses (vinyl-style crackle). */
export function crackleTrain(sr, sec, ratePerSec, ampLo, ampHi, rng = mulberry32(11)) {
  const x = new Float32Array(N(sr, sec));
  const lambda = ratePerSec / sr;
  for (let i = 0; i < x.length; i++) {
    if (rng() < lambda) {
      const a = ampLo + (ampHi - ampLo) * rng();
      const n = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < n && i + k < x.length; k++) x[i + k] += (k % 2 === 0 ? 1 : -0.6) * a * (rng() < 0.5 ? -1 : 1);
    }
  }
  return x;
}

/** Evenly spaced impulses. Returns array + the sample indices used. */
export function periodicImpulses(sr, sec, periodMs, amp, startMs = 100) {
  const x = new Float32Array(N(sr, sec));
  const idx = [];
  for (let t = startMs; t < sec * 1000; t += periodMs) {
    const i = Math.round(sr * t / 1000);
    if (i < x.length) { x[i] = amp; if (i + 1 < x.length) x[i + 1] = -amp * 0.6; idx.push(i); }
  }
  return { signal: x, indices: idx };
}

export function hardClip(x, gain = 1, limit = 1) {
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) { const v = x[i] * gain; y[i] = v > limit ? limit : v < -limit ? -limit : v; }
  return y;
}

/** Zero (or replace with a noise bed) the span [startSample, endSample). */
export function cutOut(x, startSample, endSample, bed = null) {
  const y = Float32Array.from(x);
  for (let i = startSample; i < Math.min(endSample, y.length); i++) y[i] = bed ? bed[i] : 0;
  return y;
}

/** Multiply by a gain ramp from 1 -> 0 between start and end samples. `curve` = 'linear' | 'exp'. */
export function fadeOut(x, startSample, endSample, curve = 'linear') {
  const y = Float32Array.from(x);
  for (let i = startSample; i < y.length; i++) {
    let g = 0;
    if (i < endSample) {
      const p = (i - startSample) / (endSample - startSample);
      g = curve === 'exp' ? 10 ** (-90 * p / 20) : 1 - p;
    }
    y[i] *= g;
  }
  return y;
}

// ---------- Music-like events (deliberately realistic, with finite attack times) ----------

function env(i, sr, attackMs, decayMs) {
  const t = i / sr * 1000;
  const a = attackMs > 0 ? Math.min(1, t / attackMs) : 1;
  return a * Math.exp(-t / decayMs);
}

export function kick(sr, amp = 0.8, rng = mulberry32(21)) {
  const n = N(sr, 0.35), x = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = 45 + 110 * Math.exp(-t / 0.03);
    ph += 2 * Math.PI * f / sr;
    const click = (t < 0.004 ? 0.35 * gauss(rng) * (1 - t / 0.004) : 0);
    x[i] = amp * (Math.sin(ph) * env(i, sr, 0.3, 90) + click);
  }
  return x;
}

export function snare(sr, amp = 0.6, rng = mulberry32(22)) {
  const n = N(sr, 0.4), x = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += 2 * Math.PI * 190 / sr;
    x[i] = amp * (0.7 * gauss(rng) * env(i, sr, 0.2, 55) * 0.5 + 0.5 * Math.sin(ph) * env(i, sr, 0.2, 40));
  }
  return x;
}

export function hihat(sr, amp = 0.25, openness = 1, rng = mulberry32(23)) {
  const n = N(sr, 0.5), x = new Float32Array(n);
  let p1 = 0;
  for (let i = 0; i < n; i++) {
    const w = gauss(rng);
    const hp = w - p1; p1 = w; // crude high-pass
    x[i] = amp * hp * 0.6 * env(i, sr, 0.15, 25 * openness);
  }
  return x;
}

export function cymbalCrash(sr, amp = 0.3, rng = mulberry32(24)) {
  const n = N(sr, 2.0), x = new Float32Array(n);
  let p1 = 0;
  for (let i = 0; i < n; i++) {
    const w = gauss(rng);
    const hp = w - 0.7 * p1; p1 = w;
    x[i] = amp * hp * 0.5 * env(i, sr, 0.3, 350);
  }
  return x;
}

/** Karplus–Strong plucked string (guitar or bass depending on frequency). */
export function pluck(sr, f = 196, amp = 0.5, sec = 1.2, damp = 0.4975, rng = mulberry32(25)) {
  const n = N(sr, sec), x = new Float32Array(n);
  const L = Math.max(2, Math.round(sr / f));
  const buf = new Float32Array(L);
  for (let i = 0; i < L; i++) buf[i] = rng() * 2 - 1;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    const nxt = (idx + 1) % L;
    const v = buf[idx];
    buf[idx] = damp * (buf[idx] + buf[nxt]);
    x[i] = amp * v * Math.min(1, i / (sr * 0.0005));
    idx = nxt;
  }
  return x;
}

export function bassPluck(sr, f = 55, amp = 0.7) { return pluck(sr, f, amp, 1.0, 0.499); }

/** Sibilant/plosive consonant: shaped noise burst 25–70 ms. */
export function vocalConsonant(sr, amp = 0.2, kind = 'ch', rng = mulberry32(26)) {
  const dur = kind === 't' ? 0.03 : kind === 'ch' ? 0.07 : 0.12;
  const n = N(sr, dur), x = new Float32Array(n);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const w = gauss(rng);
    const hp = w - 0.5 * p; p = w;
    const e = Math.sin(Math.PI * i / n) ** 0.5;
    x[i] = amp * hp * e * (kind === 't' ? env(i, sr, 0.3, 12) * 1.6 : 0.8);
  }
  return x;
}

export function keyAttack(sr, f = 262, amp = 0.35) {
  const n = N(sr, 1.5), x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * t + h) / (h * 1.3) * Math.exp(-t * (1.5 + h * 1.2));
    x[i] = amp * v * Math.min(1, t / 0.0008);
  }
  return x;
}

/** Sustained harmonic pad (chord) — gives the scene a continuous body. */
export function pad(sr, sec, freqs = [196, 247, 294], amp = 0.08) {
  const x = new Float32Array(N(sr, sec));
  for (const f of freqs) {
    const w = 2 * Math.PI * f / sr;
    for (let i = 0; i < x.length; i++) x[i] += amp * (Math.sin(w * i) + 0.4 * Math.sin(2 * w * i) + 0.15 * Math.sin(3 * w * i));
  }
  return x;
}

/**
 * Deterministic music-like scene (~120 BPM): kick, snare, hats, guitar, bass, keys, vocal consonants,
 * crash, plus pad and a low noise bed. Returns { signal, hits[] } where hits lists each musical event.
 */
export function musicScene(sr, sec, seed = 100, { noiseDb = -62, level = 1 } = {}) {
  const rng = mulberry32(seed);
  const x = pad(sr, sec);
  const hits = [];
  const beat = 0.5;
  const add = (sig, t, g = 1, name = '') => { addAt(x, sig, Math.round(sr * t), g); hits.push({ t, name }); };
  const kk = kick(sr, 0.8, rng), sn = snare(sr, 0.6, rng), hh = hihat(sr, 0.25, 1, rng), hho = hihat(sr, 0.25, 3, rng);
  const gt = [pluck(sr, 196, 0.4, 1.0, 0.4975, rng), pluck(sr, 247, 0.4, 1.0, 0.4975, rng), pluck(sr, 330, 0.35, 1.0, 0.4975, rng)];
  const bs = bassPluck(sr, 55, 0.6), ky = keyAttack(sr, 262, 0.3);
  const cons = [vocalConsonant(sr, 0.25, 't', rng), vocalConsonant(sr, 0.2, 'ch', rng), vocalConsonant(sr, 0.15, 's', rng)];
  const crash = cymbalCrash(sr, 0.3, rng);
  let bar = 0;
  for (let t = 0.4; t < sec - 0.6; t += beat, bar++) {
    const b = bar % 4;
    if (b === 0 || b === 2) add(kk, t, 0.9 + 0.1 * rng(), 'kick');
    if (b === 1 || b === 3) add(sn, t, 0.9 + 0.1 * rng(), 'snare');
    add(hh, t, 1, 'hat'); add(hh, t + beat / 2, 0.7, 'hat');
    if (b === 3) add(hho, t + beat / 2, 0.8, 'open-hat');
    if (b % 2 === 0) add(gt[bar % 3], t + 0.02, 1, 'guitar');
    if (b === 0) add(bs, t, 1, 'bass');
    if (b === 1) add(ky, t + 0.01, 1, 'keys');
    if (b === 2 && bar % 8 < 4) add(cons[(bar >> 1) % 3], t + 0.05, 1, 'vocal');
    if (bar % 16 === 0) add(crash, t, 1, 'crash');
  }
  const bed = whiteNoise(sr, sec, dbToLin(noiseDb), rng);
  for (let i = 0; i < x.length; i++) x[i] = x[i] * level + bed[i];
  return { signal: x, hits };
}

/** Log sine sweep (Farina), amplitude `amp`, with short fade-in/out. */
export function logSweep(sr, sec, f1 = 20, f2 = 20000, amp = 0.5, fade = 0.02) {
  const n = N(sr, sec), x = new Float32Array(n);
  const K = (sec * f1) / Math.log(f2 / f1);
  const L = sec / Math.log(f2 / f1);
  const nf = Math.round(fade * sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = amp * Math.sin(2 * Math.PI * K * (Math.exp(t / L) - 1));
    if (i < nf) v *= 0.5 - 0.5 * Math.cos(Math.PI * i / nf);
    if (i > n - nf) v *= 0.5 - 0.5 * Math.cos(Math.PI * (n - i) / nf);
    x[i] = v;
  }
  return x;
}

/** Linear sine sweep. */
export function linSweep(sr, sec, f1 = 20, f2 = 20000, amp = 0.5, fade = 0.02) {
  const n = N(sr, sec), x = new Float32Array(n);
  const k = (f2 - f1) / sec;
  const nf = Math.round(fade * sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = amp * Math.sin(2 * Math.PI * (f1 * t + 0.5 * k * t * t));
    if (i < nf) v *= 0.5 - 0.5 * Math.cos(Math.PI * i / nf);
    if (i > n - nf) v *= 0.5 - 0.5 * Math.cos(Math.PI * (n - i) / nf);
    x[i] = v;
  }
  return x;
}
