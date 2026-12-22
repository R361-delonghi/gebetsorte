// Routen über den freien OSRM-Dienst der FOSSGIS (routing.openstreetmap.de).
// Gesendet werden ausschließlich Start- und Zielkoordinaten. Ergebnisse werden
// zwischengespeichert, damit der Dienst nicht unnötig belastet wird.

export const ROUTING_ATTRIBUTION = 'Routing: <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">FOSSGIS-OSRM</a>';

const ENDPOINTS = {
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/foot',
  bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/bike',
  car: 'https://routing.openstreetmap.de/routed-car/route/v1/driving',
};

const cache = new Map();

const r5 = (x) => x.toFixed(5);

export async function fetchRoute(from, to, mode = 'foot') {
  // Start auf ~10 m runden: gleiche Anfrage bei kleinen Bewegungen aus dem Cache
  const key = `${mode}|${from.lat.toFixed(4)},${from.lon.toFixed(4)}|${r5(to.lat)},${r5(to.lon)}`;
  if (cache.has(key)) return cache.get(key);
  const url = `${ENDPOINTS[mode]}/${r5(from.lon)},${r5(from.lat)};${r5(to.lon)},${r5(to.lat)}?overview=full&geometries=geojson&alternatives=false&steps=false`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  const promise = fetch(url, { signal: ctrl.signal, referrerPolicy: 'no-referrer', credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('http ' + r.status))))
    .then((d) => {
      if (d.code !== 'Ok' || !d.routes?.length) throw new Error(d.code || 'noroute');
      const r = d.routes[0];
      return { coords: r.geometry.coordinates, distance: r.distance, duration: r.duration, mode };
    })
    .finally(() => clearTimeout(timer));
  cache.set(key, promise);
  promise.catch(() => cache.delete(key));
  return promise;
}
