// Karte mit MapLibre GL: Vektorkarte von OpenFreeMap, eigene Symbole als HTML-Marker,
// Gruppierung über die GeoJSON-Cluster-Funktion, Standort, Route.
import { escapeHtml } from './util.js';
import { ROUTING_ATTRIBUTION } from './routing.js';

const ml = window.maplibregl;

const STYLES = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

// Dezente Farben über den Grundstil legen (ruhig, damit unsere Symbole hervorstechen)
const TINTS = {
  light: { water: '#cfdde6', park: '#e1eadc', landuse_park: '#e1eadc', building: '#e9e7e1', buildingTop: '#ebe9e3', buildingSide: '#d9d6cf' },
  dark: { water: '#16222c', park: '#18221c', landuse_park: '#18221c', building: '#22252a', buildingTop: '#2b2e34', buildingSide: '#1f2226' },
};

const LABEL_ZOOM = 14;
const CLUSTER_MAX_ZOOM = 14;

const PIN_BODY = 'M20 1.5C10 1.5 2 9.4 2 19.3 2 32 20 50.5 20 50.5S38 32 38 19.3C38 9.4 30 1.5 20 1.5Z';
const PIN_GLYPHS = {
  muslim: '<rect x="12.4" y="25" width="15.2" height="2.6" rx=".7"/>'
    + '<path d="M13.4 25c0-5 3.1-8.3 6.6-9.6 3.5 1.3 6.6 4.6 6.6 9.6Z"/>'
    + '<rect x="19.35" y="12.4" width="1.3" height="3.4" rx=".4"/>'
    + '<circle cx="20" cy="9.3" r="2.7"/><circle class="cut" cx="21.2" cy="8.5" r="2.2"/>',
  default: '<circle cx="20" cy="19" r="6.5"/>',
};

export class MapView {
  constructor({ container, center, zoom, colorFor, onPlaceClick, onEmptyClick, scheme, attributionPosition = 'bottom-right', unconfirmedLabel = '' }) {
    this.unconfirmedLabel = unconfirmedLabel;
    this.colorFor = colorFor;
    this.onPlaceClick = onPlaceClick;
    this.onEmptyClick = onEmptyClick;
    this.places = [];
    this.byId = new Map();
    this.placeMarkers = new Map();   // id -> { marker, el }
    this.clusterMarkers = new Map(); // cluster_id -> marker
    this.onMap = new Set();
    this.pinned = new Set();         // nie gruppieren (Auswahl, nächste Orte)
    this.scheme = scheme;
    this.route = null;

    this.map = new ml.Map({
      container,
      style: STYLES[scheme],
      center: [center[1], center[0]],
      zoom,
      maxPitch: 60,
      attributionControl: false,
      dragRotate: true,
      pitchWithRotate: true,
      fadeDuration: 200,
    });
    this.attribution = new ml.AttributionControl({ compact: false });
    this.map.addControl(this.attribution, attributionPosition);
    // Fehlende Muster im Kartenstil (z. B. „wood-pattern“ im dunklen Stil) leer ersetzen
    this.map.on('styleimagemissing', (e) => {
      if (!this.map.hasImage(e.id)) this.map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    this.map.touchZoomRotate.enableRotation();
    this.map.on('style.load', () => this._setupStyle());
    this.map.on('zoom', () => this._updateScale());
    this.map.on('click', (e) => {
      if (e.originalEvent.target.closest?.('.pin, .cluster, .user-loc')) return;
      this.onEmptyClick?.();
    });
    let pending = false;
    this.map.on('render', () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; this._sync(); });
    });
    this._updateScale();
  }

  // ---------- Stil ----------

  setScheme(scheme) {
    if (scheme === this.scheme) return;
    this.scheme = scheme;
    this.map.setStyle(STYLES[scheme], { diff: false });
  }

  _setupStyle() {
    const map = this.map;
    const tint = TINTS[this.scheme];
    for (const id of ['water', 'park', 'landuse_park']) {
      if (map.getLayer(id)) try { map.setPaintProperty(id, 'fill-color', tint[id]); } catch { /* Stil anders */ }
    }
    if (map.getLayer('building')) {
      try { map.setPaintProperty('building', 'fill-color', tint.building); } catch { /* egal */ }
    }
    const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
    // Gebäude bei starkem Zoom leicht dreidimensional
    if (map.getSource('openmaptiles') && !map.getLayer('building-3d')) {
      map.addLayer({
        id: 'building-3d',
        type: 'fill-extrusion',
        source: 'openmaptiles',
        'source-layer': 'building',
        minzoom: 15,
        paint: {
          'fill-extrusion-color': tint.buildingTop,
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, ['coalesce', ['get', 'render_height'], 8]],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.75,
          'fill-extrusion-vertical-gradient': true,
        },
      }, firstSymbol);
    }
    // Genauigkeitskreis des Standorts
    map.addSource('user-accuracy', { type: 'geojson', data: emptyFC() });
    map.addLayer({ id: 'user-accuracy-fill', type: 'fill', source: 'user-accuracy', paint: { 'fill-color': '#1a73e8', 'fill-opacity': 0.12 } });
    map.addLayer({ id: 'user-accuracy-line', type: 'line', source: 'user-accuracy', paint: { 'line-color': '#1a73e8', 'line-opacity': 0.35, 'line-width': 1 } });
    // Orte für die Gruppierung (unsichtbare Ebene, Darstellung über HTML-Marker)
    map.addSource('places', { type: 'geojson', data: this._placesFC(), cluster: true, clusterMaxZoom: CLUSTER_MAX_ZOOM, clusterRadius: 44 });
    map.addLayer({ id: 'places-probe', type: 'circle', source: 'places', paint: { 'circle-radius': 0, 'circle-opacity': 0, 'circle-stroke-opacity': 0 } });
    if (this.userState) this._drawAccuracy();
    if (this.route) { this._ensureRouteLayers(); this._setRouteData(this.route.coords, this.route.mode); }
  }

  // ---------- Orte ----------

  setPlaces(places) {
    for (const { marker } of this.placeMarkers.values()) marker.remove();
    for (const m of this.clusterMarkers.values()) m.remove();
    this.placeMarkers.clear();
    this.clusterMarkers.clear();
    this.onMap.clear();
    this.places = places;
    this.byId = new Map(places.map((p) => [p.id, p]));
    places.forEach((p) => {
      const el = document.createElement('div');
      el.className = 'pin' + (p.status === 'unconfirmed' ? ' is-unconfirmed' : '');
      el.dataset.id = p.id;
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('aria-label', p._name + (p.status === 'unconfirmed' ? ' (' + this.unconfirmedLabel + ')' : ''));
      el.style.setProperty('--rel-color', this.colorFor(p));
      el.innerHTML = '<span class="pin-hit"></span><span class="pin-body-wrap">'
        + `<svg viewBox="0 0 40 52" aria-hidden="true"><path class="pin-body" d="${PIN_BODY}"/><g class="pin-glyph">${PIN_GLYPHS[p.religion] || PIN_GLYPHS.default}</g></svg></span>`
        + `<span class="pin-label">${escapeHtml(p._name)}</span><span class="pin-tag"></span>`;
      const open = (e) => { e.stopPropagation(); this.onPlaceClick(p.id); };
      el.addEventListener('click', open);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
      const marker = new ml.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lon, p.lat]);
      this.placeMarkers.set(p.id, { marker, el });
    });
    this._refreshSource();
  }

  // Zustand der Symbole: ausgewählt, nächste (mit Entfernung), passend zu Filtern
  setStates({ selectedId, nearest, matches }) {
    const pinned = new Set([...(nearest?.keys() || []), selectedId].filter(Boolean));
    for (const [id, { el }] of this.placeMarkers) {
      const wasSelected = el.classList.contains('is-selected');
      const sel = id === selectedId;
      el.classList.toggle('is-selected', sel);
      el.classList.toggle('is-near', !!nearest?.has(id));
      el.classList.toggle('is-dim', !!matches && !matches.has(id));
      el.querySelector('.pin-tag').textContent = nearest?.get(id) || '';
      if (sel && !wasSelected) this.bounce(id);
      const z = sel ? 30 : nearest?.has(id) ? 20 : matches && !matches.has(id) ? 1 : 10;
      el.style.zIndex = z;
    }
    const changed = pinned.size !== this.pinned.size || [...pinned].some((x) => !this.pinned.has(x));
    this.pinned = pinned;
    if (changed) this._refreshSource();
  }

  bounce(id) {
    const el = this.placeMarkers.get(id)?.el;
    if (!el) return;
    el.classList.remove('bounce');
    void el.offsetWidth;
    el.classList.add('bounce');
  }

  _placesFC() {
    return {
      type: 'FeatureCollection',
      features: this.places.filter((p) => !this.pinned.has(p.id)).map((p) => ({
        type: 'Feature', properties: { id: p.id }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      })),
    };
  }

  _refreshSource() {
    this.map.getSource('places')?.setData(this._placesFC());
    this._sync();
  }

  // HTML-Marker passend zu den sichtbaren Gruppen/Einzelorten zeigen
  _sync() {
    const map = this.map;
    if (!map.getSource('places') || !map.isSourceLoaded('places')) return;
    const want = new Set();
    const clusters = new Map();
    for (const f of map.querySourceFeatures('places')) {
      const pr = f.properties;
      if (pr.cluster) clusters.set(pr.cluster_id, { count: pr.point_count, coords: f.geometry.coordinates });
      else want.add(pr.id);
    }
    for (const id of this.pinned) want.add(id);
    for (const [id, { marker }] of this.placeMarkers) {
      const has = this.onMap.has(id);
      if (want.has(id) && !has) { marker.addTo(map); this.onMap.add(id); }
      else if (!want.has(id) && has) { marker.remove(); this.onMap.delete(id); }
    }
    for (const [cid, m] of this.clusterMarkers) if (!clusters.has(cid)) { m.remove(); this.clusterMarkers.delete(cid); }
    for (const [cid, c] of clusters) {
      if (this.clusterMarkers.has(cid)) continue;
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'cluster' + (c.count >= 10 ? ' big' : '');
      el.innerHTML = `<span>${c.count}</span>`;
      el.setAttribute('aria-label', `${c.count}`);
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        const zoom = await map.getSource('places').getClusterExpansionZoom(cid);
        map.easeTo({ center: c.coords, zoom: Math.min(zoom + 0.3, 17), duration: 600 });
      });
      const m = new ml.Marker({ element: el, anchor: 'center' }).setLngLat(c.coords).addTo(map);
      this.clusterMarkers.set(cid, m);
    }
  }

  _updateScale() {
    const z = this.map.getZoom();
    const h = Math.round(Math.min(52, Math.max(30, 30 + (z - 11) * 4.4)));
    const c = this.map.getContainer();
    c.style.setProperty('--pin-h', `${h}px`);
    c.style.setProperty('--pin-w', `${Math.round((h * 40) / 52)}px`);
    c.classList.toggle('labels-on', z >= LABEL_ZOOM);
  }

  visiblePlaceIds() { return [...this.onMap]; }

  // ---------- Kamera ----------

  flyToPlace(p, padding) {
    const z = Math.max(this.map.getZoom(), 16);
    this.map.flyTo({ center: [p.lon, p.lat], zoom: z, pitch: z >= 16 ? 40 : this.map.getPitch(), padding, speed: 1.4, curve: 1.42, essential: true });
  }

  fitPoints(points, padding, maxZoom = 16.5) {
    const b = new ml.LngLatBounds();
    points.forEach(([lon, lat]) => b.extend([lon, lat]));
    // MapLibre rechnet den schon gesetzten Kamera-Abstand hinzu: nur den Unterschied übergeben
    const cur = this.map.getPadding();
    const want = typeof padding === 'number' ? { top: padding, bottom: padding, left: padding, right: padding } : { top: 0, bottom: 0, left: 0, right: 0, ...padding };
    const delta = {};
    for (const k of ['top', 'bottom', 'left', 'right']) delta[k] = Math.max(0, want[k] - (cur[k] || 0));
    this.map.fitBounds(b, { padding: delta, maxZoom, duration: 1000, pitch: 0, essential: true });
  }

  flyTo(lat, lon, zoom, padding) {
    this.map.flyTo({ center: [lon, lat], zoom: Math.max(this.map.getZoom(), zoom), padding, speed: 1.4, essential: true });
  }

  setAttributionPosition(pos) {
    this.map.removeControl(this.attribution);
    this.map.addControl(this.attribution, pos);
  }

  zoomBy(d) { this.map.easeTo({ zoom: this.map.getZoom() + d, duration: 300 }); }
  resetNorth() { this.map.easeTo({ bearing: 0, pitch: 0, duration: 500 }); }

  // ---------- Standort ----------

  setUser(state) {
    // state: { lat, lon, accuracy, heading } oder null
    const map = this.map;
    if (!state) {
      this.userMarker?.remove();
      this.userMarker = null;
      this.userState = null;
      map.getSource('user-accuracy')?.setData(emptyFC());
      return;
    }
    if (!this.userMarker) {
      const el = document.createElement('div');
      el.className = 'user-loc no-heading';
      el.innerHTML = '<span class="user-cone"></span><span class="user-halo"></span><span class="user-dot"></span>';
      this.userMarker = new ml.Marker({ element: el, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat([state.lon, state.lat]).addTo(map);
      this.userState = { ...state };
      this._drawAccuracy();
    } else {
      this._animateUser(state);
    }
    const el = this.userMarker.getElement();
    if (state.heading != null) { el.classList.remove('no-heading'); this.userMarker.setRotation(state.heading); }
  }

  setHeading(h) {
    if (!this.userMarker) return;
    this.userMarker.getElement().classList.remove('no-heading');
    this.userMarker.setRotation(h);
  }

  // Weiche Bewegung des blauen Punkts zur neuen Position
  _animateUser(to) {
    const from = { ...this.userState };
    const start = performance.now();
    cancelAnimationFrame(this._userAnim);
    const step = (now) => {
      const k = Math.min(1, (now - start) / 700);
      const e = 1 - (1 - k) ** 3;
      this.userState = {
        ...to,
        lat: from.lat + (to.lat - from.lat) * e,
        lon: from.lon + (to.lon - from.lon) * e,
        accuracy: from.accuracy + (to.accuracy - from.accuracy) * e,
      };
      this.userMarker.setLngLat([this.userState.lon, this.userState.lat]);
      this._drawAccuracy();
      if (k < 1) this._userAnim = requestAnimationFrame(step);
    };
    this._userAnim = requestAnimationFrame(step);
  }

  _drawAccuracy() {
    const s = this.userState;
    if (!s) return;
    this.map.getSource('user-accuracy')?.setData(circle(s.lat, s.lon, Math.min(s.accuracy || 0, 2000)));
  }

  // ---------- Route ----------

  showRoute(coords, mode) {
    this.route = { coords, mode };
    const map = this.map;
    this._ensureRouteLayers();
    if (map.getLayer('route-line')) {
      map.setPaintProperty('route-line', 'line-dasharray', mode === 'foot' ? [0.1, 1.8] : null);
      map.setLayoutProperty('route-line', 'line-cap', 'round');
    }
    // Linie zeichnet sich animiert ein
    cancelAnimationFrame(this._routeAnim);
    const start = performance.now();
    const n = coords.length;
    const step = (now) => {
      const k = Math.min(1, (now - start) / 900);
      const e = 1 - (1 - k) ** 2;
      const count = Math.max(2, Math.ceil(n * e));
      this._setRouteData(coords.slice(0, count), mode);
      if (k < 1) this._routeAnim = requestAnimationFrame(step);
    };
    this._routeAnim = requestAnimationFrame(step);
  }

  _ensureRouteLayers() {
    const map = this.map;
    if (map.getSource('route')) return;
    const before = map.getLayer('places-probe') ? 'places-probe' : undefined;
    map.addSource('route', { type: 'geojson', data: emptyFC(), attribution: ROUTING_ATTRIBUTION });
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': this.scheme === 'dark' ? '#0b1411' : '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 6, 16, 12] } }, before);
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': this.scheme === 'dark' ? '#4fbf9f' : '#1f7a64', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3.5, 16, 7] } }, before);
  }

  _setRouteData(coords, mode) {
    const src = this.map.getSource('route');
    if (!src) return;
    if (this.map.getLayer('route-line')) this.map.setPaintProperty('route-line', 'line-dasharray', mode === 'foot' ? [0.1, 1.8] : null);
    src.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
  }

  clearRoute() {
    cancelAnimationFrame(this._routeAnim);
    this.route = null;
    // Quelle ganz entfernen, damit die Routing-Quellenangabe nur bei sichtbarer Route erscheint
    for (const id of ['route-line', 'route-casing']) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource('route')) this.map.removeSource('route');
  }
}

function emptyFC() { return { type: 'FeatureCollection', features: [] }; }

function circle(lat, lon, radius) {
  const pts = [];
  const dLat = radius / 111320;
  const dLon = radius / (111320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } };
}
