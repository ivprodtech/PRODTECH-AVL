// Small DOM helpers (no framework).

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && k !== 'form') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const fmtDb = (v, d = 1) => (v == null || !Number.isFinite(v) ? '—' : v <= -119 ? '−∞' : `${v.toFixed(d).replace('-', '−')}`);
export const fmtHz = (hz) => (hz == null || !Number.isFinite(hz) ? '—' : hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${hz.toFixed(hz < 100 ? 1 : 0)} Hz`);
export const fmtMHz = (hz) => (hz / 1e6).toFixed(3);
export const fmtDur = (ms) => (ms == null ? '—' : ms < 1000 ? `${ms.toFixed(ms < 10 ? 1 : 0)} ms` : `${(ms / 1000).toFixed(2)} s`);
export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function download(name, data, type = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

let toastHost;
export function toast(msg, kind = 'info', ms = 4200) {
  toastHost ||= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const t = h('div', { class: `toast ${kind}` }, msg);
  toastHost.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

/** Modal confirm dialog. Resolves true/false. `typed` forces the user to type a word to proceed. */
export function confirmDialog({ title, body, confirm = 'Confirm', danger = false, typed = null }) {
  return new Promise((resolve) => {
    const input = typed ? h('input', { class: 'inp', placeholder: `Type ${typed} to confirm`, autocomplete: 'off' }) : null;
    const ok = h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, disabled: !!typed }, confirm);
    if (input) input.addEventListener('input', () => { ok.disabled = input.value.trim().toUpperCase() !== typed.toUpperCase(); });
    const close = (v) => { dlg.remove(); resolve(v); };
    ok.onclick = () => close(true);
    const dlg = h('div', { class: 'modal-wrap', onclick: (e) => { if (e.target === dlg) close(false); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
        h('h3', null, title), h('div', { class: 'modal-body' }, body), input,
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => close(false) }, 'Cancel'), ok)));
    document.body.append(dlg);
    (input || ok).focus();
  });
}

/** Slider + numeric readout. */
export function slider({ label, min, max, step = 1, value, unit = '', onInput, fmt }) {
  const val = h('span', { class: 'val mono' });
  const inp = h('input', { type: 'range', min, max, step, value });
  const show = () => { val.textContent = (fmt ? fmt(+inp.value) : inp.value) + (unit ? ` ${unit}` : ''); };
  inp.addEventListener('input', () => { show(); onInput?.(+inp.value); });
  show();
  return h('label', { class: 'field slider' }, h('span', { class: 'lbl' }, label), inp, val);
}

export function select({ label, options, value, onChange, hint }) {
  const sel = h('select', { class: 'inp' }, options.map((o) => {
    const [v, t] = Array.isArray(o) ? o : [o, String(o)];
    return h('option', { value: v, selected: String(v) === String(value) }, t);
  }));
  sel.addEventListener('change', () => onChange?.(sel.value));
  return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), sel, hint ? h('span', { class: 'hint' }, hint) : null);
}

export function toggle({ label, checked, onChange, hint }) {
  const c = h('input', { type: 'checkbox', checked: !!checked });
  c.addEventListener('change', () => onChange?.(c.checked));
  return h('label', { class: 'field check' }, c, h('span', { class: 'lbl' }, label), hint ? h('span', { class: 'hint' }, hint) : null);
}

export const SEV_CLASS = { critical: 'crit', warning: 'warn', info: 'info', normal: 'ok' };
export const typeLabel = (t) => ({ UNKNOWN_TRANSIENT: 'UNKNOWN TRANSIENT', NOISE_FLOOR_SHIFT: 'NOISE-FLOOR SHIFT', ZERO_RUN: 'ZERO RUN', LEVEL_STEP: 'LEVEL STEP', LR_IMBALANCE: 'L/R IMBALANCE', ONE_CHANNEL_LOST: 'ONE CHANNEL LOST', LINK_DIVERGENCE: 'LINK DIVERGENCE', DEVICE_LOST: 'DEVICE LOST', DEVICE_RECOVERED: 'DEVICE RECOVERED', STREAM_GAP: 'STREAM GAP' }[t] || t);
