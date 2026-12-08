// Things to Book: single-page app with hash routing, no build step.
import { SHIPS_BY_LINE, CRUISE_LINES } from './cruise-data.js';
import { makeReports } from './reports.js';
import { makeInbox } from './inbox.js';
import { BRAND, brandHeader, brandHero } from './brand.js';

const app = document.getElementById('app');
const state = { user: null, trips: null, demo: false };

const TYPE_LABEL = { cruise: 'Cruise', airfare: 'Airfare', hotel: 'Hotel', rental_car: 'Rental car' };
const STATUS = {
  not_booked: { cls: 'todo', icon: '✗', label: 'To book' },
  booked: { cls: 'done', icon: '✓', label: 'Completed' },
  na: { cls: 'na', icon: '–', label: 'N/A' },
};

// ---------- helpers ----------
function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const pad = (n) => String(n).padStart(2, '0');
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function daysUntil(s) {
  return Math.round((parseDate(s) - parseDate(todayStr())) / 86_400_000);
}
function fmtDate(s) {
  return parseDate(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
function relDays(n) {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n < 0) return `${-n} day${n === -1 ? '' : 's'} ago`;
  if (n < 60) return `in ${n} days`;
  return `in ${Math.round(n / 30.4)} months`;
}

/** "Sat, Jan 17 – 24, 2027", "Sat, Jan 28 – Feb 4, 2027", "Sat, Dec 28, 2026 – Jan 4, 2027" */
function fmtRange(start, end) {
  if (!end || end === start) return fmtDate(start);
  const a = parseDate(start);
  const b = parseDate(end);
  const loc = undefined;
  if (a.getFullYear() !== b.getFullYear()) {
    return `${fmtDate(start)} – ${b.toLocaleDateString(loc, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  const left = a.toLocaleDateString(loc, { weekday: 'short', month: 'short', day: 'numeric' });
  const right =
    a.getMonth() === b.getMonth()
      ? `${b.getDate()}, ${b.getFullYear()}` // day+year alone formats oddly in some engines
      : b.toLocaleDateString(loc, { month: 'short', day: 'numeric', year: 'numeric' });
  return `${left} – ${right}`;
}

function nights(start, end) {
  const n = Math.round((parseDate(end) - parseDate(start)) / 86_400_000);
  return n > 0 ? `${n} night${n === 1 ? '' : 's'}` : '';
}

/** "14:05" -> "2:05 PM" (in the device's own style). */
function fmtTime(t) {
  if (!t) return '';
  const [hh, mm] = t.split(':').map(Number);
  return new Date(2000, 0, 1, hh, mm).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
/** "8:05 AM → 11:52 AM (+1)" for a flight, or '' when it has no times. */
function flightTimes(e) {
  if (!e.depart_time && !e.arrive_time) return '';
  const plus = e.end_date && e.start_date && e.end_date > e.start_date ? ` (+${Math.round((parseDate(e.end_date) - parseDate(e.start_date)) / 86_400_000)})` : '';
  return `${fmtTime(e.depart_time) || '?'} → ${fmtTime(e.arrive_time) || '?'}${plus}`;
}
const fmtDuration = (m) => (m ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : '');

/** The day a trip is over: its end date, or its start date for older trips with no end date. */
const lastDay = (t) => t.end_date || t.start_date;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') {
    state.user = null;
    state.demo = !!data.demo;
    render();
  }
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`);
  return data;
}

async function loadTrips() {
  const res = await api('/api/trips');
  state.trips = res.trips;
  state.users = res.users || [];
  state.inbox = res.inbox || { waiting: 0, address: null };
}

/** Ports already used on other cruises, offered as suggestions when typing a port. */
function knownPorts() {
  const ports = new Set();
  for (const t of state.trips || []) {
    for (const e of t.items.find((i) => i.type === 'cruise')?.entries || []) {
      if (e.from_place) ports.add(e.from_place);
      if (e.to_place) ports.add(e.to_place);
    }
  }
  return [...ports].sort((a, b) => a.localeCompare(b));
}

/** Common cabin classes, plus any already used, offered as suggestions. */
const CABIN_CLASSES = ['Inside', 'Ocean View', 'Veranda', 'Balcony', 'Concierge Class', 'AquaClass', 'Suite', 'The Retreat'];
function knownCabinClasses() {
  const used = (state.trips || []).flatMap((t) => (t.items.find((i) => i.type === 'cruise')?.entries || []).map((e) => e.cabin_class)).filter(Boolean);
  return [...new Set([...CABIN_CLASSES, ...used])];
}

// ---------- trip grouping ----------
function groupTrips(trips) {
  const today = todayStr();
  const byOrder = (a, b) => a.sort_order - b.sort_order || a.id - b.id;
  return {
    upcoming: trips
      .filter((t) => t.start_date && lastDay(t) >= today)
      .sort((a, b) => a.start_date.localeCompare(b.start_date) || byOrder(a, b)),
    undated: trips.filter((t) => !t.start_date).sort(byOrder),
    past: trips
      .filter((t) => t.start_date && lastDay(t) < today)
      .sort((a, b) => b.start_date.localeCompare(a.start_date) || byOrder(a, b)),
  };
}

// ---------- login ----------
function renderLogin(errorMsg = '') {
  if (state.demo) return renderDemoLanding(errorMsg);
  app.replaceChildren(
    h(`
    <div class="login">
      <form class="login-card" novalidate>
        <div class="login-mark">
          ${brandHero()}
          <p class="sub">Sign in to see your trips</p>
        </div>
        ${errorMsg ? `<div class="error" role="alert">${esc(errorMsg)}</div>` : ''}
        <label class="field">
          <span>Email</span>
          <input name="email" type="email" inputmode="email" autocomplete="username" autocapitalize="off" required />
        </label>
        <label class="field">
          <span>Password</span>
          <input name="password" type="password" autocomplete="current-password" required />
        </label>
        <button class="btn btn-primary btn-block" type="submit">Sign in</button>
      </form>
    </div>`),
  );

  const form = app.querySelector('form');
  form.email.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      const { user } = await api('/api/login', {
        method: 'POST',
        body: { email: form.email.value, password: form.password.value },
      });
      state.user = user;
      history.replaceState(null, '', localStorage.getItem(VIEW_KEY) === 'calendar' ? '#/calendar' : '#/trips');
      render();
    } catch (err) {
      const email = form.email.value;
      renderLogin(err.message);
      app.querySelector('form').email.value = email;
      app.querySelector('form').password.focus();
    }
  });
}

// ---------- demo (DEMO_MODE on the server: src/demo.js) ----------
function renderDemoLanding(errorMsg = '') {
  app.replaceChildren(
    h(`
    <div class="login">
      <div class="login-card demo-card">
        <div class="login-mark">
          ${brandHero()}
          <p class="sub">Demo with sample trips</p>
        </div>
        ${errorMsg ? `<div class="error" role="alert">${esc(errorMsg)}</div>` : ''}
        <p class="demo-lead">Look around a working copy of the app, filled with made-up trips for Alex and Sam: a city trip with a schedule change, a cruise with a payment due, a ski weekend with a price drop, and more.</p>
        <ul class="demo-points">
          <li>No sign-up. Everyone shares one demo account.</li>
          <li>Add, edit and book anything. Changes reset every night.</li>
          <li>Lookups that need paid accounts give sample answers.</li>
        </ul>
        <button class="btn btn-primary btn-block" type="button" data-action="demo-start">Try the demo</button>
      </div>
    </div>`),
  );
  const btn = app.querySelector('[data-action="demo-start"]');
  btn.focus();
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Opening…';
    try {
      const { user } = await api('/api/demo/start', { method: 'POST' });
      state.user = user;
      state.demo = true;
      history.replaceState(null, '', '#/trips');
      render();
    } catch (err) {
      renderDemoLanding(err.message);
    }
  });
}

/** A note under a sample result, saying what the real app needs (server sends demo_note in the demo). */
const demoNote = (text) => (text ? `<p class="demo-note">${esc(text)}</p>` : '');

const DEMO_SAMPLES = [
  ['Find flight and schedule-change alerts', 'OAG flight schedule data (an OAG Flight Info API account)'],
  ['Price-drop alerts on flights you booked', 'Google Flights prices through SerpApi (a SerpApi account)'],
  ['Find cruise info, and reading forwarded emails', 'Claude (an Anthropic API account)'],
  ['Hotel search', 'Google Places (a Google Cloud API key)'],
  ['Alert emails and your own forwarding address', 'an email domain, plus Resend for sending'],
];

function openDemoAbout() {
  const dlg = h(`
    <dialog class="sheet demo-about">
      <div class="eyebrow">Demo</div>
      <h2>What's real here</h2>
      <p>Everything you can click works as in the real app: trips, flights, hotels, cruises, the calendar, reports and cancellations. The trips are made up. Everyone shares this account, and it all resets every night.</p>
      <h3>Sample answers</h3>
      <p class="muted">These features use paid services in the real app. Here they give made-up answers:</p>
      <ul class="demo-needs">${DEMO_SAMPLES.map(([what, needs]) => `<li><strong>${esc(what)}</strong><span>needs ${esc(needs)}</span></li>`).join('')}</ul>
      <div class="sheet-actions"><button type="button" class="btn btn-primary" data-action="close">Got it</button></div>
    </dialog>`).firstElementChild;
  document.body.append(dlg);
  dlg.querySelector('[data-action="close"]').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

// ---------- app shell ----------
function shell(content) {
  app.replaceChildren(
    h(`
    <header class="topbar">
      <a class="brand" href="#/trips" aria-label="${BRAND}: all trips">
        ${brandHeader()}
      </a>
      <div class="account">
        ${themeSwitch()}
        <span class="who">${esc(state.user.name)}</span>
        <button class="btn btn-ghost" data-action="logout">Sign out</button>
      </div>
    </header>
    ${state.demo ? `<div class="demo-bar" role="note"><strong>Demo</strong> Made-up trips, shared with other visitors, reset nightly. <button type="button" class="link-btn" data-action="demo-about">What's real?</button></div>` : ''}
    <main></main>`),
  );
  app.querySelector('[data-action="demo-about"]')?.addEventListener('click', openDemoAbout);
  app.querySelector('main').append(typeof content === 'string' ? h(content) : content);
  app.querySelector('[data-action="logout"]').addEventListener('click', logout);
  app.querySelector('[data-action="theme"]').addEventListener('click', toggleTheme);
}

async function logout() {
  // Drop the offline copy of trip data that sw.js keeps (cache name must match DATA_CACHE there),
  // first, so it goes even if the sign-out request never gets an answer.
  if ('caches' in window) await caches.delete('ttb-data').catch(() => {});
  try {
    await api('/api/logout', { method: 'POST' });
  } finally {
    state.user = null;
    state.trips = null;
    location.hash = '';
    render();
  }
}

// ---------- light / dark ----------
// index.html sets data-theme before paint: the saved choice, else light.
const THEME_KEY = 'ttb-theme';
const isDark = () => document.documentElement.dataset.theme === 'dark';

function themeSwitch() {
  const dark = isDark();
  return `<button type="button" class="theme-switch" role="switch" data-action="theme" aria-checked="${dark}"
    aria-label="Dark mode" title="${dark ? 'Switch to light mode' : 'Switch to dark mode'}"><span class="knob" aria-hidden="true">${dark ? '🌙' : '☀️'}</span></button>`;
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = document.querySelector('.theme-switch');
  if (!btn) return;
  const dark = theme === 'dark';
  btn.setAttribute('aria-checked', String(dark));
  btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  btn.querySelector('.knob').textContent = dark ? '🌙' : '☀️';
}

function toggleTheme() {
  const theme = isDark() ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, theme);
  applyTheme(theme);
}

// ---------- trips list ----------
const ENTRY_NOUN = { cruise: 'sailing', airfare: 'flight', hotel: 'hotel', rental_car: 'rental car' };
const ENTRY_SECTION = { cruise: 'Sailings', airfare: 'Flights', hotel: 'Hotels', rental_car: 'Rental cars' };

/** A trip's sections. The Cruise section only shows on cruises (its sailings are kept if the box is unticked). */
const tripItems = (trip) => trip.items.filter((i) => i.type !== 'cruise' || trip.is_cruise);
/** A cruise trip's sailings, in date order. */
/** Ports of call: the stops between the first (embarkation) and last (disembarkation) day, sea days left out. */
const portCalls = (days) => (days.length > 2 ? days.slice(1, -1) : []).filter((d) => d.port && !/^at sea$/i.test(d.port)).length;
const sailingsOf = (trip) => (trip.is_cruise ? trip.items.find((i) => i.type === 'cruise')?.entries || [] : []);

function shortDate(s) {
  return parseDate(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function shortRange(a, b) {
  if (!a) return '';
  if (!b || a === b) return shortDate(a);
  const sameMonth = a.slice(0, 7) === b.slice(0, 7);
  return `${shortDate(a)} – ${sameMonth ? parseDate(b).getDate() : shortDate(b)}`;
}

/** Deadline for something still to book: overdue / due soon get their own colour. */
function bookBy(d) {
  const n = daysUntil(d);
  const cls = n < 0 ? 'overdue' : n <= 7 ? 'soon' : '';
  const when = n < 0 ? 'overdue' : n <= 7 ? relDays(n) : '';
  return { cls, date: shortDate(d), when, text: `Book by ${shortDate(d)}${when ? ` (${when})` : ''}` };
}

/** Number from a free-text amount like "$3,016.86" (null when there isn't one). */
function moneyValue(text) {
  if (!text) return null;
  const n = parseFloat(String(text).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Main label of an entry. Details are optional, so a placeholder ("Hotel near Tokyo") is fine. */
function entryTitle(type, e) {
  if (type === 'cruise') return e.ship || e.provider || 'Cruise (details to come)';
  if (type === 'airfare') {
    if (e.from_place && e.to_place) return `${e.from_place} → ${e.to_place}`;
    if (e.from_place) return `Flight from ${e.from_place}`;
    if (e.to_place) return `Flight to ${e.to_place}`;
    return 'Flight (details to come)';
  }
  if (e.provider) return e.provider;
  if (type === 'hotel') return e.to_place ? `Hotel near ${e.to_place}` : 'Hotel (not picked yet)';
  return 'Rental car (not picked yet)';
}

/** One-line summary of an entry, for the trip card. */
function entryLine(type, e) {
  const bits =
    type === 'cruise'
      ? [entryTitle(type, e), shortRange(e.start_date, e.end_date), e.from_place]
      : type === 'airfare'
        ? [entryTitle(type, e), e.flight_number || e.provider, e.start_date && `${shortDate(e.start_date)}${e.depart_time ? ` ${fmtTime(e.depart_time)}` : ''}`]
        : [entryTitle(type, e), shortRange(e.start_date, e.end_date), e.price];
  return bits.filter(Boolean).join(' · ');
}

const isPriorityEntry = (e) => e.is_priority && e.status === 'not_booked';
/** A section is a priority if a flight/hotel/car in it is, or (with nothing added yet) the section itself is. */
function hasPriority(item) {
  if (item.status !== 'not_booked') return false;
  return item.entries.length ? item.entries.some(isPriorityEntry) : !!item.is_priority;
}

/**
 * Best guess at where a trip goes, to steer hotel search: the cruise port, else where the
 * first flight lands. Shown in an editable "Near" field, so a wrong guess is easy to fix.
 */
function guessNear(trip) {
  const port = sailingsOf(trip)[0]?.from_place;
  if (port) return port;
  const flights = trip.items.find((i) => i.type === 'airfare')?.entries || [];
  return flights[0]?.to_place || '';
}

function mapsUrl(e) {
  const params = new URLSearchParams({ api: '1', query: [e.provider, e.address].filter(Boolean).join(', ') });
  if (e.place_id) params.set('query_place_id', e.place_id);
  return `https://www.google.com/maps/search/?${params}`;
}

function itemRow(item) {
  const s = STATUS[item.status];
  const star = hasPriority(item) ? '<span class="star" title="Priority">★</span> ' : '';
  const shown = item.entries.slice(0, 2).map(
    (e) =>
      `<span class="item-sub${e.status === 'not_booked' ? ' todo-line' : ''}">${e.check?.alert ? '<span class="fc-mark" title="Schedule change">⚠</span> ' : ''}${e.status === 'not_booked' ? '<span class="todo-mark">✗</span> ' : ''}${isPriorityEntry(e) ? '<span class="star" title="Priority">★</span> ' : ''}${esc(entryLine(item.type, e))}${e.status === 'not_booked' && e.book_by ? ` · ${esc(bookBy(e.book_by).text)}` : ''}</span>` +
      (e.address ? `<span class="item-sub addr">${esc(e.address)}</span>` : ''),
  );
  if (item.entries.length > 2) shown.push(`<span class="item-sub more">+${item.entries.length - 2} more</span>`);
  return `
    <li>
      <button class="item" data-item="${item.id}">
        <span class="item-main">
          <span class="item-type">${typeIcon(item.type, 17)}${TYPE_LABEL[item.type]}${star ? ` ${star}` : ''}</span>
          ${shown.join('')}
        </span>
        <span class="pill ${s.cls}"><span aria-hidden="true">${s.icon}</span> ${s.label}</span>
      </button>
    </li>`;
}

// Which trip cards are expanded. Kept per device so a card stays open after an edit or reload.
const OPEN_KEY = 'ttb-open-trips';
const openTrips = new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]'));
function setTripOpen(id, open) {
  if (open) openTrips.add(id);
  else openTrips.delete(id);
  localStorage.setItem(OPEN_KEY, JSON.stringify([...openTrips]));
}

const TYPE_ICON = { cruise: '🚢', airfare: '✈️', hotel: '🏨', rental_car: '🚗' };
// Line icons for the chips and lists (they take the colour of the text around them).
const TYPE_PATH = {
  cruise: 'M20 21c-1.39 0-2.78-.47-4-1.32-2.44 1.71-5.56 1.71-8 0C6.78 20.53 5.39 21 4 21H2v2h2c1.38 0 2.74-.35 4-.99 2.52 1.29 5.48 1.29 8 0 1.26.65 2.62.99 4 .99h2v-2h-2zM3.95 19H4c1.6 0 3.02-.88 4-2 .98 1.12 2.4 2 4 2s3.02-.88 4-2c.98 1.12 2.4 2 4 2h.05l1.89-6.68c.08-.26.06-.54-.06-.78s-.34-.42-.6-.5L20 10.62V6c0-1.1-.9-2-2-2h-3V1H9v3H6c-1.1 0-2 .9-2 2v4.62l-1.29.42c-.26.08-.48.26-.6.5s-.15.52-.06.78L3.95 19zM6 6h12v3.97L12 8 6 9.97V6z',
  airfare: 'M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z',
  hotel: 'M7 13c1.66 0 3-1.34 3-3S8.66 7 7 7s-3 1.34-3 3 1.34 3 3 3zm12-6h-8v7H3V5H1v15h2v-3h18v3h2v-9c0-2.21-1.79-4-4-4z',
  rental_car: 'M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.5 16c-.83 0-1.5-.67-1.5-1.5S5.67 13 6.5 13s1.5.67 1.5 1.5S7.33 16 6.5 16zm11 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM5 11l1.5-4.5h11L19 11H5z',
};
const typeIcon = (type, size = 16) =>
  `<svg class="ti ti-${type}" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path fill="currentColor" d="${TYPE_PATH[type]}"/></svg>`;

// ---------- flight bookings (flights sharing a confirmation #) ----------
const CABIN_LABEL = { economy: 'Economy', premium_economy: 'Premium Economy', front: 'First / Business' };
/** One-line summary of a booking's details, or '' when nothing has been filled in. */
function bookingSummary(b) {
  if (!b) return '';
  if (b.plus_points) return ['⬆ Upgraded with PlusPoints', b.price_paid && `paid ${b.price_paid}`].filter(Boolean).join(' · ');
  const who = b.travelers && b.travelers !== 2 ? `${b.travelers} traveler${b.travelers === 1 ? '' : 's'}` : '';
  return [
    b.cabin && CABIN_LABEL[b.cabin],
    b.fare_class && `Fare class ${b.fare_class}`,
    b.price_paid,
    b.paid_with === 'points' ? 'Points' : b.paid_with === 'cash' ? 'Cash' : '',
    who,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The trip's little picture, or a ship / plane tile when it has none yet. */
function tripThumb(trip, cls = 'trip-photo') {
  if (trip.photo_v) {
    return `<img class="${cls}" src="/api/trips/${trip.id}/photo?v=${encodeURIComponent(trip.photo_v)}" alt="" width="44" height="44" loading="lazy" decoding="async" />`;
  }
  return `<span class="${cls} ph${trip.is_cruise ? ' sea' : ''}" aria-hidden="true">${typeIcon(trip.is_cruise ? 'cruise' : 'airfare', cls === 'trip-photo' ? 24 : 16)}</span>`;
}

function statusChips(trip) {
  return tripItems(trip)
    .map((i) => {
      const s = STATUS[i.status];
      const star = hasPriority(i) ? '<span class="star">★</span>' : '';
      return `<span class="chip ${s.cls}" title="${TYPE_LABEL[i.type]}: ${s.label}">` +
        `${typeIcon(i.type, 15)}<span class="sr">${TYPE_LABEL[i.type]}:</span><span class="chip-mark" aria-hidden="true">${s.icon}</span>${star}` +
        `<span class="sr"> ${s.label}</span></span>`;
    })
    .join('');
}

/** The tear-off stub on the right of a trip's boarding pass: date, countdown, what's left. */
function tripStub(trip, open) {
  const top = trip.start_date
    ? `<span class="stub-mo">${esc(parseDate(trip.start_date).toLocaleDateString('en-US', { month: 'short' }))}</span>` +
      `<span class="stub-day">${parseDate(trip.start_date).getDate()}</span>`
    : '<span class="stub-mo">Date</span><span class="stub-day tbd">TBD</span>';
  const count = open ? `<span class="stub-count todo">${open} to book</span>` : '<span class="stub-count done">All set</span>';
  return `${top}${count}`;
}

function tripCard(trip, { past = false } = {}) {
  const open = tripItems(trip).filter((i) => i.status === 'not_booked').length;
  const cls = open ? 'has-todo' : 'all-done';
  const expanded = openTrips.has(trip.id);
  let when;
  const details = [];
  if (trip.start_date) {
    const days = daysUntil(trip.start_date);
    const timing = past ? '' : days <= 0 ? ' · <strong>under way</strong>' : ` · <strong>${relDays(days)}</strong>`;
    when = `<div class="trip-date">${esc(fmtRange(trip.start_date, trip.end_date))}${timing}</div>`;
    if (trip.end_date) details.push(nights(trip.start_date, trip.end_date));
    if (!trip.end_date) {
      when += `<button class="link-btn undated" data-edit="${trip.id}" data-focus="end">No end date yet. Add one?</button>`;
    }
  } else {
    when = `<button class="link-btn undated" data-edit="${trip.id}" data-focus="date">No dates yet. Add them?</button>`;
  }
  const sails = sailingsOf(trip);
  if (sails.length > 1) details.push(`${sails.length} sailings`);
  else if (sails[0]?.from_place) details.push(`Departs from ${esc(sails[0].from_place)}`);
  const cruiseTag = (trip.is_cruise ? `<span class="tag cruise">${typeIcon('cruise', 12)} Cruise</span>` : '') +
    (flightAlerts(trip).length ? ' <span class="tag fc-tag"><span aria-hidden="true">⚠</span> Flight change</span>' : '') +
    (priceDrops(trip).length ? ' <span class="tag pd-tag"><span aria-hidden="true">💲</span> Price drop</span>' : '');
  const bodyId = `trip-body-${trip.id}`;
  return `
    <article class="trip ${cls}${past ? ' past' : ''}${expanded ? ' open' : ''}" data-trip="${trip.id}">
      <div class="pass-main">
        <div class="trip-head" data-toggle="${trip.id}">
          ${tripThumb(trip)}
          <div class="title-line">
            <h2>${esc(trip.title)} ${cruiseTag}</h2>
            <div class="chips">${statusChips(trip)}</div>
          </div>
          <div class="trip-when">${when}</div>
          <button class="icon-btn chevron" data-toggle="${trip.id}" aria-expanded="${expanded}" aria-controls="${bodyId}"
                  aria-label="${expanded ? 'Hide' : 'Show'} details for ${esc(trip.title)}">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z"/></svg>
          </button>
        </div>
        <div class="trip-body" id="${bodyId}"${expanded ? '' : ' hidden'}>
          ${details.length ? `<div class="trip-meta">${details.filter(Boolean).join(' · ')}</div>` : ''}
          <ul class="items">${tripItems(trip).map(itemRow).join('')}</ul>
          <div class="trip-foot">
            <button class="link-btn" data-edit="${trip.id}">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
              Edit trip
            </button>
          </div>
        </div>
      </div>
      <div class="stub" data-toggle="${trip.id}">
        ${tripStub(trip, open)}
      </div>
    </article>`;
}

// ---------- price drops (found by the weekly price check) ----------
const fmtMoney = (n, currency = 'USD') => {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
  } catch {
    return `${Math.round(n).toLocaleString()} ${currency}`;
  }
};
const priceDrops = (trip) => {
  const item = trip.items.find((i) => i.type === 'airfare');
  return (item?.bookings || []).filter((b) => b.price_alert).map((b) => ({ item, b, alert: b.price_alert }));
};
function dropText(a) {
  const who = a.travelers === 1 ? '' : ` for ${a.travelers}`;
  const m = (n) => fmtMoney(n, a.currency);
  return `Paid ${m(a.paid)}${a.fare_class ? ` (${a.fare_class})` : ''}${who}, now ${m(a.now)}: ${m(a.drop)} less`;
}
function dropsBlock(trips) {
  const rows = trips.flatMap((trip) => priceDrops(trip).map((d) => ({ trip, ...d })));
  if (!rows.length) return '';
  return `
      <details open class="fc-box pd-box">
        <summary><span><span aria-hidden="true">💲</span> Price drops</span><span class="count good">${rows.length}</span></summary>
        <ul class="tb-list">${rows
          .map(
            ({ trip, item, b, alert }) => `
          <li>
            <button class="tb-row" data-item="${item.id}">
              <span class="tb-icon" aria-hidden="true">💲</span>
              <span class="tb-text">
                <strong>${esc(`${alert.flights.join(' / ')} · ${alert.route} · ${shortDate(alert.date)}`)}</strong>
                <span class="pd-what">${esc(dropText(alert))}</span>
                <span>${esc(trip.title)} · Booking ${esc(b.pnr)}</span>
              </span>
            </button>
          </li>`,
          )
          .join('')}</ul>
      </details>`;
}

// ---------- flight schedule changes (found by the daily check) ----------
const flightAlerts = (trip) =>
  (trip.items.find((i) => i.type === 'airfare')?.entries || []).filter((e) => e.check?.alert).map((e) => ({ e, alert: e.check.alert }));

function alertValue(c, v) {
  if (c.field.endsWith('_time')) return fmtTime(v);
  if (c.field === 'arrive_date') return shortDate(v);
  return v;
}
/** "Departs 8:05 AM → 9:10 AM · Arrives …", or the not-found message. */
function alertText(e, alert) {
  if (alert.kind === 'not_found') {
    return `No longer found on ${e.start_date ? shortDate(e.start_date) : 'that date'}. It may have been renumbered or cancelled. Check with the airline.`;
  }
  return alert.changes.map((c) => `${c.label} ${alertValue(c, c.was)} → ${alertValue(c, c.now)}`).join(' · ');
}

function changesBlock(trips) {
  const rows = trips.flatMap((trip) => flightAlerts(trip).map((a) => ({ trip, ...a })));
  if (!rows.length) return '';
  const item = (trip) => trip.items.find((i) => i.type === 'airfare');
  return `
      <details open class="fc-box">
        <summary><span><span aria-hidden="true">⚠</span> Flight changes</span><span class="count warn">${rows.length}</span></summary>
        <ul class="tb-list">${rows
          .map(
            ({ trip, e, alert }) => `
          <li>
            <button class="tb-row" data-item="${item(trip).id}">
              <span class="tb-icon" aria-hidden="true">${alert.kind === 'not_found' ? '❓' : '✈️'}</span>
              <span class="tb-text">
                <strong>${esc(entryLine('airfare', e))}</strong>
                <span class="fc-what">${esc(alertText(e, alert))}</span>
                <span>${esc(trip.title)}</span>
              </span>
            </button>
          </li>`,
          )
          .join('')}</ul>
      </details>`;
}

/**
 * The Priority List: flights, hotels and cars ticked Priority that still need booking, plus starred
 * sections with nothing added yet, on current trips (past trips left out). Deadlines first, then soonest.
 */
function priorityList(trips) {
  const rows = [];
  for (const trip of trips) {
    for (const item of tripItems(trip)) {
      if (!item.entries.length && hasPriority(item)) rows.push({ trip, item, e: null, when: trip.start_date || '9999' });
      for (const e of item.entries) {
        if (isPriorityEntry(e)) rows.push({ trip, item, e, when: e.start_date || trip.start_date || '9999' });
      }
    }
  }
  // Anything with a book-by date comes first (earliest deadline on top), then the rest by travel date.
  // Plain comparison on purpose: ISO dates sort as strings, and localeCompare would put the '9999' filler first.
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  return rows.sort(
    (a, b) =>
      cmp(a.e?.book_by || '9999', b.e?.book_by || '9999') ||
      cmp(a.when, b.when) ||
      a.trip.title.localeCompare(b.trip.title),
  );
}

function dueTag(d) {
  const b = bookBy(d);
  return `<span class="due ${b.cls}"><span class="due-label">${b.cls === 'overdue' ? 'Overdue' : 'Book by'}</span><strong>${esc(b.date)}</strong>${b.when && b.cls !== 'overdue' ? `<span class="due-label">${esc(b.when)}</span>` : ''}</span>`;
}

function priorityBox(trips) {
  const rows = priorityList(trips);
  const body = rows.length
    ? `<ul class="tb-list">${rows
        .map(
          ({ trip, item, e }) => `
        <li>
          <button class="tb-row" data-item="${item.id}">
            <span class="tb-icon">${typeIcon(item.type, 18)}</span>
            <span class="tb-text">
              <strong>${esc(e ? entryLine(item.type, e) : `${TYPE_LABEL[item.type]} needed`)}</strong>
              <span>${TYPE_LABEL[item.type]} · ${esc(trip.title)}</span>
            </span>
            ${e?.book_by ? dueTag(e.book_by) : ''}
          </button>
        </li>`,
        )
        .join('')}</ul>`
    : '<p class="muted tb-empty">Nothing on the list. When a flight, hotel or car still needs booking, tick <em>Priority</em> on it to see it here. Give it a book-by date to keep it at the top.</p>';
  return `
    <aside class="tobook card">
      ${inboxBlock()}
      ${changesBlock(trips)}
      ${dropsBlock(trips)}
      <details open>
        <summary><span><span class="star" aria-hidden="true">★</span> Priority List</span>${rows.length ? `<span class="count todo">${rows.length}</span>` : ''}</summary>
        ${body}
      </details>
      ${state.inbox?.waiting ? '' : '<a class="ib-link" href="#/inbox"><span aria-hidden="true">📥</span> Email inbox</a>'}
    </aside>`;
}

/** Forwarded emails that need a tap (or couldn't be read), at the top of the sidebar. */
function inboxBlock() {
  const n = state.inbox?.waiting || 0;
  if (!n) return '';
  return `
      <details open class="fc-box ib-box">
        <summary><span><span aria-hidden="true">📥</span> Emails to look at</span><span class="count warn">${n}</span></summary>
        <ul class="tb-list"><li>
          <a class="tb-row" href="#/inbox">
            <span class="tb-icon" aria-hidden="true">✉️</span>
            <span class="tb-text"><strong>${n === 1 ? 'A forwarded email has' : `${n} forwarded emails have`} changes to approve</strong><span>Open the inbox</span></span>
          </a>
        </li></ul>
      </details>`;
}

// ---------- List / Calendar switch ----------
const VIEW_KEY = 'ttb-view';
function viewSwitch(current) {
  const link = (view, href, path, label) =>
    `<a href="${href}" class="vs-btn${current === view ? ' on' : ''}"${current === view ? ' aria-current="page"' : ''}>` +
    `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="${path}"/></svg><span>${label}</span></a>`;
  return `<nav class="view-switch" aria-label="View">${[
    link('list', '#/trips', 'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z', 'Trips'),
    link('calendar', '#/calendar', 'M20 3h-1V1h-2v2H7V1H5v2H4c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 18H4V8h16v13zM6 10h5v5H6z', 'Calendar'),
    link('reports', '#/reports', 'M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z', 'Reports'),
    link('cancelled', '#/cancelled', 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9C4.63 15.55 4 13.85 4 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1C19.37 8.45 20 10.15 20 12c0 4.42-3.58 8-8 8z', 'Cancelled'),
  ].join('')}</nav>`;
}

// ---------- departures board (top of the list: the next three trips) ----------
const BOARD_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
let boardPlayed = false; // the flap animation runs once per page load, not after every save

function boardRow(trip) {
  const open = tripItems(trip).filter((i) => i.status === 'not_booked').length;
  const days = daysUntil(trip.start_date);
  const when = days <= 0 ? 'NOW' : days === 1 ? '1 DAY' : `${days} DAYS`;
  const status = days <= 0 ? 'UNDER WAY' : open ? `${open} TO BOOK` : 'ALL SET';
  const cls = days <= 0 ? 'now' : open ? 'todo' : 'done';
  const date = parseDate(trip.start_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase();
  const name = trip.title.toUpperCase().replace(/\s+/g, ' ').slice(0, 24);
  const tiles = [...name].map((c) => `<span class="flap${c === ' ' ? ' sp' : ''}" data-c="${esc(c)}">${esc(c)}</span>`).join('');
  const label = `${trip.title}, ${fmtDate(trip.start_date)}, ${days <= 0 ? 'under way' : relDays(days)}, ${open ? `${open} to book` : 'all set'}`;
  return `
    <li><button type="button" class="board-row" data-board-trip="${trip.id}" aria-label="${esc(label)}">
      <span class="bd-date" aria-hidden="true">${esc(date)}</span>
      <span class="bd-trip" aria-hidden="true">${tiles}</span>
      <span class="bd-in" aria-hidden="true">${when}</span>
      <span class="bd-status ${cls}" aria-hidden="true">${status}</span>
    </button></li>`;
}

function departuresBoard(upcoming) {
  if (!upcoming.length) return '';
  const today = parseDate(todayStr()).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return `
    <section class="board" aria-label="Next trips">
      <div class="board-head">
        <span class="board-title"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="${TYPE_PATH.airfare}"/></svg> Departures</span>
        <span class="board-now">${esc(today)}</span>
      </div>
      <ol class="board-rows">${upcoming.slice(0, 3).map(boardRow).join('')}</ol>
    </section>`;
}

/** Letters spin through the alphabet and land one by one, like a split-flap board. */
function playBoard() {
  if (boardPlayed) return;
  boardPlayed = true;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  app.querySelectorAll('.board-rows > li').forEach((li, row) => li.querySelectorAll('.flap:not(.sp)').forEach((el, i) => {
    const final = el.dataset.c;
    const spins = 5 + i + row * 4; // left to right, row by row
    let n = 0;
    el.classList.add('spin');
    const tick = setInterval(() => {
      n += 1;
      if (n >= spins) {
        clearInterval(tick);
        el.textContent = final;
        el.classList.remove('spin');
        return;
      }
      el.textContent = BOARD_CHARS[Math.floor(Math.random() * BOARD_CHARS.length)];
    }, 45);
  }));
}

/** From the board: open that trip's card and bring it into view. */
function jumpToTrip(id) {
  const card = app.querySelector(`.trip[data-trip="${id}"]`);
  if (!card) return;
  if (!card.classList.contains('open')) toggleTrip(id);
  card.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1600);
}

function tripsView() {
  const { upcoming, undated, past } = groupTrips(state.trips);
  const parts = [];

  if (!state.trips.length) {
    parts.push(`
      <div class="card empty">
        <p><strong>No trips yet.</strong></p>
        <p class="muted">Tap <em>Add trip</em> to create your first one.</p>
      </div>`);
  }
  if (upcoming.length) parts.push(upcoming.map((t) => tripCard(t)).join(''));
  if (undated.length) {
    parts.push(`<h3 class="section-label">No date yet</h3>`);
    parts.push(undated.map((t) => tripCard(t)).join(''));
  }
  if (past.length) {
    parts.push(`
      <details class="past-section">
        <summary>Past trips (${past.length})</summary>
        ${past.map((t) => tripCard(t, { past: true })).join('')}
      </details>`);
  }
  parts.push(`
    <button class="fab" data-action="add">
      <span aria-hidden="true">+</span> Add trip
    </button>`);
  // The board leads on phones (above the Priority List); on wide screens it heads the left column.
  return `${viewSwitch('list')}<div class="layout"><div class="lead">${departuresBoard(upcoming)}</div>${priorityBox([...upcoming, ...undated])}<div class="trips-col">${parts.join('')}</div></div>`;
}

// ---------- calendar view ----------
const MONTH_RE = /^#\/calendar\/(\d{4})-(\d{2})$/;
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Month shown: from the URL (#/calendar/2027-01), else this month. */
function calendarMonth() {
  const m = location.hash.match(MONTH_RE);
  const now = new Date();
  return m ? { y: Number(m[1]), m: Number(m[2]) - 1 } : { y: now.getFullYear(), m: now.getMonth() };
}

/**
 * One week row: day cells, then each trip touching that week as a bar across its days. Bars that
 * overlap go on separate lanes. A bar continuing from last week / into next week has a square end.
 */
function calendarWeek(weekStart, month, trips, today) {
  const weekEnd = addDays(weekStart, 6);
  const ws = ymd(weekStart);
  const we = ymd(weekEnd);
  const segs = trips
    .filter((t) => t.start_date <= we && lastDay(t) >= ws)
    .map((t) => {
      const from = t.start_date < ws ? ws : t.start_date;
      const to = lastDay(t) > we ? we : lastDay(t);
      return {
        t,
        col: Math.round((parseDate(from) - weekStart) / 86_400_000) + 1,
        span: Math.round((parseDate(to) - parseDate(from)) / 86_400_000) + 1,
        startsHere: t.start_date >= ws,
        endsHere: lastDay(t) <= we,
      };
    })
    .sort((a, b) => a.col - b.col || b.span - a.span);
  const lanes = []; // last column used in each lane
  for (const seg of segs) {
    let lane = lanes.findIndex((end) => end < seg.col);
    if (lane === -1) lane = lanes.length;
    lanes[lane] = seg.col + seg.span - 1;
    seg.lane = lane;
  }

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(weekStart, i);
    const cls = [
      'cal-day',
      d.getMonth() !== month ? 'other' : '',
      ymd(d) === today ? 'today' : '',
    ].filter(Boolean).join(' ');
    const label = `Add a trip starting ${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}`;
    days.push(`<div class="${cls}" style="grid-column:${i + 1}" data-cal-day="${ymd(d)}" title="${esc(label)}">` +
      `<button type="button" class="cal-num" data-cal-day="${ymd(d)}" aria-label="${esc(label)}">${d.getDate()}</button></div>`);
  }
  const bars = segs.map(({ t, col, span, lane, startsHere, endsHere }) => {
    const cls = ['cal-bar', startsHere ? 'start' : 'cont', endsHere ? 'end' : 'more', lastDay(t) < today ? 'past' : ''].filter(Boolean).join(' ');
    const label = `${t.title}, ${fmtRange(t.start_date, t.end_date)}`;
    return `<button type="button" class="${cls}" data-cal-trip="${t.id}" style="grid-column:${col} / span ${span};grid-row:${lane + 2}"
      title="${esc(label)}" aria-label="${esc(label)}">${t.is_cruise ? '<span aria-hidden="true">🚢</span> ' : ''}${esc(t.title)}</button>`;
  });
  return `<div class="cal-week" style="grid-template-rows:var(--cal-num-row) repeat(${lanes.length}, auto) minmax(4px, 1fr)">${days.join('')}${bars.join('')}</div>`;
}

function calendarView() {
  const { y, m } = calendarMonth();
  const first = new Date(y, m, 1);
  const prev = new Date(y, m - 1, 1);
  const next = new Date(y, m + 1, 1);
  const monthHref = (d) => `#/calendar/${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const now = new Date();
  const isThisMonth = y === now.getFullYear() && m === now.getMonth();
  const today = todayStr();
  const dated = state.trips.filter((t) => t.start_date);
  const undated = state.trips.length - dated.length;

  const weekdays = [];
  const gridStart = addDays(first, -first.getDay()); // Sunday on or before the 1st
  for (let i = 0; i < 7; i++) {
    weekdays.push(`<div>${addDays(gridStart, i).toLocaleDateString(undefined, { weekday: 'short' })}</div>`);
  }
  const weeks = [];
  for (let ws = gridStart; ws.getMonth() === m || ws < first; ws = addDays(ws, 7)) {
    weeks.push(calendarWeek(ws, m, dated, today));
  }

  // Trips this month, as a plain list under the grid (easier to read on a phone).
  const ms = ymd(first);
  const me = ymd(new Date(y, m + 1, 0));
  const inMonth = dated
    .filter((t) => t.start_date <= me && lastDay(t) >= ms)
    .sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0));

  const { upcoming, undated: undatedTrips } = groupTrips(state.trips);
  return `${viewSwitch('calendar')}<div class="layout">${priorityBox([...upcoming, ...undatedTrips])}<div class="trips-col">
    <section class="card calendar" aria-label="Calendar">
      <div class="cal-head">
        <a class="icon-btn cal-nav" href="${monthHref(prev)}" aria-label="Previous month">‹</a>
        <h2>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
        <a class="icon-btn cal-nav" href="${monthHref(next)}" aria-label="Next month">›</a>
        ${isThisMonth ? '' : '<a class="btn btn-ghost cal-today" href="#/calendar">Today</a>'}
      </div>
      <div class="cal-weekdays" aria-hidden="true">${weekdays.join('')}</div>
      <div class="cal-grid">${weeks.join('')}</div>
      <p class="cal-hint">Tap a day to add a trip starting then. Tap a trip to open it.</p>
    </section>
    ${
      inMonth.length
        ? `<ul class="cal-list">${inMonth
            .map(
              (t) => `<li><button type="button" data-cal-trip="${t.id}">${tripThumb(t, 'cal-photo')}
                <strong>${esc(t.title)}</strong><span>${esc(fmtRange(t.start_date, t.end_date))}</span></button></li>`,
            )
            .join('')}</ul>`
        : '<p class="muted center">No trips this month.</p>'
    }
    ${undated ? `<p class="muted center cal-note">${undated} trip${undated === 1 ? ' has' : 's have'} no dates yet, so ${undated === 1 ? "it isn't" : "they aren't"} on the calendar.</p>` : ''}
    <button class="fab" data-action="add"><span aria-hidden="true">+</span> Add trip</button>
  </div></div>`;
}

/** From the calendar: switch to the list with that trip opened and scrolled into view. */
function showTripInList(id) {
  setTripOpen(id, true);
  sessionStorage.setItem('ttb-focus-trip', String(id));
  location.hash = '#/trips';
}

function focusPendingTrip() {
  const id = sessionStorage.getItem('ttb-focus-trip');
  if (!id) return;
  sessionStorage.removeItem('ttb-focus-trip');
  const card = app.querySelector(`.trip[data-trip="${id}"]`);
  if (!card) return;
  const past = card.closest('details.past-section');
  if (past) past.open = true;
  card.scrollIntoView({ block: 'center' });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1600);
}

async function renderTrips() {
  if (!state.trips) {
    shell('<p class="muted center">Loading trips…</p>');
    try {
      await loadTrips();
    } catch (err) {
      if (err.status === 401) return;
      shell(`<div class="error">${esc(err.message)}</div><button class="btn btn-primary" data-action="retry">Try again</button>`);
      app.querySelector('[data-action="retry"]').addEventListener('click', renderTrips);
      return;
    }
  }
  const isCalendar = location.hash.startsWith('#/calendar');
  localStorage.setItem(VIEW_KEY, isCalendar ? 'calendar' : 'list');
  shell(isCalendar ? calendarView() : tripsView());

  const main = app.querySelector('main');
  main.classList.add('wide');
  if (!isCalendar) {
    focusPendingTrip();
    playBoard();
  }
  main.addEventListener('click', (e) => {
    const boardTrip = e.target.closest('[data-board-trip]');
    if (boardTrip) return jumpToTrip(Number(boardTrip.dataset.boardTrip));
    const calTrip = e.target.closest('[data-cal-trip]');
    if (calTrip) return showTripInList(Number(calTrip.dataset.calTrip));
    const calDay = e.target.closest('[data-cal-day]');
    if (calDay) return openTripDialog(null, { startDate: calDay.dataset.calDay });
    const toggle = e.target.closest('[data-toggle]');
    if (toggle && !e.target.closest('button:not(.chevron), a')) return toggleTrip(Number(toggle.dataset.toggle));
    const itemBtn = e.target.closest('[data-item]');
    if (itemBtn) return openItemSheet(Number(itemBtn.dataset.item));
    const edit = e.target.closest('[data-edit]');
    if (edit) {
      const trip = state.trips.find((t) => t.id === Number(edit.dataset.edit));
      if (trip) openTripDialog(trip, { focus: edit.dataset.focus });
      return;
    }
    if (e.target.closest('[data-action="add"]')) openTripDialog(null);
  });
}

function toggleTrip(id) {
  const card = app.querySelector(`.trip[data-trip="${id}"]`);
  if (!card) return;
  const open = !card.classList.contains('open');
  card.classList.toggle('open', open);
  card.querySelector('.trip-body').hidden = !open;
  const btn = card.querySelector('.chevron');
  btn.setAttribute('aria-expanded', String(open));
  btn.setAttribute('aria-label', btn.getAttribute('aria-label').replace(/^(Show|Hide)/, open ? 'Hide' : 'Show'));
  setTripOpen(id, open);
}

// ---------- add / edit trip dialog ----------
function openTripDialog(trip, { focus, startDate } = {}) {
  const isEdit = !!trip;
  const start0 = trip?.start_date ?? startDate ?? '';
  const dlg = h(`
    <dialog class="sheet">
      <form novalidate>
        <h2>${isEdit ? 'Edit trip' : 'Add trip'}</h2>
        <div class="error" role="alert" hidden></div>
        <label class="field">
          <span>Trip name</span>
          <input name="title" maxlength="200" autocomplete="off" required value="${esc(trip?.title ?? '')}" />
        </label>
        <div class="photo-pick">
          <div class="pp-thumb"></div>
          <div class="pp-side">
            <div class="pp-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-action="photo-find">Find a photo</button>
              <label class="btn btn-secondary btn-sm pp-upload"${state.demo ? ' hidden' : ''}>Upload<input type="file" accept="image/*" hidden /></label>
              <button type="button" class="link-btn" data-action="photo-remove" hidden>Remove</button>
            </div>
            <div class="pp-credit"></div>
          </div>
        </div>
        <div class="pp-search" hidden>
          <span class="search-row">
            <input name="photo_q" maxlength="120" autocomplete="off" placeholder="A place, ship or city" aria-label="Search for a photo" />
            <button type="button" class="btn btn-primary" data-action="photo-search">Search</button>
          </span>
          <div class="pp-results" aria-live="polite"></div>
        </div>
        <label class="check">
          <input name="is_cruise" type="checkbox"${trip?.is_cruise ? ' checked' : ''} />
          <span><span aria-hidden="true">🚢</span> This is a cruise</span>
        </label>
        <p class="hint cruise-hint" data-cruise-hint${trip?.is_cruise ? '' : ' hidden'}>Add each sailing (ship, ports, cabin) in the trip's Cruise section. A back-to-back is one trip with several sailings.</p>
        <div class="date-row">
          <label class="field">
            <span>Start date</span>
            <input name="start_date" type="date" value="${esc(start0)}" />
          </label>
          <label class="field">
            <span>End date</span>
            <input name="end_date" type="date" value="${esc(trip?.end_date ?? '')}"${start0 ? ` min="${esc(start0)}"` : ''} />
          </label>
        </div>
        <p class="hint">
          Leave both dates empty if you don't know them yet.
          <button type="button" class="link-btn" data-action="clear-date"${start0 || trip?.end_date ? '' : ' hidden'}>Clear dates</button>
        </p>
        <div class="sheet-actions">
          <button type="button" class="btn btn-secondary" data-action="cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save' : 'Add trip'}</button>
        </div>
        ${isEdit ? '<button type="button" class="btn btn-cancel-booking" data-action="cancel-trip">⊘ Cancel this trip…</button>' : ''}
        ${isEdit ? '<button type="button" class="btn btn-danger-link" data-action="delete">Delete trip</button>' : ''}
      </form>
    </dialog>`).firstElementChild;

  document.body.append(dlg);
  const form = dlg.querySelector('form');
  const field = (name) => form.querySelector(`[name="${name}"]`);
  const titleInput = field('title');
  const cruiseInput = field('is_cruise');
  const cruiseHint = form.querySelector('[data-cruise-hint]');
  const startInput = field('start_date');
  const endInput = field('end_date');
  const errorBox = dlg.querySelector('.error');
  const clearBtn = dlg.querySelector('[data-action="clear-date"]');
  const showError = (msg) => {
    errorBox.textContent = msg;
    errorBox.hidden = !msg;
  };
  const close = () => {
    dlg.close();
    dlg.remove();
  };

  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) close(); // tap on backdrop
  });
  dlg.querySelector('[data-action="cancel"]').addEventListener('click', close);

  cruiseInput.addEventListener('change', () => {
    cruiseHint.hidden = !cruiseInput.checked;
  });

  const syncDates = () => {
    endInput.min = startInput.value || '';
    if (startInput.value && endInput.value && endInput.value < startInput.value) endInput.value = '';
    clearBtn.hidden = !startInput.value && !endInput.value;
  };
  startInput.addEventListener('input', syncDates);
  endInput.addEventListener('input', syncDates);
  clearBtn.addEventListener('click', () => {
    startInput.value = '';
    endInput.value = '';
    syncDates();
  });

  // ----- trip photo: chosen here, saved with the trip -----
  let savedId = trip?.id ?? null;
  let photoChange = null; // null = unchanged; { wiki } | { blob, url } | { remove: true }

  function showPhoto() {
    const thumb = dlg.querySelector('.pp-thumb');
    const credit = dlg.querySelector('.pp-credit');
    const removeBtn = dlg.querySelector('[data-action="photo-remove"]');
    let src = null;
    let text = '';
    let link = null;
    if (photoChange?.remove) {
      src = null;
    } else if (photoChange?.wiki) {
      src = photoChange.wiki.thumb;
      text = `Wikipedia: ${photoChange.wiki.title}`;
      link = photoChange.wiki.page;
    } else if (photoChange?.blob) {
      src = photoChange.url;
      text = 'Your picture';
    } else if (trip?.photo_v) {
      src = `/api/trips/${trip.id}/photo?v=${encodeURIComponent(trip.photo_v)}`;
      text = trip.photo_credit || 'Your picture';
      link = trip.photo_credit_url;
    }
    thumb.innerHTML = src
      ? `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer" />`
      : `<span class="ph" aria-hidden="true">${cruiseInput.checked ? '🚢' : '✈️'}</span>`;
    credit.innerHTML = src
      ? link
        ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(text)}</a>`
        : esc(text)
      : 'No photo yet';
    removeBtn.hidden = !src;
  }

  async function applyPhoto(id) {
    if (!photoChange) return;
    if (photoChange.remove) {
      await api(`/api/trips/${id}/photo`, { method: 'DELETE' });
    } else if (photoChange.wiki) {
      const { thumb: url, title, page } = photoChange.wiki;
      await api(`/api/trips/${id}/photo`, { method: 'PUT', body: { url, title, page } });
    } else if (photoChange.blob) {
      const res = await fetch(`/api/trips/${id}/photo`, {
        method: 'PUT',
        headers: { 'Content-Type': photoChange.blob.type },
        body: photoChange.blob,
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Saving the picture failed.');
    }
    photoChange = null;
  }

  /** Square-crop and shrink a picture on this device, so only a few KB are sent. */
  async function shrinkImage(file) {
    const bmp = await createImageBitmap(file);
    const side = Math.min(bmp.width, bmp.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 200;
    canvas
      .getContext('2d')
      .drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 200, 200);
    bmp.close?.();
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('fail'))), 'image/jpeg', 0.85),
    );
  }

  function setupPhotoPicker() {
    const box = dlg.querySelector('.pp-search');
    const qIn = form.querySelector('[name="photo_q"]');
    const results = dlg.querySelector('.pp-results');
    const searchBtn = dlg.querySelector('[data-action="photo-search"]');
    const fileIn = dlg.querySelector('.pp-upload input');

    async function runSearch() {
      const q = qIn.value.trim();
      if (q.length < 2) return showError('Type a place, ship or city to search for.');
      showError('');
      searchBtn.disabled = true;
      searchBtn.textContent = 'Searching…';
      try {
        const { results: found } = await api(`/api/photos/search?${new URLSearchParams({ q })}`);
        results.innerHTML = found.length
          ? `<div class="pp-grid">${found
              .map(
                (r, i) => `<button type="button" class="pp-pick" data-pick="${i}" title="${esc(r.title)}">
                  <img src="${esc(r.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" /><span>${esc(r.title)}</span></button>`,
              )
              .join('')}</div>`
          : '<p class="muted">No pictures found. Try a city, port or ship name.</p>';
        results.querySelectorAll('[data-pick]').forEach((b) =>
          b.addEventListener('click', () => {
            photoChange = { wiki: found[Number(b.dataset.pick)] };
            box.hidden = true;
            showPhoto();
          }),
        );
      } catch (err) {
        results.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
      } finally {
        searchBtn.disabled = false;
        searchBtn.textContent = 'Search';
      }
    }

    dlg.querySelector('[data-action="photo-find"]').addEventListener('click', () => {
      box.hidden = !box.hidden;
      if (box.hidden) return;
      if (!qIn.value) qIn.value = (trip && sailingsOf(trip)[0]?.ship) || titleInput.value.trim();
      qIn.focus();
      if (qIn.value.length >= 2 && !results.innerHTML) runSearch();
    });
    searchBtn.addEventListener('click', runSearch);
    qIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault(); // don't save the trip
        runSearch();
      }
    });
    fileIn.addEventListener('change', async () => {
      const file = fileIn.files[0];
      fileIn.value = '';
      if (!file) return;
      try {
        const blob = await shrinkImage(file);
        if (photoChange?.url) URL.revokeObjectURL(photoChange.url);
        photoChange = { blob, url: URL.createObjectURL(blob) };
        box.hidden = true;
        showError('');
        showPhoto();
      } catch {
        showError("Couldn't read that picture. Try a JPEG or PNG.");
      }
    });
    dlg.querySelector('[data-action="photo-remove"]').addEventListener('click', () => {
      photoChange = trip?.photo_v ? { remove: true } : null;
      showPhoto();
    });
    cruiseInput.addEventListener('change', showPhoto); // the empty tile follows the cruise box
    showPhoto();
  }

  async function save(fn) {
    const buttons = dlg.querySelectorAll('button');
    buttons.forEach((b) => (b.disabled = true));
    try {
      await fn();
      await loadTrips();
      close();
      render();
    } catch (err) {
      showError(err.message);
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const body = {
      title: titleInput.value.trim(),
      is_cruise: cruiseInput.checked,
      start_date: startInput.value || null,
      end_date: endInput.value || null,
    };
    if (!body.title) return showError('Give the trip a name.');
    if (body.start_date && !body.end_date) return showError('Add an end date too.');
    if (body.end_date && !body.start_date) return showError('Add a start date too.');
    save(async () => {
      if (savedId) await api(`/api/trips/${savedId}`, { method: 'PATCH', body });
      else savedId = (await api('/api/trips', { method: 'POST', body })).id;
      await applyPhoto(savedId);
    });
  });

  if (isEdit) {
    const del = dlg.querySelector('[data-action="delete"]');
    let armed = false;
    let timer;
    del.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        del.textContent = `Tap again to delete “${trip.title}”`;
        del.classList.add('armed');
        timer = setTimeout(() => {
          armed = false;
          del.textContent = 'Delete trip';
          del.classList.remove('armed');
        }, 4000);
        return;
      }
      clearTimeout(timer);
      save(() => api(`/api/trips/${trip.id}`, { method: 'DELETE' }));
    });

    dlg.querySelector('[data-action="cancel-trip"]').addEventListener('click', () =>
      openCancelDialog({
        eyebrow: trip.is_cruise ? 'Cruise trip' : 'Trip',
        heading: `Cancel “${trip.title}”?`,
        note: 'The whole trip, with all its bookings, moves to the Cancelled list and comes off your trips.',
        confirmLabel: 'Cancel trip',
        submit: async (data) => {
          await api(`/api/trips/${trip.id}/cancel`, { method: 'POST', body: data });
          await loadTrips();
          close();
          render();
        },
      }),
    );
  }

  setupPhotoPicker();
  dlg.showModal();
  (focus === 'date' ? startInput : focus === 'end' ? endInput : titleInput).focus();
}

// ---------- item sheet: status, priority star, and entries ----------
function findItem(itemId) {
  for (const trip of state.trips || []) {
    const item = trip.items.find((i) => i.id === itemId);
    if (item) return { trip, item };
  }
  return null;
}

/** Values already used in entries, offered as suggestions (airports, airlines, hotels, companies). */
function suggestions() {
  const sets = { places: new Set(), cruise: new Set(CRUISE_LINES), airfare: new Set(), hotel: new Set(), rental_car: new Set() };
  for (const t of state.trips || []) {
    for (const i of t.items) {
      for (const e of i.entries) {
        if (i.type === 'airfare') {
          if (e.from_place) sets.places.add(e.from_place);
          if (e.to_place) sets.places.add(e.to_place);
        }
        if (e.provider) sets[i.type]?.add(e.provider);
      }
    }
  }
  const opts = (set) => [...set].sort((a, b) => a.localeCompare(b)).map((v) => `<option value="${esc(v)}"></option>`).join('');
  return `
    <datalist id="dl-places">${opts(sets.places)}</datalist>
    <datalist id="dl-cruise">${opts(sets.cruise)}</datalist>
    <datalist id="dl-ports">${knownPorts().map((p) => `<option value="${esc(p)}"></option>`).join('')}</datalist>
    <datalist id="dl-cabins">${knownCabinClasses().map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>
    <datalist id="dl-airfare">${opts(sets.airfare)}</datalist>
    <datalist id="dl-hotel">${opts(sets.hotel)}</datalist>
    <datalist id="dl-rental_car">${opts(sets.rental_car)}</datalist>`;
}

function openItemSheet(itemId) {
  if (!findItem(itemId)) return;
  const dlg = h('<dialog class="sheet item-sheet"><div class="sheet-body"></div></dialog>').firstElementChild;
  document.body.append(dlg);
  const body = dlg.querySelector('.sheet-body');

  const close = () => {
    dlg.close();
    dlg.remove();
    render(); // refresh the list underneath with whatever changed
  };
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) close();
  });

  const showError = (msg) => {
    const box = body.querySelector('.error');
    box.textContent = msg;
    box.hidden = !msg;
  };

  /** Run an API call, reload trips, then redraw the given view. */
  async function act(fn, then) {
    body.querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      await fn();
      await loadTrips();
      if (!findItem(itemId)) return close();
      then();
    } catch (err) {
      showError(err.message);
      body.querySelectorAll('button').forEach((b) => (b.disabled = false));
    }
  }

  // ----- overview -----
  function overview() {
    const { trip, item } = findItem(itemId);
    const noun = ENTRY_NOUN[item.type];
    const statusBtn = (value) => {
      const s = STATUS[value];
      const on = item.status === value;
      return `<button type="button" class="seg-btn ${s.cls}${on ? ' on' : ''}" data-status="${value}" aria-pressed="${on}">
        <span aria-hidden="true">${s.icon}</span> ${s.label}</button>`;
    };
    const entries = !item.entries.length
      ? `<p class="muted empty-entries">No ${noun}s added yet.</p>`
      : item.type === 'airfare'
        ? flightGroups(item)
        : `<ul class="entries">${item.entries.map((e) => entryRow(item.type, e)).join('')}</ul>`;

    body.innerHTML = `
      <div class="sheet-head">
        <div>
          <div class="eyebrow">${esc(trip.title)}</div>
          <h2>${TYPE_LABEL[item.type]}</h2>
        </div>
        <button type="button" class="icon-btn" data-action="close" aria-label="Close">✕</button>
      </div>
      <div class="error" role="alert" hidden></div>
      ${item.entries.length ? derivedStatus(item) : `<div class="seg" role="group" aria-label="Status">
        ${statusBtn('not_booked')}${statusBtn('booked')}${statusBtn('na')}
      </div>`}
      ${
        item.status === 'not_booked' && !item.entries.length
          ? `<button type="button" class="star-toggle${item.is_priority ? ' on' : ''}" data-action="star" aria-pressed="${item.is_priority}">
               <span aria-hidden="true">${item.is_priority ? '★' : '☆'}</span> ${item.is_priority ? 'Priority' : 'Mark as priority'}
             </button>`
          : ''
      }
      <h3 class="section-label">${ENTRY_SECTION[item.type]}</h3>
      ${entries}
      <button type="button" class="btn btn-secondary btn-block" data-action="add-entry">+ Add ${noun}</button>
      <button type="button" class="btn btn-primary btn-block" data-action="close">Done</button>`;

    body.querySelectorAll('[data-action="close"]').forEach((b) => b.addEventListener('click', close));
    body.querySelectorAll('[data-status]').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.dataset.status === item.status) return;
        act(() => api(`/api/items/${item.id}`, { method: 'PATCH', body: { status: b.dataset.status } }), overview);
      }),
    );
    body.querySelector('[data-action="star"]')?.addEventListener('click', () =>
      act(() => api(`/api/items/${item.id}`, { method: 'PATCH', body: { is_priority: !item.is_priority } }), overview),
    );
    body.querySelector('[data-action="add-entry"]').addEventListener('click', () => entryForm(null));
    body.querySelectorAll('[data-entry-status]').forEach((b) =>
      b.addEventListener('click', () => {
        const e = item.entries.find((x) => x.id === Number(b.dataset.entryStatus));
        const status = e.status === 'booked' ? 'not_booked' : 'booked';
        act(() => api(`/api/entries/${e.id}`, { method: 'PATCH', body: { status } }), overview);
      }),
    );
    body.querySelectorAll('[data-booking]').forEach((b) => b.addEventListener('click', () => bookingForm(b.dataset.booking)));
    body.querySelectorAll('[data-drop-dismiss]').forEach((b) =>
      b.addEventListener('click', () =>
        act(() => api(`/api/items/${item.id}/bookings/dismiss-price`, { method: 'POST', body: { pnr: b.dataset.dropDismiss } }), overview),
      ),
    );
    body.querySelectorAll('[data-alert-accept], [data-alert-dismiss]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.alertAccept || b.dataset.alertDismiss;
        const action = b.dataset.alertAccept ? 'accept' : 'dismiss';
        act(() => api(`/api/entries/${id}/flight-alert`, { method: 'POST', body: { action } }), overview);
      }),
    );
    body.querySelectorAll('[data-entry]').forEach((b) =>
      b.addEventListener('click', () => entryForm(item.entries.find((e) => e.id === Number(b.dataset.entry)))),
    );
  }

  /** Flights grouped by confirmation #: each group is one booking with its own details. */
  function flightGroups(item) {
    const groups = new Map();
    for (const e of item.entries) {
      const key = (e.pnr || '').trim().toUpperCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    if (groups.size === 1 && groups.has('')) {
      return `<ul class="entries">${item.entries.map((e) => entryRow('airfare', e)).join('')}</ul>
        <p class="hint bk-hint">Add the confirmation # to your flights to record what each booking cost.</p>`;
    }
    const keys = [...groups.keys()].sort((a, b) => (a === '') - (b === ''));
    return keys
      .map((pnr) => {
        const rows = `<ul class="entries">${groups.get(pnr).map((e) => entryRow('airfare', e)).join('')}</ul>`;
        if (!pnr) return `<div class="booking none"><div class="booking-head"><span class="muted">No confirmation # yet</span></div>${rows}</div>`;
        const b = item.bookings.find((x) => x.pnr === pnr);
        const summary = bookingSummary(b);
        return `
          <div class="booking${b?.plus_points ? ' upgraded' : ''}">
            <div class="booking-head">
              <span><span class="bk-label">Booking</span> <strong>${esc(pnr)}</strong></span>
              <button type="button" class="link-btn" data-booking="${esc(pnr)}">${summary ? 'Edit details' : 'Add price & cabin'}</button>
            </div>
            ${summary ? `<div class="bk-summary">${esc(summary)}</div>` : ''}
            ${b ? priceBlock(b) : ''}
            ${rows}
          </div>`;
      })
      .join('');
  }

  /** A booking's price check: a drop with Dismiss, else the last price seen, else why it isn't checked. */
  function priceBlock(b) {
    const a = b.price_alert;
    const usd = (n) => fmtMoney(n, a?.currency || b.price_currency);
    if (a) {
      const typical = a.typical?.length === 2 ? `<p class="fc-note">Google's usual range for this route (all airlines): ${usd(a.typical[0])}–${usd(a.typical[1])}.</p>` : '';
      return `
        <div class="pd-alert">
          <strong><span aria-hidden="true">💲</span> Price drop: ${esc(usd(a.drop))} less</strong>
          <p>You paid ${esc(usd(a.paid))}${a.fare_class ? ` (fare class ${esc(a.fare_class)})` : ''}${a.travelers === 1 ? '' : ` for ${a.travelers} travelers`}. Google Flights now shows <strong>${esc(usd(a.now))}</strong> in ${esc(CABIN_LABEL[a.cabin] || '')}.</p>
          <p>Confirm the fare and its fare class on the airline's site before rebooking. If you rebook, update the price paid.</p>
          ${typical}
          ${state.demo ? demoNote('Demo: a sample price drop. The real app checks Google Flights weekly through SerpApi, which needs a SerpApi account.') : ''}
          <div class="cc-actions">
            <button type="button" class="btn btn-primary btn-sm" data-booking="${esc(b.pnr)}">Update price paid</button>
            <button type="button" class="btn btn-secondary btn-sm" data-drop-dismiss="${esc(b.pnr)}">Dismiss</button>
          </div>
        </div>`;
    }
    if (b.price_now !== null && b.price_now !== undefined && b.price_checked_at) {
      return `<div class="fc-checked">Price checked ${esc(shortDate(b.price_checked_at.slice(0, 10)))}: ${esc(usd(b.price_now))} now${b.travelers === 1 ? '' : ` for ${b.travelers}`}</div>`;
    }
    if (b.price_note) return `<div class="fc-checked">Not price-checked: ${esc(b.price_note)}</div>`;
    return '';
  }

  // ----- one booking's details: price paid, cash or points, cabin, fare class, PlusPoints -----
  function bookingForm(pnr) {
    const { trip, item } = findItem(itemId);
    const b = item.bookings.find((x) => x.pnr === pnr) || {};
    const flights = item.entries.filter((e) => (e.pnr || '').trim().toUpperCase() === pnr);
    const radio = (name, value, label, checked) =>
      `<label class="seg-btn"><input type="radio" name="${name}" value="${value}"${checked ? ' checked' : ''} /> ${label}</label>`;
    body.innerHTML = `
      <form novalidate>
        <div class="sheet-head">
          <div>
            <div class="eyebrow">${esc(trip.title)} · Airfare</div>
            <h2>Booking ${esc(pnr)}</h2>
          </div>
        </div>
        <ul class="bk-flights">${flights.map((e) => `<li>${esc(entryLine('airfare', e))}</li>`).join('')}</ul>
        <div class="error" role="alert" hidden></div>
        <div class="status-pick">
          <div class="status-pick-label">Paid with</div>
          <div class="seg seg-2 bk-seg" role="radiogroup" aria-label="Paid with">
            ${radio('paid_with', 'cash', '💵 Cash', b.paid_with !== 'points')}
            ${radio('paid_with', 'points', '⭐ Points', b.paid_with === 'points')}
          </div>
        </div>
        <div class="date-row">
          <label class="field"><span>Price paid</span>
            <input name="price_paid" maxlength="60" autocomplete="off" placeholder="$612.40" value="${esc(b.price_paid ?? '')}" /></label>
          <label class="field"><span>Fare class</span>
            <input name="fare_class" maxlength="4" class="caps" autocomplete="off" placeholder="D" value="${esc(b.fare_class ?? '')}" /></label>
        </div>
        ${
          state.users?.length > 1
            ? `<fieldset class="field bk-who"><legend>Who's on it</legend>${state.users
                .map((u) => `<label class="check"><input type="checkbox" name="who" value="${u.id}"${!b.who?.length || b.who.includes(u.id) ? ' checked' : ''} /> <span>${esc(u.name)}</span></label>`)
                .join('')}</fieldset>`
            : ''
        }
        <label class="field"><span>Travelers on this booking</span>
          <input name="travelers" type="number" min="1" max="9" inputmode="numeric" value="${esc(b.travelers ?? 2)}" />
        </label>
        <p class="hint">The price paid is the total for everyone on it.</p>
        <label class="field"><span>Cabin bought</span>
          <select name="cabin">
            <option value="">Not set</option>
            ${Object.entries(CABIN_LABEL).map(([v, l]) => `<option value="${v}"${b.cabin === v ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
        </label>
        <p class="hint">The cabin you paid for. United's front cabin is "First" in the US and "Business" on international legs: it's one fare, so pick First / Business.</p>
        <label class="check">
          <input name="plus_points" type="checkbox"${b.plus_points ? ' checked' : ''} />
          <span>⬆ Upgraded with PlusPoints <span class="muted">(skip price checks)</span></span>
        </label>
        <p class="hint">Price checks will only look at cash bookings that weren't upgraded with PlusPoints.</p>
        <div class="sheet-actions">
          <button type="button" class="btn btn-secondary" data-action="back">Cancel</button>
          <button type="submit" class="btn btn-primary">Save</button>
        </div>
      </form>`;
    const form = body.querySelector('form');
    const priceIn = form.price_paid;
    const syncPlaceholder = () => {
      priceIn.placeholder = form.querySelector('[name="paid_with"]:checked').value === 'points' ? '35,000 miles + $5.60' : '$612.40';
    };
    form.querySelectorAll('[name="paid_with"]').forEach((r) => r.addEventListener('change', syncPlaceholder));
    syncPlaceholder();
    body.querySelector('[data-action="back"]').addEventListener('click', overview);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const data = {
        pnr,
        paid_with: form.querySelector('[name="paid_with"]:checked').value,
        price_paid: priceIn.value.trim() || null,
        cabin: form.cabin.value || null,
        fare_class: form.fare_class.value.trim().toUpperCase() || null,
        plus_points: form.plus_points.checked,
        travelers: Number(form.travelers.value) || 2,
        who: [...form.querySelectorAll('[name="who"]:checked')].map((c) => Number(c.value)),
      };
      act(() => api(`/api/items/${item.id}/bookings`, { method: 'PUT', body: data }), overview);
    });
    priceIn.focus();
  }

  function derivedStatus(item) {
    const todo = item.entries.filter((e) => e.status === 'not_booked').length;
    const total = item.entries.length;
    const noun = ENTRY_NOUN[item.type];
    const plural = (n) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    const text = todo
      ? `${todo} of ${plural(total)} still to book`
      : total === 1 ? `The ${noun} is booked` : total === 2 ? `Both ${noun}s booked` : `All ${plural(total)} booked`;
    const s = STATUS[todo ? 'not_booked' : 'booked'];
    return `<div class="derived ${s.cls}"><span class="pill ${s.cls}"><span aria-hidden="true">${s.icon}</span> ${s.label}</span> ${text}</div>`;
  }

  function entryRow(type, e) {
    let title;
    let sub;
    if (type === 'cruise') {
      title = esc(entryTitle(type, e));
      const len = e.start_date && e.end_date ? nights(e.start_date, e.end_date) : '';
      const ports = e.from_place && e.to_place && e.to_place !== e.from_place ? `${e.from_place} → ${e.to_place}` : e.from_place;
      sub = [e.ship && e.provider, e.start_date && fmtRange(e.start_date, e.end_date), len, ports];
    } else if (type === 'airfare') {
      title = esc(entryTitle(type, e));
      sub = [[e.provider, e.flight_number].filter(Boolean).join(' '), e.start_date && fmtDate(e.start_date), flightTimes(e)];
    } else {
      title = esc(entryTitle(type, e));
      const len = e.start_date && e.end_date ? nights(e.start_date, e.end_date) : '';
      sub = [e.start_date && fmtRange(e.start_date, e.end_date), len, e.price];
    }
    if (e.status === 'not_booked' && e.book_by) sub.push(bookBy(e.book_by).text);
    sub = sub.filter(Boolean).map(esc).join(' · ');
    const addr = e.address ? `<span>${esc(e.address)}</span>` : '';
    const flightBits = (type === 'cruise'
      ? [e.cabin_class, e.cabin_number && `Room ${e.cabin_number}`, e.pnr && `Booking ${e.pnr}`, e.price && `Price ${e.price}`]
      : [e.seat && `Seat ${e.seat}`, e.pnr && `Confirmation ${e.pnr}`, flightTerminal(e)]
    ).filter(Boolean).map(esc).join(' · ');
    const flight = (flightBits ? `<span class="flight-info">${flightBits}</span>` : '') + (type === 'cruise' ? paymentLine(e) : '');
    const map = e.address
      ? `<a class="map-link" href="${esc(mapsUrl(e))}" target="_blank" rel="noopener">📍 Open in Google Maps</a>`
      : '';
    return `
      <li>
        <div class="entry-wrap ${e.status === 'booked' ? 'done' : 'todo'}">
          <button type="button" class="entry" data-entry="${e.id}">
            <span class="entry-text"><strong>${isPriorityEntry(e) ? '<span class="star" title="Priority">★</span> ' : ''}${title}</strong>${addr}${sub ? `<span>${sub}</span>` : ''}${flight}</span>
            <span class="entry-edit">Edit</span>
          </button>
          ${entryToggle(e)}
        </div>
        ${type === 'airfare' ? flightCheckBlock(e) : ''}
        ${type === 'cruise' ? itineraryBlock(e) : ''}
        ${map}
      </li>`;
  }

  /** A schedule change found by the daily check, with Accept / Dismiss; else when it was last checked. */
  function flightCheckBlock(e) {
    const alert = e.check?.alert;
    if (!alert) {
      return e.check?.checked_at
        ? `<div class="fc-checked">Schedule checked ${esc(shortDate(e.check.checked_at.slice(0, 10)))}, no changes</div>`
        : '';
    }
    const notFound = alert.kind === 'not_found';
    return `
      <div class="fc-alert${notFound ? ' missing' : ''}">
        <strong><span aria-hidden="true">⚠</span> ${notFound ? 'Flight not found' : 'Schedule change'}</strong>
        ${notFound
          ? `<p>${esc(alertText(e, alert))}</p>`
          : `<ul>${alert.changes.map((c) => `<li>${esc(c.label)}: <s>${esc(alertValue(c, c.was))}</s> → <strong>${esc(alertValue(c, c.now))}</strong></li>`).join('')}</ul>`}
        <div class="cc-actions">
          ${notFound ? '' : `<button type="button" class="btn btn-primary btn-sm" data-alert-accept="${e.id}">Accept change</button>`}
          <button type="button" class="btn btn-secondary btn-sm" data-alert-dismiss="${e.id}">${notFound ? "I've checked, dismiss" : 'Dismiss'}</button>
        </div>
        ${notFound ? '' : '<p class="fc-note">Accept updates the times (and airports) on this flight.</p>'}
        ${state.demo ? demoNote('Demo: a sample change. The real app checks booked flights against OAG schedules every day, which needs an OAG account.') : ''}
      </div>`;
  }

  /** "Terminal C" from the last Find flight, if it gave one. */
  function flightTerminal(e) {
    try {
      const t = e.info ? JSON.parse(e.info)?.flight?.depart_terminal : null;
      return t ? `Departs Terminal ${t}` : '';
    } catch {
      return '';
    }
  }

  /** A sailing's payment state: paid in full, or what's owed and when (amber within a week, red when late). */
  function paymentLine(e) {
    const owed = moneyValue(e.amount_owed);
    if (owed === 0) return '<span class="pay-line paid">✓ Paid in full</span>';
    if (owed === null && !e.payment_due) return '';
    const due = e.payment_due ? bookBy(e.payment_due) : null;
    const when = due ? ` · due ${due.date}${due.when ? ` (${due.when})` : ''}` : '';
    return `<span class="pay-line ${due?.cls || ''}">${owed !== null ? `Owes ${esc(e.amount_owed)}` : 'Payment'}${esc(when)}</span>`;
  }

  /** Looked-up itinerary under a sailing, folded away until tapped. */
  function itineraryBlock(e) {
    let info;
    try {
      info = e.info ? JSON.parse(e.info) : null;
    } catch {
      info = null;
    }
    if (!info?.itinerary?.length) return '';
    const days = info.itinerary
      .map((d) => `<li${/^at sea$/i.test(d.port) ? ' class="sea"' : ''}><span>${d.date ? esc(shortDate(d.date)) : ''}</span>${esc(d.port)}</li>`)
      .join('');
    const portCount = portCalls(info.itinerary);
    const facts = info.ship_facts?.length ? `<ul class="itin-facts">${info.ship_facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '';
    return `
      <details class="itin">
        <summary>${esc(info.cruise_name || 'Itinerary')}${info.nights ? ` · ${info.nights} nights` : ''}${portCount ? ` · ${portCount} port${portCount === 1 ? '' : 's'}` : ''}</summary>
        <ol class="itin-days">${days}</ol>
        ${facts}
      </details>`;
  }

  function entryToggle(e) {
    const booked = e.status === 'booked';
    return `<button type="button" class="entry-status pill ${booked ? 'done' : 'todo'}" data-entry-status="${e.id}"
      aria-label="${booked ? 'Booked. Tap to mark as still to book' : 'Still to book. Tap to mark booked'}">
      <span aria-hidden="true">${booked ? '✓' : '✗'}</span> ${booked ? 'Booked' : 'To book'}</button>`;
  }

  // ----- add / edit one entry -----
  function entryForm(entry) {
    const { trip, item } = findItem(itemId);
    const type = item.type;
    const noun = ENTRY_NOUN[type];
    const isEdit = !!entry;
    const v = (k) => esc(entry?.[k] ?? '');
    // Sailing details saved with the entry: itinerary (editable below) plus what Find cruise info adds.
    let cruiseInfo = null;
    try {
      cruiseInfo = entry?.info ? JSON.parse(entry.info) : null;
    } catch {
      cruiseInfo = null;
    }
    // New hotels and cars default to the trip's dates; flights start blank.
    // A new sailing continues from the last one (same line, ship and cabin, starting the day it ends),
    // which is how back-to-backs work; the first one starts with the trip's dates.
    const prev = type === 'cruise' && !isEdit ? item.entries[item.entries.length - 1] : null;
    let defStart = isEdit ? v('start_date') : type === 'airfare' ? '' : esc(trip.start_date ?? '');
    let defEnd = isEdit ? v('end_date') : type === 'airfare' ? '' : esc(trip.end_date ?? '');
    if (prev) {
      defStart = esc(prev.end_date ?? '');
      defEnd = '';
    }
    const pv = (k, fallback = '') => (isEdit ? v(k) : esc(prev?.[k] ?? fallback));

    const input = (name, label, attrs = '') =>
      `<label class="field"><span>${label}</span><input name="${name}" autocomplete="off" ${attrs} /></label>`;

    let fields;
    if (type === 'cruise') {
      fields = `
        <div class="date-row">
          ${input('provider', 'Cruise line', `maxlength="80" list="dl-cruise" placeholder="Royal Caribbean" value="${pv('provider')}"`)}
          ${input('ship', 'Ship', `maxlength="80" list="dl-ships" placeholder="Liberty of the Seas" value="${pv('ship')}"`)}
        </div>
        <datalist id="dl-ships"></datalist>
        <div class="date-row">
          ${input('start_date', 'Sail date', `type="date" value="${defStart}"`)}
          ${input('end_date', 'Return date', `type="date" value="${defEnd}"${defStart ? ` min="${defStart}"` : ''}`)}
        </div>
        <div class="cruise-find">
          <button type="button" class="btn btn-secondary btn-sm" data-action="cruise-find">🔎 Find cruise info</button>
          <span class="cruise-find-hint">Looks up this sailing's itinerary online.</span>
          <div class="cruise-result" aria-live="polite" hidden></div>
        </div>
        <details class="stops-edit">
          <summary>Itinerary / stops <span class="stops-count"></span></summary>
          <p class="hint">One line per day. Leave the port as "At Sea" for sea days.</p>
          <ol class="stops-list"></ol>
          <button type="button" class="link-btn" data-action="stop-add">+ Add a day</button>
        </details>
        <div class="date-row">
          ${input('from_place', 'Departs from', `maxlength="120" list="dl-ports" placeholder="Galveston" value="${isEdit ? v('from_place') : esc(prev?.to_place || prev?.from_place || '')}"`)}
          ${input('to_place', 'Ends in (if different)', `maxlength="120" list="dl-ports" placeholder="Same port" value="${isEdit ? v('to_place') : ''}"`)}
        </div>
        <div class="date-row">
          ${input('cabin_class', 'Cabin class', `maxlength="60" list="dl-cabins" placeholder="Balcony" value="${pv('cabin_class')}"`)}
          ${input('cabin_number', 'Room #', `maxlength="30" class="caps" placeholder="8123" value="${pv('cabin_number')}"`)}
        </div>
        <div class="date-row">
          ${input('pnr', 'Booking #', `maxlength="40" class="caps" placeholder="1234567" value="${pv('pnr')}"`)}
          ${input('price', 'Price', `maxlength="40" placeholder="$2,400" value="${isEdit ? v('price') : ''}"`)}
        </div>
        <div class="date-row">
          ${input('amount_owed', 'Amount owed', `maxlength="40" placeholder="$0.00 = paid" value="${isEdit ? v('amount_owed') : ''}"`)}
          ${input('payment_due', 'Payment due', `type="date" value="${isEdit ? v('payment_due') : ''}"`)}
        </div>`;
    } else if (type === 'airfare') {
      fields = `
        <div class="date-row">
          ${input('from_place', 'From', `maxlength="80" list="dl-places" placeholder="MIA or Miami" value="${v('from_place')}"`)}
          ${input('to_place', 'To', `maxlength="80" list="dl-places" placeholder="BON or Bonaire" value="${v('to_place')}"`)}
        </div>
        <div class="date-row">
          ${input('provider', 'Airline', `maxlength="80" list="dl-airfare" value="${v('provider')}"`)}
          ${input('flight_number', 'Flight #', `maxlength="20" class="caps" placeholder="UA2079 or 2079" value="${v('flight_number')}"`)}
        </div>
        <div class="date-row">
          ${input('start_date', 'Date', `type="date" value="${defStart}"`)}
          ${input('end_date', 'Arrives on (if later)', `type="date" value="${isEdit ? v('end_date') : ''}"${defStart ? ` min="${defStart}"` : ''}`)}
        </div>
        <div class="cruise-find flight-find">
          <button type="button" class="btn btn-secondary btn-sm" data-action="flight-find">🔎 Find flight</button>
          <span class="cruise-find-hint">Fills in airports and times from the flight # and date.</span>
          <div class="cruise-result" aria-live="polite" hidden></div>
        </div>
        <div class="date-row">
          ${input('depart_time', 'Departs', `type="time" value="${v('depart_time')}"`)}
          ${input('arrive_time', 'Arrives', `type="time" value="${v('arrive_time')}"`)}
        </div>
        <div class="date-row">
          ${input('pnr', 'Confirmation (PNR)', `maxlength="40" class="caps" placeholder="BBC61Q" value="${v('pnr')}"`)}
          ${input('seat', 'Seat', `maxlength="40" class="caps" placeholder="2E" value="${v('seat')}"`)}
        </div>`;
    } else {
      const isHotel = type === 'hotel';
      const nameField = isHotel
        ? `
        <label class="field">
          <span>Hotel name</span>
          <span class="search-row">
            <input name="provider" autocomplete="off" maxlength="120" list="dl-hotel" placeholder="e.g. Harbour Village" value="${v('provider')}" />
            <button type="button" class="btn btn-primary" data-action="search">Search</button>
          </span>
        </label>
        ${input('to_place', 'Near / location', `maxlength="120" placeholder="City or area" value="${v('to_place') || esc(guessNear(trip))}"`)}
        <div class="search-results" aria-live="polite" hidden></div>
        ${input('address', 'Address', `maxlength="250" placeholder="Filled in by search, or type it" value="${v('address')}"`)}`
        : input('provider', 'Rental car company', `maxlength="120" list="dl-rental_car" value="${v('provider')}"`);
      fields = `
        ${nameField}
        <div class="date-row">
          ${input('start_date', isHotel ? 'Check-in' : 'Pick-up', `type="date" value="${defStart}"`)}
          ${input('end_date', isHotel ? 'Check-out' : 'Drop-off', `type="date" value="${defEnd}"${defStart ? ` min="${defStart}"` : ''}`)}
        </div>
        ${
          isHotel
            ? `<div class="status-pick">
          <div class="status-pick-label">Paid with</div>
          <div class="seg seg-2 bk-seg" role="radiogroup" aria-label="Paid with">
            <label class="seg-btn"><input type="radio" name="paid_with" value="cash"${entry?.paid_with !== 'points' ? ' checked' : ''} /> 💵 Cash</label>
            <label class="seg-btn"><input type="radio" name="paid_with" value="points"${entry?.paid_with === 'points' ? ' checked' : ''} /> ⭐ Points</label>
          </div>
        </div>`
            : ''
        }
        ${input('price', isHotel ? 'Total price (optional)' : 'Price (optional)', `maxlength="40" placeholder="${isHotel && entry?.paid_with === 'points' ? '60,000 points' : '$1,240'}" value="${v('price')}"`)}`;
    }

    body.innerHTML = `
      <form novalidate>
        <div class="sheet-head">
          <div>
            <div class="eyebrow">${esc(trip.title)} · ${TYPE_LABEL[type]}</div>
            <h2>${isEdit ? `Edit ${noun}` : `Add ${noun}`}</h2>
          </div>
        </div>
        <div class="error" role="alert" hidden></div>
        <div class="status-pick">
          <div class="status-pick-label">Booked yet?</div>
          <div class="seg seg-2" role="radiogroup" aria-label="Booked yet?">
            <label class="seg-btn todo"><input type="radio" name="status" value="not_booked"${(entry?.status ?? 'not_booked') === 'not_booked' ? ' checked' : ''} /> <span aria-hidden="true">✗</span> Need to book</label>
            <label class="seg-btn done"><input type="radio" name="status" value="booked"${entry?.status === 'booked' ? ' checked' : ''} /> <span aria-hidden="true">✓</span> Booked</label>
          </div>
        </div>
        <div data-todo-only${entry?.status === 'booked' ? ' hidden' : ''}>
          <label class="check priority-check">
            <input name="is_priority" type="checkbox"${entry?.is_priority ? ' checked' : ''} />
            <span><span class="star" aria-hidden="true">★</span> Priority <span class="muted">(shows on the Priority List)</span></span>
          </label>
          <label class="field">
            <span>Book by (optional)</span>
            <input name="book_by" type="date" value="${v('book_by')}" />
          </label>
        </div>
        ${fields}
        ${suggestions()}
        <div class="sheet-actions">
          <button type="button" class="btn btn-secondary" data-action="back">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save' : `Add ${noun}`}</button>
        </div>
        ${isEdit && entry.status === 'booked' ? `<button type="button" class="btn btn-cancel-booking" data-action="cancel-entry">⊘ Cancel this ${noun}…</button>` : ''}
        ${isEdit ? `<button type="button" class="btn btn-danger-link" data-action="delete">Delete this ${noun}</button>` : ''}
      </form>`;

    const form = body.querySelector('form');
    const field = (name) => form.querySelector(`[name="${name}"]`);
    const startIn = field('start_date');
    const endIn = field('end_date');
    if (endIn) {
      startIn.addEventListener('input', () => {
        endIn.min = startIn.value || '';
        if (startIn.value && endIn.value && endIn.value < startIn.value) endIn.value = '';
      });
    }

    // Priority and the book-by date only apply while it still needs booking.
    form.querySelectorAll('[name="status"]').forEach((r) =>
      r.addEventListener('change', () => {
        form.querySelector('[data-todo-only]').hidden = form.querySelector('[name="status"]:checked').value === 'booked';
      }),
    );

    // ----- hotel search (Google Places, via our API) -----
    let placeId = entry?.place_id ?? null;
    if (type === 'hotel') {
      const nameIn = field('provider');
      const addrIn = field('address');
      const box = body.querySelector('.search-results');
      const searchBtn = body.querySelector('[data-action="search"]');
      const showBox = (html) => {
        box.innerHTML = html;
        box.hidden = !html;
      };
      const pick = (r) => {
        nameIn.value = r.name;
        addrIn.value = r.address;
        placeId = r.place_id;
        showBox(`<p class="found">✓ <strong>${esc(r.name)}</strong> found on Google Maps. Check the address below.</p>`);
      };
      addrIn.addEventListener('input', () => (placeId = null)); // typed by hand: the map pin may no longer match

      searchBtn.addEventListener('click', async () => {
        const q = nameIn.value.trim();
        if (q.length < 2) return showError('Type at least part of the hotel name first.');
        showError('');
        searchBtn.disabled = true;
        searchBtn.textContent = 'Searching…';
        try {
          const params = new URLSearchParams({ q, near: field('to_place').value.trim() });
          const { results, demo_note: note } = await api(`/api/places/hotels?${params}`);
          if (!results.length) {
            showBox('<p class="muted">No hotels found. Try adding the city to "Near / location", or type the details yourself.</p>');
          } else if (results.length === 1) {
            pick(results[0]);
          } else {
            showBox(`
              <p class="pick-label">Which one is it?</p>
              ${results
                .map(
                  (r, i) => `
                <button type="button" class="pick" data-pick="${i}">
                  <strong>${esc(r.name)}</strong><span>${esc(r.address)}</span>
                </button>`,
                )
                .join('')}
              <button type="button" class="link-btn" data-pick="none">None of these</button>
              ${demoNote(note)}`);
            box.querySelectorAll('[data-pick]').forEach((b) =>
              b.addEventListener('click', () => (b.dataset.pick === 'none' ? showBox('') : pick(results[Number(b.dataset.pick)]))),
            );
          }
        } catch (err) {
          showBox(`<p class="muted">${esc(err.message)}</p>`);
        } finally {
          searchBtn.disabled = false;
          searchBtn.textContent = 'Search';
        }
      });
    }

    body.querySelector('[data-action="back"]').addEventListener('click', overview);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const data = {};
      for (const name of ['from_place', 'to_place', 'provider', 'start_date', 'end_date', 'price', 'address', 'flight_number', 'pnr', 'seat', 'ship', 'cabin_class', 'cabin_number', 'amount_owed', 'payment_due', 'depart_time', 'arrive_time']) {
        const el = field(name);
        if (el) data[name] = el.value.trim() || null;
      }
      for (const name of ['flight_number', 'pnr', 'seat', 'cabin_number']) if (data[name]) data[name] = data[name].toUpperCase();
      if (type === 'cruise') data.info = collectCruiseInfo();
      if (type === 'airfare') data.info = flightInfo ? JSON.stringify(flightInfo) : null;
      if (type === 'hotel') {
        data.place_id = data.address ? placeId : null;
        data.paid_with = form.querySelector('[name="paid_with"]:checked')?.value || null;
      }
      data.status = form.querySelector('[name="status"]:checked').value;
      data.book_by = data.status === 'not_booked' ? field('book_by').value || null : null;
      data.is_priority = data.status === 'not_booked' && field('is_priority').checked;
      act(
        () =>
          isEdit
            ? api(`/api/entries/${entry.id}`, { method: 'PATCH', body: data })
            : api(`/api/items/${item.id}/entries`, { method: 'POST', body: data }),
        overview,
      );
    });

    if (isEdit) {
      const del = body.querySelector('[data-action="delete"]');
      let armed = false;
      let timer;
      del.addEventListener('click', () => {
        if (!armed) {
          armed = true;
          del.textContent = 'Tap again to delete';
          del.classList.add('armed');
          timer = setTimeout(() => {
            armed = false;
            del.textContent = `Delete this ${noun}`;
            del.classList.remove('armed');
          }, 4000);
          return;
        }
        clearTimeout(timer);
        act(() => api(`/api/entries/${entry.id}`, { method: 'DELETE' }), overview);
      });

      body.querySelector('[data-action="cancel-entry"]')?.addEventListener('click', () =>
        openCancelDialog({
          eyebrow: `${TYPE_LABEL[type]} · ${trip.title}`,
          heading: `Cancel this ${noun}?`,
          summary: entryLine(type, entry),
          note: 'It moves to the Cancelled list with its details and comes off the trip.',
          confirmLabel: `Cancel ${noun}`,
          submit: async (data) => {
            await api(`/api/entries/${entry.id}/cancel`, { method: 'POST', body: data });
            await loadTrips();
            if (!findItem(itemId)) close();
            else overview();
          },
        }),
      );
    }

    let collectCruiseInfo = () => (cruiseInfo ? JSON.stringify(cruiseInfo) : null);
    if (type === 'cruise') setupCruiseFind();
    // Last Find flight result, saved with the flight: the starting point for spotting schedule changes.
    let flightInfo = type === 'airfare' ? cruiseInfo : null;
    if (type === 'airfare') setupFlightFind();
    (type === 'airfare' ? field('from_place') : field('provider')).focus();

    // ----- flight: Find flight (OAG schedule lookup through our API) -----
    function setupFlightFind() {
      const btn = body.querySelector('[data-action="flight-find"]');
      const box = body.querySelector('.flight-find .cruise-result');
      const show = (html) => {
        box.innerHTML = html;
        box.hidden = !html;
      };
      const legHtml = (f, airline) => {
        const end = (side, t, term) => `<strong>${esc(side || '?')}</strong> ${esc(fmtTime(t))}${term ? ` <span class="muted">(Terminal ${esc(term)})</span>` : ''}`;
        const plus = f.arrive_date && f.depart_date && f.arrive_date > f.depart_date ? ` <span class="muted">(+${Math.round((parseDate(f.arrive_date) - parseDate(f.depart_date)) / 86_400_000)})</span>` : '';
        const bits = [
          f.aircraft,
          fmtDuration(f.duration_min),
          f.stops === 0 ? 'Nonstop' : f.stops ? `${f.stops} stop${f.stops === 1 ? '' : 's'}` : '',
          f.operated_by && `Operated by ${f.operated_by}`,
        ].filter(Boolean);
        return `
          <div class="flight-leg${/cancel/i.test(f.status || '') ? ' cancelled' : ''}">
            <div class="fl-route">${end(f.from, f.depart_time, f.depart_terminal)} → ${end(f.to, f.arrive_time, f.arrive_terminal)}${plus}</div>
            <div class="muted">${esc([airline, f.depart_date && fmtDate(f.depart_date)].filter(Boolean).join(' · '))}</div>
            ${bits.length ? `<div class="muted">${esc(bits.join(' · '))}</div>` : ''}
            ${/cancel/i.test(f.status || '') ? '<div class="fl-cancelled">✗ The airline shows this flight as cancelled</div>' : ''}
          </div>`;
      };

      function use(res, f) {
        const diffs = [];
        const fill = (name, val, label) => {
          const el = field(name);
          if (!el || !val) return;
          const cur = el.value.trim();
          if (!cur) el.value = val;
          else if (cur.toUpperCase() !== String(val).toUpperCase()) diffs.push({ el, val, label, cur });
        };
        // A bare number ("2079") gets its airline code, so the flight # alone identifies it from now on.
        const fnIn = field('flight_number');
        if (/^\d{1,4}[A-Z]?$/i.test(fnIn.value.trim())) fnIn.value = `${res.query.carrier}${fnIn.value.trim().toUpperCase()}`;
        fill('from_place', f.from, 'From');
        fill('to_place', f.to, 'To');
        fill('provider', res.airline, 'Airline');
        fill('depart_time', f.depart_time, 'Departs');
        fill('arrive_time', f.arrive_time, 'Arrives');
        if (f.arrive_date && f.arrive_date !== field('start_date').value) fill('end_date', f.arrive_date, 'Arrives on');
        flightInfo = { source: 'oag', checked_at: res.checked_at, flight: f };
        const shown = (d) => (d.el.type === 'time' ? fmtTime(d.val) : d.el.type === 'date' ? shortDate(d.val) : d.val);
        show(`<p class="found">✓ Filled in. Check it, then tap Save.</p>${
          diffs.length
            ? `<p class="muted">Kept what you had typed: ${diffs.map((d) => `${esc(d.label)} “${esc(d.cur)}” (lookup says ${esc(shown(d))})`).join('; ')}.</p>
               <button type="button" class="link-btn" data-action="flight-replace">Use the looked-up ${diffs.length === 1 ? 'value' : 'values'} instead</button>`
            : ''
        }`);
        box.querySelector('[data-action="flight-replace"]')?.addEventListener('click', () => {
          diffs.forEach((d) => (d.el.value = d.val));
          show('<p class="found">✓ Updated. Check it, then tap Save.</p>');
        });
      }

      btn.addEventListener('click', async () => {
        const fn = field('flight_number').value.trim();
        const date = field('start_date').value;
        if (!fn) return show('<p class="muted">Type the flight # first, like UA2079.</p>');
        if (!date) return show('<p class="muted">Pick the flight date first.</p>');
        btn.disabled = true;
        btn.textContent = 'Looking up…';
        try {
          const res = await api('/api/flights/lookup', { method: 'POST', body: { flight_number: fn, date, airline: field('provider').value.trim(), from: field('from_place').value.trim(), to: field('to_place').value.trim() } });
          const label = `${res.query.carrier} ${res.query.number}`;
          if (!res.flights.length) {
            return show(`<p class="muted">No ${esc(label)} found on ${esc(shortDate(date))}. Check the number and date. Airlines sometimes renumber or drop flights, so it's worth checking with the airline too.</p>`);
          }
          const many = res.flights.length > 1;
          show(`
            <p class="pick-label">${many ? `${esc(label)} has ${res.flights.length} legs that day. Which is yours?` : 'Does this look right?'}</p>
            ${res.flights
              .map(
                (f, i) => `${legHtml(f, res.airline)}
                <div class="cc-actions">
                  <button type="button" class="btn btn-primary btn-sm" data-use="${i}">${many ? 'This one' : 'Yes, use this'}</button>
                  ${many ? '' : '<button type="button" class="btn btn-secondary btn-sm" data-action="flight-no">Not my flight</button>'}
                </div>`,
              )
              .join('')}
            ${many ? '<button type="button" class="link-btn" data-action="flight-no">None of these</button>' : ''}
            ${demoNote(res.demo_note)}`);
          box.querySelectorAll('[data-use]').forEach((b) => b.addEventListener('click', () => use(res, res.flights[Number(b.dataset.use)])));
          box.querySelector('[data-action="flight-no"]').addEventListener('click', () => show(''));
        } catch (err) {
          show(`<p class="muted">${esc(err.message)}</p>`);
        } finally {
          btn.disabled = false;
          btn.textContent = '🔎 Find flight';
        }
      });
    }

    // ----- cruise: ship suggestions for the chosen line, and Find cruise info -----
    function setupCruiseFind() {
      const lineIn = field('provider');
      const shipIn = field('ship');
      const shipList = body.querySelector('#dl-ships');
      const fillShips = () => {
        const key = Object.keys(SHIPS_BY_LINE).find((l) => l.toLowerCase() === lineIn.value.trim().toLowerCase());
        const ships = key ? SHIPS_BY_LINE[key] : Object.values(SHIPS_BY_LINE).flat();
        shipList.innerHTML = ships.map((n) => `<option value="${esc(n)}"></option>`).join('');
      };
      lineIn.addEventListener('input', fillShips);
      fillShips();

      const btn = body.querySelector('[data-action="cruise-find"]');
      const box = body.querySelector('.cruise-result');
      const show = (html) => {
        box.innerHTML = html;
        box.hidden = !html;
      };

      // ----- stops editor -----
      const stopsBox = body.querySelector('.stops-edit');
      const list = body.querySelector('.stops-list');
      const countEl = body.querySelector('.stops-count');
      const addDay = (iso, n) => {
        if (!iso) return '';
        const d = parseDate(iso);
        d.setDate(d.getDate() + n);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      };
      const rowHtml = (d = {}) => `
        <li class="stop-row">
          <input type="date" class="stop-date" value="${esc(d.date || '')}" aria-label="Date" />
          <input class="stop-port" maxlength="100" list="dl-ports" value="${esc(d.port || '')}" placeholder="Port, or At Sea" aria-label="Port" />
          <button type="button" class="icon-btn stop-del" aria-label="Remove this day">✕</button>
        </li>`;
      const updateCount = () => {
        const rows = [...list.querySelectorAll('.stop-row')].filter((r) => r.querySelector('.stop-port').value.trim());
        const ports = portCalls(rows.map((r) => ({ port: r.querySelector('.stop-port').value.trim() })));
        countEl.textContent = rows.length ? `(${rows.length} days, ${ports} port${ports === 1 ? '' : 's'} of call)` : '';
      };
      const renderStops = (days) => {
        list.innerHTML = (days || []).map(rowHtml).join('');
        updateCount();
      };
      renderStops(cruiseInfo?.itinerary);
      list.addEventListener('input', updateCount);
      list.addEventListener('click', (ev) => {
        const del = ev.target.closest('.stop-del');
        if (!del) return;
        del.closest('.stop-row').remove();
        updateCount();
      });
      body.querySelector('[data-action="stop-add"]').addEventListener('click', () => {
        const last = [...list.querySelectorAll('.stop-date')].pop()?.value;
        const date = last ? addDay(last, 1) : field('start_date').value;
        list.insertAdjacentHTML('beforeend', rowHtml({ date, port: list.children.length ? '' : field('from_place').value.trim() }));
        list.lastElementChild.querySelector('.stop-port').focus();
        updateCount();
      });

      // Everything about the sailing beyond the form fields, saved as one JSON value (or nothing).
      collectCruiseInfo = () => {
        const itinerary = [...list.querySelectorAll('.stop-row')]
          .map((r) => ({ date: r.querySelector('.stop-date').value, port: r.querySelector('.stop-port').value.trim() }))
          .filter((d) => d.port);
        const out = { ...(cruiseInfo || {}), itinerary };
        const hasAny = itinerary.length || out.cruise_name || out.ship_facts?.length;
        return hasAny ? JSON.stringify(out) : null;
      };

      btn.addEventListener('click', async () => {
        const req = {
          line: lineIn.value.trim(),
          ship: shipIn.value.trim(),
          start_date: field('start_date').value,
          end_date: field('end_date').value,
          from_place: field('from_place').value.trim(),
        };
        if (!req.ship || !req.start_date) return showError('Add the ship and the sail date first.');
        showError('');
        btn.disabled = true;
        btn.textContent = 'Searching…';
        show('<p class="muted">Looking up this sailing online. This can take up to a minute.</p>');
        try {
          const { result: r, demo_note: note } = await api('/api/cruises/lookup', { method: 'POST', body: req });
          if (!r.found) {
            show(`<p class="muted">Couldn't confirm this sailing online.${r.confidence_note ? ` ${esc(r.confidence_note)}` : ''} Check the ship and date, or type the details in.</p>`);
            return;
          }
          const ports = r.itinerary.filter((d) => !/^at sea$/i.test(d.port)).map((d) => d.port.split(',')[0]);
          const uniquePorts = ports.filter((p, i) => ports.indexOf(p) === i);
          show(`
            <div class="cruise-card">
              <p class="cc-label">Does this look right?</p>
              <p class="cc-name"><strong>${esc(r.cruise_name || `${req.ship} sailing`)}</strong></p>
              <p class="cc-sub">${esc([req.ship, r.start_date && fmtRange(r.start_date, r.end_date || null), r.nights && `${r.nights} nights`].filter(Boolean).join(' · '))}</p>
              ${uniquePorts.length ? `<div class="cc-ports">${uniquePorts.map((p) => `<span>${esc(p)}</span>`).join('')}</div>` : ''}
              ${r.confidence_note ? `<p class="cc-note">${esc(r.confidence_note)}</p>` : ''}
              ${r.sources.length ? `<p class="cc-src">Sources: ${r.sources.map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${i + 1}</a>`).join(' ')}</p>` : ''}
              <div class="cc-actions">
                <button type="button" class="btn btn-primary btn-sm" data-action="cruise-use">Yes, use this</button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="cruise-no">Not my sailing</button>
              </div>
              ${demoNote(note)}
            </div>`);
          box.querySelector('[data-action="cruise-no"]').addEventListener('click', () => show(''));
          box.querySelector('[data-action="cruise-use"]').addEventListener('click', () => {
            // Fill only what's empty: anything already typed in stays as it is.
            const fill = (name, value) => {
              const el = field(name);
              if (el && !el.value.trim() && value) el.value = value;
            };
            fill('end_date', r.end_date);
            fill('from_place', r.embark_port);
            if (r.disembark_port && r.disembark_port !== r.embark_port) fill('to_place', r.disembark_port);
            cruiseInfo = {
              cruise_name: r.cruise_name,
              nights: r.nights,
              itinerary: r.itinerary,
              ship_facts: r.ship_facts,
              sources: r.sources,
              looked_up: todayStr(),
            };
            renderStops(r.itinerary);
            stopsBox.open = true;
            show('<p class="found">✓ Itinerary added below. Check it, then tap Save.</p>');
          });
        } catch (err) {
          show(`<p class="muted">${esc(err.message)}</p>`);
        } finally {
          btn.disabled = false;
          btn.textContent = '🔎 Find cruise info';
        }
      });
    }
  }

  overview();
  dlg.showModal();
}

// ---------- cancellations ----------
/**
 * Ask for the reason (required) and the cancellation # (optional), then run submit({ reason,
 * cancellation_number }). Opens on top of whatever sheet is showing. Also used to edit a saved one.
 */
function openCancelDialog({ eyebrow, heading, summary = '', note = '', confirmLabel, initial = {}, submit }) {
  const dlg = h(`
    <dialog class="sheet cancel-sheet">
      <form novalidate>
        ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}
        <h2>${esc(heading)}</h2>
        ${summary ? `<p class="cancel-what">${esc(summary)}</p>` : ''}
        <div class="error" role="alert" hidden></div>
        <label class="field">
          <span>Reason for cancelling</span>
          <textarea name="reason" rows="3" maxlength="1000" required placeholder="e.g. Schedule change, found a better price, change of plans">${esc(initial.reason ?? '')}</textarea>
        </label>
        <label class="field">
          <span>Cancellation # (if you have one)</span>
          <input name="cancellation_number" class="caps" maxlength="60" autocomplete="off" value="${esc(initial.cancellation_number ?? '')}" />
        </label>
        ${note ? `<p class="hint">${esc(note)}</p>` : ''}
        <div class="sheet-actions">
          <button type="button" class="btn btn-secondary" data-action="keep">${initial.reason ? 'Cancel' : 'Keep it'}</button>
          <button type="submit" class="btn ${initial.reason ? 'btn-primary' : 'btn-danger'}">${esc(confirmLabel)}</button>
        </div>
      </form>
    </dialog>`).firstElementChild;
  document.body.append(dlg);
  const form = dlg.querySelector('form');
  const errorBox = dlg.querySelector('.error');
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) close();
  });
  dlg.querySelector('[data-action="keep"]').addEventListener('click', close);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = {
      reason: form.reason.value.trim(),
      cancellation_number: form.cancellation_number.value.trim().toUpperCase() || null,
    };
    if (!data.reason) {
      errorBox.textContent = 'Say why it was cancelled.';
      errorBox.hidden = false;
      form.reason.focus();
      return;
    }
    const buttons = dlg.querySelectorAll('button');
    buttons.forEach((b) => (b.disabled = true));
    try {
      await submit(data);
      close();
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
      buttons.forEach((b) => (b.disabled = false));
    }
  });
  dlg.showModal();
  form.reason.focus();
}

/** "2026-12-06 14:03:11" (UTC, from SQLite) -> "Sun, Dec 6, 2026" in local time. */
function fmtStamp(s) {
  const d = new Date(`${String(s).replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

/** Label / value rows for one cancelled booking, from its saved copy. */
function bookingFacts(type, e) {
  const range = e.start_date ? fmtRange(e.start_date, e.end_date) : '';
  const rows =
    type === 'cruise'
      ? [
          ['Cruise line', e.provider],
          ['Ship', e.ship],
          ['Sailing', range && `${range}${e.end_date ? ` · ${nights(e.start_date, e.end_date)}` : ''}`],
          ['Departs from', e.from_place],
          ['Ends in', e.to_place],
          ['Cabin', [e.cabin_class, e.cabin_number && `Room ${e.cabin_number}`].filter(Boolean).join(' · ')],
          ['Booking #', e.pnr],
          ['Price', e.price],
          ['Amount owed', e.amount_owed],
          ['Payment due', e.payment_due && fmtDate(e.payment_due)],
        ]
      : type === 'airfare'
        ? [
            ['Route', [e.from_place, e.to_place].filter(Boolean).join(' → ')],
            ['Airline', e.provider],
            ['Flight #', e.flight_number],
            ['Date', e.start_date && fmtDate(e.start_date)],
            ['Times', flightTimes(e)],
            ['Confirmation', e.pnr],
            ['Seat', e.seat],
          ]
        : type === 'hotel'
          ? [
              ['Hotel', e.provider],
              ['Near', e.to_place],
              ['Address', e.address],
              ['Stay', range && `${range}${e.end_date ? ` · ${nights(e.start_date, e.end_date)}` : ''}`],
              ['Price', e.price],
            ]
          : [
              ['Company', e.provider],
              ['Rental', range],
              ['Price', e.price],
            ];
  return rows.filter(([, v]) => v);
}

const factList = (rows) =>
  rows.length ? `<dl class="cx-facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : '';

function cancellationCard(c) {
  const d = c.details || {};
  const isTrip = c.kind === 'trip';
  const title = isTrip ? c.trip_title : d.entry ? entryTitle(c.kind, d.entry) : TYPE_LABEL[c.kind];
  const icon = isTrip ? (d.trip?.is_cruise ? '🚢' : '🧳') : TYPE_ICON[c.kind];
  const what = isTrip ? (d.trip?.is_cruise ? 'Whole trip · cruise' : 'Whole trip') : `${TYPE_LABEL[c.kind]} · ${c.trip_title}`;
  const when = c.start_date ? fmtRange(c.start_date, c.end_date) : '';

  let inside = '';
  if (isTrip) {
    const sections = (d.items || []).map((i) => {
      const lines = i.entries.length
        ? i.entries.map((e) => `<li>${e.status === 'booked' ? '✓' : '✗'} ${esc(entryLine(i.type, e))}${e.pnr ? ` · ${esc(e.pnr)}` : ''}</li>`).join('')
        : `<li class="muted">${STATUS[i.status]?.label || ''}</li>`;
      const bks = (i.bookings || [])
        .map((b) => [b.pnr, bookingSummary(b)])
        .filter(([, sm]) => sm)
        .map(([p, sm]) => `<li class="muted">Booking ${esc(p)}: ${esc(sm)}</li>`)
        .join('');
      return `<div class="cx-section"><strong>${TYPE_ICON[i.type]} ${TYPE_LABEL[i.type]}</strong><ul>${lines}${bks}</ul></div>`;
    });
    inside = sections.join('');
  } else if (d.entry) {
    inside = factList([
      ...bookingFacts(c.kind, d.entry),
      ['Booking', bookingSummary(d.booking)],
      ['Was', d.entry.status === 'booked' ? 'Booked' : 'Still to book'],
    ].filter(([, v]) => v));
  }

  return `
    <article class="cx card" data-cx="${c.id}">
      <div class="cx-head">
        <span class="cx-icon" aria-hidden="true">${icon}</span>
        <div class="cx-title">
          <h2>${esc(title)}</h2>
          <div class="cx-what">${esc(what)}${when ? ` · ${esc(when)}` : ''}</div>
        </div>
        <span class="pill cancelled">Cancelled</span>
      </div>
      <div class="cx-reason"><span class="cx-label">Reason</span>${esc(c.reason)}</div>
      <div class="cx-number"><span class="cx-label">Cancellation #</span>${c.cancellation_number ? `<strong>${esc(c.cancellation_number)}</strong>` : '<span class="muted">None added</span>'}</div>
      <div class="cx-meta">Cancelled ${esc(fmtStamp(c.cancelled_at))}${c.cancelled_by_name ? ` by ${esc(c.cancelled_by_name)}` : ''}</div>
      ${inside ? `<details class="cx-details"><summary>${isTrip ? 'What was booked' : 'Booking details'}</summary>${inside}</details>` : ''}
      <div class="cx-actions">
        <button type="button" class="link-btn" data-cx-edit="${c.id}">Edit reason / cancellation #</button>
        <button type="button" class="link-btn cx-remove" data-cx-remove="${c.id}">Remove</button>
      </div>
    </article>`;
}

async function renderCancelled() {
  shell(`${viewSwitch('cancelled')}<p class="muted center">Loading cancellations…</p>`);
  let list;
  try {
    list = (await api('/api/cancellations')).cancellations;
  } catch (err) {
    if (err.status === 401) return;
    shell(`${viewSwitch('cancelled')}<div class="error">${esc(err.message)}</div><button class="btn btn-primary" data-action="retry">Try again</button>`);
    app.querySelector('[data-action="retry"]').addEventListener('click', renderCancelled);
    return;
  }
  if (location.hash !== '#/cancelled') return; // moved on while loading

  const body = list.length
    ? `<p class="muted cx-intro">${list.length} cancellation${list.length === 1 ? '' : 's'}, newest first.</p>${list.map(cancellationCard).join('')}`
    : `<div class="card empty">
         <p><strong>No cancellations.</strong></p>
         <p class="muted">To cancel a booking, open it and tap <em>Cancel this sailing</em> (or flight, hotel, car). For a whole trip, use <em>Cancel this trip</em> in Edit trip.</p>
       </div>`;
  shell(`<div class="cx-col">${viewSwitch('cancelled')}${body}</div>`);
  const main = app.querySelector('main');
  main.classList.add('wide');

  main.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-cx-edit]');
    if (editBtn) {
      const c = list.find((x) => x.id === Number(editBtn.dataset.cxEdit));
      openCancelDialog({
        eyebrow: c.kind === 'trip' ? 'Cancelled trip' : `Cancelled ${ENTRY_NOUN[c.kind]}`,
        heading: c.kind === 'trip' ? c.trip_title : c.details?.entry ? entryTitle(c.kind, c.details.entry) : c.trip_title,
        confirmLabel: 'Save',
        initial: c,
        submit: async (data) => {
          await api(`/api/cancellations/${c.id}`, { method: 'PATCH', body: data });
          renderCancelled();
        },
      });
      return;
    }
    const rm = e.target.closest('[data-cx-remove]');
    if (rm) {
      if (rm.dataset.armed !== '1') {
        rm.dataset.armed = '1';
        rm.textContent = 'Tap again to remove it from this list';
        setTimeout(() => {
          if (!rm.isConnected) return;
          rm.dataset.armed = '';
          rm.textContent = 'Remove';
        }, 4000);
        return;
      }
      rm.disabled = true;
      try {
        await api(`/api/cancellations/${rm.dataset.cxRemove}`, { method: 'DELETE' });
        renderCancelled();
      } catch (err) {
        rm.disabled = false;
        rm.textContent = err.message;
      }
    }
  });
}

// ---------- router ----------
const renderReports = makeReports({ api, esc, shell, state, viewSwitch, loadTrips, app });
const renderInbox = makeInbox({ api, esc, shell, state, viewSwitch, loadTrips, app });
const routes = {
  '#/inbox': renderInbox,
  '#/trips': renderTrips,
  '#/cancelled': renderCancelled,
  '#/reports': renderReports,
};

function render() {
  if (!state.user) return renderLogin();
  if (!location.hash || location.hash === '#') {
    // Opening the app: go back to the view used last on this device.
    history.replaceState(null, '', localStorage.getItem(VIEW_KEY) === 'calendar' ? '#/calendar' : '#/trips');
  }
  (routes[location.hash] || renderTrips)();
}

window.addEventListener('hashchange', render);

// Installable app + offline viewing (public/sw.js).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

(async function boot() {
  app.replaceChildren(h('<div class="loading">Loading…</div>'));
  try {
    const me = await api('/api/me');
    state.user = me.user;
    state.demo = !!me.demo;
  } catch {
    state.user = null;
  }
  render();
})();
