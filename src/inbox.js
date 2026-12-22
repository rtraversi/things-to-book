// Email inbox. Receipts forwarded to the app's address (Cloudflare Email Routing -> this Worker's
// email() handler) are read by Claude, matched to the trips, and turned into a list of changes:
//   - safe ones are applied straight away: filling in what's empty on a booking that's already in the
//     app (confirmation #, seat, price paid, PQP/PQF, a missing time or address);
//   - anything else waits in the Inbox (#/inbox) for one tap: a new flight/stay/car/sailing, marking a
//     planned one booked, a changed time or price, a cancellation.
// The sender gets a short reply saying which happened. Only email from the app's users (or the extra
// addresses in INBOX_SENDERS) that passes DMARC is accepted.
// Secrets/vars: ANTHROPIC_API_KEY (reading), RESEND_API_KEY (the reply), INBOX_ADDRESS (shown in the app),
// INBOX_SENDERS (optional: "other@address=userId, ...").
import Anthropic from '@anthropic-ai/sdk';
import PostalMime from 'postal-mime';
import { createEntry, updateEntry } from './items.js';
import { saveBooking } from './bookings.js';
import { cancelEntry } from './cancellations.js';
import { sendEmail, escHtml, appUrl } from './email.js';

const MODEL = 'claude-opus-5-6';
const MAX_RAW = 20 * 1024 * 1024; // bigger emails are bounced
const MAX_TEXT = 400_000; // characters of email text read and kept
const MAX_PDF_BYTES = 12 * 1024 * 1024; // PDF attachments sent to Claude, in all

// ---------------------------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------------------------

/** The email() handler. Never throws: a failure after the email is saved shows in the Inbox. */
export async function receiveEmail(message, env) {
  if (message.rawSize > MAX_RAW) {
    message.setReject('That email is too large.');
    return;
  }
  let email;
  try {
    email = await PostalMime.parse(await new Response(message.raw).arrayBuffer(), { attachmentEncoding: 'base64' });
  } catch (err) {
    console.error('inbox: could not parse email', err);
    message.setReject('That email could not be read.');
    return;
  }
  const fromAddr = String(email.from?.address || message.from || '').trim().toLowerCase();
  const user = await senderUser(env, fromAddr);
  if (!user || !dmarcPassed(message.headers)) {
    console.log(`inbox: refused email from ${fromAddr} (${user ? 'failed DMARC' : 'unknown sender'})`);
    message.setReject('This address only takes email from its owners.');
    return;
  }

  const text = emailText(email);
  const pdfs = [];
  let pdfBytes = 0;
  for (const a of email.attachments || []) {
    if (a.mimeType !== 'application/pdf' || typeof a.content !== 'string') continue;
    const bytes = Math.floor((a.content.length * 3) / 4);
    if (pdfBytes + bytes > MAX_PDF_BYTES || pdfs.length >= 3) continue;
    pdfBytes += bytes;
    pdfs.push({ filename: a.filename || 'attachment.pdf', data: a.content.replace(/\s+/g, '') });
  }
  const messageId = String(email.messageId || message.headers.get('message-id') || '').trim().slice(0, 300) || null;
  const header = [`Sent: ${email.date || message.headers.get('date') || ''}`, `From: ${fromAddr}`, `Subject: ${email.subject || ''}`].join('\n');

  const row = await env.DB.prepare(
    `INSERT INTO inbox (message_id, from_addr, user_id, subject, body) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING RETURNING id`,
  )
    .bind(messageId, fromAddr, user.id, String(email.subject || '(no subject)').slice(0, 300), `${header}\n\n${text}`.slice(0, MAX_TEXT))
    .first();
  if (!row) {
    console.log('inbox: duplicate message, skipped', messageId);
    return;
  }
  try {
    await processInbox(env, row.id, { pdfs, user });
  } catch (err) {
    console.error('inbox: processing failed', row.id, err);
    await env.DB.prepare("UPDATE inbox SET status = 'failed', note = ? WHERE id = ? AND status = 'new'")
      .bind('Something went wrong reading this email. Try again from the Inbox.', row.id)
      .run();
  }
}

/** The user an address belongs to: their login email, or an extra address in INBOX_SENDERS. */
async function senderUser(env, address) {
  if (!address) return null;
  const byLogin = await env.DB.prepare('SELECT id, name, email FROM users WHERE lower(email) = ?').bind(address).first();
  if (byLogin) return byLogin;
  for (const part of String(env.INBOX_SENDERS || '').split(',')) {
    const [addr, id] = part.split('=').map((s) => s.trim().toLowerCase());
    if (addr && addr === address && Number(id) > 0) {
      return env.DB.prepare('SELECT id, name, email FROM users WHERE id = ?').bind(Number(id)).first();
    }
  }
  return null;
}

/**
 * Email Routing checks DMARC and prepends its own Authentication-Results header. Headers.get joins
 * repeats with ", ", so Cloudflare's is the first part; anything after it came from the sender.
 */
function dmarcPassed(headers) {
  const all = headers.get('authentication-results') || '';
  const first = all.split(/,\s*(?=[a-z0-9.-]+\s*;)/i)[0].trim();
  return /^mx\.cloudflare\.net\s*;/i.test(first) && /\bdmarc=pass\b/i.test(first);
}

/** The email as plain text: the HTML (keeps receipt tables readable) or else the text part. */
function emailText(email) {
  const text = email.html ? htmlToText(email.html) : String(email.text || '');
  return text.trim() || String(email.text || '').trim();
}

const ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', rarr: '→', larr: '←',
  bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”',
  ldquo: '“', eacute: 'é', egrave: 'è', aacute: 'á', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ',
  uuml: 'ü', ouml: 'ö', auml: 'ä', ccedil: 'ç', euro: '€', pound: '£', yen: '¥', cent: '¢', times: '×', zwnj: '',
};
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}
export function htmlToText(html) {
  const s = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section|article|header|footer|blockquote)\s*>/gi, '\n')
    .replace(/<\/(td|th)\s*>/gi, ' | ')
    .replace(/<img\b[^>]*?\balt\s*=\s*"([^"]*)"[^>]*>/gi, ' $1 ')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(s)
    .split('\n')
    .map((l) => l.replace(/[ \t ​‌‍﻿]+/g, ' ').replace(/(\|\s*){2,}/g, '| ').replace(/^\s*\|\s*|\s*\|\s*$/g, '').trim())
    .filter(Boolean)
    .join('\n');
}

// ---------------------------------------------------------------------------------------------
// Reading (Claude)
// ---------------------------------------------------------------------------------------------

const str = (description) => ({ type: 'string', description });
const amount = (description) => str(`${description} A plain number like "642.20", or "" when not shown.`);
const obj = (properties, description) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties, ...(description ? { description } : {}) });

// Kept flat and free of optional/nullable fields: a strict schema compiles to a grammar, and nullable
// unions make it too large. Missing values come back as "" (and amounts as strings), tidied in tidyRead().
const SCHEMA = obj({
  kind: { type: 'string', enum: ['flight', 'hotel', 'rental_car', 'cruise', 'other'] },
  action: {
    type: 'string',
    enum: ['booking', 'change', 'cancellation', 'payment', 'other'],
    description: 'booking: a confirmation or receipt. change: a schedule change or rebooking. payment: a payment or balance update. other: anything else.',
  },
  summary: str('One short line a person would recognise, e.g. "United ABC123: IAH–FLL Jan 27, FLL–IAH Feb 11, $510.06".'),
  vendor: str('The airline, hotel, rental car company or cruise line.'),
  confirmation: str('Confirmation number / record locator / booking number, or "".'),
  cancellation_number: str('Cancellation number if this is a cancellation, or "".'),
  travelers: { type: 'array', description: 'Everyone on the booking, as "First Last".', items: { type: 'string' } },
  price: obj(
    {
      total: amount('Grand total charged for the whole booking (all travelers), in the currency shown. For award tickets, the cash taxes/fees.'),
      per_person: amount('Total per traveler, when shown.'),
      currency: str('ISO code, e.g. USD, or "".'),
      paid_with: { type: 'string', enum: ['cash', 'points', 'unknown'] },
      points: amount('Miles or points spent.'),
      is_final: { type: 'boolean', description: 'False for deposits, partial payments, holds and quotes.' },
    },
    'All "" when the email shows no price.',
  ),
  flights: {
    type: 'array',
    description: 'Every flight on the booking, in order. For a change, the new itinerary plus removed flights marked cancelled. Empty unless kind is flight.',
    items: obj({
      date: str('Departure date YYYY-MM-DD.'),
      flight_number: str('Airline code + number, no space, e.g. UA1234.'),
      from: str('Departure airport, 3-letter IATA code.'),
      to: str('Arrival airport, 3-letter IATA code.'),
      depart_time: str('HH:MM 24-hour local time, or "".'),
      arrive_time: str('HH:MM 24-hour local time, or "".'),
      arrive_date: str('Arrival date YYYY-MM-DD when it differs from the departure date, else "".'),
      cabin: str('Cabin as printed, e.g. "United Economy", or "".'),
      fare_class: str('Booking class letter(s), e.g. "K", or "".'),
      seats: str('Seats on this flight, e.g. "23A, 23B", or "".'),
      status: { type: 'string', enum: ['active', 'cancelled'] },
    }),
  },
  accruals: {
    type: 'array',
    description: 'Earnings per traveler per flight when the email lists them (United receipts do). Empty otherwise.',
    items: obj({ traveler: str('"First Last"'), flight_number: str('e.g. UA1234'), date: str('YYYY-MM-DD'), pqp: amount('PQP.'), pqf: amount('PQF.'), miles: amount('Award miles.') }),
  },
  stay: obj(
    {
      name: str('Hotel name, or rental car company.'),
      address: str('Hotel street address, or "".'),
      city: str('City of the hotel or the car pick-up.'),
      start: str('Check-in or pick-up date YYYY-MM-DD.'),
      end: str('Check-out or drop-off date YYYY-MM-DD.'),
    },
    'For kind hotel or rental_car; all "" otherwise.',
  ),
  cruise: obj(
    {
      line: str('Cruise line.'),
      ship: str('Ship name without the line, e.g. "Liberty of the Seas".'),
      sail_date: str('YYYY-MM-DD'),
      end_date: str('YYYY-MM-DD'),
      embark_port: str('City'),
      disembark_port: str('City'),
      cabin_class: str('e.g. "Balcony"'),
      cabin_number: str('Stateroom number'),
      amount_owed: amount('Balance still owed ("0" when paid in full).'),
      payment_due: str('Final payment date YYYY-MM-DD, or "".'),
    },
    'For kind cruise; all "" otherwise.',
  ),
  notes: str('Anything important that did not fit above, or "".'),
});

/** "642.20" / "1,184" / "" -> number or null. */
const toNum = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};
/** Turns the flat reading into the shape the planner uses: numbers or null, and hotel/car/cruise or null. */
export function tidyRead(r) {
  const p = r.price || {};
  const price = { total: toNum(p.total), per_person: toNum(p.per_person), currency: up(p.currency) || 'USD', paid_with: p.paid_with || 'unknown', points: toNum(p.points), is_final: p.is_final !== false };
  const s = r.stay || {};
  const c = r.cruise || {};
  return {
    ...r,
    price: price.total == null && price.per_person == null && price.points == null ? null : price,
    accruals: (r.accruals || []).map((a) => ({ ...a, pqp: toNum(a.pqp), pqf: toNum(a.pqf), miles: toNum(a.miles) })),
    hotel: r.kind === 'hotel' ? { name: s.name, address: s.address, city: s.city, check_in: s.start, check_out: s.end } : null,
    car: r.kind === 'rental_car' ? { company: s.name, pickup_place: s.city, pickup_date: s.start, dropoff_date: s.end } : null,
    cruise: r.kind === 'cruise' ? { ...c, amount_owed: toNum(c.amount_owed) } : null,
  };
}

const SYSTEM = `You read travel emails that were forwarded to a trip-planning app: airline, hotel, rental car and cruise confirmations, receipts, schedule changes, payments and cancellations. Report what the email says, in the JSON format given.

- Only report what the email states. Use "" or null when it isn't there; never guess a price, time, seat or date.
- A forwarded email has the forwarder's note and headers on top; the booking is the original message below them.
- Dates as YYYY-MM-DD. When a date has no year, use the email's sent date: the first such date on or after it.
- Times as HH:MM, 24-hour, local time.
- Flight numbers as airline code + number with no space (UA1234). Airports as 3-letter IATA codes.
- For a schedule change or rebooking, list the new itinerary, and list flights that were removed with status "cancelled".
- Travelers as "First Last"; receipts often print LAST/FIRST MIDDLE.
- price.total is the grand total charged for the whole booking, for all travelers. For award tickets set paid_with "points", points to the miles used, and total to the cash taxes and fees.
- United receipts have a table for each traveler with award miles, PQP and PQF per flight: give one accruals row per traveler per flight.
- kind "other" and action "other" when the email isn't about one specific travel booking (marketing, a newsletter, a general notice).`;

async function readEmail(env, body, pdfs) {
  if (!env.ANTHROPIC_API_KEY) throw new Error("Reading emails isn't set up (ANTHROPIC_API_KEY).");
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const content = [
    ...pdfs.map((p) => ({ type: 'document', title: p.filename, source: { type: 'base64', media_type: 'application/pdf', data: p.data } })),
    { type: 'text', text: `${pdfs.length ? `The email had ${pdfs.length} PDF attachment(s), above.\n\n` : ''}${body}` },
  ];
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    // If a safety check declines, the API retries the same request on a fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content }],
  });
  if (response.stop_reason === 'refusal') throw new Error('The email could not be read.');
  if (response.stop_reason === 'max_tokens') throw new Error('The email was too long to read in one go.');
  // Opus 5.6 can stop without matching the schema; what came back is then unusable.
  if (response.stop_reason === 'schema_enforcement_failed') throw new Error('The email could not be read completely. Try again.');
  // After a refusal fallback, the answer is the last text block (earlier ones can hold a cut-off attempt).
  const out = response.content.filter((b) => b.type === 'text').at(-1)?.text;
  if (!out) throw new Error('Nothing came back from reading the email.');
  return tidyRead(JSON.parse(out));
}

// ---------------------------------------------------------------------------------------------
// Matching: what the email means for the trips
// ---------------------------------------------------------------------------------------------

const up = (s) => String(s ?? '').trim().toUpperCase();
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''));
const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s ?? ''));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d) => (isDate(d) ? `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}` : d || '?');
const AIRLINES = { UA: 'United', AA: 'American', DL: 'Delta', WN: 'Southwest', AS: 'Alaska', B6: 'JetBlue', AM: 'Aeromexico', AC: 'Air Canada', NH: 'ANA', JL: 'Japan Airlines', LH: 'Lufthansa', BA: 'British Airways', AF: 'Air France', KL: 'KLM', CM: 'Copa', Y4: 'Volaris', VB: 'Viva Aerobus', F9: 'Frontier', NK: 'Spirit' };

/** "UA 0020" / "20" -> { code: 'UA'|null, n: '20' }. */
function flightParts(s) {
  const m = up(s).replace(/\s+/g, '').match(/^([A-Z][A-Z0-9]|[0-9][A-Z])?0*(\d{1,4})$/);
  return m ? { code: m[1] || null, n: m[2] } : null;
}
function sameFlight(entry, fn) {
  const a = flightParts(entry.flight_number);
  const b = flightParts(fn);
  if (!a || !b || a.n !== b.n) return false;
  if (a.code && b.code) return a.code === b.code;
  const name = String(entry.provider || '').toLowerCase();
  return !name || !b.code || name.startsWith(String(AIRLINES[b.code] || '').toLowerCase().split(' ')[0]);
}

const STOP = new Set(['the', 'hotel', 'hotels', 'inn', 'suites', 'resort', 'and', 'by', 'at', 'of', '&', 'a', 'rent', 'car', 'rental', 'cruise', 'line', 'cruises', 'international']);
const words = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));
function similarName(a, b) {
  const wa = words(a);
  const wb = new Set(words(b));
  if (!wa.length || !wb.size) return false;
  const shared = wa.filter((w) => wb.has(w)).length;
  return shared >= Math.min(2, wa.length, wb.size);
}

const SYMBOL = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', CAD: 'C$', AUD: 'A$', MXN: 'MX$' };
function money(n, currency = 'USD') {
  const c = up(currency) || 'USD';
  const whole = c === 'JPY' || Number.isInteger(n);
  const v = Number(n).toLocaleString('en-US', whole ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return SYMBOL[c] ? `${SYMBOL[c]}${v}` : `${c} ${v}`;
}
const amountOf = (text) => {
  const m = String(text ?? '').replace(/,/g, '').match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
};
/** The price as the app writes it: "$510.06", "110,000 miles + $5.60", "45,000 points". */
function priceText(p, travelers, { pointsWord = 'points' } = {}) {
  if (!p) return null;
  const total = p.total ?? (p.per_person != null && travelers ? p.per_person * travelers : null);
  if (p.paid_with === 'points' || p.points) {
    if (!p.points) return null;
    const pts = `${Number(p.points).toLocaleString('en-US')} ${pointsWord}`;
    return total ? `${pts} + ${money(total, p.currency)}` : pts;
  }
  return total != null ? money(total, p.currency) : null;
}
const paidWith = (p) => (p?.paid_with === 'points' || p?.points ? 'points' : p && (p.total != null || p.per_person != null) ? 'cash' : null);
function cabinOf(text) {
  const s = String(text ?? '').toLowerCase();
  if (!s) return null;
  if (/first|business|polaris|upper class|suite|premium cabin|domestic first/.test(s) && !/premium (plus|economy|select)/.test(s)) return 'front';
  if (/premium (plus|economy|select)|premium$/.test(s)) return 'premium_economy';
  return /econom|coach|main|basic/.test(s) ? 'economy' : null;
}
/** Travelers named on the email -> app user ids ("JONATHAN" on a ticket matches a user named "Jon"). */
function userIds(names, users) {
  const ids = [];
  for (const name of names || []) {
    const first = words(name)[0];
    if (!first) continue;
    const u = users.find((x) => {
      const f = words(x.name)[0];
      return f && (f.startsWith(first) || first.startsWith(f) || f.slice(0, 3) === first.slice(0, 3));
    });
    if (u && !ids.includes(u.id)) ids.push(u.id);
  }
  return ids;
}

async function loadState(env) {
  const [trips, items, entries, bookings, users] = await env.DB.batch([
    env.DB.prepare('SELECT id, title, start_date, end_date, is_cruise FROM trips'),
    env.DB.prepare('SELECT id, trip_id, type FROM items'),
    env.DB.prepare('SELECT e.*, i.type, i.trip_id FROM entries e JOIN items i ON i.id = e.item_id'),
    env.DB.prepare('SELECT item_id, pnr, paid_with, price_paid, cabin, fare_class, plus_points, travelers, who FROM flight_bookings'),
    env.DB.prepare('SELECT id, name FROM users ORDER BY id'),
  ]);
  return { trips: trips.results, items: items.results, entries: entries.results, bookings: bookings.results, users: users.results };
}

/** The trip whose dates cover [start, end] (a day's slack each side); null if none or several. */
function tripForDates(st, start, end = start) {
  if (!isDate(start)) return null;
  const hits = st.trips.filter((t) => t.start_date && addDays(t.start_date, -2) <= start && (t.end_date || t.start_date) >= addDays(end || start, -2));
  if (hits.length === 1) return hits[0];
  const inside = hits.filter((t) => t.start_date <= start && (t.end_date || t.start_date) >= start);
  return inside.length === 1 ? inside[0] : null;
}
const itemOf = (st, trip, type) => (trip ? st.items.find((i) => i.trip_id === trip.id && i.type === type) : null);
const tripById = (st, id) => st.trips.find((t) => t.id === id) || null;

/**
 * Builds the plan: { trip_id, needs_trip, ops: [...], notes: [...] }. Each op has a stable key, so a
 * plan rebuilt later (after the user picks a trip, or when approving) lines up with what was shown.
 * Ops: fill (auto), update, add, cancel, booking, accruals.
 */
export async function buildPlan(env, ex, { tripId = null } = {}) {
  const st = await loadState(env);
  const forced = tripId ? tripById(st, tripId) : null;
  const plan = { trip_id: null, needs_trip: false, ops: [], notes: [] };
  if (!ex || ex.kind === 'other') {
    plan.notes.push("This didn't look like a booking for a flight, hotel, rental car or cruise.");
    return plan;
  }
  if (ex.kind === 'flight') planFlights(ex, st, forced, plan);
  else if (ex.kind === 'cruise') planCruise(ex, st, forced, plan);
  else planStay(ex, st, forced, plan, ex.kind);
  if (!plan.ops.length && !plan.notes.length && !plan.needs_trip) plan.notes.push('Everything in this email is already in the app.');
  return plan;
}

const ORDER = { add: 0, update: 1, fill: 2, booking: 3, accruals: 4, cancel: 5 };
const push = (plan, op) => {
  plan.ops.push({ checked: true, done: false, ...op });
  plan.ops.sort((a, b) => ORDER[a.type] - ORDER[b.type]);
};

/** Fields that are filled (were empty) vs changed (had another value), with a label part for each. */
function diff(entry, wanted, labels) {
  const fill = {};
  const change = {};
  const parts = [];
  for (const [k, v] of Object.entries(wanted)) {
    if (v === null || v === undefined || v === '') continue;
    const cur = entry[k];
    const same = typeof v === 'number' || /^(price|amount_owed)$/.test(k) ? amountOf(cur) === amountOf(v) && amountOf(v) !== null : up(cur) === up(v);
    if (same) continue;
    if (cur === null || cur === undefined || cur === '') {
      fill[k] = v;
      parts.push(`${labels[k] || k} ${labels.show?.(k, v) ?? v}`);
    } else {
      change[k] = v;
      parts.push(`${labels[k] || k} ${labels.show?.(k, cur) ?? cur} → ${labels.show?.(k, v) ?? v}`);
    }
  }
  return { fill, change, parts };
}

function planFlights(ex, st, forced, plan) {
  const pnr = up(ex.confirmation);
  const legs = (ex.flights || []).filter((f) => isDate(f.date) && flightParts(f.flight_number));
  const air = st.entries.filter((e) => e.type === 'airfare');
  const matched = legs.map((f) => ({ f, e: air.find((e) => e.start_date === f.date && sameFlight(e, f.flight_number)) || null }));
  const samePnr = pnr ? air.filter((e) => up(e.pnr) === pnr) : [];
  const known = matched.find((m) => m.e)?.e || samePnr[0];
  const trip = forced || (known && tripById(st, known.trip_id)) || tripForDates(st, legs[0]?.date, legs.at(-1)?.arrive_date || legs.at(-1)?.date);
  plan.trip_id = trip?.id ?? null;
  const reason = `Cancelled by ${ex.vendor || 'the airline'} (from a forwarded email)`;
  const legName = (f, e) => `${up(f?.flight_number || e.flight_number)} ${day(f?.date || e.start_date)}${f?.from && f?.to ? ` ${f.from}→${f.to}` : ''}`;

  if (ex.action === 'cancellation') {
    const targets = new Map();
    for (const m of matched) if (m.e) targets.set(m.e.id, { e: m.e, f: m.f });
    if (!legs.length) for (const e of samePnr) targets.set(e.id, { e, f: null });
    for (const { e, f } of targets.values()) {
      push(plan, { key: `cancel:${e.id}`, type: 'cancel', auto: false, entry_id: e.id, reason, cancellation_number: up(ex.cancellation_number) || null, label: `Cancel ${legName(f, e)}` });
    }
    if (!targets.size) plan.notes.push("Couldn't find these flights in the app, so there was nothing to cancel.");
    return;
  }

  const labels = { pnr: 'confirmation', seat: 'seat', depart_time: 'departs', arrive_time: 'arrives', end_date: 'arrives', from_place: 'from', to_place: 'to', status: '', show: (k, v) => (k === 'status' ? (v === 'booked' ? 'booked' : 'to book') : k === 'end_date' ? day(v) : v) };
  const newLegs = [];
  for (const { f, e } of matched) {
    if (f.status === 'cancelled') {
      if (e) push(plan, { key: `cancel:${e.id}`, type: 'cancel', auto: false, entry_id: e.id, reason, cancellation_number: null, label: `Remove ${legName(f, e)} (no longer on the booking)` });
      continue;
    }
    const wanted = {
      pnr: pnr || null,
      seat: f.seats || null,
      depart_time: isTime(f.depart_time) ? f.depart_time : null,
      arrive_time: isTime(f.arrive_time) ? f.arrive_time : null,
      end_date: isDate(f.arrive_date) && f.arrive_date !== f.date ? f.arrive_date : null,
      from_place: f.from || null,
      to_place: f.to || null,
    };
    if (e) {
      if (e.status !== 'booked') wanted.status = 'booked';
      const { fill, change, parts } = diff(e, wanted, labels);
      if (!parts.length) continue;
      const fields = { ...fill, ...change };
      const scheduleChange = ['depart_time', 'arrive_time', 'end_date'].some((k) => k in change);
      if (Object.keys(change).length) {
        push(plan, { key: `update:${e.id}`, type: 'update', auto: false, entry_id: e.id, fields, label: `${scheduleChange ? 'Schedule change' : 'Update'} ${legName(f, e)}: ${parts.join(', ')}` });
      } else {
        push(plan, { key: `fill:${e.id}`, type: 'fill', auto: true, entry_id: e.id, fields, label: `Fill in ${legName(f, e)}: ${parts.join(', ')}` });
      }
    } else {
      const code = flightParts(f.flight_number).code;
      const key = `add:flight:${up(f.flight_number)}:${f.date}`;
      newLegs.push({ f, key });
      push(plan, {
        key, type: 'add', auto: false, entry_type: 'airfare', needs_trip: true,
        fields: {
          status: 'booked', start_date: f.date, end_date: wanted.end_date, flight_number: up(f.flight_number).replace(/\s+/g, ''),
          provider: (code && AIRLINES[code]) || ex.vendor || null, from_place: f.from || null, to_place: f.to || null,
          pnr: pnr || null, seat: f.seats || null, depart_time: wanted.depart_time, arrive_time: wanted.arrive_time,
        },
        label: `Add ${legName(f)}${wanted.depart_time ? ` at ${wanted.depart_time}` : ''}`,
      });
    }
  }

  if (ex.action === 'change' && samePnr.length) {
    const kept = new Set(matched.filter((m) => m.e).map((m) => m.e.id));
    const today = new Date().toISOString().slice(0, 10);
    for (const e of samePnr) {
      if (kept.has(e.id) || (e.start_date && e.start_date < today)) continue;
      push(plan, { key: `cancel:${e.id}`, type: 'cancel', auto: false, checked: false, entry_id: e.id, reason: 'Rebooked (from a forwarded email)', cancellation_number: null, label: `${legName(null, e)} isn't in this email. Remove it?` });
    }
  }

  // Booking details (price paid, cabin, fare class, travelers) for the confirmation #.
  const active = matched.filter((m) => m.f.status !== 'cancelled');
  const itemId = active.find((m) => m.e)?.e.item_id || itemOf(st, trip, 'airfare')?.id || null;
  if (pnr && active.length) {
    const travelers = ex.travelers?.length || null;
    const existing = st.bookings.find((b) => b.item_id === itemId && up(b.pnr) === pnr) || null;
    const fareClass = up(active[0].f.fare_class).slice(0, 4) || null;
    const wanted = {
      price_paid: ex.price?.is_final === false ? null : priceText(ex.price, travelers, { pointsWord: 'miles' }),
      paid_with: paidWith(ex.price),
      cabin: cabinOf(active.map((m) => m.f.cabin).find(Boolean)),
      fare_class: fareClass,
      travelers: travelers,
    };
    const who = userIds(ex.travelers, st.users);
    const show = (k, v) => (k === 'cabin' ? { economy: 'Economy', premium_economy: 'Premium economy', front: 'Business/First' }[v] || v : v);
    const { fill, change, parts } = diff(existing || {}, wanted, { price_paid: 'price', paid_with: 'paid with', cabin: 'cabin', fare_class: 'fare class', travelers: 'travelers', show });
    // A booking saved before travelers was asked defaults to 2: the receipt's count just fills it in.
    if ('travelers' in change && !Object.keys(change).some((k) => k !== 'travelers')) {
      fill.travelers = change.travelers;
      delete change.travelers;
    }
    const whoNew = !existing?.who && who.length === (ex.travelers?.length || 0) && who.length > 0;
    if (parts.length || whoNew) {
      const merged = {
        pnr,
        paid_with: existing?.paid_with ?? null,
        price_paid: existing?.price_paid ?? null,
        cabin: existing?.cabin ?? null,
        fare_class: existing?.fare_class ?? null,
        plus_points: !!existing?.plus_points,
        travelers: existing?.travelers ?? 2,
        who: existing?.who ? String(existing.who).split(',').map(Number) : null,
        ...fill,
        ...change,
      };
      if (whoNew) merged.who = who;
      if (merged.fare_class === 'PZ') merged.plus_points = true;
      const auto = !newLegs.length && !Object.keys(change).length && !!itemId;
      if (whoNew) parts.push(`who's on it: ${st.users.filter((u) => who.includes(u.id)).map((u) => u.name).join(', ')}`);
      push(plan, { key: `booking:${pnr}`, type: 'booking', auto, item_id: itemId, needs_trip: !itemId, booking: merged, label: `Booking ${pnr}: ${parts.join(', ')}` });
    }
  }

  // PQP / PQF / miles per traveler per flight.
  const rows = [];
  for (const a of ex.accruals || []) {
    const leg = active.find((m) => sameFlightNo(m.f.flight_number, a.flight_number) && (!isDate(a.date) || a.date === m.f.date));
    const [userId] = userIds([a.traveler], st.users);
    if (!leg || !userId || (a.pqp == null && a.pqf == null && a.miles == null)) continue;
    rows.push({ entry_id: leg.e?.id ?? null, add_key: leg.e ? null : newLegs.find((n) => n.f === leg.f)?.key, user_id: userId, pqp: a.pqp ?? 0, pqf: a.pqf ?? 0, miles: a.miles ?? null, flight: `${up(leg.f.flight_number)} ${day(leg.f.date)}` });
  }
  if (rows.length) {
    const forExisting = rows.filter((r) => r.entry_id);
    const forNew = rows.filter((r) => !r.entry_id);
    if (forExisting.length) push(plan, { key: 'accruals:existing', type: 'accruals', auto: true, rows: forExisting, label: accrualLabel(forExisting, st) });
    if (forNew.length) push(plan, { key: 'accruals:new', type: 'accruals', auto: false, needs_trip: true, rows: forNew, label: accrualLabel(forNew, st) });
  }

  if (newLegs.length && !trip) {
    plan.needs_trip = true;
    plan.notes.push(`No trip covers ${day(legs[0].date)}${legs.length > 1 ? `–${day(legs.at(-1).date)}` : ''}. Pick the trip these flights belong to.`);
  }
}
const sameFlightNo = (a, b) => {
  const x = flightParts(a);
  const y = flightParts(b);
  return !!x && !!y && x.n === y.n && (!x.code || !y.code || x.code === y.code);
};
function accrualLabel(rows, st) {
  const byUser = new Map();
  for (const r of rows) {
    const t = byUser.get(r.user_id) || { pqp: 0, pqf: 0, n: 0 };
    t.pqp += r.pqp || 0;
    t.pqf += r.pqf || 0;
    t.n++;
    byUser.set(r.user_id, t);
  }
  const who = [...byUser].map(([id, t]) => `${st.users.find((u) => u.id === id)?.name || 'Traveler'} ${t.pqp.toLocaleString('en-US')} PQP / ${t.pqf} PQF`);
  return `Status earnings on ${new Set(rows.map((r) => r.flight)).size} flight(s): ${who.join(' · ')}`;
}

/** Hotels and rental cars. */
function planStay(ex, st, forced, plan, kind) {
  const type = kind === 'hotel' ? 'hotel' : 'rental_car';
  const noun = type === 'hotel' ? 'stay' : 'rental';
  const s = type === 'hotel' ? ex.hotel : ex.car;
  const name = type === 'hotel' ? s?.name : s?.company;
  const start = type === 'hotel' ? s?.check_in : s?.pickup_date;
  const end = type === 'hotel' ? s?.check_out : s?.dropoff_date;
  if (!s || !isDate(start)) {
    plan.notes.push(`Couldn't find the ${type === 'hotel' ? 'check-in date' : 'pick-up date'} in this email.`);
    return;
  }
  const endOr = isDate(end) ? end : addDays(start, 1);
  const overlaps = (e) => e.start_date && e.start_date < endOr && (e.end_date || addDays(e.start_date, 1)) > start;
  const pool = st.entries.filter((e) => e.type === type && overlaps(e));
  const trip0 = forced || tripForDates(st, start, endOr);
  const e =
    pool.find((x) => x.provider && similarName(name || ex.vendor, x.provider)) ||
    pool.find((x) => x.status === 'not_booked' && (!trip0 || x.trip_id === trip0.id)) ||
    undatedPlaceholder(st, type, trip0) ||
    null;
  const trip = forced || (e && tripById(st, e.trip_id)) || trip0;
  plan.trip_id = trip?.id ?? null;
  const title = `${name || ex.vendor || (type === 'hotel' ? 'Hotel' : 'Rental car')} ${day(start)}${isDate(end) ? `–${day(end)}` : ''}`;

  if (ex.action === 'cancellation') {
    if (e) push(plan, { key: `cancel:${e.id}`, type: 'cancel', auto: false, entry_id: e.id, reason: `Cancelled with ${ex.vendor || name || 'the provider'} (from a forwarded email)`, cancellation_number: up(ex.cancellation_number) || null, label: `Cancel ${title}` });
    else plan.notes.push(`Couldn't find this ${noun} in the app, so there was nothing to cancel.`);
    return;
  }
  // Hotels and cars are often priced as an estimate paid at the counter: that's still the cost to record.
  const price = priceText(ex.price, null);
  const wanted = {
    provider: name || ex.vendor || null,
    start_date: start,
    end_date: isDate(end) ? end : null,
    price,
    ...(type === 'hotel' ? { address: s.address || null, paid_with: paidWith(ex.price) } : {}),
  };
  if (e) {
    if (e.status !== 'booked') wanted.status = 'booked';
    const labels = { provider: '', start_date: 'from', end_date: 'to', price: 'price', address: 'address', paid_with: 'paid with', status: '', show: (k, v) => (k === 'status' ? 'booked' : /_date$/.test(k) ? day(v) : v) };
    const { fill, change, parts } = diff(e, wanted, labels);
    if (!parts.length) return;
    const fields = { ...fill, ...change };
    if (Object.keys(change).length) push(plan, { key: `update:${e.id}`, type: 'update', auto: false, entry_id: e.id, fields, label: `Update ${title}: ${parts.join(', ')}` });
    else push(plan, { key: `fill:${e.id}`, type: 'fill', auto: true, entry_id: e.id, fields, label: `Fill in ${title}: ${parts.join(', ')}` });
    return;
  }
  const fields = { status: 'booked', ...wanted };
  if (type === 'hotel') fields.to_place = s.city || null;
  push(plan, { key: `add:${type}:${start}`, type: 'add', auto: false, entry_type: type, needs_trip: true, fields, label: `Add ${title}${price ? `, ${price}` : ''}` });
  if (!trip) {
    plan.needs_trip = true;
    plan.notes.push(`No trip covers ${day(start)}. Pick the trip this ${noun} belongs to.`);
  }
}

/** A trip's one hotel/car still to book with no dates yet ("Hotel near Sapporo"), if there's exactly one. */
function undatedPlaceholder(st, type, trip) {
  if (!trip) return null;
  const list = st.entries.filter((x) => x.type === type && x.trip_id === trip.id && x.status === 'not_booked' && !x.start_date);
  return list.length === 1 ? list[0] : null;
}

function planCruise(ex, st, forced, plan) {
  const c = ex.cruise;
  if (!c || !isDate(c.sail_date)) {
    plan.notes.push("Couldn't find the sail date in this email.");
    return;
  }
  const pnr = up(ex.confirmation);
  const sailings = st.entries.filter((e) => e.type === 'cruise');
  const e =
    (pnr && sailings.find((x) => up(x.pnr) === pnr)) ||
    sailings.find((x) => x.start_date === c.sail_date && (!x.ship || similarName(c.ship, x.ship))) ||
    null;
  const trip = forced || (e && tripById(st, e.trip_id)) || tripForDates(st, c.sail_date, c.end_date);
  plan.trip_id = trip?.id ?? null;
  const title = `${c.ship || ex.vendor || 'Sailing'} ${day(c.sail_date)}`;
  if (ex.action === 'cancellation') {
    if (e) push(plan, { key: `cancel:${e.id}`, type: 'cancel', auto: false, entry_id: e.id, reason: `Cancelled with ${ex.vendor || c.line || 'the cruise line'} (from a forwarded email)`, cancellation_number: up(ex.cancellation_number) || null, label: `Cancel ${title}` });
    else plan.notes.push("Couldn't find this sailing in the app, so there was nothing to cancel.");
    return;
  }
  const price = ex.price?.is_final === false ? null : priceText(ex.price, null);
  const wanted = {
    provider: c.line || ex.vendor || null,
    ship: c.ship || null,
    start_date: c.sail_date,
    end_date: isDate(c.end_date) ? c.end_date : null,
    from_place: c.embark_port || null,
    to_place: c.disembark_port || null,
    pnr: pnr || null,
    cabin_class: c.cabin_class || null,
    cabin_number: c.cabin_number || null,
    price,
    amount_owed: c.amount_owed != null ? money(c.amount_owed, ex.price?.currency) : null,
    payment_due: isDate(c.payment_due) ? c.payment_due : null,
  };
  if (e) {
    if (e.status !== 'booked') wanted.status = 'booked';
    // Port names are typed by hand ("Galveston" vs "Galveston, Texas"): only fill them when empty.
    for (const k of ['provider', 'ship', 'from_place', 'to_place']) if (e[k]) delete wanted[k];
    const labels = { ship: 'ship', start_date: 'sails', end_date: 'returns', from_place: 'from', to_place: 'to', pnr: 'booking', cabin_class: 'cabin', cabin_number: 'room', price: 'price', amount_owed: 'owed', payment_due: 'payment due', provider: 'line', status: '', show: (k, v) => (k === 'status' ? 'booked' : /_date$|payment_due/.test(k) ? day(v) : v) };
    const { fill, change, parts } = diff(e, wanted, labels);
    if (!parts.length) return;
    const fields = { ...fill, ...change };
    if (Object.keys(change).length) push(plan, { key: `update:${e.id}`, type: 'update', auto: false, entry_id: e.id, fields, label: `Update ${title}: ${parts.join(', ')}` });
    else push(plan, { key: `fill:${e.id}`, type: 'fill', auto: true, entry_id: e.id, fields, label: `Fill in ${title}: ${parts.join(', ')}` });
    return;
  }
  const item = itemOf(st, trip, 'cruise');
  if (trip && !item) plan.notes.push(`${trip.title} isn't marked as a cruise trip. Tick "This is a cruise" on it first.`);
  push(plan, { key: `add:cruise:${c.sail_date}`, type: 'add', auto: false, entry_type: 'cruise', needs_trip: true, fields: { status: 'booked', ...wanted }, label: `Add ${title}${price ? `, ${price}` : ''}` });
  if (!trip) {
    plan.needs_trip = true;
    plan.notes.push(`No trip covers ${day(c.sail_date)}. Pick the trip this sailing belongs to.`);
  }
}

// ---------------------------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------------------------

/** Applies the ops whose keys are listed, in plan order. Marks each done or records its error. */
async function runOps(env, plan, keys, user) {
  const st = await loadState(env);
  const trip = plan.trip_id ? tripById(st, plan.trip_id) : null;
  const created = new Map(); // add key -> new entry id
  for (const op of plan.ops) {
    if (op.done || !keys.includes(op.key)) continue;
    try {
      let res = { status: 200 };
      if (op.type === 'fill' || op.type === 'update') {
        const row = await env.DB.prepare('SELECT * FROM entries WHERE id = ?').bind(op.entry_id).first();
        if (!row) throw new Error('That booking is no longer in the app.');
        res = await updateEntry(env, op.entry_id, { ...row, ...op.fields }, user);
      } else if (op.type === 'add') {
        const item = itemOf(st, trip, op.entry_type);
        if (!item) throw new Error(trip ? `${trip.title} has no ${op.entry_type === 'cruise' ? 'Cruise' : 'matching'} section.` : 'Pick a trip first.');
        res = await createEntry(env, item.id, op.fields, user);
        if (res.status < 300) created.set(op.key, res.data.id);
      } else if (op.type === 'cancel') {
        res = await cancelEntry(env, op.entry_id, { reason: op.reason, cancellation_number: op.cancellation_number }, user);
      } else if (op.type === 'booking') {
        const itemId = op.item_id || itemOf(st, trip, 'airfare')?.id;
        if (!itemId) throw new Error('Pick a trip first.');
        res = await saveBooking(env, itemId, op.booking, user);
      } else if (op.type === 'accruals') {
        const stmts = [];
        for (const r of op.rows) {
          const entryId = r.entry_id || created.get(r.add_key);
          if (!entryId) continue;
          stmts.push(
            env.DB.prepare(
              `INSERT INTO flight_accruals (entry_id, user_id, pqp, pqf, miles) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (entry_id, user_id) DO UPDATE SET pqp = excluded.pqp, pqf = excluded.pqf, miles = excluded.miles`,
            ).bind(entryId, r.user_id, r.pqp, r.pqf, r.miles),
          );
        }
        if (!stmts.length) throw new Error('The flights for these earnings were not added.');
        await env.DB.batch(stmts);
      }
      if (res.status >= 300) throw new Error(res.data?.error || 'That change was refused.');
      op.done = true;
      delete op.error;
    } catch (err) {
      op.error = String(err.message || err).slice(0, 200);
    }
  }
  return plan;
}

/** Reads one saved email, plans it, applies the automatic changes, and tells the sender. */
/** extracted: a reading already made (the demo's sample emails), instead of asking Claude. */
export async function processInbox(env, id, { pdfs = [], user = null, tripId = null, extracted = null } = {}) {
  const row = await env.DB.prepare('SELECT * FROM inbox WHERE id = ?').bind(id).first();
  if (!row) return null;
  const sender = user || (row.user_id && (await env.DB.prepare('SELECT id, name, email FROM users WHERE id = ?').bind(row.user_id).first()));
  if (!sender) return null;
  let ex;
  try {
    ex = extracted || (await readEmail(env, row.body || '', pdfs));
  } catch (err) {
    console.error('inbox: reading failed', id, err);
    const note = err instanceof Anthropic.APIError ? 'The email reader is not responding right now. Try again later.' : String(err.message || err).slice(0, 300);
    await env.DB.prepare("UPDATE inbox SET status = 'failed', note = ? WHERE id = ?").bind(note, id).run();
    await notify(env, row, sender, { status: 'failed', note });
    return null;
  }
  const plan = await buildPlan(env, ex, { tripId });
  await runOps(env, plan, plan.ops.filter((o) => o.auto && !o.needs_trip).map((o) => o.key), sender);
  const waiting = plan.ops.some((o) => !o.done && o.checked !== false) || plan.needs_trip;
  const status = ex.kind === 'other' ? 'ignored' : waiting ? 'review' : 'applied';
  const note = plan.notes.join(' ') || null;
  await env.DB.prepare(
    `UPDATE inbox SET status = ?, kind = ?, summary = ?, extracted = ?, plan = ?, trip_id = ?, note = ?,
            handled_at = CASE WHEN ? = 'applied' THEN datetime('now') ELSE handled_at END
      WHERE id = ?`,
  )
    .bind(status, ex.kind, String(ex.summary || '').slice(0, 300) || null, JSON.stringify(ex), JSON.stringify(plan), plan.trip_id, note, status, id)
    .run();
  await notify(env, row, sender, { status, ex, plan, note });
  return { status, plan };
}

async function notify(env, row, sender, { status, ex, plan, note }) {
  const subject = ex?.summary || row.subject || 'your email';
  const done = (plan?.ops || []).filter((o) => o.done).map((o) => o.label);
  const waiting = (plan?.ops || []).filter((o) => !o.done && o.checked !== false).map((o) => o.label);
  const link = `${appUrl(env)}/#/inbox`;
  let title;
  let lines = [];
  if (status === 'failed') {
    title = `Couldn't read: ${row.subject}`;
    lines = [note || 'Something went wrong.', 'It is in the Inbox, where you can try again.'];
  } else if (status === 'ignored') {
    title = `No booking found: ${row.subject}`;
    lines = ["This didn't look like a booking for a flight, hotel, rental car or cruise, so nothing changed."];
  } else if (status === 'review') {
    title = `Needs a look: ${subject}`;
    lines = [...(done.length ? ['Done already:', ...done.map((l) => `• ${l}`)] : []), 'Waiting for you to approve:', ...waiting.map((l) => `• ${l}`), ...(note ? [note] : [])];
  } else {
    title = `Filed: ${subject}`;
    lines = done.length ? done.map((l) => `• ${l}`) : [note || 'Everything in this email is already in the app.'];
  }
  const text = `${lines.join('\n')}\n\nInbox: ${link}`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">${lines
    .map((l) => (l.startsWith('• ') ? `<div style="margin-left:12px">${escHtml(l)}</div>` : `<p style="margin:10px 0 4px">${escHtml(l)}</p>`))
    .join('')}<p style="margin-top:16px"><a href="${link}">Open the Inbox</a></p></div>`;
  await sendEmail(env, { to: [sender.email], subject: title.slice(0, 180), text, html });
}

// ---------------------------------------------------------------------------------------------
// API (#/inbox) and the daily retry
// ---------------------------------------------------------------------------------------------

export async function listInbox(env) {
  const { results } = await env.DB.prepare(
    `SELECT x.id, x.received_at, x.from_addr, x.subject, x.status, x.kind, x.summary, x.plan, x.trip_id, x.note, x.handled_at,
            u.name AS from_name, h.name AS handled_by_name, t.title AS trip_title
       FROM inbox x LEFT JOIN users u ON u.id = x.user_id LEFT JOIN users h ON h.id = x.handled_by
       LEFT JOIN trips t ON t.id = x.trip_id
      ORDER BY x.received_at DESC, x.id DESC LIMIT 60`,
  ).all();
  return {
    address: env.INBOX_ADDRESS || null,
    emails: results.map((r) => {
      let plan = null;
      try {
        plan = r.plan ? JSON.parse(r.plan) : null;
      } catch {}
      return { ...r, plan };
    }),
  };
}

/** Approve: rebuild the plan against today's data (with the trip picked, if any) and apply the chosen keys. */
export async function applyInbox(env, id, body, user) {
  const row = await env.DB.prepare('SELECT * FROM inbox WHERE id = ?').bind(id).first();
  if (!row) return { status: 404, data: { error: 'Email not found.' } };
  if (!row.extracted) return { status: 409, data: { error: "This email hasn't been read yet. Try reading it again." } };
  const keys = Array.isArray(body?.keys) ? body.keys.map(String) : [];
  const tripId = Number(body?.trip_id) || row.trip_id || null;
  const ex = JSON.parse(row.extracted);
  const plan = await buildPlan(env, ex, { tripId });
  await runOps(env, plan, keys, user);
  const old = row.plan ? JSON.parse(row.plan) : { ops: [] };
  const earlier = old.ops.filter((o) => o.done && !plan.ops.some((p) => p.key === o.key));
  plan.ops = [...earlier, ...plan.ops];
  const failed = plan.ops.filter((o) => keys.includes(o.key) && o.error);
  await env.DB.prepare(
    "UPDATE inbox SET status = ?, plan = ?, trip_id = ?, note = ?, handled_at = datetime('now'), handled_by = ? WHERE id = ?",
  )
    .bind(failed.length ? 'review' : 'done', JSON.stringify(plan), plan.trip_id, plan.notes.join(' ') || null, user.id, id)
    .run();
  return { status: 200, data: { ok: !failed.length, errors: failed.map((o) => `${o.label}: ${o.error}`) } };
}

/** Rebuild the plan for a chosen trip without applying anything (the trip picker). */
export async function replanInbox(env, id, body) {
  const row = await env.DB.prepare('SELECT * FROM inbox WHERE id = ?').bind(id).first();
  if (!row?.extracted) return { status: 404, data: { error: 'Email not found.' } };
  const tripId = Number(body?.trip_id) || null;
  const plan = await buildPlan(env, JSON.parse(row.extracted), { tripId });
  await env.DB.prepare('UPDATE inbox SET plan = ?, trip_id = ?, note = ? WHERE id = ?').bind(JSON.stringify(plan), plan.trip_id, plan.notes.join(' ') || null, id).run();
  return { status: 200, data: { plan } };
}

export async function dismissInbox(env, id, user) {
  const r = await env.DB.prepare("UPDATE inbox SET status = 'ignored', handled_at = datetime('now'), handled_by = ? WHERE id = ?").bind(user.id, id).run();
  return r.meta.changes ? { status: 200, data: { ok: true } } : { status: 404, data: { error: 'Email not found.' } };
}

/** Read again (after a failure, or to re-check). PDFs aren't kept, so this reads the email text only. */
export async function retryInbox(env, id) {
  const row = await env.DB.prepare('SELECT id FROM inbox WHERE id = ?').bind(id).first();
  if (!row) return { status: 404, data: { error: 'Email not found.' } };
  await env.DB.prepare("UPDATE inbox SET status = 'new', note = NULL WHERE id = ?").bind(id).run();
  const out = await processInbox(env, id, { user: null });
  return out ? { status: 200, data: { ok: true, status: out.status } } : { status: 200, data: { ok: false } };
}

/** Cron: anything stuck as 'new' (the email handler ran out of time) gets one more go. */
export async function retryStuckInbox(env) {
  const { results } = await env.DB.prepare(
    "SELECT id FROM inbox WHERE status = 'new' AND received_at < datetime('now', '-15 minutes') ORDER BY id LIMIT 5",
  ).all();
  for (const r of results) {
    try {
      await processInbox(env, r.id);
    } catch (err) {
      console.error('inbox: retry failed', r.id, err);
      await env.DB.prepare("UPDATE inbox SET status = 'failed', note = 'Could not be read. Try again from the Inbox.' WHERE id = ?").bind(r.id).run();
    }
  }
}

export async function inboxCount(env) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM inbox WHERE status IN ('review', 'failed')").first();
  return r?.n || 0;
}
