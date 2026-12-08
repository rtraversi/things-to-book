// Demo mode (DEMO_MODE=1, the "demo" environment in wrangler.jsonc): a public copy of the app with
// made-up trips for two sample people, no sign-in, and no paid services.
//
//   - "Try the demo" (POST /api/demo/start) signs every visitor into the same sample account.
//   - seedDemo() wipes the data and puts the sample trips back. It runs on the daily cron, and on the
//     first visit if the database is empty. Dates are relative to the day it runs, so the trips are
//     always coming up (and the past trip is always recent).
//   - The features that need a paid account in the real app (OAG, SerpApi, Claude, Google Places)
//     give canned sample answers here, each with a demo_note saying what the real one needs.
//     Schedule-change and price-drop alerts and the inbox emails are seeded as samples.
//   - Uploading a trip photo is off (visitors share one account); picking one from Wikipedia works.
import { flightQuery } from './flights.js';
import { processInbox, tidyRead } from './inbox.js';

export const isDemo = (env) => String(env.DEMO_MODE || '') === '1';

const DAY = 86_400_000;
const USERS = [
  { id: 1, name: 'Alex', email: 'alex@example.com' },
  { id: 2, name: 'Sam', email: 'sam@example.com' },
];
export const DEMO_USER_ID = 1;

export const NOTES = {
  flight:
    'Demo: a made-up sample answer. In the real app, Find flight looks up the live schedule from OAG, which needs an OAG Flight Info API account.',
  cruise:
    'Demo: a made-up sample itinerary. In the real app, Find cruise info has Claude search the web for this exact sailing, which needs an Anthropic API account.',
  hotel:
    'Demo: made-up sample hotels. In the real app, hotel search uses Google Places, which needs a Google Cloud API key.',
  inbox:
    'Demo: this sample email was read again from what was saved. In the real app, Claude reads each email, which needs an Anthropic API account.',
};

// ---------------------------------------------------------------------------------------------
// Sample flights: used by the seed and by the canned Find flight answer.
// plus = days between departure and arrival.
// ---------------------------------------------------------------------------------------------
const FLIGHTS = {
  UA2034: { from: 'ORD', to: 'EWR', dep: '07:05', arr: '10:20', plus: 0, dur: 135, ac: 'Boeing 737-900', dt: '1', at: 'C' },
  UA64: { from: 'EWR', to: 'LIS', dep: '19:15', arr: '07:35', plus: 1, dur: 440, ac: 'Boeing 767-300', dt: 'C', at: '1' },
  UA65: { from: 'LIS', to: 'EWR', dep: '10:20', arr: '13:35', plus: 0, dur: 495, ac: 'Boeing 767-300', dt: '1', at: 'C' },
  UA1501: { from: 'EWR', to: 'ORD', dep: '16:10', arr: '17:45', plus: 0, dur: 155, ac: 'Airbus A320', dt: 'C', at: '1' },
  UA1188: { from: 'ORD', to: 'DEN', dep: '08:15', arr: '09:52', plus: 0, dur: 157, ac: 'Boeing 737 MAX 8', dt: '1', at: 'B' },
  UA2295: { from: 'DEN', to: 'ORD', dep: '17:30', arr: '21:02', plus: 0, dur: 152, ac: 'Boeing 737-800', dt: 'B', at: '1' },
  UA1622: { from: 'ORD', to: 'MSY', dep: '09:40', arr: '12:05', plus: 0, dur: 145, ac: 'Airbus A319', dt: '1', at: 'A' },
  UA2187: { from: 'MSY', to: 'ORD', dep: '15:25', arr: '17:50', plus: 0, dur: 145, ac: 'Airbus A319', dt: 'A', at: '1' },
  UA881: { from: 'ORD', to: 'HND', dep: '13:25', arr: '17:15', plus: 1, dur: 770, ac: 'Boeing 787-9', dt: '1', at: '3' },
  UA882: { from: 'HND', to: 'ORD', dep: '16:05', arr: '14:20', plus: 0, dur: 735, ac: 'Boeing 787-9', dt: '3', at: '1' },
};

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** One flight in the shape Find flight returns (and the app saves in entries.info). */
function flightShape(key, date, f) {
  return {
    carrier: key.slice(0, 2),
    flight_number: key.slice(2),
    from: f.from,
    to: f.to,
    depart_date: date,
    depart_time: f.dep,
    depart_terminal: f.dt || null,
    arrive_date: addDays(date, f.plus),
    arrive_time: f.arr,
    arrive_terminal: f.at || null,
    aircraft: f.ac || null,
    duration_min: f.dur || null,
    stops: 0,
    operated_by: null,
    status: null,
  };
}

// ---------------------------------------------------------------------------------------------
// Canned answers for the paid lookups
// ---------------------------------------------------------------------------------------------

/** Small stable hash, so the same made-up flight always gets the same made-up times. */
function hash(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
const code3 = (v) => (/^[A-Z]{3}$/.test(String(v || '').trim().toUpperCase()) ? String(v).trim().toUpperCase() : null);
const AIRLINE_NAMES = { UA: 'United', AA: 'American Airlines', DL: 'Delta', WN: 'Southwest', AS: 'Alaska Airlines', B6: 'JetBlue', AC: 'Air Canada', BA: 'British Airways', LH: 'Lufthansa', AF: 'Air France' };

function cannedFlight(body) {
  const q = flightQuery(body?.flight_number, body?.airline);
  if (q.error) return { status: 400, data: { error: q.error } };
  const date = String(body?.date || '').match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
  if (!date) return { status: 400, data: { error: 'Pick the flight date first.' } };
  const key = `${q.carrier}${q.number}`;
  let f = FLIGHTS[key];
  if (!f) {
    // Made up from the flight number, using the airports typed on the form when there are any.
    const h = hash(key);
    const depMin = 6 * 60 + (h % 14) * 60 + ((h >> 4) % 4) * 15;
    const dur = 75 + ((h >> 8) % 20) * 15;
    const arrMin = depMin + dur + 60 * (((h >> 12) % 3) - 1);
    const t = (m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    f = {
      from: code3(body?.from) || 'ORD',
      to: code3(body?.to) || 'LGA',
      dep: t(depMin),
      arr: t(arrMin),
      plus: arrMin >= 1440 ? 1 : 0,
      dur,
      ac: ['Airbus A320', 'Boeing 737-800', 'Embraer 175', 'Airbus A321neo'][h % 4],
    };
  }
  return {
    status: 200,
    data: {
      query: { ...q, date },
      airline: AIRLINE_NAMES[q.carrier] || null,
      flights: [flightShape(key, date, f)],
      checked_at: new Date().toISOString(),
      demo_note: NOTES.flight,
    },
  };
}

const STOPS = ['At Sea', 'Cozumel, Mexico', 'Roatán, Honduras', 'Belize City, Belize', 'Costa Maya, Mexico', 'At Sea', 'At Sea', 'Nassau, Bahamas', 'At Sea'];

function cannedCruise(body) {
  const ship = String(body?.ship ?? '').trim().slice(0, 80);
  const start = String(body?.start_date ?? '').match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
  if (!ship || !start) return { status: 400, data: { error: 'Add at least the ship and the sail date, then try again.' } };
  const endIn = String(body?.end_date ?? '').match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
  let nights = endIn ? Math.round((Date.parse(endIn) - Date.parse(start)) / DAY) : 7;
  if (!(nights > 0 && nights <= 21)) nights = 7;
  const port = String(body?.from_place ?? '').trim().slice(0, 100) || 'Galveston, Texas';
  const itinerary = [];
  for (let i = 0; i <= nights; i++) {
    itinerary.push({ date: addDays(start, i), port: i === 0 || i === nights ? port : STOPS[(i - 1) % STOPS.length] });
  }
  return {
    status: 200,
    data: {
      result: {
        found: true,
        confidence_note: 'Sample itinerary made up for the demo, not looked up.',
        cruise_name: `${nights} Night Western Caribbean`,
        nights,
        start_date: start,
        end_date: addDays(start, nights),
        embark_port: port,
        disembark_port: port,
        itinerary,
        ship_facts: ['Sample ship notes appear here in the real app: class, year built, guests, a signature feature.'],
        sources: [],
      },
      demo_note: NOTES.cruise,
    },
  };
}

function cannedHotels(url) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
  const near = (url.searchParams.get('near') || '').trim().slice(0, 80);
  if (q.length < 2) return { status: 400, data: { error: 'Type at least part of the hotel name.' } };
  const name = q.replace(/\b\w/g, (c) => c.toUpperCase());
  const city = near || 'City Centre';
  return {
    status: 200,
    data: {
      results: [
        { place_id: null, name, address: `12 Sample Street, ${city}` },
        { place_id: null, name: `${name} Downtown`, address: `250 Example Avenue, ${city}` },
        { place_id: null, name: `${name} Airport`, address: `1 Terminal Road, ${city}` },
      ],
      demo_note: NOTES.hotel,
    },
  };
}

/** "Read it again" on an inbox email: the saved reading goes through the real matching again. */
async function rereadInbox(env, id, user) {
  const row = await env.DB.prepare('SELECT id, extracted FROM inbox WHERE id = ?').bind(id).first();
  if (!row) return { status: 404, data: { error: 'Email not found.' } };
  if (!row.extracted) return { status: 409, data: { error: "There's no saved reading for this sample email." } };
  await env.DB.prepare("UPDATE inbox SET status = 'new', note = NULL WHERE id = ?").bind(id).run();
  const out = await processInbox(env, id, { user, extracted: JSON.parse(row.extracted) });
  return { status: 200, data: { ok: !!out, status: out?.status, demo_note: NOTES.inbox } };
}

/**
 * Routes that answer differently in the demo. Returns { status, data } for those, or null to let the
 * real route run. Must not read the body of a request it passes on.
 */
export async function demoRoute(request, env, method, path, user) {
  if (path === '/api/flights/lookup' && method === 'POST') return cannedFlight(await request.json().catch(() => ({})));
  if (path === '/api/cruises/lookup' && method === 'POST') return cannedCruise(await request.json().catch(() => ({})));
  if (path === '/api/places/hotels' && method === 'GET') return cannedHotels(new URL(request.url));
  const retry = path.match(/^\/api\/inbox\/(\d+)\/retry$/);
  if (retry && method === 'POST') return rereadInbox(env, Number(retry[1]), user);
  if (/^\/api\/trips\/\d+\/photo$/.test(path) && method === 'PUT' && (request.headers.get('Content-Type') || '').startsWith('image/')) {
    return { status: 403, data: { error: 'Uploading is off in the demo, since everyone shares it. Use Find a photo instead.' } };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------------------------

/** First visit (or after someone deleted every trip): put the sample data in. Returns the demo user. */
export async function ensureDemo(env) {
  const r = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM users WHERE id = ?) AS u, (SELECT COUNT(*) FROM trips) AS t')
    .bind(DEMO_USER_ID)
    .first();
  if (!r.u || !r.t) await seedDemo(env);
  const u = USERS.find((x) => x.id === DEMO_USER_ID);
  return { id: u.id, email: u.email, name: u.name };
}

const insert = (env, table, row) => {
  const keys = Object.keys(row);
  return env.DB.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).bind(
    ...keys.map((k) => (row[k] === undefined ? null : row[k])),
  );
};
const stamp = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19); // SQLite datetime() style

/** Wipes the demo data and puts the sample trips back, with dates counted from `now`. */
export async function seedDemo(env, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  const d = (n) => addDays(today, n);
  const iso = (msAgo) => new Date(now - msAgo).toISOString();

  const stmts = [
    // Children first; sessions and users stay, so visitors signed in now stay signed in.
    'DELETE FROM inbox',
    'DELETE FROM flight_accruals',
    'DELETE FROM flight_checks',
    'DELETE FROM flight_bookings',
    'DELETE FROM cancellations',
    'DELETE FROM trip_photos',
    'DELETE FROM entries',
    'DELETE FROM items',
    'DELETE FROM trips',
    'DELETE FROM status_targets',
    'DELETE FROM login_failures',
    "DELETE FROM sessions WHERE created_at < datetime('now', '-7 days')",
    `DELETE FROM users WHERE id NOT IN (${USERS.map((u) => u.id).join(', ')})`,
  ].map((sql) => env.DB.prepare(sql));
  for (const u of USERS) {
    // No password: signing in with a password is off in the demo.
    stmts.push(
      env.DB.prepare(
        `INSERT INTO users (id, email, name, password_hash) VALUES (?1, ?2, ?3, '!demo')
         ON CONFLICT (id) DO UPDATE SET email = ?2, name = ?3, password_hash = '!demo'`,
      ).bind(u.id, u.email, u.name),
    );
  }

  // ----- trips and their sections -----
  const trips = [
    { id: 1, title: 'Lisbon & Porto', start_date: d(18), end_date: d(28), sort_order: 1 },
    { id: 2, title: 'Western Caribbean cruise', start_date: d(44), end_date: d(52), is_cruise: 1, departure_port: 'Galveston, Texas', sort_order: 2 },
    { id: 3, title: 'Breckenridge ski weekend', start_date: d(66), end_date: d(70), sort_order: 3 },
    { id: 4, title: 'Tokyo & Kyoto', start_date: d(130), end_date: d(143), sort_order: 4 },
    { id: 5, title: 'Alaska cruise (someday)', start_date: null, end_date: null, is_cruise: 1, sort_order: 5 },
    { id: 6, title: 'New Orleans', start_date: d(-45), end_date: d(-42), sort_order: 6 },
  ];
  const items = [
    [11, 1, 'airfare', 'booked'], [12, 1, 'hotel', 'not_booked'], [13, 1, 'rental_car', 'na'],
    [21, 2, 'cruise', 'booked'], [22, 2, 'airfare', 'not_booked'], [23, 2, 'hotel', 'booked'], [24, 2, 'rental_car', 'na'],
    [31, 3, 'airfare', 'booked'], [32, 3, 'hotel', 'booked'], [33, 3, 'rental_car', 'not_booked'],
    [41, 4, 'airfare', 'not_booked'], [42, 4, 'hotel', 'not_booked'], [43, 4, 'rental_car', 'na'],
    [51, 5, 'cruise', 'not_booked'], [52, 5, 'airfare', 'not_booked'], [53, 5, 'hotel', 'not_booked'], [54, 5, 'rental_car', 'not_booked'],
    [61, 6, 'airfare', 'booked'], [62, 6, 'hotel', 'booked'], [63, 6, 'rental_car', 'na'],
  ];
  for (const t of trips) stmts.push(insert(env, 'trips', { is_cruise: 0, ...t }));
  for (const [id, trip_id, type, status] of items) stmts.push(insert(env, 'items', { id, trip_id, type, status, updated_by: 2 }));

  // ----- bookings -----
  const flight = (id, item_id, key, date, pnr, seat, extra = {}) => {
    const f = FLIGHTS[key];
    const info = { source: 'oag', checked_at: iso(20 * DAY), flight: flightShape(key, date, f) };
    return {
      id, item_id, status: 'booked', provider: 'United', flight_number: key, start_date: date,
      end_date: f.plus ? addDays(date, f.plus) : null, from_place: f.from, to_place: f.to,
      depart_time: f.dep, arrive_time: f.arr, pnr, seat, info: JSON.stringify(info), sort_order: id, updated_by: 1, ...extra,
    };
  };
  const entries = [
    // Lisbon & Porto
    flight(101, 11, 'UA2034', d(18), 'QK4T7M', '23A, 23B'),
    flight(102, 11, 'UA64', d(18), 'QK4T7M', '31C, 31D'),
    flight(103, 11, 'UA65', d(28), 'QK4T7M', '31C, 31D'),
    flight(104, 11, 'UA1501', d(28), 'QK4T7M', '21E, 21F'),
    { id: 105, item_id: 12, status: 'booked', provider: 'Memmo Alfama Hotel', to_place: 'Lisbon, Portugal', address: 'Travessa das Merceeiras 27, 1100-348 Lisboa, Portugal', start_date: d(19), end_date: d(24), price: '$1,180.00', paid_with: 'cash', sort_order: 1, updated_by: 2 },
    { id: 106, item_id: 12, status: 'not_booked', provider: 'The Yeatman', to_place: 'Porto, Portugal', start_date: d(24), end_date: d(28), is_priority: 1, book_by: d(6), sort_order: 2, updated_by: 2 },
    // Caribbean cruise
    {
      id: 201, item_id: 21, status: 'booked', provider: 'Royal Caribbean', ship: 'Liberty of the Seas', from_place: 'Galveston, Texas', to_place: 'Galveston, Texas',
      start_date: d(45), end_date: d(52), pnr: '4827315', cabin_class: 'Balcony', cabin_number: '8562', price: '$4,212.36', amount_owed: '$2,106.18', payment_due: d(9),
      info: JSON.stringify({
        cruise_name: '7 Night Western Caribbean',
        nights: 7,
        itinerary: ['Galveston, Texas', 'At Sea', 'Cozumel, Mexico', 'Roatán, Honduras', 'Belize City, Belize', 'Costa Maya, Mexico', 'At Sea', 'Galveston, Texas'].map((port, i) => ({ date: d(45 + i), port })),
        ship_facts: ['Sample ship notes: Freedom-class ship, refurbished recently, about 3,900 guests.'],
        sources: [],
        looked_up: d(-30),
      }),
      sort_order: 1, updated_by: 2,
    },
    { id: 202, item_id: 22, status: 'not_booked', provider: 'United', from_place: 'ORD', to_place: 'IAH', start_date: d(44), is_priority: 1, book_by: d(4), sort_order: 1, updated_by: 1 },
    { id: 203, item_id: 22, status: 'not_booked', provider: 'United', from_place: 'IAH', to_place: 'ORD', start_date: d(52), is_priority: 1, book_by: d(4), sort_order: 2, updated_by: 1 },
    { id: 204, item_id: 23, status: 'booked', provider: 'Hotel Galvez', to_place: 'Galveston, Texas', address: '2024 Seawall Blvd, Galveston, TX 77550', start_date: d(44), end_date: d(45), price: '$289.00', paid_with: 'cash', sort_order: 1, updated_by: 2 },
    // Breckenridge
    flight(301, 31, 'UA1188', d(66), 'HX7N2Q', '12A, 12B'),
    flight(302, 31, 'UA2295', d(70), 'HX9P4L', '14E, 14F'),
    { id: 303, item_id: 32, status: 'booked', provider: 'Beaver Run Resort', to_place: 'Breckenridge, Colorado', address: '620 Village Rd, Breckenridge, CO 80424', start_date: d(66), end_date: d(70), price: '120,000 points', paid_with: 'points', sort_order: 1, updated_by: 1 },
    { id: 304, item_id: 33, status: 'not_booked', provider: 'Hertz', from_place: 'DEN', start_date: d(66), end_date: d(70), book_by: d(40), sort_order: 1, updated_by: 1 },
    // Tokyo & Kyoto: flights come from the inbox email waiting for approval
    { id: 401, item_id: 42, status: 'not_booked', provider: 'Park Hyatt Tokyo', to_place: 'Tokyo, Japan', start_date: d(131), end_date: d(136), is_priority: 1, book_by: d(21), sort_order: 1, updated_by: 2 },
    { id: 402, item_id: 42, status: 'not_booked', provider: null, to_place: 'Kyoto, Japan', start_date: d(136), end_date: d(143), sort_order: 2, updated_by: 2 },
    // New Orleans (past)
    flight(601, 61, 'UA1622', d(-45), 'MV3R8D', '18A, 18B'),
    flight(602, 61, 'UA2187', d(-42), 'MV3R8D', '19A, 19B'),
    { id: 603, item_id: 62, status: 'booked', provider: 'Hotel Monteleone', to_place: 'New Orleans, Louisiana', address: '214 Royal St, New Orleans, LA 70130', start_date: d(-45), end_date: d(-42), price: '$812.00', paid_with: 'cash', sort_order: 1, updated_by: 2 },
  ];
  for (const e of entries) stmts.push(insert(env, 'entries', { is_priority: 0, ...e }));

  // ----- flight bookings (price paid, cabin...) and the sample price drop -----
  const priceAlert = {
    currency: 'USD', paid: 612.4, now: 498, drop: 114.4, travelers: 2, cabin: 'economy', fare_class: 'L',
    typical: [420, 640], flights: ['UA1188'], route: 'ORD → DEN', date: d(66), raised_at: iso(3 * 3600_000),
  };
  const bookings = [
    { item_id: 11, pnr: 'QK4T7M', paid_with: 'cash', price_paid: '$2,486.40', cabin: 'economy', fare_class: 'K', travelers: 2, who: '1,2', price_note: 'Multi-city: price checks cover one-way trips for now' },
    { item_id: 31, pnr: 'HX7N2Q', paid_with: 'cash', price_paid: '$612.40', cabin: 'economy', fare_class: 'L', travelers: 2, who: '1,2', price_checked_at: iso(3 * 3600_000), price_now: 498, price_alert: JSON.stringify(priceAlert) },
    { item_id: 31, pnr: 'HX9P4L', paid_with: 'cash', price_paid: '$575.80', cabin: 'economy', fare_class: 'L', travelers: 2, who: '1,2', price_checked_at: iso(DAY), price_now: 569 },
    { item_id: 61, pnr: 'MV3R8D', paid_with: 'cash', price_paid: '$486.20', cabin: 'economy', fare_class: 'G', travelers: 2, who: '1,2' },
  ];
  for (const b of bookings) stmts.push(insert(env, 'flight_bookings', { plus_points: 0, updated_by: 1, ...b }));

  // ----- schedule checks, with one sample change on the overnight flight -----
  const result = (id) => JSON.stringify({ flight: JSON.parse(entries.find((e) => e.id === id).info).flight });
  const changed = { ...JSON.parse(result(102)).flight, depart_time: '18:40', arrive_time: '07:00' };
  const alert = {
    kind: 'changed',
    changes: [
      { field: 'depart_time', label: 'Departs', was: '19:15', now: '18:40' },
      { field: 'arrive_time', label: 'Arrives', was: '07:35', now: '07:00' },
    ],
    flight: changed,
    raised_at: iso(5 * 3600_000),
  };
  const sig = JSON.stringify([alert.kind, alert.changes.map((c) => [c.field, c.now])]);
  for (const id of [101, 103, 104, 301, 302]) stmts.push(insert(env, 'flight_checks', { entry_id: id, checked_at: iso(DAY), result: result(id) }));
  stmts.push(insert(env, 'flight_checks', { entry_id: 102, checked_at: iso(5 * 3600_000), result: result(102), alert: JSON.stringify(alert), alert_sig: sig }));

  // ----- United earnings (PQP / PQF / miles) already filed from earlier receipts -----
  const earn = { UA2034: 180, UA64: 345, UA65: 345, UA1501: 180, UA1188: 260, UA2295: 245 };
  for (const e of entries.filter((x) => earn[x.flight_number])) {
    const pqp = earn[e.flight_number];
    stmts.push(insert(env, 'flight_accruals', { entry_id: e.id, user_id: 1, pqp, pqf: 1, miles: pqp * 7 }));
    stmts.push(insert(env, 'flight_accruals', { entry_id: e.id, user_id: 2, pqp, pqf: 1, miles: pqp * 5 }));
  }
  stmts.push(insert(env, 'status_targets', { user_id: 1, label: '1K', pqp: 18000, pqf: 54, pqp_only: 22000 }));
  stmts.push(insert(env, 'status_targets', { user_id: 2, label: 'Platinum', pqp: 12000, pqf: 36, pqp_only: 15000 }));

  // ----- a cancelled hotel -----
  stmts.push(
    insert(env, 'cancellations', {
      kind: 'hotel',
      trip_title: 'Lisbon & Porto',
      start_date: d(19),
      end_date: d(24),
      reason: 'Moved to Memmo Alfama: better location, and free cancellation.',
      cancellation_number: 'CX88213',
      details: JSON.stringify({
        trip: { id: 1, title: 'Lisbon & Porto', start_date: d(18), end_date: d(28), is_cruise: false },
        entry: { provider: 'Avenida Palace', to_place: 'Lisbon, Portugal', address: 'Rua 1º de Dezembro 123, 1200-359 Lisboa, Portugal', start_date: d(19), end_date: d(24), price: '$1,320.00', paid_with: 'cash', status: 'booked' },
      }),
      cancelled_at: stamp(now - 5 * DAY),
      cancelled_by: 2,
    }),
  );

  await env.DB.batch(stmts);

  // ----- inbox: sample forwarded emails, run through the real matching (oldest first) -----
  for (const mail of sampleEmails(d)) {
    const user = USERS.find((u) => u.id === mail.user_id);
    const row = await env.DB.prepare(
      `INSERT INTO inbox (received_at, message_id, from_addr, user_id, subject, body) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING RETURNING id`,
    )
      .bind(stamp(now - mail.ago), mail.message_id, user.email, user.id, mail.subject, mail.body)
      .first();
    if (row) await processInbox(env, row.id, { user, extracted: tidyRead(mail.extracted) });
  }
}

/** The emails in the demo inbox, each with what Claude would have read from it. */
function sampleEmails(d) {
  const noStay = { name: '', address: '', city: '', start: '', end: '' };
  const noCruise = { line: '', ship: '', sail_date: '', end_date: '', embark_port: '', disembark_port: '', cabin_class: '', cabin_number: '', amount_owed: '', payment_due: '' };
  const leg = (key, date, cabin, fare, seats) => {
    const f = FLIGHTS[key];
    return { date, flight_number: key, from: f.from, to: f.to, depart_time: f.dep, arrive_time: f.arr, arrive_date: f.plus ? addDays(date, f.plus) : '', cabin, fare_class: fare, seats, status: 'active' };
  };
  const accr = (key, date, pqp) => [
    { traveler: 'Alex Rivera', flight_number: key, date, pqp: String(pqp), pqf: '1', miles: String(pqp * 7) },
    { traveler: 'Sam Rivera', flight_number: key, date, pqp: String(pqp), pqf: '1', miles: String(pqp * 5) },
  ];
  return [
    {
      ago: 60 * DAY,
      user_id: 1,
      message_id: '<demo-nola-receipt@example.com>',
      subject: 'Fwd: eTicket Itinerary and Receipt for Confirmation MV3R8D',
      body: `Sent: (sample)\nFrom: alex@example.com\nSubject: Fwd: eTicket Itinerary and Receipt for Confirmation MV3R8D\n\nSample United receipt for the demo.\nConfirmation: MV3R8D\nUA1622 ORD-MSY ${d(-45)} 09:40-12:05\nUA2187 MSY-ORD ${d(-42)} 15:25-17:50\nTravelers: RIVERA/ALEX, RIVERA/SAM\nTotal: $486.20\nMileagePlus Accrual Details: 205 PQP and 1 PQF per traveler per flight.`,
      extracted: {
        kind: 'flight', action: 'booking', summary: `United MV3R8D: ORD–MSY ${d(-45)}, MSY–ORD ${d(-42)}, $486.20`, vendor: 'United',
        confirmation: 'MV3R8D', cancellation_number: '', travelers: ['Alex Rivera', 'Sam Rivera'],
        price: { total: '486.20', per_person: '243.10', currency: 'USD', paid_with: 'cash', points: '', is_final: true },
        flights: [leg('UA1622', d(-45), 'United Economy', 'G', '18A, 18B'), leg('UA2187', d(-42), 'United Economy', 'G', '19A, 19B')],
        accruals: [...accr('UA1622', d(-45), 205), ...accr('UA2187', d(-42), 205)],
        stay: noStay, cruise: noCruise, notes: '',
      },
    },
    {
      ago: 26 * 3600_000,
      user_id: 2,
      message_id: '<demo-cruise-payment@example.com>',
      subject: 'Fwd: Payment received for reservation 4827315',
      body: 'Sent: (sample)\nFrom: sam@example.com\nSubject: Fwd: Payment received for reservation 4827315\n\nSample Royal Caribbean payment email for the demo.\nReservation 4827315, Liberty of the Seas.\nPayment received: $1,000.00\nRemaining balance: $1,106.18',
      extracted: {
        kind: 'cruise', action: 'payment', summary: 'Royal Caribbean 4827315: $1,000 paid, $1,106.18 still owed', vendor: 'Royal Caribbean',
        confirmation: '4827315', cancellation_number: '', travelers: ['Alex Rivera', 'Sam Rivera'],
        price: { total: '1000.00', per_person: '', currency: 'USD', paid_with: 'cash', points: '', is_final: false },
        flights: [], accruals: [], stay: noStay,
        cruise: { line: 'Royal Caribbean', ship: 'Liberty of the Seas', sail_date: d(45), end_date: d(52), embark_port: 'Galveston, Texas', disembark_port: 'Galveston, Texas', cabin_class: 'Balcony', cabin_number: '8562', amount_owed: '1106.18', payment_due: d(9) },
        notes: '',
      },
    },
    {
      ago: 3 * 3600_000,
      user_id: 1,
      message_id: '<demo-tokyo-receipt@example.com>',
      subject: 'Fwd: eTicket Itinerary and Receipt for Confirmation JT6W9B',
      body: `Sent: (sample)\nFrom: alex@example.com\nSubject: Fwd: eTicket Itinerary and Receipt for Confirmation JT6W9B\n\nSample United receipt for the demo.\nConfirmation: JT6W9B\nUA881 ORD-HND ${d(130)} 13:25-17:15 (+1)\nUA882 HND-ORD ${d(143)} 16:05-14:20\nTravelers: RIVERA/ALEX, RIVERA/SAM\nTotal: $3,184.60`,
      extracted: {
        kind: 'flight', action: 'booking', summary: `United JT6W9B: ORD–HND ${d(130)}, HND–ORD ${d(143)}, $3,184.60`, vendor: 'United',
        confirmation: 'JT6W9B', cancellation_number: '', travelers: ['Alex Rivera', 'Sam Rivera'],
        price: { total: '3184.60', per_person: '1592.30', currency: 'USD', paid_with: 'cash', points: '', is_final: true },
        flights: [leg('UA881', d(130), 'United Economy', 'S', '34A, 34B'), leg('UA882', d(143), 'United Economy', 'S', '33K, 33L')],
        accruals: [...accr('UA881', d(130), 1350), ...accr('UA882', d(143), 1350)],
        stay: noStay, cruise: noCruise, notes: '',
      },
    },
  ];
}
