import { t, formatNumber } from './i18n.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Element bauen. Texte werden immer als Text eingefügt (sicher gegen HTML in OSM-Daten).
// Nur "html" setzt innerHTML – ausschließlich für eigene Icons verwenden.
export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export function norm(s) {
  return String(s || '')
    .toLocaleLowerCase('de')
    .replace(/ı/g, 'i').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function haversine(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function formatDistance(m) {
  if (m < 1000) return t('distance.m', { n: formatNumber(Math.max(10, Math.round(m / 10) * 10)) });
  return t('distance.km', { n: formatNumber(m / 1000, { maximumFractionDigits: m < 10000 ? 1 : 0 }) });
}

export function formatDuration(sec) {
  const min = Math.max(1, Math.round(sec / 60));
  if (min < 60) return t('duration.min', { m: min });
  return t('duration.hm', { h: Math.floor(min / 60), m: min % 60 });
}

// Gehzeit-Schätzung für die Liste: Luftlinie × 1,3 (Umwege) bei 4,8 km/h
export function walkSeconds(m) { return (m * 1.3) / (4800 / 3600); }

export function safeUrl(u) {
  if (!u) return null;
  u = String(u).trim().split(/\s*;\s*/)[0];
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
  } catch { return null; }
}

export const isAppleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function toast(text, ms = 3200) {
  let box = $('#toast');
  if (!box) { box = el('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(box); }
  box.textContent = text;
  box.classList.add('show');
  clearTimeout(box._t);
  box._t = setTimeout(() => box.classList.remove('show'), ms);
}
