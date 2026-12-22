// Gebetszeiten-Berechnung mit der Bibliothek adhan (global window.adhan).
// Rechnet vollständig im Browser; es werden keine Daten gesendet.

const STORE_KEY = 'gebetsorte.prayerSettings';
export const PRAYERS = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];

export function loadPrayerSettings(defaults) {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') };
  } catch {
    return { ...defaults };
  }
}

export function savePrayerSettings(s) {
  localStorage.setItem(STORE_KEY, JSON.stringify(s));
}

function params(settings) {
  const { CalculationMethod, Madhab, HighLatitudeRule } = window.adhan;
  const factory = CalculationMethod[settings.method] || CalculationMethod.MuslimWorldLeague;
  const p = factory();
  p.madhab = settings.madhab === 'Hanafi' ? Madhab.Hanafi : Madhab.Shafi;
  p.highLatitudeRule = HighLatitudeRule[settings.highLatitudeRule] || HighLatitudeRule.SeventhOfTheNight;
  return p;
}

export function computeTimes(lat, lon, date, settings) {
  const { Coordinates, PrayerTimes } = window.adhan;
  const pt = new PrayerTimes(new Coordinates(lat, lon), date, params(settings));
  return Object.fromEntries(PRAYERS.map((k) => [k, pt[k]]));
}

// Nächstes Gebet ab "now" (Sonnenaufgang zählt nicht als Gebet).
export function nextPrayer(lat, lon, now, settings) {
  const today = computeTimes(lat, lon, now, settings);
  for (const k of PRAYERS) {
    if (k !== 'sunrise' && today[k] > now) return { key: k, time: today[k] };
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return { key: 'fajr', time: computeTimes(lat, lon, tomorrow, settings).fajr };
}

export function qibla(lat, lon) {
  const { Coordinates, Qibla } = window.adhan;
  return Qibla(new Coordinates(lat, lon));
}
