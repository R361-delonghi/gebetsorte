// Einfache Auswertung von OSM-Öffnungszeiten (opening_hours) für "Geöffnet".
// Unterstützt die üblichen Formen wie "Mo-Fr 10:00-18:00; Sa 10:00-14:00", "24/7",
// "Su off". Alles Kompliziertere (Monate, Feiertage, Wochen) ergibt null = unbekannt.

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const ORDER = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function parseDays(spec) {
  const set = new Set();
  for (const part of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(Mo|Tu|We|Th|Fr|Sa|Su)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?$/);
    if (!m) return null;
    const a = ORDER.indexOf(m[1]);
    const b = m[2] ? ORDER.indexOf(m[2]) : a;
    for (let i = a; ; i = (i + 1) % 7) { set.add(ORDER[i]); if (i === b) break; }
  }
  return set;
}

function toMin(hm) { const [h, m] = hm.split(':').map(Number); return h * 60 + m; }

function parse(str) {
  const s = String(str).trim();
  if (s === '24/7') return [{ days: null, ranges: [[0, 1440]] }];
  const rules = [];
  for (const raw of s.split(';').map((x) => x.trim()).filter(Boolean)) {
    const m = raw.match(/^(?:((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+)?(off|closed|\d{1,2}:\d{2}-\d{1,2}:\d{2}(?:\s*,\s*\d{1,2}:\d{2}-\d{1,2}:\d{2})*)$/);
    if (!m) {
      if (/^PH\b/.test(raw)) continue; // Feiertagsregeln ignorieren
      return null;
    }
    const days = m[1] ? parseDays(m[1]) : null;
    if (m[1] && !days) return null;
    const ranges = /^(off|closed)$/.test(m[2]) ? [] : m[2].split(',').map((r) => r.trim().split('-').map(toMin));
    rules.push({ days, ranges });
  }
  return rules.length ? rules : null;
}

function rangesFor(rules, day) {
  let ranges = null;
  for (const r of rules) if (!r.days || r.days.has(day)) ranges = r.ranges; // spätere Regel gewinnt
  return ranges || [];
}

// true = geöffnet, false = geschlossen, null = unbekannt
export function isOpenNow(str, date = new Date()) {
  if (!str) return null;
  const rules = parse(str);
  if (!rules) return null;
  const day = DAYS[date.getDay()];
  const prev = DAYS[(date.getDay() + 6) % 7];
  const now = date.getHours() * 60 + date.getMinutes();
  for (const [a, b] of rangesFor(rules, day)) {
    if (b > a ? now >= a && now < b : now >= a) return true;
  }
  for (const [a, b] of rangesFor(rules, prev)) {
    if (b <= a && now < b) return true; // über Mitternacht
  }
  return false;
}
