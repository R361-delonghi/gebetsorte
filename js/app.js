import { loadLanguage, t, has, applyStatic, formatTime, formatDate, getLang } from './i18n.js';
import { PRAYERS, computeTimes, nextPrayer, qibla, loadPrayerSettings, savePrayerSettings } from './prayer.js';
import { $, $$, el, norm, haversine, formatDistance, formatDuration, walkSeconds, safeUrl, isAppleMobile, toast } from './util.js';
import { icon } from './icons.js';
import { isOpenNow } from './hours.js';
import { fetchRoute } from './routing.js';
import { permissionState, watchLocation, startCompass } from './geo.js';
import { MapView } from './mapview.js';
import { Sheet } from './sheet.js';

const desktop = matchMedia('(min-width: 900px)');
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
const NEAR_RADIUS = 3000; // Chip "In der Nähe": Umkreis in Metern
const CHIPS = ['near', 'friday', 'wheelchair', 'open'];

const state = {
  settings: null,
  city: null,
  data: null,
  places: [],
  query: '',
  filters: { religion: 'all', denomination: 'all', features: {} },
  chips: new Set(),
  user: null,        // { lat, lon, accuracy, heading }
  selectedId: null,
  view: 'list',      // list | place
  route: null,       // { placeId, mode, loading, error, result, from, stale }
  routeMode: 'foot',
  prayer: null,
  prayerDate: null,
};

let mapView, sheet, stopWatch = null, detailPushed = false, lastListSnap = 'collapsed';

// ---------- Hilfen ----------

const ic = (name, cls) => el('span', { class: 'ic', html: icon(name, cls), 'aria-hidden': 'true' });
function applyIcons(root = document) { $$('[data-icon]', root).forEach((e) => { e.innerHTML = icon(e.dataset.icon); }); }
function tKey(prefix, value) { const k = `${prefix}.${value}`; return has(k) ? t(k) : value; }
function placeById(id) { return state.places.find((p) => p.id === id); }
function religionConf(id) { return state.settings.religions.find((r) => r.id === id); }
function feature(id) { return state.settings.features.find((f) => f.id === id); }
function featuresFor(p) { return state.settings.features.filter((f) => !f.religions || f.religions.includes(p.religion)); }
function featureValue(p, f) {
  if (!f) return 'unknown';
  for (const tag of f.tags) {
    const v = p.tags[tag];
    if (v == null) continue;
    return f.values[String(v).toLowerCase()] || 'unknown';
  }
  return 'unknown';
}
function districtText(p) {
  const { ortsteil, bezirk } = p.district || {};
  if (ortsteil && bezirk && ortsteil !== bezirk) return `${ortsteil} (${bezirk})`;
  return ortsteil || bezirk || p.address.suburb || '';
}
function addressLines(p) {
  const a = p.address;
  return [[a.street, a.housenumber].filter(Boolean).join(' '), [a.postcode, a.city].filter(Boolean).join(' ')].filter(Boolean);
}
function unknown() { return el('span', { class: 'unknown' }, t('value.unknown')); }
function distTo(p) { return state.user ? haversine(state.user, p) : null; }
function walkText(m) { return `${formatDuration(walkSeconds(m))} · ${formatDistance(m)}`; }
function placeType(p) {
  return [tKey('religion.place', p.religion), p.tags.denomination ? tKey('denomination', p.tags.denomination) : null].filter(Boolean).join(' · ');
}

// ---------- Filtern ----------

function chipTest(p, chip) {
  switch (chip) {
    case 'near': return state.user ? haversine(state.user, p) <= NEAR_RADIUS : true;
    case 'friday': return featureValue(p, feature('friday')) === 'yes';
    case 'wheelchair': return ['yes', 'limited'].includes(featureValue(p, feature('wheelchair')));
    case 'open': return isOpenNow(p.tags.opening_hours) === true;
    default: return true;
  }
}

function matchesFilters(p, ignore) {
  const f = state.filters;
  if (ignore !== 'religion' && f.religion !== 'all' && p.religion !== f.religion) return false;
  if (ignore !== 'denomination' && f.denomination !== 'all' && (p.tags.denomination || 'unknown') !== f.denomination) return false;
  for (const [id, mode] of Object.entries(f.features)) {
    if (id === ignore || mode === 'any') continue;
    const feat = feature(id);
    if (!featuresFor(p).includes(feat)) return false;
    const v = featureValue(p, feat);
    if (mode === 'yes' && v !== 'yes') return false;
    if (mode === 'yesOrLimited' && v !== 'yes' && v !== 'limited') return false;
  }
  for (const c of state.chips) if (c !== ignore && !chipTest(p, c)) return false;
  return true;
}

function matchesQuery(p) {
  return norm(state.query).split(/\s+/).filter(Boolean).every((tok) => p._search.includes(tok));
}

function visiblePlaces() {
  const list = state.places.filter((p) => matchesFilters(p) && matchesQuery(p));
  if (state.user) {
    for (const p of list) p._dist = haversine(state.user, p);
    list.sort((a, b) => a._dist - b._dist);
  } else {
    list.sort((a, b) => a._name.localeCompare(b._name, getLang()));
  }
  return list;
}

function activeFilterCount() {
  const f = state.filters;
  return (f.religion !== 'all') + (f.denomination !== 'all') + Object.values(f.features).filter((m) => m !== 'any').length;
}

// ---------- Aktualisieren ----------

let listCache = [];

function refresh({ keepScroll = true } = {}) {
  listCache = visiblePlaces();
  const nearest = new Map();
  if (state.user) listCache.slice(0, 3).forEach((p) => nearest.set(p.id, formatDistance(p._dist)));
  mapView.setStates({ selectedId: state.selectedId, nearest, matches: new Set(listCache.map((p) => p.id)) });
  renderChips();
  if (state.view === 'list') renderListView(keepScroll);
  else updatePlaceHead();
}

// ---------- Chips ----------

function renderChips() {
  const box = $('#chips');
  const labels = { near: ['navigation', 'chip.near'], friday: ['calendar-clock', 'chip.friday'], wheelchair: ['accessibility', 'chip.wheelchair'], open: ['door-open', 'chip.open'] };
  const nFilters = activeFilterCount();
  const scroll = box.scrollLeft;
  box.replaceChildren(
    ...CHIPS.map((c) => {
      const on = state.chips.has(c);
      return el('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), 'data-chip': c, onclick: () => toggleChip(c) },
        ic(labels[c][0]), t(labels[c][1]));
    }),
    el('button', { type: 'button', class: 'chip' + (nFilters ? ' on' : ''), 'data-chip': 'more', onclick: openFilterDialog },
      ic('sliders-horizontal'), nFilters ? t('btn.filterCount', { n: nFilters }) : t('chip.more')),
    state.settings.religions.some((r) => r.enabled && r.prayerTimes)
      ? el('button', { type: 'button', class: 'chip', 'data-chip': 'prayer', onclick: openPrayer }, ic('clock'), t('btn.prayer')) : null,
  );
  box.scrollLeft = scroll;
}

async function toggleChip(c) {
  if (state.chips.has(c)) { state.chips.delete(c); refresh({ keepScroll: false }); return; }
  if (c === 'near' && !state.user) {
    if (!(await requestLocation({ gesture: true }))) return;
  }
  const available = state.places.filter((p) => chipTest(p, c)).length;
  if (!available) { toast(t(`chip.none.${c}`), 5000); return; }
  state.chips.add(c);
  if (state.view === 'place') closePlace();
  refresh({ keepScroll: false });
  if (!desktop.matches && sheet.snap === 'collapsed') sheet.setSnap('half');
}

// ---------- Sheet: Liste ----------

function nextPrayerInfo() {
  if (!state.settings.religions.some((r) => r.enabled && r.prayerTimes)) return null;
  const pos = state.user || { lat: state.city.center[0], lon: state.city.center[1] };
  const now = new Date();
  const next = nextPrayer(pos.lat, pos.lon, now, state.prayer);
  const today = computeTimes(pos.lat, pos.lon, now, state.prayer);
  const mins = Math.max(0, Math.round((next.time - now) / 60000));
  return { next, today, mins };
}

function countdownText(mins) {
  return mins >= 60 ? t('prayer.duration.hm', { h: Math.floor(mins / 60), m: mins % 60 }) : t('prayer.duration.m', { m: mins });
}

function prayerPill() {
  const info = nextPrayerInfo();
  if (!info) return null;
  return el('button', { type: 'button', class: 'prayer-pill', id: 'prayer-pill', onclick: openPrayer, 'aria-label': t('prayer.title') },
    ic('clock'), el('span', {}, `${t('prayer.' + info.next.key)} ${formatTime(info.next.time)}`));
}

function prayerCard() {
  const info = nextPrayerInfo();
  if (!info) return null;
  const { next, today, mins } = info;
  const isTodayNext = next.time.toDateString() === new Date().toDateString();
  return el('section', { class: 'card prayer-card', id: 'prayer-card', 'aria-label': t('prayer.title') },
    el('div', { class: 'prayer-card-top' },
      el('div', {},
        el('div', { class: 'eyebrow' }, t('prayer.nextLabel')),
        el('div', { class: 'prayer-next' }, el('strong', {}, t('prayer.' + next.key)), el('span', {}, formatTime(next.time)))),
      el('div', { class: 'countdown' }, el('span', { class: 'eyebrow' }, t('prayer.in')), el('strong', {}, countdownText(mins)))),
    el('ol', { class: 'prayer-row' }, PRAYERS.filter((k) => k !== 'sunrise').map((k) =>
      el('li', { class: k === next.key && isTodayNext ? 'is-next' : null },
        el('span', {}, t('prayer.' + k)), el('strong', {}, formatTime(today[k]))))),
    el('button', { type: 'button', class: 'link-btn more', onclick: openPrayer }, t('prayer.more'), ic('chevron-left', 'flip')),
  );
}

function updatePrayerUI() {
  const card = $('#prayer-card');
  if (card) card.replaceWith(prayerCard());
  const pill = $('#prayer-pill');
  if (pill) pill.replaceWith(prayerPill());
  if ($('#prayer-dialog').open) renderPrayer();
}

function renderListView(keepScroll = true) {
  const scroll = $('#sheet-scroll');
  const prevScroll = keepScroll ? scroll.scrollTop : 0;
  const list = listCache;
  const total = state.places.length;
  const count = list.length === total ? t('list.count', { n: list.length }) : t('list.countOf', { n: list.length, total });
  const sort = state.user ? t('list.sortedByDistance') : t('list.sortedByName');

  $('#sheet-head').replaceChildren(el('div', { class: 'head-row' },
    el('div', { class: 'head-text' },
      el('h2', {}, t('list.title', { city: tKey('city', state.city.id) })),
      el('p', { class: 'sub' }, `${count} · ${sort}`)),
    prayerPill()));

  const nearest = state.user ? list[0] : null;
  scroll.replaceChildren(
    el('div', { class: 'list-top' },
      nearest
        ? el('button', { type: 'button', class: 'nearest-btn', id: 'nearest-btn', onclick: () => goNearest() },
            el('span', { class: 'nearest-ic', html: icon('navigation') }),
            el('span', { class: 'nearest-text' },
              el('strong', {}, t('nearest.title')),
              el('span', {}, `${nearest._name} · ${walkText(nearest._dist)}`)))
        : el('button', { type: 'button', class: 'nearest-btn muted', id: 'nearest-btn', onclick: () => requestLocation({ gesture: true, fly: true }) },
            el('span', { class: 'nearest-ic', html: icon('locate-fixed') }),
            el('span', { class: 'nearest-text' }, el('strong', {}, t('nearest.enable')), el('span', {}, t('nearest.enableSub')))),
      prayerCard()),
    list.length
      ? el('ul', { class: 'place-list', id: 'place-list' }, list.map((p, i) => listItem(p, i)))
      : el('p', { class: 'empty' }, t('list.empty')),
    el('footer', { class: 'sheet-foot' },
      el('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, t('attr.short')),
      el('span', {}, dataDateText()),
      el('button', { type: 'button', class: 'link-btn', onclick: openInfo }, ic('info'), t('info.privacyLink'))),
  );
  scroll.scrollTop = prevScroll;
  sheet?.refresh();
}

const MINI_GLYPH = '<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="19" class="pi-bg"/><g transform="translate(0 1.5)" class="pin-glyph"><rect x="12.4" y="25" width="15.2" height="2.6" rx=".7"/><path d="M13.4 25c0-5 3.1-8.3 6.6-9.6 3.5 1.3 6.6 4.6 6.6 9.6Z"/><rect x="19.35" y="12.4" width="1.3" height="3.4" rx=".4"/><circle cx="20" cy="9.3" r="2.7"/><circle class="cut" cx="21.2" cy="8.5" r="2.2"/></g></svg>';

function listItem(p, i) {
  const open = isOpenNow(p.tags.opening_hours);
  const wc = featureValue(p, feature('wheelchair'));
  return el('li', {},
    el('button', { type: 'button', class: 'place-item' + (p.id === state.selectedId ? ' selected' : '') + (state.user && i < 3 ? ' near' : ''), 'data-id': p.id, onclick: () => openPlace(p.id, { fly: true }) },
      el('span', { class: 'pi-icon', style: `--rel-color:${religionConf(p.religion)?.color}`, html: MINI_GLYPH }),
      el('span', { class: 'pi-main' },
        el('span', { class: 'pi-name' }, p._name),
        el('span', { class: 'pi-meta' }, [districtText(p), addressLines(p)[0]].filter(Boolean).join(' · ') || t('value.unknown')),
        (open != null || wc === 'yes' || wc === 'limited' || p.tags.denomination || p.status === 'unconfirmed') ? el('span', { class: 'pi-tags' },
          p.status === 'unconfirmed' ? el('span', { class: 'tag unconfirmed' }, t('source.unconfirmed')) : null,
          open === true ? el('span', { class: 'tag ok' }, t('hours.openNow')) : null,
          open === false ? el('span', { class: 'tag' }, t('hours.closedNow')) : null,
          wc === 'yes' || wc === 'limited' ? el('span', { class: 'tag' }, ic('accessibility'), t(wc === 'yes' ? 'chip.wheelchair' : 'value.limited')) : null,
          p.tags.denomination ? el('span', { class: 'tag' }, tKey('denomination', p.tags.denomination)) : null) : null),
      state.user ? el('span', { class: 'pi-dist' }, el('strong', {}, ic('footprints'), formatDuration(walkSeconds(p._dist))), el('small', {}, formatDistance(p._dist))) : null));
}

function dataDateText() {
  const d = state.data?.osmTimestamp || state.data?.generated;
  return d ? t('info.dataShort', { date: formatDate(new Date(d), { day: 'numeric', month: 'short', year: 'numeric' }) }) : '';
}

// ---------- Sheet: Ort ----------

function updatePlaceHead() {
  const p = placeById(state.selectedId);
  if (!p) return;
  const d = distTo(p);
  const open = isOpenNow(p.tags.opening_hours);
  $('#sheet-head').replaceChildren(el('div', { class: 'head-row place-head' },
    el('div', { class: 'head-text' },
      el('h2', { id: 'place-title' }, p._name),
      el('p', { class: 'sub' },
        placeType(p),
        open === true ? el('span', { class: 'ok' }, ' · ', t('hours.openNow')) : null,
        open === false ? el('span', {}, ' · ', t('hours.closedNow')) : null,
        p.status === 'unconfirmed' ? el('span', { class: 'unconfirmed-text' }, ' · ', t('source.unconfirmed')) : null),
      d != null ? el('p', { class: 'walk' }, ic('footprints'), walkText(d)) : null),
    el('button', { type: 'button', class: 'icon-btn round', 'aria-label': t('btn.close'), onclick: closePlace, html: icon('x') })));
}

function routeLinks(p, mode = state.routeMode) {
  const dest = `${p.lat},${p.lon}`;
  const gMode = { foot: 'walking', bike: 'bicycling', car: 'driving' }[mode];
  const aMode = { foot: 'w', bike: 'c', car: 'd' }[mode];
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&travelmode=${gMode}`,
    apple: `https://maps.apple.com/?daddr=${encodeURIComponent(dest)}&dirflg=${aMode}&q=${encodeURIComponent(p._name)}`,
  };
}

function renderPlaceView(p) {
  updatePlaceHead();
  const tg = p.tags;
  const web = safeUrl(tg.website || tg['contact:website'] || tg.url);
  const phone = tg.phone || tg['contact:phone'];
  const email = tg.email || tg['contact:email'];
  const links = routeLinks(p);
  const navUrl = isAppleMobile ? links.apple : links.google;
  const lines = addressLines(p);
  const otherNames = [...new Set(Object.entries(tg).filter(([k, v]) => /^(name:|alt_name|old_name|official_name)/.test(k) && v !== p.name).map(([, v]) => v))];
  const open = isOpenNow(tg.opening_hours);
  const dd = (c) => el('dd', {}, c ?? unknown());
  const action = (iconName, label, attrs, primary = false) => el(attrs.href ? 'a' : 'button',
    { class: 'action' + (primary ? ' primary' : ''), type: attrs.href ? null : 'button', ...attrs },
    el('span', { class: 'action-ic', html: icon(iconName) }), el('span', { class: 'action-label' }, label));

  $('#sheet-scroll').replaceChildren(
    el('div', { class: 'actions' },
      action('route', t('route.show'), { id: 'btn-route', onclick: () => showRouteTo(p, state.routeMode), 'aria-pressed': String(state.route?.placeId === p.id) }, true),
      action('navigation', t('route.navigate'), { href: navUrl, target: '_blank', rel: 'noopener', id: 'btn-navigate' }),
      phone ? action('phone', t('detail.call'), { href: 'tel:' + phone.split(/\s*;\s*/)[0].replace(/[^\d+]/g, '') }) : null,
      web ? action('globe', t('detail.website'), { href: web, target: '_blank', rel: 'noopener' }) : null),
    routePanel(p),
    p.status === 'unconfirmed' ? unconfirmedNote(p) : null,
    el('dl', { class: 'facts' },
      el('dt', {}, ic('map-pin'), t('detail.address')),
      dd(lines.length ? [el('div', {}, lines.join(', ')), districtText(p) ? el('div', { class: 'muted' }, districtText(p)) : null] : null),
      el('dt', {}, ic('clock'), t('detail.openingHours')),
      dd(tg.opening_hours ? [open === true ? el('strong', { class: 'ok' }, t('hours.openNow'), ' · ') : open === false ? el('strong', {}, t('hours.closedNow'), ' · ') : null, renderOpeningHours(tg.opening_hours)] : null),
      tg.service_times ? [el('dt', {}, ic('calendar-clock'), t('detail.serviceTimes')), dd(renderOpeningHours(tg.service_times))] : null,
      el('dt', {}, ic('globe'), t('detail.website')),
      dd(web ? el('a', { href: web, target: '_blank', rel: 'noopener' }, web.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')) : null),
      el('dt', {}, ic('phone'), t('detail.phone')),
      dd(phone ? phone.split(/\s*;\s*/).map((ph, i) => [i ? el('br') : null, el('a', { href: 'tel:' + ph.replace(/[^\d+]/g, '') }, ph)]) : null),
      email ? [el('dt', {}, ic('mail'), t('detail.email')), dd(el('a', { href: 'mailto:' + email.split(/\s*;\s*/)[0] }, email))] : null,
      tg.operator ? [el('dt', {}, ic('landmark'), t('detail.operator')), dd(tg.operator)] : null,
      otherNames.length ? [el('dt', {}, ic('list'), t('detail.otherNames')), dd(otherNames.join(' · '))] : null),
    el('section', { class: 'card features' },
      el('h3', {}, t('detail.features')),
      el('ul', { class: 'feature-list' }, featuresFor(p).map((f) => {
        const v = featureValue(p, f);
        return el('li', {}, el('span', {}, t('feature.' + f.id)), el('span', { class: v === 'unknown' ? 'unknown' : 'v-' + v }, t('value.' + v)));
      }))),
    el('p', { class: 'other-apps' }, t('route.otherApps'), ' ',
      el('a', { href: links.google, target: '_blank', rel: 'noopener' }, t('detail.routeGoogle')), ' · ',
      el('a', { href: links.apple, target: '_blank', rel: 'noopener' }, t('detail.routeApple'))),
    sourcesSection(p),
    p.osmId
      ? el('a', { class: 'osm-link', href: `https://www.openstreetmap.org/${p.osmId}`, target: '_blank', rel: 'noopener' }, ic('external-link'), t('detail.osm'))
      : el('a', { class: 'osm-link', href: `https://www.openstreetmap.org/edit#map=19/${p.lat}/${p.lon}`, target: '_blank', rel: 'noopener' }, ic('external-link'), t('detail.osmAdd')),
  );
  sheet.refresh();
}

// Ort aus der Ergänzungsliste: dezenter Hinweis mit Quelle und Prüfdatum
function unconfirmedNote(p) {
  const src = p.sources.find((s) => s.type === 'ergaenzung');
  return el('section', { class: 'card unconfirmed-card' },
    el('h3', {}, ic('info'), t('source.unconfirmedTitle')),
    el('p', {}, t('source.unconfirmedText', { date: src?.checked ? formatDate(new Date(src.checked), { day: 'numeric', month: 'long', year: 'numeric' }) : '–' })),
    p.precision === 'Straße' ? el('p', { class: 'small' }, t('source.streetOnly')) : null,
    p.note ? el('p', { class: 'small' }, p.note) : null);
}

function sourcesSection(p) {
  const items = (p.sources || []).map((s) => {
    const label = s.type === 'osm' ? t('source.osm', { id: s.id })
      : s.type === 'wikidata' ? t('source.wikidata', { id: s.id })
      : s.title || s.url;
    const url = safeUrl(s.url);
    return el('li', {}, url ? el('a', { href: url, target: '_blank', rel: 'noopener' }, label) : label,
      s.type === 'ergaenzung' && s.checked ? el('span', { class: 'small' }, ' · ', t('source.checked', { date: formatDate(new Date(s.checked), { day: 'numeric', month: 'short', year: 'numeric' }) })) : null);
  });
  return items.length ? el('section', { class: 'sources' }, el('h3', {}, t('source.title')), el('ul', {}, items)) : null;
}

function routePanel(p) {
  const r = state.route;
  if (!r || r.placeId !== p.id) return el('div', { id: 'route-card', hidden: true }); // Platzhalter für replaceWith
  const modes = [['foot', 'footprints', 'route.foot'], ['bike', 'bike', 'route.bike'], ['car', 'car', 'route.car']];
  let body = null;
  if (r.loading) body = el('p', { class: 'route-status' }, ic('loader-circle', 'spin'), t('route.loading'));
  else if (r.error) body = el('p', { class: 'route-status warn' }, ic('triangle-alert'), t(r.error));
  else if (r.result) {
    body = el('div', { class: 'route-summary' },
      el('strong', {}, formatDuration(r.result.duration)),
      el('span', {}, formatDistance(r.result.distance)),
      r.stale ? el('button', { type: 'button', class: 'link-btn', onclick: () => showRouteTo(p, r.mode, true) }, t('route.update')) : null);
  }
  return el('section', { class: 'card route-card', id: 'route-card' },
    el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('route.mode') }, modes.map(([m, i, label]) =>
      el('button', { type: 'button', role: 'radio', 'aria-checked': String(r.mode === m), class: r.mode === m ? 'on' : null, 'data-mode': m, onclick: () => showRouteTo(p, m) }, ic(i), t(label)))),
    body,
    el('div', { class: 'route-foot' },
      el('span', { class: 'small', html: `${t('route.source')} <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">FOSSGIS-OSRM</a> · © OpenStreetMap` }),
      el('button', { type: 'button', class: 'link-btn', onclick: () => { clearRoute(); renderPlaceView(p); } }, t('route.hide'))));
}

function renderOpeningHours(v) {
  if (!v) return null;
  const s = v.replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (d) => t('oh.' + d)).replace(/\b(off|closed)\b/g, (w) => t('oh.' + w)).replace(/\s*;\s*/g, '\n').replace(/,(?=\S)/g, ', ');
  return el('span', { class: 'oh' }, s);
}

// ---------- Navigation zwischen Liste und Ort ----------

function cameraPadding(snapName) {
  if (desktop.matches) {
    const panel = $('#sheet').getBoundingClientRect();
    return { left: panel.right + 40, top: 60, right: 100, bottom: 60 };
  }
  let top = $('.top-ui').getBoundingClientRect().bottom + 30;
  let bottom = (snapName ? sheet.heights()[snapName] : sheet.visibleHeight()) + 36;
  // Immer mindestens 160 px Karte übrig lassen
  const room = window.innerHeight - 160;
  if (top + bottom > room) { const k = room / (top + bottom); top = Math.round(top * k); bottom = Math.round(bottom * k); }
  return { top, bottom, left: 40, right: desktop.matches ? 90 : 110 };
}

function openPlace(id, { fly = true, push = true } = {}) {
  const p = placeById(id);
  if (!p) return;
  if (state.view === 'list') lastListSnap = sheet.snap;
  if (state.route && state.route.placeId !== id) clearRoute();
  state.selectedId = id;
  state.view = 'place';
  const hash = `#/ort/${id}`;
  if (push && location.hash !== hash) {
    if (!location.hash) { history.pushState(null, '', hash); detailPushed = true; }
    else history.replaceState(null, '', hash);
  }
  $('#sheet').dataset.view = 'place';
  renderPlaceView(p);
  $('#sheet-scroll').scrollTop = 0;
  const snap = desktop.matches ? 'collapsed' : 'half';
  sheet.setSnap(snap);
  refresh();
  if (fly) mapView.flyToPlace(p, cameraPadding(snap));
  else mapView.map.easeTo({ center: [p.lon, p.lat], padding: cameraPadding(snap), duration: 550 });
}

function closePlace() {
  if (detailPushed) { detailPushed = false; history.back(); return; }
  history.replaceState(null, '', location.pathname + location.search);
  showList();
}

function showList() {
  if (state.view === 'list') return;
  state.view = 'list';
  state.selectedId = null;
  clearRoute();
  $('#sheet').dataset.view = 'list';
  refresh({ keepScroll: false });
  sheet.setSnap(desktop.matches ? 'collapsed' : lastListSnap === 'full' ? 'half' : lastListSnap);
}

function routeFromHash() {
  const m = location.hash.match(/^#\/ort\/((?:node|way|relation)\/\d+)$/);
  if (m && placeById(m[1])) { if (state.selectedId !== m[1]) openPlace(m[1], { push: false }); }
  else showList();
}

// ---------- Route ----------

function clearRoute() {
  state.route = null;
  mapView?.clearRoute();
}

async function showRouteTo(p, mode, force = false) {
  if (!state.user && !(await requestLocation({ gesture: true }))) return;
  state.routeMode = mode;
  if (!force && state.route?.placeId === p.id && state.route.mode === mode && state.route.result) {
    mapView.showRoute(state.route.result.coords, mode);
    mapView.fitPoints(state.route.result.coords, cameraPadding(desktop.matches ? null : 'half'));
    return;
  }
  const from = { lat: state.user.lat, lon: state.user.lon };
  state.route = { placeId: p.id, mode, loading: true, from };
  if (state.selectedId === p.id) renderPlaceView(p);
  try {
    const result = await fetchRoute(from, p, mode);
    if (state.route?.placeId !== p.id || state.route.mode !== mode) return;
    state.route = { placeId: p.id, mode, result, from };
    if (!desktop.matches && sheet.snap === 'full') sheet.setSnap('half');
    mapView.showRoute(result.coords, mode);
    mapView.fitPoints(result.coords, cameraPadding(desktop.matches ? null : 'half'));
  } catch (e) {
    if (state.route?.placeId !== p.id) return;
    state.route = { placeId: p.id, mode, error: e.name === 'AbortError' ? 'route.timeout' : 'route.error', from };
  }
  if (state.selectedId === p.id) {
    const card = $('#route-card');
    if (card) card.replaceWith(routePanel(p)); else renderPlaceView(p);
  }
}

// "Nächste Moschee": mich und den nächsten Ort zeigen, Route einzeichnen, Info öffnen
async function goNearest() {
  if (!state.user && !(await requestLocation({ gesture: true }))) return;
  const p = visiblePlaces()[0];
  if (!p) { toast(t('list.empty')); return; }
  openPlace(p.id, { fly: false });
  mapView.fitPoints([[state.user.lon, state.user.lat], [p.lon, p.lat]], cameraPadding(desktop.matches ? null : 'half'));
  showRouteTo(p, 'foot');
}

// ---------- Standort ----------

const firstFixResolvers = [];
let lastRefreshPos = null;

function onCompass(h) { if (state.user) { state.user.heading = h; mapView.setHeading(h); } }

function requestLocation({ gesture = false, fly = false } = {}) {
  if (gesture) startCompass(onCompass);
  if (state.user) {
    if (fly) mapView.flyTo(state.user.lat, state.user.lon, 15.5, cameraPadding());
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    firstFixResolvers.push((ok) => {
      if (ok && fly) flyToUserAndNearest();
      resolve(ok);
    });
    if (!stopWatch) startWatch();
  });
}

function startWatch() {
  const btn = $('#btn-locate');
  btn.classList.add('busy');
  // Erste Ortung dauert zu lange: Bescheid geben, aber weiter auf ein Signal warten
  const firstFixTimer = setTimeout(() => {
    if (state.user) return;
    toast(t('geo.unavailable'), 5000);
    btn.classList.remove('busy');
    firstFixResolvers.splice(0).forEach((r) => r(false));
  }, 20000);
  stopWatch = watchLocation((pos) => {
    const first = !state.user;
    const heading = pos.heading ?? state.user?.heading ?? null;
    state.user = { ...pos, heading };
    mapView.setUser(state.user);
    btn.classList.remove('busy');
    btn.classList.add('active');
    if (first) {
      clearTimeout(firstFixTimer);
      lastRefreshPos = { ...pos };
      refresh();
      updatePrayerUI();
      firstFixResolvers.splice(0).forEach((r) => r(true));
      return;
    }
    // Liste nur neu sortieren, wenn ich mich spürbar bewegt habe
    if (haversine(lastRefreshPos, pos) > 25) {
      lastRefreshPos = { ...pos };
      if (state.route?.from && haversine(state.route.from, pos) > 150) state.route.stale = true;
      refresh();
      if (state.view === 'place') {
        const card = $('#route-card');
        const p = placeById(state.selectedId);
        if (card && p) card.replaceWith(routePanel(p));
      }
    }
  }, (err) => {
    // Nur eine Ablehnung beendet die Verfolgung; kurze Aussetzer (kein Signal) nicht.
    if (err.message !== 'denied' && err.message !== 'unsupported') return;
    clearTimeout(firstFixTimer);
    btn.classList.remove('busy');
    stopWatch?.();
    stopWatch = null;
    if (!state.user) {
      toast(t('geo.denied'), 5000);
      firstFixResolvers.splice(0).forEach((r) => r(false));
    }
  });
}

function flyToUserAndNearest() {
  if (!state.user) return;
  const near = visiblePlaces().slice(0, 3);
  if (near.length) mapView.fitPoints([[state.user.lon, state.user.lat], ...near.map((p) => [p.lon, p.lat])], cameraPadding(), 16);
  else mapView.flyTo(state.user.lat, state.user.lon, 15, cameraPadding());
}

async function initLocation() {
  const perm = await permissionState();
  if (perm === 'granted') { requestLocation({ fly: true }); return; }
  if (perm === 'denied' || !('geolocation' in navigator)) return;
  const dlg = $('#geo-dialog');
  $('#geo-allow').onclick = () => { dlg.close(); requestLocation({ gesture: true, fly: true }); };
  $('#geo-later').onclick = () => dlg.close();
  dlg.showModal();
}

// ---------- Filter-Dialog ----------

function openFilterDialog() { renderFilterBody(); $('#filter-dialog').showModal(); }

function renderFilterBody() {
  const body = $('#filter-body');
  const f = state.filters;
  const groups = [];
  const enabledRel = state.settings.religions.filter((r) => r.enabled);
  const rerender = () => { refresh({ keepScroll: false }); renderFilterBody(); };
  if (enabledRel.length > 1) {
    groups.push(el('label', { class: 'field' }, t('filter.religion'),
      el('select', { onchange: (e) => { f.religion = e.target.value; rerender(); } },
        el('option', { value: 'all' }, t('filter.all')),
        enabledRel.map((r) => el('option', { value: r.id, selected: f.religion === r.id }, tKey('religion', r.id))))));
  }
  const denoms = {};
  for (const p of state.places.filter((x) => matchesFilters(x, 'denomination'))) { const d = p.tags.denomination || 'unknown'; denoms[d] = (denoms[d] || 0) + 1; }
  if (Object.keys(denoms).some((d) => d !== 'unknown')) {
    const opts = Object.entries(denoms).sort((a, b) => (a[0] === 'unknown') - (b[0] === 'unknown') || b[1] - a[1]);
    groups.push(el('label', { class: 'field' }, t('filter.denomination'),
      el('select', { onchange: (e) => { f.denomination = e.target.value; rerender(); } },
        el('option', { value: 'all' }, t('filter.all')),
        opts.map(([d, n]) => el('option', { value: d, selected: f.denomination === d }, `${tKey('denomination', d)} (${n})`)))));
  }
  for (const feat of state.settings.features) {
    const applicable = state.places.filter((p) => featuresFor(p).includes(feat) && matchesFilters(p, feat.id));
    if (!applicable.length) continue;
    const counts = { yes: 0, limited: 0, no: 0, unknown: 0 };
    for (const p of applicable) counts[featureValue(p, feat)]++;
    const hasLimited = Object.values(feat.values).includes('limited');
    const mode = f.features[feat.id] || 'any';
    groups.push(el('label', { class: 'field' }, t('feature.' + feat.id),
      el('select', { onchange: (e) => { f.features[feat.id] = e.target.value; rerender(); } },
        el('option', { value: 'any', selected: mode === 'any' }, t('filter.any')),
        el('option', { value: 'yes', selected: mode === 'yes' }, `${t('filter.yes')} (${counts.yes})`),
        hasLimited ? el('option', { value: 'yesOrLimited', selected: mode === 'yesOrLimited' }, `${t('filter.yesOrLimited')} (${counts.yes + counts.limited})`) : null),
      el('span', { class: 'small' }, `${t('filter.stats')}: ` + ['yes', 'limited', 'no', 'unknown'].filter((k) => k !== 'limited' || hasLimited).map((k) => `${t('value.' + k)} ${counts[k]}`).join(' · '))));
  }
  body.replaceChildren(...groups, el('div', { class: 'modal-actions row' },
    el('button', { type: 'button', class: 'btn ghost', onclick: () => { state.filters = { religion: 'all', denomination: 'all', features: {} }; state.chips.clear(); rerender(); } }, t('filter.reset')),
    el('button', { type: 'button', class: 'btn primary', onclick: () => $('#filter-dialog').close() }, t('filter.show', { n: listCache.length }))));
}

// ---------- Gebetszeiten-Dialog ----------

function openPrayer() {
  state.prayerDate = new Date();
  renderPrayer();
  $('#prayer-dialog').showModal();
}

function compass(deg) { return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]; }

function renderPrayer() {
  const cfg = state.settings.prayerTimes;
  const s = state.prayer;
  const pos = state.user || { lat: state.city.center[0], lon: state.city.center[1] };
  const date = state.prayerDate || new Date();
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const times = computeTimes(pos.lat, pos.lon, date, s);
  const next = isToday ? nextPrayer(pos.lat, pos.lon, now, s) : null;
  const body = $('#prayer-body');
  const settingsOpen = body.querySelector('details')?.open;
  const focusId = document.activeElement?.id;
  const shiftDay = (n) => { const d = new Date(state.prayerDate); d.setDate(d.getDate() + n); state.prayerDate = d; renderPrayer(); };
  const select = (id, label, value, options, onchange) => el('label', { class: 'field', for: id }, label,
    el('select', { id, onchange: (e) => { onchange(e.target.value); savePrayerSettings(state.prayer); renderPrayer(); updatePrayerUI(); } },
      options.map(([v, l]) => el('option', { value: v, selected: v === value }, l))));
  const q = qibla(pos.lat, pos.lon);
  const mins = next ? Math.max(0, Math.round((next.time - now) / 60000)) : 0;

  body.replaceChildren(
    el('p', { class: 'prayer-loc' }, ic('map-pin'), el('span', {}, state.user ? t('geo.you') : t('prayer.cityCenter', { city: tKey('city', state.city.id) })),
      state.user ? null : el('button', { type: 'button', class: 'link-btn', onclick: async () => { if (await requestLocation({ gesture: true })) renderPrayer(); } }, t('prayer.useLocation'))),
    el('div', { class: 'date-nav' },
      el('button', { type: 'button', class: 'icon-btn round', 'aria-label': t('prayer.prevDay'), onclick: () => shiftDay(-1), html: icon('chevron-left') }),
      el('strong', {}, (isToday ? t('prayer.today') + ', ' : '') + formatDate(date)),
      el('button', { type: 'button', class: 'icon-btn round', 'aria-label': t('prayer.nextDay'), onclick: () => shiftDay(1), html: icon('chevron-left', 'flip') })),
    !isToday ? el('button', { type: 'button', class: 'link-btn', onclick: () => { state.prayerDate = new Date(); renderPrayer(); } }, t('prayer.today')) : null,
    next ? el('p', { class: 'next-line' }, t('prayer.next', { name: t('prayer.' + next.key), time: countdownText(mins) })) : null,
    el('table', { class: 'prayer-table' }, el('tbody', {}, PRAYERS.map((k) => el('tr', {
      class: [k === 'sunrise' ? 'sunrise' : '', next && next.key === k && next.time.toDateString() === date.toDateString() ? 'next' : ''].join(' ').trim() || null,
    },
      el('td', {}, t('prayer.' + k), el('span', { class: 'de' }, t(`prayer.${k}.de`))),
      el('td', {}, times[k] && !isNaN(times[k]) ? formatTime(times[k]) : '–'))))),
    el('p', { class: 'small with-ic' }, ic('compass'), t('prayer.qibla', { deg: Math.round(q), dir: t('dir.' + compass(q)) })),
    el('details', {}, el('summary', {}, t('prayer.settings')),
      el('div', { class: 'settings-grid' },
        select('p-method', t('prayer.method'), s.method, cfg.methods.map((m) => [m, tKey('method', m)]), (v) => { s.method = v; }),
        select('p-madhab', t('prayer.madhab'), s.madhab, ['Shafi', 'Hanafi'].map((m) => [m, t('prayer.madhab.' + m)]), (v) => { s.madhab = v; }),
        select('p-hlr', t('prayer.hlr'), s.highLatitudeRule, ['SeventhOfTheNight', 'MiddleOfTheNight', 'TwilightAngle'].map((m) => [m, t('prayer.hlr.' + m)]), (v) => { s.highLatitudeRule = v; }))),
    el('p', { class: 'small' }, t('prayer.disclaimer')),
  );
  if (settingsOpen) body.querySelector('details').open = true;
  if (focusId?.startsWith('p-')) document.getElementById(focusId)?.focus();
}

// ---------- Info ----------

function openInfo() {
  const d = state.data?.osmTimestamp || state.data?.generated;
  const langs = state.settings.languages || ['de'];
  $('#info-body').replaceChildren(
    el('p', {}, t('info.text')),
    d ? el('p', { class: 'small' }, t('info.data', { date: formatDate(new Date(d), { day: 'numeric', month: 'long', year: 'numeric' }), n: state.places.length })) : null,
    el('section', { class: 'card privacy' },
      el('h3', {}, ic('navigation'), t('info.privacyTitle')),
      el('ul', {}, ['info.privacy1', 'info.privacy2', 'info.privacy3', 'info.privacy4'].map((k) => el('li', {}, t(k))))),
    el('section', { class: 'card' },
      el('h3', {}, t('info.sources')),
      el('ul', {},
        el('li', { html: t('info.srcOsm') }),
        el('li', { html: t('info.srcWikidata') }),
        el('li', {}, t('info.srcSupplements')),
        el('li', { html: t('info.srcTiles') }),
        el('li', { html: t('info.srcRouting') }),
        el('li', {}, t('info.libs')))),
    el('p', { class: 'small' }, t('info.walkNote')),
    langs.length > 1 ? el('label', { class: 'field' }, t('info.language'),
      el('select', { onchange: (e) => { localStorage.setItem('gebetsorte.lang', e.target.value); location.reload(); } },
        langs.map((l) => el('option', { value: l, selected: l === getLang() }, l.toUpperCase())))) : null,
  );
  $('#info-dialog').showModal();
}

// ---------- Daten ----------

async function loadCity(cityId) {
  state.city = state.settings.cities.find((c) => c.id === cityId);
  try {
    state.data = await (await fetch(`data/${cityId}.json`)).json();
  } catch {
    state.data = { places: [] };
    toast(t('list.loadError'), 6000);
  }
  const enabled = new Set(state.settings.religions.filter((r) => r.enabled).map((r) => r.id));
  state.places = state.data.places.filter((p) => enabled.has(p.religion)).map((p) => {
    const name = p.name || p.tags['name:de'] || p.tags.alt_name || t('list.unnamed');
    return {
      ...p,
      _name: name,
      _search: norm([name, ...Object.entries(p.tags).filter(([k]) => /^(name:|alt_name|old_name|official_name|short_name)/.test(k)).map(([, v]) => v),
        p.district?.bezirk, p.district?.ortsteil, p.address.suburb, p.address.street, p.address.postcode, p.tags.operator].join(' ')),
    };
  });
  document.title = t('app.title', { city: tKey('city', cityId) });
  mapView.setPlaces(state.places);
  refresh();
}

// ---------- Start ----------

function bindUi() {
  let timer;
  const input = $('#search');
  input.addEventListener('input', () => {
    $('#search-clear').hidden = !input.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.query = input.value;
      if (state.view === 'place') closePlace();
      refresh({ keepScroll: false });
      if (!desktop.matches && sheet.snap === 'collapsed') sheet.setSnap('half');
    }, 120);
  });
  input.addEventListener('focus', () => { if (!desktop.matches && sheet.snap === 'collapsed') sheet.setSnap('half'); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { input.blur(); const p = listCache[0]; if (p && state.query) openPlace(p.id); } });
  $('#search-clear').addEventListener('click', () => { input.value = ''; input.dispatchEvent(new Event('input')); input.focus(); });
  $('#btn-info').addEventListener('click', openInfo);
  $('#btn-zoom-in').addEventListener('click', () => mapView.zoomBy(1));
  $('#btn-zoom-out').addEventListener('click', () => mapView.zoomBy(-1));
  $('#btn-compass').addEventListener('click', () => mapView.resetNorth());
  $('#btn-locate').addEventListener('click', () => {
    if (state.user) { startCompass(onCompass); mapView.flyTo(state.user.lat, state.user.lon, 16, cameraPadding()); }
    else requestLocation({ gesture: true, fly: true });
  });
  $$('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); }));
  window.addEventListener('popstate', () => { detailPushed = false; routeFromHash(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.view === 'place' && !$('dialog[open]')) closePlace(); });
  desktop.addEventListener('change', () => { mapView.setAttributionPosition(desktop.matches ? 'bottom-right' : 'bottom-left'); if (state.view === 'place') renderPlaceView(placeById(state.selectedId)); else refresh(); });
  darkMQ.addEventListener('change', () => mapView.setScheme(darkMQ.matches ? 'dark' : 'light'));
  mapView.map.on('rotate', updateCompassBtn);
  mapView.map.on('pitch', updateCompassBtn);
  setInterval(updatePrayerUI, 15000);
}

function updateCompassBtn() {
  const m = mapView.map;
  $('#btn-compass').hidden = Math.abs(m.getBearing()) < 1 && m.getPitch() < 1;
  $('#btn-compass').firstElementChild.style.transform = `rotate(${-m.getBearing() - 45}deg)`;
}

async function main() {
  const settings = await (await fetch('config/settings.json')).json();
  state.settings = settings;
  const langs = settings.languages || ['de'];
  const stored = localStorage.getItem('gebetsorte.lang');
  await loadLanguage(langs.includes(stored) ? stored : settings.defaultLanguage || 'de', settings.defaultLanguage || 'de');
  applyStatic();
  applyIcons();

  const cfg = settings.prayerTimes;
  state.prayer = loadPrayerSettings({ method: cfg.defaultMethod, madhab: cfg.defaultMadhab, highLatitudeRule: cfg.highLatitudeRule });

  const cities = settings.cities.filter((c) => c.enabled);
  const cityId = settings.defaultCity || cities[0].id;
  const city = settings.cities.find((c) => c.id === cityId);
  state.city = city;

  mapView = new MapView({
    container: 'map',
    center: city.center,
    zoom: city.zoom,
    scheme: darkMQ.matches ? 'dark' : 'light',
    attributionPosition: desktop.matches ? 'bottom-right' : 'bottom-left',
    unconfirmedLabel: t('source.unconfirmed'),
    colorFor: (p) => religionConf(p.religion)?.color || '#2f6f5e',
    onPlaceClick: (id) => openPlace(id, { fly: false }),
    onEmptyClick: () => {
      if (state.view === 'place') closePlace();
      else if (!desktop.matches && sheet.snap !== 'collapsed') sheet.setSnap('collapsed');
    },
  });
  sheet = new Sheet($('#sheet'), {
    desktopQuery: desktop,
    topOffset: () => $('.searchbar').getBoundingClientRect().bottom + 10,
    onChange: (snap) => { document.body.dataset.sheet = snap; },
  });
  $('#sheet').dataset.view = 'list';
  bindUi();
  await loadCity(cityId);
  sheet.setSnap('collapsed', false);
  routeFromHash();

  const selftest = new URLSearchParams(location.search).get('selftest');
  if (selftest) {
    // Testhilfe: Chrome (ohne Kopf) meldet einen simulierten Standortwechsel nur neuen Abfragen
    const restartWatch = () => { stopWatch?.(); stopWatch = null; startWatch(); };
    window.__app = { state, mapView, sheet, openPlace, closePlace, showRouteTo, goNearest, refresh, requestLocation, cameraPadding, restartWatch };
    import('../tests/selftest.js');
  } else if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  if (!selftest || new URLSearchParams(location.search).has('prompt')) initLocation();
}

main();
