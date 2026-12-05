// AudioWorklet: collects raw input samples (no gain, no processing) into fixed-size chunks and sends them straight
// to the DSP worker over a MessagePort, so the UI thread is never on the audio path.
/* global currentFrame, AudioWorkletProcessor, registerProcessor */

class LyvnCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.channels = o.channels || 1;
    this.chunk = Math.max(128, o.chunk || 512);
    this.out = null;
    this.fill = 0;
    this.startFrame = 0;
    this.noInput = 0;
    this._alloc();
    this.port.onmessage = (e) => {
      if (e.data.type === 'port') this.out = e.data.port;
      else if (e.data.type === 'chunk') { this.chunk = Math.max(128, e.data.size | 0); this.fill = 0; this._alloc(); }
    };
  }
  _alloc() { this.bufs = Array.from({ length: this.channels }, () => new Float32Array(this.chunk)); }

  process(inputs) {
    const inp = inputs[0];
    const n = (inp && inp[0] && inp[0].length) || 128;
    if (this.fill === 0) { this.startFrame = currentFrame; this.noInput = 0; }
    if (!inp || inp.length === 0) this.noInput++;   // zero-filled: device not delivering
    for (let c = 0; c < this.channels; c++) {
      const src = inp && (inp[c] || inp[0]);
      if (src) this.bufs[c].set(src.length === n ? src : src.subarray(0, n), this.fill);
    }
    this.fill += n;
    if (this.fill >= this.chunk) {
      const msg = { frame: this.startFrame, n: this.fill, noInput: this.noInput, data: this.bufs };
      if (this.out) this.out.postMessage(msg, this.bufs.map((b) => b.buffer));
      this._alloc(); this.fill = 0;
    }
    return true;
  }
}
registerProcessor('lyvn-capture', LyvnCapture);
