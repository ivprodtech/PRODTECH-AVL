// Radix-2 FFT, window functions and small numeric helpers. No dependencies.

export class FFT {
  constructor(n) {
    if (n < 2 || (n & (n - 1)) !== 0) throw new Error('FFT size must be a power of two');
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      const a = (2 * Math.PI * i) / n;
      this.cos[i] = Math.cos(a);
      this.sin[i] = Math.sin(a);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n) | 0;
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  /** In-place forward transform (e^{-i...}). */
  forward(re, im) {
    const n = this.n, rev = this.rev, cos = this.cos, sin = this.sin;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = im[l] * cos[k] - re[l] * sin[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  }

  /** In-place inverse transform (scaled by 1/n). */
  inverse(re, im) {
    this.forward(im, re);
    const s = 1 / this.n;
    for (let i = 0; i < this.n; i++) { re[i] *= s; im[i] *= s; }
  }
}

const fftCache = new Map();
export function getFFT(n) {
  let f = fftCache.get(n);
  if (!f) { f = new FFT(n); fftCache.set(n, f); }
  return f;
}

export const WINDOWS = ['hann', 'blackman', 'blackman-harris', 'flattop', 'rectangular'];

/** Periodic windows (correct for spectral analysis). */
export function makeWindow(type, n) {
  const w = new Float64Array(n);
  const tp = 2 * Math.PI / n;
  for (let i = 0; i < n; i++) {
    const x = tp * i;
    switch (type) {
      case 'hann': w[i] = 0.5 - 0.5 * Math.cos(x); break;
      case 'blackman': w[i] = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x); break;
      case 'blackman-harris':
        w[i] = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x); break;
      case 'flattop':
        w[i] = 0.21557895 - 0.41663158 * Math.cos(x) + 0.277263158 * Math.cos(2 * x)
          - 0.083578947 * Math.cos(3 * x) + 0.006947368 * Math.cos(4 * x); break;
      default: w[i] = 1;
    }
  }
  return w;
}

export function windowStats(w) {
  let s = 0, s2 = 0;
  for (let i = 0; i < w.length; i++) { s += w[i]; s2 += w[i] * w[i]; }
  return { sum: s, sumSq: s2, enbw: (w.length * s2) / (s * s) };
}

export const nextPow2 = (n) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));
export const toDb = (lin, floor = 1e-10) => 20 * Math.log10(Math.max(lin, floor));
export const fromDb = (db) => 10 ** (db / 20);
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
