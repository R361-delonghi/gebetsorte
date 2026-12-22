// Automatischer Oberflächentest (nur mit ?selftest=… aktiv).
// Gedacht für Chrome mit simuliertem Standort (DevTools: Emulation.setGeolocationOverride).
//   ?selftest=run&prompt      alle Prüfungen (Standort freigegeben)
//   ?selftest=deny&prompt     Start ohne Freigabe: Abfrage erscheint, "Nicht jetzt"
//   ?selftest=shot-…&prompt   Zustand für Screenshots herstellen
const A = window.__app;
const mode = new URLSearchParams(location.search).get('selftest');
const out = [];
window.__progress = out;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const desktop = matchMedia('(min-width: 900px)').matches;
const map = A.mapView.map;

function check(name, cond, info = '') { out.push(`${cond ? 'PASS' : 'FAIL'} ${name}${info !== '' ? ' — ' + info : ''}`); }
async function waitFor(fn, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch { /* weiter */ } await sleep(100); } return false; }
function click(elm) { elm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }
function clickMapAt(x, y) {
  const c = map.getCanvas();
  const r = c.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + x, clientY: r.top + y, button: 0 };
  c.dispatchEvent(new MouseEvent('mousedown', o));
  c.dispatchEvent(new MouseEvent('mouseup', o));
  c.dispatchEvent(new MouseEvent('click', o));
}
async function drag(elm, dy, ms = 250) {
  const r = elm.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + 8;
  const o = (yy) => ({ bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x, clientY: yy, isPrimary: true, button: 0 });
  elm.dispatchEvent(new PointerEvent('pointerdown', o(y)));
  for (let i = 1; i <= 8; i++) { await sleep(ms / 8); elm.dispatchEvent(new PointerEvent('pointermove', o(y + (dy * i) / 8))); }
  elm.dispatchEvent(new PointerEvent('pointerup', o(y + dy)));
  await sleep(550);
}
const KOTTI = { lat: 52.4991, lon: 13.4180 };
const inBounds = (lat, lon) => map.getBounds().contains([lon, lat]);
const pinEl = (id) => $(`.pin[data-id="${id}"]`);
const cssPx = (name) => parseFloat(getComputedStyle(map.getContainer()).getPropertyValue(name));
async function idle() { await new Promise((r) => { if (!map.isMoving()) r(); else map.once('moveend', r); }); await sleep(400); }

async function run() {
  // Start: Standort ist freigegeben (simuliert) → App ortet automatisch
  const located = await waitFor(() => A.state.user, 10000);
  check('Standort beim Start erkannt', located, located ? `${A.state.user.lat.toFixed(4)}, ${A.state.user.lon.toFixed(4)}` : '');
  check('Blauer Punkt sichtbar', !!$('.user-loc .user-dot'));
  await idle();
  check('Genauigkeitskreis gezeichnet', map.getSource('user-accuracy')?.serialize().data?.geometry?.type === 'Polygon');
  check('Karte zeigt mich und die nächsten Orte', inBounds(A.state.user.lat, A.state.user.lon), `Zoom ${map.getZoom().toFixed(1)}`);
  check('Liste nach Entfernung sortiert', /Entfernung/.test($('#sheet-head').textContent));
  const firstDist = $('.place-item .pi-dist')?.textContent || '';
  check('Gehzeit und Entfernung pro Ort', /\d+ Min.*\d+(,\d)? ?(m|km)/.test(firstDist), firstDist);
  const near = $$('.pin.is-near');
  check('3 nächste Orte hervorgehoben', near.length === 3, near.map((e) => e.querySelector('.pin-tag').textContent).join(', '));
  check('Gebetszeiten-Karte mit Countdown', !!$('#prayer-card .countdown strong') && !!$('#prayer-card .is-next'), $('#prayer-card .prayer-next')?.textContent);
  check('Nächstes Gebet im Sheet-Kopf', !!$('#prayer-pill'));

  // Symbole: Größe nach Zoom, Namen ab Zoom 14, Gruppen
  map.jumpTo({ center: [13.42, 52.49], zoom: 11 });
  await sleep(700);
  const h11 = cssPx('--pin-h');
  const clusters = $$('.cluster');
  check('Gruppen mit Anzahl bei Stadtansicht', clusters.length > 0, `${clusters.length} Gruppen, ${$$('.pin').length} Einzelsymbole`);
  const hit = $('.pin .pin-hit')?.getBoundingClientRect();
  check('Tippfläche ≥ 24 px', hit && hit.width >= 24 && hit.height >= 24, hit ? `${Math.round(hit.width)}×${Math.round(hit.height)}` : '');
  check('Keine Namen bei Stadtansicht', !$$('.pin:not(.is-selected) .pin-label').some((l) => getComputedStyle(l).display !== 'none'));
  if (clusters[0]) {
    const z0 = map.getZoom();
    click(clusters[0]);
    await sleep(1200);
    check('Klick auf Gruppe zoomt hinein', map.getZoom() > z0 + 0.5, `${z0.toFixed(1)} → ${map.getZoom().toFixed(1)}`);
  }
  map.jumpTo({ center: [KOTTI.lon, KOTTI.lat], zoom: 16 });
  await sleep(800);
  check('Symbole wachsen beim Hineinzoomen', cssPx('--pin-h') > h11, `${h11} → ${cssPx('--pin-h')} px`);
  const lbl = $('.pin .pin-label');
  check('Namen neben Symbolen ab Zoom 14', lbl && getComputedStyle(lbl).display !== 'none', lbl?.textContent);

  // Sheet: drei Stufen
  if (!desktop) {
    const sh = $('#sheet');
    check('Sheet startet eingeklappt', sh.dataset.snap === 'collapsed');
    await drag($('.sheet-handle'), -300);
    check('Hochwischen → halb', sh.dataset.snap === 'half', sh.dataset.snap);
    await drag($('.sheet-handle'), -500);
    check('Weiter hochwischen → voll', sh.dataset.snap === 'full', sh.dataset.snap);
    check('Voll: Liste scrollbar', getComputedStyle($('#sheet-scroll')).overflowY === 'auto');
    await drag($('.sheet-handle'), 330);
    check('Runterwischen → halb', sh.dataset.snap === 'half', sh.dataset.snap);
    const fabB = $('.fabs').getBoundingClientRect().bottom, sheetT = sh.getBoundingClientRect().top;
    check('Kartenbuttons über dem Sheet', fabB <= sheetT, `${Math.round(fabB)} ≤ ${Math.round(sheetT)}`);
  } else {
    const panel = $('#sheet').getBoundingClientRect();
    check('Desktop: schwebendes Seitenpanel links', panel.left < 40 && panel.width > 350 && panel.width < 460, `${Math.round(panel.left)}, ${Math.round(panel.width)} px breit`);
    check('Desktop: Liste scrollbar', getComputedStyle($('#sheet-scroll')).overflowY === 'auto');
  }

  // Chips
  const total = A.state.places.length;
  click($('[data-chip="wheelchair"]'));
  await sleep(300);
  check('Chip „Barrierefrei“ filtert', $('[data-chip="wheelchair"]').classList.contains('on') && $$('.place-item').length < total, `${$$('.place-item').length} von ${total}`);
  check('Nicht passende Symbole blass', $$('.pin.is-dim').length > 0);
  click($('[data-chip="wheelchair"]'));
  await sleep(200);
  click($('[data-chip="friday"]'));
  await sleep(400);
  check('Chip „Freitagsgebet“ ohne Daten: Hinweis statt leerer Liste', !$('[data-chip="friday"]').classList.contains('on') && $('#toast')?.classList.contains('show'), $('#toast')?.textContent.slice(0, 60));
  click($('[data-chip="near"]'));
  await sleep(300);
  check('Chip „In der Nähe“ (3 km)', $('[data-chip="near"]').classList.contains('on') && $$('.place-item').length < total, `${$$('.place-item').length} Orte`);
  click($('[data-chip="near"]'));
  await sleep(200);

  // Klick auf Symbol → Info im Sheet, hervorgehoben, federt
  map.jumpTo({ center: [13.4245, 52.4866], zoom: 15.5 });
  await sleep(800);
  const pin = $$('.pin').find((p) => !p.classList.contains('is-dim'));
  const pid = pin.dataset.id;
  click(pin);
  await sleep(150);
  check('Symbol federt beim Antippen', pin.classList.contains('bounce'));
  await sleep(600);
  check('Symbol hervorgehoben', pin.classList.contains('is-selected'));
  const place = A.state.places.find((p) => p.id === pid);
  check('Info im Sheet: Name', A.state.view === 'place' && $('#sheet-head').textContent.includes(place._name), place._name);
  check('Info: Gehzeit · Entfernung', /\d+ Min · /.test($('#sheet-head .walk')?.textContent || ''), $('#sheet-head .walk')?.textContent);
  check('Info: Adresse', $('.facts').textContent.length > 20);
  check('Kein „null“/„undefined“ im Sheet', !/\b(null|undefined)\b/.test($('#sheet').textContent));
  if (!desktop) check('Sheet auf halber Höhe', $('#sheet').dataset.snap === 'half');
  const nav = $('#btn-navigate');
  const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  check('„Navigation starten“ → ' + (apple ? 'Apple Karten (iPhone/iPad erkannt)' : 'Google Maps'), apple ? /maps\.apple\.com/.test(nav.href) && /dirflg=w/.test(nav.href) : /google\.com\/maps\/dir/.test(nav.href) && /travelmode=walking/.test(nav.href), nav.href.slice(0, 50));

  // Route
  click($('#btn-route'));
  const ok = await waitFor(() => A.state.route?.result || A.state.route?.error, 15000);
  check('Route berechnet (FOSSGIS-OSRM)', ok && !!A.state.route?.result, A.state.route?.result ? `${$('.route-summary').textContent}` : A.state.route?.error);
  await sleep(1300);
  const rs = map.getSource('route');
  const rc = rs?.serialize().data?.geometry?.coordinates?.length || 0;
  check('Routenlinie in der Karte', rc > 5, `${rc} Punkte`);
  check('Routing-Quellenangabe sichtbar', /FOSSGIS/.test($('.maplibregl-ctrl-attrib').textContent));
  check('Route-Karte zeigt Quelle', /FOSSGIS/.test($('#route-card').textContent));
  const footSum = $('.route-summary strong').textContent;
  click($('.segmented [data-mode="bike"]'));
  await waitFor(() => A.state.route?.mode === 'bike' && A.state.route.result, 15000);
  check('Umschalten auf Fahrrad', $('.segmented .on')?.dataset.mode === 'bike' && $('.route-summary strong').textContent !== footSum, `${footSum} → ${$('.route-summary strong').textContent}`);
  click($('.segmented [data-mode="car"]'));
  await waitFor(() => A.state.route?.mode === 'car' && A.state.route.result, 15000);
  check('Umschalten auf Auto', $('.segmented .on')?.dataset.mode === 'car', $('.route-summary').textContent);
  await sleep(1200);

  // Klick auf leere Karte → zurück zur Liste, Route weg
  clickMapAt(20, map.getCanvas().clientHeight / 2);
  await sleep(600);
  check('Klick auf leere Karte schließt Info', A.state.view === 'list' && !A.state.selectedId);
  check('Route entfernt, Quellenangabe weg', !map.getSource('route') && !/FOSSGIS/.test($('.maplibregl-ctrl-attrib').textContent));

  // Klick in Liste → Karte fliegt hin
  if (!desktop) A.sheet.setSnap('half');
  map.jumpTo({ center: [13.30, 52.55], zoom: 11 });
  await sleep(300);
  const item = $$('.place-item')[4];
  const target = A.state.places.find((p) => p.id === item.dataset.id);
  click(item);
  await sleep(2600);
  check('Listenklick: Karte fliegt weich zum Ort', inBounds(target.lat, target.lon) && map.getZoom() >= 15.9, `Zoom ${map.getZoom().toFixed(1)}`);
  check('Listenklick: Ort hervorgehoben', pinEl(target.id)?.classList.contains('is-selected'));
  check('Gebäude leicht 3D (geneigt)', map.getPitch() > 20 && !!map.getLayer('building-3d'), `Neigung ${Math.round(map.getPitch())}°`);
  A.closePlace();
  await sleep(500);

  // Nächste Moschee
  const nb = $('#nearest-btn');
  check('Button „Nächste Moschee“', /Nächste Moschee/.test(nb.textContent), nb.textContent.slice(0, 70));
  click(nb);
  await waitFor(() => A.state.route?.result, 15000);
  await sleep(1500);
  const np = A.state.places.find((p) => p.id === A.state.selectedId);
  check('Nächste Moschee: Info offen + Route', A.state.view === 'place' && !!A.state.route?.result, np?._name);
  check('Nächste Moschee: ich und Ziel sichtbar', inBounds(A.state.user.lat, A.state.user.lon) && inBounds(np.lat, np.lon));
  A.closePlace();
  await sleep(500);

  // Mein Standort
  map.jumpTo({ center: [13.30, 52.55], zoom: 12 });
  click($('#btn-locate'));
  await sleep(2200);
  check('„Mein Standort“ fliegt zu mir', inBounds(KOTTI.lat, KOTTI.lon) && map.getZoom() >= 15.5, `Zoom ${map.getZoom().toFixed(1)}`);

  // Live-Bewegung: das Steuerskript verschiebt den simulierten Standort
  const before = { ...A.state.user };
  document.title = 'SELFTEST MOVE';
  await waitFor(() => window.__moved, 10000);
  A.restartWatch();
  const moved = await waitFor(() => Math.abs(A.state.user.lat - before.lat) > 0.001, 12000);
  await sleep(900);
  const ll = A.mapView.userMarker.getLngLat();
  check('Punkt bewegt sich live mit', moved && Math.abs(ll.lat - A.state.user.lat) < 0.0002, moved ? `${before.lat.toFixed(4)} → ${A.state.user.lat.toFixed(4)}` : `keine neue Position (Signal vom Testskript: ${!!window.__moved})`);

  await sources();
  finish();
}

// Quellen: Orte aus der Ergänzungsliste sind dezent als „noch nicht bestätigt“ markiert
async function sources() {
  const unconf = A.state.places.filter((p) => p.status === 'unconfirmed');
  const erg = unconf.find((p) => /Hasan-Basri/.test(p.name)) || unconf[0];
  check('Ergänzungen geladen (noch nicht bestätigt)', unconf.length > 0 && !!erg, `${unconf.length} Orte`);
  if (!erg) return;
  const pm = [...A.mapView.placeMarkers.entries()];
  const wrong = pm.filter(([id, m]) => m.el.classList.contains('is-unconfirmed') !== (A.mapView.byId.get(id)?.status === 'unconfirmed'));
  check('Symbol dezent markiert', pm.length > 0 && A.mapView.placeMarkers.get(erg.id)?.el.classList.contains('is-unconfirmed') && wrong.length === 0, wrong.length ? `${wrong.length} falsch` : '');
  A.closePlace();
  if (!desktop) A.sheet.setSnap('half');
  A.state.query = '';
  const input = $('#search');
  input.value = 'Hasan-Basri';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(700);
  const li = $(`.place-item[data-id="${erg.id}"]`);
  check('Liste: Hinweis „noch nicht bestätigt“', !!li && /noch nicht bestätigt/.test(li.querySelector('.tag.unconfirmed')?.textContent || ''));
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(400);
  A.openPlace(erg.id);
  await sleep(1500);
  const card = $('.unconfirmed-card');
  check('Detail: Hinweis mit Prüfdatum', !!card && /\d{4}/.test(card.textContent), card?.textContent.slice(0, 80));
  const links = $$('.sources li a');
  check('Detail: Quellen verlinkt', links.length >= 1 && links.every((a) => /^https:\/\//.test(a.href)), `${links.length} Quellen`);
  check('Detail: Link „in OSM eintragen“', /eintragen/.test($('.osm-link')?.textContent || '') || !!erg.osmId);
  const osmPlace = A.state.places.find((p) => p.status === 'confirmed' && p.osmId);
  A.openPlace(osmPlace.id);
  await sleep(1200);
  check('OSM-Ort ohne Hinweis, Link zum Objekt', !$('.unconfirmed-card') && $('.osm-link')?.href.endsWith(osmPlace.osmId));
  A.closePlace();
}

async function deny() {
  const open = await waitFor(() => $('#geo-dialog').open, 5000);
  check('Freundliche Standortabfrage beim Start', open, $('#geo-title').textContent);
  click($('#geo-later'));
  await sleep(500);
  check('„Nicht jetzt“ schließt Abfrage', !$('#geo-dialog').open);
  check('App funktioniert ohne Standort (Liste nach Name)', $$('.place-item').length === A.state.places.length && /Name/.test($('#sheet-head').textContent));
  const c = map.getCenter();
  check('Karte auf Berlin zentriert', Math.abs(c.lat - 52.52) < 0.05 && Math.abs(c.lng - 13.38) < 0.08);
  check('Button bietet Standortfreigabe an', /Nähe/.test($('#nearest-btn').textContent));
  finish();
}

async function shot(step) {
  await waitFor(() => A.state.user, 10000);
  await idle();
  if (step === 'shot-list') { if (!desktop) A.sheet.setSnap('half'); await sleep(1200); }
  if (step === 'shot-route') {
    click($('#nearest-btn'));
    await waitFor(() => A.state.route?.result, 15000);
    await sleep(2200);
  }
  if (step === 'shot-place') {
    const p = A.state.places.find((x) => new RegExp(new URLSearchParams(location.search).get('ort') || 'Şehitlik').test(x.name));
    A.openPlace(p.id);
    await sleep(2600);
    if (!desktop) { A.sheet.setSnap('full'); await sleep(600); }
  }
  if (step === 'shot-3d') {
    const p = A.state.places.find((x) => /Şehitlik/.test(x.name));
    A.openPlace(p.id);
    await sleep(2600);
    map.easeTo({ zoom: 17, pitch: 55, bearing: -25, duration: 0 });
    await sleep(2500);
  }
  finish();
}

function finish() {
  const pre = document.createElement('pre');
  pre.id = 'selftest-out';
  pre.hidden = true;
  pre.textContent = out.join('\n');
  document.body.append(pre);
  document.title = 'SELFTEST DONE';
}

(mode === 'run' ? run() : mode === 'deny' ? deny() : shot(mode))
  .catch((e) => { out.push('FAIL Ausnahme: ' + e.message + '\n' + e.stack); finish(); });
