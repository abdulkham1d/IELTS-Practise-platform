// Small shared helpers.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const uid = (p = '') => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

export function hash(str) {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h1 ^= str.charCodeAt(i); h1 = Math.imul(h1, 16777619); }
  return (h1 >>> 0).toString(36);
}

export const fmtTime = (sec) => {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
export const fmtDate = (ts) => new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export const dayKey = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);

// Normalise an answer for comparison
export const norm = (s) => String(s ?? '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Basic lemma for caching ("studies" -> "study")
export function lemma(w) {
  w = w.toLowerCase().replace(/[^a-z'-]/g, '');
  if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('es') && /(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function toast(msg, kind = 'info', ms = 3200) {
  let host = $('#toasts');
  if (!host) { host = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(host); }
  const t = h('div', { class: `toast toast--${kind}` }, msg);
  host.append(t);
  setTimeout(() => { t.classList.add('is-out'); setTimeout(() => t.remove(), 300); }, ms);
}

// Promise-based modal. buttons: [{label, value, primary}]
export function modal({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], dismissable = true, tone = '' }) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const back = h('div', { class: `modal-back ${tone}`, role: 'presentation' });
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' },
      h('h2', { id: 'modal-title', class: 'modal__title' }, title),
      typeof body === 'string' ? h('div', { class: 'modal__body', html: body }) : h('div', { class: 'modal__body' }, body),
      h('div', { class: 'modal__actions' }, buttons.map((b) =>
        h('button', { class: `btn ${b.primary ? 'btn--primary' : 'btn--secondary'}`, onclick: () => close(b.value) }, b.label))));
    back.append(box);
    document.body.append(back);
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); prev?.focus?.(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(null); } };
    document.addEventListener('keydown', onKey, true);
    if (dismissable) back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
    setTimeout(() => (box.querySelector('.btn--primary') || box.querySelector('button'))?.focus(), 30);
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
