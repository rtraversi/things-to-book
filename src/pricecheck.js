// Weekly price-drop check on flight bookings, through SerpApi's Google Flights results
// (secret SERPAPI_KEY; free tier 250 searches a month, one search per booking per week).
//
// A booking is the flights in one Airfare section that share a confirmation #. Checked when it is
// paid in cash, not upgraded with PlusPoints, has a cabin and a price, every flight is booked with a
// flight # and airport codes, and it departs more than a day from now. The search is the whole
// one-way trip (connections included) in the cabin bought, for the number of travelers, United-only
// style (the booking's airlines), Basic Economy excluded; the result with the same flight numbers in
// the same order is the one compared. Google shows prices per cabin, not fare buckets, so alerts say
// to confirm on the airline's site. Nothing is changed by itself.
import { flightQuery } from './flights.js';
import { emailUsers, escHtml as esc, appUrl } from './email.js';

const DAY = 86_400_000;
// Smallest drop worth an alert, total for the booking, in the currency the price was paid in.
const MIN_DROP = { USD: 25, EUR: 25, GBP: 20, CAD: 35, AUD: 40, MXN: 450, JPY: 3500 };
// The currency is read from the price paid as typed ("$797.00", "¥23,500", "MXN 4,200"); a bare number is USD.
const CURRENCY_MARKS = [
  ['JPY', /[¥￥円]|\bJPY\b|\byen\b/i],
  ['MXN', /\bMXN\b|\bMX\$|\bpesos?\b/i],
  ['CAD', /\bCAD\b|\bC\$/i],
  ['AUD', /\bAUD\b|\bA\$/i],
  ['EUR', /€|\bEUR\b/i],
  ['GBP', /£|\bGBP\b/i],
  ['USD', /\$|\bUSD\b/i],
];
const MAX_SEARCHES_PER_RUN = 20;
const TRAVEL_CLASS = { economy: 1, premium_economy: 2, front: 3 };
const CABIN_LABEL = { economy: 'Economy', premium_economy: 'Premium Economy', front: 'First / Business' };

/** "¥23,500" -> { amount: 23500, currency: 'JPY' }; currency null when it names one we don't search in. */
export function paidAmount(text) {
  if (text === null || text === undefined) return null;
  const s = String(text);
  const amount = parseFloat(s.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(amount)) return null;
  const hit = CURRENCY_MARKS.find(([, re]) => re.test(s));
  if (hit) return { amount, currency: hit[0] };
  return { amount, currency: /[A-Za-z]{3}/.test(s) ? null : 'USD' };
}
const fmtMoney = (n, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
const parseJson = (s) => {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};
const code3 = (v) => {
  const s = String(v ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : null;
};

/** The booking's flights as legs { flight: 'UA2341', carrier, from, to, date, time }, in order. */
function legsOf(flights) {
  return flights
    .map((e) => {
      const info = parseJson(e.info)?.flight;
      const q = flightQuery(e.flight_number, e.provider);
      return {
        status: e.status,
        flight: q.error ? null : `${q.carrier}${q.number}`,
        carrier: q.error ? null : q.carrier,
        from: info?.from || code3(e.from_place),
        to: info?.to || code3(e.to_place),
        date: e.start_date,
        time: e.depart_time || info?.depart_time || '',
      };
    })
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

/** Why a booking can't be price-checked, or null when it can. */
export function notCheckable(b, legs, today) {
  if (b.paid_with === 'points') return 'Paid with points';
  if (b.plus_points) return 'Upgraded with PlusPoints';
  if (!b.cabin) return 'Add the cabin bought to price-check it';
  const paid = paidAmount(b.price_paid);
  if (!paid) return 'Add the price paid to price-check it';
  if (!paid.currency) return 'Write the price paid with $, ¥, €, £ or USD, JPY, MXN, EUR, GBP, CAD, AUD';
  if (!legs.length) return 'No flights on this booking';
  if (legs.some((l) => l.status !== 'booked')) return 'Not every flight on it is booked yet';
  if (legs.some((l) => !l.date || !l.flight)) return 'Every flight needs its flight # and date (use Find flight)';
  if (legs.some((l) => !l.from || !l.to)) return 'Every flight needs airport codes (use Find flight)';
  if (legs[0].date <= today) return 'Already departed or departing today';
  for (let i = 1; i < legs.length; i++) {
    const gap = (Date.parse(legs[i].date) - Date.parse(legs[i - 1].date)) / DAY;
    if (legs[i].from !== legs[i - 1].to || gap > 1) return 'Multi-city: price checks cover one-way trips for now';
  }
  return null;
}

const normFlight = (s) => String(s || '').toUpperCase().replace(/\s+/g, '');

/** One Google Flights search for the booking's trip. Returns { price, typical } / { notListed } / { error }. */
async function searchPrice(env, b, legs, currency) {
  const params = new URLSearchParams({
    engine: 'google_flights',
    departure_id: legs[0].from,
    arrival_id: legs[legs.length - 1].to,
    outbound_date: legs[0].date,
    type: '2', // one way
    travel_class: String(TRAVEL_CLASS[b.cabin]),
    adults: String(Math.max(1, b.travelers || 1)),
    include_airlines: [...new Set(legs.map((l) => l.carrier))].join(','),
    show_hidden: 'true',
    currency,
    hl: 'en',
    gl: 'us',
    api_key: env.SERPAPI_KEY,
  });
  if (b.cabin === 'economy') params.set('exclude_basic', 'true'); // never Basic Economy
  const res = await fetch(`${env.SERPAPI_BASE_URL || 'https://serpapi.com'}/search.json?${params}`);
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.error) {
    console.error('price search failed', res.status, data?.error);
    return { error: data?.error || `HTTP ${res.status}`, status: res.status };
  }
  const want = legs.map((l) => l.flight).join(' ');
  const match = [...(data.best_flights || []), ...(data.other_flights || [])].find(
    (it) => (it.flights || []).map((f) => normFlight(f.flight_number)).join(' ') === want,
  );
  if (!match || typeof match.price !== 'number') return { notListed: true };
  return { price: match.price, typical: data.price_insights?.typical_price_range || null };
}

export async function runPriceChecks(env, { now = Date.now() } = {}) {
  if (!env.SERPAPI_KEY) return { skipped: 'no SERPAPI_KEY' };
  const today = new Date(now).toISOString().slice(0, 10);
  const [bookings, flights] = await env.DB.batch([
    env.DB.prepare(
      `SELECT b.*, t.title AS trip_title FROM flight_bookings b
         JOIN items i ON i.id = b.item_id JOIN trips t ON t.id = i.trip_id`,
    ),
    env.DB.prepare(
      `SELECT e.item_id, UPPER(TRIM(e.pnr)) AS pnr, e.status, e.flight_number, e.provider, e.start_date, e.depart_time,
              e.from_place, e.to_place, e.info
         FROM entries e JOIN items i ON i.id = e.item_id AND i.type = 'airfare' WHERE e.pnr IS NOT NULL`,
    ),
  ]);

  const fresh = [];
  let searches = 0;
  const notes = [];
  for (const b of bookings.results) {
    const legs = legsOf(flights.results.filter((f) => f.item_id === b.item_id && f.pnr === b.pnr));
    const why = notCheckable(b, legs, today);
    if (why) {
      if (why !== b.price_note) notes.push(env.DB.prepare('UPDATE flight_bookings SET price_note = ? WHERE id = ?').bind(why, b.id));
      continue;
    }
    // Weekly; no point checking inside the last day before departure.
    if (b.price_checked_at && now - Date.parse(b.price_checked_at) < 6.5 * DAY) continue;
    if (Date.parse(`${legs[0].date}T00:00:00Z`) - now < DAY) continue;
    if (searches >= MAX_SEARCHES_PER_RUN) break;

    searches++;
    const { amount: paid, currency } = paidAmount(b.price_paid);
    const r = await searchPrice(env, b, legs, currency);
    if (r.error) {
      if (r.status === 429) break; // out of searches for now
      continue;
    }
    const checkedAt = new Date(now).toISOString();
    if (r.notListed) {
      await env.DB.prepare('UPDATE flight_bookings SET price_checked_at = ?, price_note = ? WHERE id = ?')
        .bind(checkedAt, 'Not listed on Google Flights at the last check', b.id)
        .run();
      continue;
    }

    const minDrop = MIN_DROP[currency];
    const drop = paid - r.price;
    const prev = parseJson(b.price_alert);
    let alert = null;
    let dismissed = b.price_dismissed;
    if (drop >= minDrop && (dismissed === null || r.price <= dismissed - minDrop)) {
      alert = {
        currency,
        paid,
        now: r.price,
        drop,
        travelers: b.travelers,
        cabin: b.cabin,
        fare_class: b.fare_class || null,
        typical: r.typical,
        flights: legs.map((l) => l.flight),
        route: `${legs[0].from} → ${legs[legs.length - 1].to}`,
        date: legs[0].date,
        raised_at: prev?.raised_at && prev.now <= r.price ? prev.raised_at : checkedAt,
      };
      // Email when it's new, or cheaper than the drop already reported.
      if (!prev || r.price < prev.now) fresh.push({ b, alert });
    }
    if (drop < minDrop) dismissed = null; // back up: a later drop is news again
    await env.DB.prepare(
      `UPDATE flight_bookings SET price_checked_at = ?, price_now = ?, price_note = NULL, price_alert = ?, price_dismissed = ?
        WHERE id = ?`,
    )
      .bind(checkedAt, r.price, alert ? JSON.stringify(alert) : null, dismissed, b.id)
      .run();
  }
  if (notes.length) await env.DB.batch(notes);

  let emailed = 0;
  if (fresh.length) emailed = await emailDrops(env, fresh);
  const summary = { bookings: bookings.results.length, searches, new_drops: fresh.length, emailed };
  console.log('price check', JSON.stringify(summary));
  return summary;
}

/** Dismiss a price drop (from the app). It comes back only if the price falls another $25 (or the like). */
export async function dismissPriceDrop(env, itemId, body) {
  const pnr = String(body?.pnr ?? '').trim().toUpperCase();
  const res = await env.DB.prepare(
    'UPDATE flight_bookings SET price_dismissed = price_now, price_alert = NULL WHERE item_id = ? AND pnr = ? AND price_alert IS NOT NULL',
  )
    .bind(itemId, pnr)
    .run();
  if (!res.meta.changes) return { status: 404, data: { error: 'That price drop has already been handled.' } };
  return { status: 200, data: { ok: true } };
}

function dropLines({ b, alert }) {
  const day = new Date(`${alert.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const who = alert.travelers === 1 ? '1 traveler' : `${alert.travelers} travelers`;
  const m = (n) => fmtMoney(n, alert.currency || 'USD');
  return {
    head: `${alert.flights.join(' / ')} · ${alert.route} · ${day} · ${b.trip_title}`,
    lines: [
      `You paid ${m(alert.paid)}${alert.fare_class ? ` (fare class ${alert.fare_class})` : ''} for ${who} in ${CABIN_LABEL[alert.cabin]}.`,
      `Google Flights now shows ${m(alert.now)}: ${m(alert.drop)} less.`,
      `Confirm the fare and its fare class on the airline's site before rebooking. Booking ${b.pnr}.`,
    ],
  };
}

async function emailDrops(env, fresh) {
  const items = fresh.map(dropLines);
  const subject = fresh.length === 1 ? `Price drop: ${items[0].head}` : `${fresh.length} flight price drops`;
  const text = `${items.map((i) => `${i.head}\n${i.lines.map((l) => `  - ${l}`).join('\n')}`).join('\n\n')}\n\nOpen the app: ${appUrl(env)}\n`;
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;color:#1d2427">
    <p><strong>${fresh.length === 1 ? 'A flight you booked is cheaper now.' : `${fresh.length} flights you booked are cheaper now.`}</strong></p>
    ${items.map((i) => `<p style="margin:14px 0 4px"><strong>${esc(i.head)}</strong></p><ul style="margin:0 0 0 18px;padding:0">${i.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`).join('')}
    <p style="margin-top:18px"><a href="${appUrl(env)}" style="color:#0f4c5c">Open Things to Book</a> to see it or dismiss it. If you rebook, update the price paid on the booking.</p>
  </div>`;
  return emailUsers(env, { subject, text, html });
}
