#!/usr/bin/env node
// LYVN RF bridge: runs `rtl_power` (RTL-SDR) and streams real sweeps to the browser over Server-Sent Events.
//
//   node tools/rtl-power-bridge.mjs                      # 902–928 MHz, 25 kHz bins, 1 s sweeps
//   node tools/rtl-power-bridge.mjs --f 902M:928M:20k --gain 30 --interval 1
//   node tools/rtl-power-bridge.mjs --stdin              # read rtl_power CSV from stdin (other SDR tools can pipe in)
//
// Requires the `rtl_power` binary (from rtl-sdr) on PATH and an RTL-SDR dongle. Values are UNCALIBRATED dB
// relative to the dongle's gain setting, not dBm. If rtl_power is missing, the bridge reports an error and sends NO data.
//
// Regulatory note: this tool only receives. Do not transmit on any frequency without checking local spectrum rules
// and equipment authorization.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { RtlPowerParser } from '../src/rf/scanner.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const PORT = Number(opt('port', 8787));
const RANGE = opt('f', '902M:928M:25k');
const GAIN = opt('gain', '30');
const INTERVAL = opt('interval', '1');
const USE_STDIN = args.includes('--stdin');

const clients = new Set();
let info = { device: USE_STDIN ? 'stdin' : 'rtl_power', range: RANGE, unit: 'dB (uncalibrated)', note: 'Relative level, not dBm' };
let status = { error: null };
const send = (event, data) => { const msg = `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`; for (const r of clients) r.write(msg); };

const server = http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Allow-Headers': '*' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.url === '/stream') {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`event: hello\ndata: ${JSON.stringify(info)}\n\n`);
    if (status.error) res.write(`event: scanner-error\ndata: ${status.error}\n\n`);
    clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  res.writeHead(200, cors); res.end('LYVN RF bridge. Stream at /stream\n');
});
server.listen(PORT, '127.0.0.1', () => console.log(`LYVN RF bridge listening on http://127.0.0.1:${PORT}/stream  (${USE_STDIN ? 'stdin' : RANGE})`));

const parser = new RtlPowerParser();
const onLine = (line) => {
  const f = parser.push(line);
  if (f) send('sweep', { t: f.t, startHz: f.startHz, stepHz: f.stepHz, power: Array.from(f.power, (v) => (Number.isFinite(v) ? +v.toFixed(2) : null)) });
};

if (USE_STDIN) {
  createInterface({ input: process.stdin }).on('line', onLine);
} else {
  const p = spawn('rtl_power', ['-f', RANGE, '-g', GAIN, '-i', INTERVAL, '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  p.on('error', (e) => { status.error = e.code === 'ENOENT' ? 'rtl_power not found. Install rtl-sdr and make sure it is on PATH.' : String(e); console.error(status.error); send('scanner-error', status.error); });
  p.stderr.on('data', (d) => process.stderr.write(d));
  p.on('exit', (c) => { status.error = `rtl_power exited (code ${c})`; send('scanner-error', status.error); });
  createInterface({ input: p.stdout }).on('line', onLine);
  process.on('SIGINT', () => { p.kill(); process.exit(0); });
}
