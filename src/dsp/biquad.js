// RBJ biquad filters (direct form II transposed).

export class Biquad {
  constructor(b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0) {
    this.b0 = b0; this.b1 = b1; this.b2 = b2; this.a1 = a1; this.a2 = a2;
    this.z1 = 0; this.z2 = 0;
  }
  static _norm(b0, b1, b2, a0, a1, a2) {
    return new Biquad(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0);
  }
  static highpass(fs, fc, q = Math.SQRT1_2) {
    const w = 2 * Math.PI * fc / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q);
    return Biquad._norm((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al);
  }
  static lowpass(fs, fc, q = Math.SQRT1_2) {
    const w = 2 * Math.PI * fc / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q);
    return Biquad._norm((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al);
  }
  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
  reset() { this.z1 = 0; this.z2 = 0; }
  /** Magnitude response (linear) at frequency f. */
  magnitude(fs, f) {
    const w = 2 * Math.PI * f / fs;
    const cr = Math.cos(w), ci = -Math.sin(w), c2r = Math.cos(2 * w), c2i = -Math.sin(2 * w);
    const nr = this.b0 + this.b1 * cr + this.b2 * c2r, ni = this.b1 * ci + this.b2 * c2i;
    const dr = 1 + this.a1 * cr + this.a2 * c2r, di = this.a1 * ci + this.a2 * c2i;
    return Math.hypot(nr, ni) / Math.hypot(dr, di);
  }
}

/** Filter a whole array (for offline use / tests). Returns a new Float32Array. */
export function filterArray(biquads, x) {
  const list = Array.isArray(biquads) ? biquads : [biquads];
  const y = new Float32Array(x.length);
  for (const b of list) b.reset();
  for (let i = 0; i < x.length; i++) {
    let v = x[i];
    for (const b of list) v = b.process(v);
    y[i] = v;
  }
  return y;
}
