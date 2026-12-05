// DSP worker: receives raw audio chunks directly from the AudioWorklet (MessagePort) and runs the whole
// analysis pipeline off the UI thread. See pipeline.js for the logic.
import { Pipeline } from './pipeline.js';

let pipe = null;
let queue = [];   // chunks that arrive before init completes

const emit = (msg) => {
  const transfer = [];
  if (msg.type === 'excerpt') transfer.push(msg.samples.buffer);
  if (msg.type === 'recDone') for (const v of Object.values(msg.data)) transfer.push(v.buffer);
  if (msg.type === 'frame') for (const c of Object.values(msg.channels)) if (c.spectrum) transfer.push(c.spectrum.db.buffer, c.spectrum.hold.buffer);
  postMessage(msg, transfer);
};

function onChunk(m) {
  if (!pipe) { if (queue.length < 64) queue.push(m); return; }
  try { pipe.processChunk(m.data, m.frame, m.noInput); } catch (e) { emit({ type: 'error', message: String(e && e.stack || e) }); }
}

onmessage = (e) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'port': m.port.onmessage = (ev) => onChunk(ev.data); break;
      case 'init':
        pipe = new Pipeline(m.config, emit);
        for (const q of queue) onChunk(q); queue = [];
        emit({ type: 'ready', sampleRate: m.config.sampleRate });
        break;
      case 'channels': pipe?.setChannels(m.channels); break;
      case 'configure': pipe?.configure(m.id, m.patch); break;
      case 'subscribe': pipe?.subscribe(m.ids); break;
      case 'excerpt': pipe?.setExcerpt(m.excerpt); break;
      case 'link': pipe?.setLink(m.link); break;
      case 'pairs': pipe?.setPairs(m.pairs); break;
      case 'calStart': pipe?.startCalibration(m.id); break;
      case 'calFinish': pipe?.finishCalibration(m.id); break;
      case 'recStart': pipe?.startRecord(m.ids); break;
      case 'recStop': pipe?.stopRecord(m.ids); break;
      case 'resetHold': pipe?.resetHold(m.id); break;
      case 'resetDetector': pipe?.resetDetector(m.id); break;
      case 'frameRate': if (pipe) pipe.frameEvery = Math.max(10, 1000 / m.fps); break;
      default: break;
    }
  } catch (err) { emit({ type: 'error', message: String(err && err.stack || err) }); }
};
