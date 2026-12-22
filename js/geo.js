// Standort und Blickrichtung. Alles bleibt im Browser.

export async function permissionState() {
  try {
    const p = await navigator.permissions.query({ name: 'geolocation' });
    return p.state; // granted | denied | prompt
  } catch {
    return 'unknown';
  }
}

// Fortlaufende Position. Gibt eine Stopp-Funktion zurück.
export function watchLocation(onPos, onError) {
  if (!('geolocation' in navigator)) { onError(new Error('unsupported')); return () => {}; }
  const id = navigator.geolocation.watchPosition(
    (p) => onPos({
      lat: p.coords.latitude,
      lon: p.coords.longitude,
      accuracy: p.coords.accuracy,
      heading: Number.isFinite(p.coords.heading) && p.coords.speed > 0.5 ? p.coords.heading : null,
    }),
    (e) => onError(new Error(e.code === 1 ? 'denied' : e.code === 3 ? 'timeout' : 'unavailable')),
    // Kein Zeitlimit: Die Verfolgung soll auch nach einer Weile ohne GPS-Signal weiterlaufen.
    { enableHighAccuracy: true, maximumAge: 5000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}

// Kompass (wenn das Gerät einen hat). Auf dem iPhone muss das aus einer
// Nutzeraktion heraus gestartet werden (Berechtigungsabfrage).
let headingStarted = false;
export async function startCompass(onHeading) {
  if (headingStarted || typeof DeviceOrientationEvent === 'undefined') return;
  try {
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      if ((await DeviceOrientationEvent.requestPermission()) !== 'granted') return;
    }
  } catch { return; }
  headingStarted = true;
  const handler = (e) => {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
    else if (e.absolute && typeof e.alpha === 'number') h = (360 - e.alpha) % 360;
    if (h != null) onHeading(h + (screen.orientation?.angle || 0));
  };
  if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', handler);
  else window.addEventListener('deviceorientation', handler);
}
