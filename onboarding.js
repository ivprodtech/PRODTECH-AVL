// LYVN first-run setup guide. Opens on first launch; reopen with the "Setup guide" button or "?".
const KEY = 'lyvn-intro-done';
export const introSeen = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const markSeen = () => { try { localStorage.setItem(KEY, '1'); } catch { /* storage blocked */ } };

const FLOW_SVG = `
<svg viewBox="0 0 760 190" role="img" aria-label="Signal flow: mixer to XTUGA transmitter, headphone output to Behringer UMC202HD inputs, USB to computer running LYVN. The transmitter also keeps sending to the performer's bodypack.">
  <defs><marker id="ob-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="currentColor"/></marker></defs>
  <g class="ob-box"><rect x="4" y="22" width="132" height="58"/><text x="70" y="48">IEM mix</text><text x="70" y="65" class="s">mixer / console</text></g>
  <g class="ob-box"><rect x="190" y="22" width="150" height="58"/><text x="265" y="48">XTUGA transmitter</text><text x="265" y="65" class="s">headphone out</text></g>
  <g class="ob-box hot"><rect x="394" y="22" width="150" height="58"/><text x="469" y="48">Behringer UMC202HD</text><text x="469" y="65" class="s">input 1 = L · input 2 = R</text></g>
  <g class="ob-box hot"><rect x="598" y="22" width="150" height="58"/><text x="673" y="48">Computer</text><text x="673" y="65" class="s">LYVN in Chrome / Edge</text></g>
  <g class="ob-box dim"><rect x="190" y="124" width="150" height="46"/><text x="265" y="152">Bodypack to performer</text></g>
  <g class="ob-line"><path d="M136 51H186" marker-end="url(#ob-arr)"/><path d="M340 51H390" marker-end="url(#ob-arr)"/><path d="M544 51H594" marker-end="url(#ob-arr)"/></g>
  <g class="ob-line dim"><path d="M265 80V120" marker-end="url(#ob-arr)" stroke-dasharray="4 3"/></g>
  <text x="365" y="40" class="t" text-anchor="middle">cable</text>
  <text x="569" y="40" class="t" text-anchor="middle">USB</text>
  <text x="283" y="108" class="t l">radio link, unchanged</text>
</svg>`;

const STEPS = [
  {
    id: 'overview', title: 'What LYVN does',
    body: () => `
      <p class="ob-lead">LYVN listens to what your wireless in-ear system is sending and tells you the moment it goes wrong.</p>
      <div class="ob-grid">
        <div><b>Watches levels</b><span>Peak and RMS per channel, with clip detection.</span></div>
        <div><b>Finds glitches</b><span>Snaps, crackles and pops, from short transients in the audio.</span></div>
        <div><b>Alerts you</b><span>Warning and critical states, with a sound you can silence.</span></div>
        <div><b>Keeps a record</b><span>Every incident is logged in Event History with a time and type.</span></div>
      </div>
      <p class="ob-note">LYVN is an analysis aid. It sits beside your signal, not in it. Keep your normal monitoring path.</p>
      <p class="hint">Next: what to plug in. This takes about two minutes.</p>`,
  },
  {
    id: 'connect', title: 'Connect the hardware',
    body: () => `
      <div class="ob-fig">${FLOW_SVG}</div>
      <ol class="ob-check">
        <li><label><input type="checkbox"><span>Run a stereo cable from the <b>XTUGA transmitter headphone output</b> to the UMC202HD. Use a 3.5 mm stereo to dual 6.35 mm cable: left to <b>Input 1</b>, right to <b>Input 2</b>.</span></label></li>
        <li><label><input type="checkbox"><span>Connect the <b>UMC202HD to the computer with USB</b> and wait for the OS to recognise it.</span></label></li>
        <li><label><input type="checkbox"><span>Switch <b>+48 V phantom power off</b> and turn both input gains fully down for now.</span></label></li>
        <li><label><input type="checkbox"><span>Leave the transmitter-to-bodypack link as it is. LYVN only listens to the headphone output.</span></label></li>
      </ol>`,
  },
  {
    id: 'levels', title: 'Set the level',
    body: () => `
      <p class="ob-lead">Too quiet hides small glitches in noise. Too loud clips and creates false alarms.</p>
      <div class="ob-cols">
        <div>
          <h4>Before you start</h4>
          <ul>
            <li>Play typical show material through the IEM mix.</li>
            <li>Set the XTUGA headphone volume to a normal working level and leave it there.</li>
            <li>Raise the UMC202HD gain on each input slowly.</li>
          </ul>
        </div>
        <div>
          <h4>What to aim for</h4>
          <ul>
            <li>Loudest peaks around <b>−12 to −6 dBFS</b> on the meters.</li>
            <li>The interface clip light <b>never</b> comes on.</li>
            <li>Left and right read about the same.</li>
          </ul>
        </div>
      </div>
      <div class="ob-scale" aria-hidden="true"><i style="--w:62%" class="g"></i><i style="--w:24%" class="a"></i><i style="--w:14%" class="r"></i><span style="left:62%">−12</span><span style="left:86%">−6</span><span style="left:100%">0 dBFS</span></div>
      <p class="hint">Use the same gain every time. Changing it between shows changes what the meters and alerts mean.</p>`,
  },
  {
    id: 'start', title: 'Allow access and start',
    body: () => `
      <ol class="ob-steps">
        <li>Open LYVN in <b>Chrome or Edge</b>, over HTTPS or <span class="mono">localhost</span>.</li>
        <li>On the dashboard press <b>Find devices</b>. The browser asks for audio input. Choose <b>Allow</b>.</li>
        <li>Pick <b>Behringer UMC202HD</b> as the input device, <b>48 kHz</b>, <b>Stereo (2)</b>.</li>
        <li>Press <b>Start monitoring</b>. Both channel tiles should show a live meter.</li>
      </ol>
      <div class="ob-fix">
        <h4>If it does not work</h4>
        <dl>
          <dt>“Microphone permission was denied”</dt><dd>Click the lock icon in the address bar, set Microphone to Allow, reload the page, then press Start.</dd>
          <dt>Device is not listed</dt><dd>Check the USB cable and close any other app using the interface, such as a DAW or a video call.</dd>
          <dt>Meters stay flat</dt><dd>Raise the input gain, check the cable is in Inputs 1 and 2, and confirm the transmitter is sending audio.</dd>
        </dl>
      </div>`,
  },
  {
    id: 'read', title: 'Reading the dashboard',
    body: () => `
      <div class="ob-cols">
        <div>
          <h4>Status</h4>
          <ul class="ob-state">
            <li><span class="state ok">NORMAL</span>Signal is clean.</li>
            <li><span class="state warn">WARN</span>Something unusual. Worth a look.</li>
            <li><span class="state crit">CRIT</span>A clear glitch or clip. The alert sounds.</li>
          </ul>
          <p class="hint">Acknowledge clears the unacked count. Silence only mutes the sound. Detection and logging keep running.</p>
        </div>
        <div>
          <h4>Shortcuts</h4>
          <table class="ob-keys">
            <tr><td><kbd>F</kbd></td><td>Full screen monitoring</td></tr>
            <tr><td><kbd>M</kbd></td><td>Silence or unmute sound</td></tr>
            <tr><td><kbd>Shift</kbd> <kbd>A</kbd></td><td>Acknowledge all alerts</td></tr>
            <tr><td><kbd>?</kbd></td><td>Open this guide again</td></tr>
          </table>
        </div>
      </div>
      <p class="ob-note">Use the side menu for Audio Spectrum, Frequency Response, Snap/Crackle/Pop detail, RF Spectrum and Event History.</p>`,
  },
];

export function showIntro({ force = false, onClose } = {}) {
  if (!force && introSeen()) return null;
  if (document.querySelector('.ob-wrap')) return null;
  let i = 0;
  const prevFocus = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'ob-wrap';
  wrap.innerHTML = `
    <div class="ob" role="dialog" aria-modal="true" aria-labelledby="ob-title">
      <aside class="ob-rail">
        <div class="ob-brand">LYVN <small>Setup guide</small></div>
        <ol class="ob-list"></ol>
        <button class="btn ghost small ob-skip" type="button">Skip guide</button>
      </aside>
      <section class="ob-main">
        <header><small class="ob-count"></small><h2 id="ob-title"></h2></header>
        <div class="ob-body"></div>
        <footer>
          <button class="btn ob-back" type="button">Back</button>
          <span class="spacer"></span>
          <button class="btn primary ob-next" type="button"></button>
        </footer>
      </section>
    </div>`;
  const $ = (s) => wrap.querySelector(s);
  const list = $('.ob-list');
  STEPS.forEach((s, n) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = s.title; b.onclick = () => go(n);
    li.append(b); list.append(li);
  });

  function go(n) {
    i = Math.max(0, Math.min(STEPS.length - 1, n));
    const s = STEPS[i];
    $('.ob-count').textContent = `Step ${i + 1} of ${STEPS.length}`;
    $('#ob-title').textContent = s.title;
    $('.ob-body').innerHTML = s.body();
    $('.ob-body').scrollTop = 0;
    [...list.children].forEach((li, k) => { li.className = k === i ? 'on' : k < i ? 'done' : ''; li.firstChild.toggleAttribute('aria-current', k === i); });
    $('.ob-back').style.visibility = i === 0 ? 'hidden' : '';
    $('.ob-next').textContent = i === STEPS.length - 1 ? 'Open dashboard' : i === 0 ? 'Start setup' : 'Next';
    $('.ob-next').focus();
  }
  function close() {
    markSeen();
    document.body.classList.remove('intro-open');
    document.removeEventListener('keydown', onKey, true);
    wrap.remove();
    prevFocus?.focus?.();
    onClose?.();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); i === STEPS.length - 1 ? close() : go(i + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(i - 1); }
    else if (e.key === 'Tab') {
      const f = [...wrap.querySelectorAll('button, input')].filter((x) => x.offsetParent);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    e.stopPropagation();
  }
  $('.ob-next').onclick = () => (i === STEPS.length - 1 ? close() : go(i + 1));
  $('.ob-back').onclick = () => go(i - 1);
  $('.ob-skip').onclick = close;
  document.addEventListener('keydown', onKey, true);
  document.body.classList.add('intro-open');
  document.body.append(wrap);
  go(0);
  return { close };
}
