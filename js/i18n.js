// Einfache Übersetzungsschicht. Neue Sprache: locales/<code>.json anlegen
// und den Code in config/settings.json unter "languages" eintragen.

let strings = {};
let fallback = {};
let lang = 'de';

export async function loadLanguage(code, fallbackCode = 'de') {
  const load = async (c) => (await fetch(`locales/${c}.json`)).json();
  fallback = code === fallbackCode ? {} : await load(fallbackCode).catch(() => ({}));
  strings = await load(code);
  lang = code;
  document.documentElement.lang = code;
}

export function getLang() { return lang; }

export function t(key, params = {}) {
  let s = strings[key] ?? fallback[key];
  if (s == null) return key;
  if (typeof s === 'object') {
    const rule = new Intl.PluralRules(lang).select(params.n ?? 0);
    s = s[rule] ?? s.other;
  }
  return s.replace(/\{(\w+)\}/g, (_, k) => (params[k] ?? `{${k}}`));
}

export function has(key) { return key in strings || key in fallback; }

// Statische Texte im HTML: data-i18n="key" und data-i18n-attr="attr:key;attr2:key2"
export function applyStatic(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-attr]').forEach((el) => {
    el.dataset.i18nAttr.split(';').forEach((pair) => {
      const [attr, key] = pair.split(':');
      el.setAttribute(attr, t(key));
    });
  });
}

export function formatNumber(n, opts) { return new Intl.NumberFormat(lang, opts).format(n); }
export function formatTime(d) { return new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(d); }
export function formatDate(d, opts = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) {
  return new Intl.DateTimeFormat(lang, opts).format(d);
}
