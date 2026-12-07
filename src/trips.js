// Trips + items API. The dataset is tiny (dozens of trips), so the client gets everything
// in one call and builds every view (list, Priority, Top 10) from it.

// 'cruise' (the sailings) exists only on cruise trips; the others on every trip.
import { paidAmount } from './pricecheck.js';

export const ITEM_TYPES = ['cruise', 'airfare', 'hotel', 'rental_car'];
const typesFor = (isCruise) => ITEM_TYPES.filter((t) => isCruise || t !== 'cruise');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const TRIP_COLUMNS = 'id, title, start_date, end_date, is_cruise, departure_port, cabin_class, cabin_number, sort_order';

export function optionalDate(raw) {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  return isValidDate(String(raw)) ? { value: String(raw) } : { error: 'That date is not valid.' };
}

/**
 * Validates a full trip { title, start_date, end_date, is_cruise, departure_port, cabin_class, cabin_number }.
 * Dates: both empty (undated trip), or both set with end >= start.
 */
function validateTrip(input) {
  const title = String(input.title ?? '').trim();
  if (!title) return { error: 'Give the trip a name.' };
  if (title.length > 200) return { error: 'Trip name is too long.' };

  const start = optionalDate(input.start_date);
  if (start.error) return start;
  const end = optionalDate(input.end_date);
  if (end.error) return end;
  if (start.value && !end.value) return { error: 'Add an end date too.' };
  if (end.value && !start.value) return { error: 'Add a start date too.' };
  if (start.value && end.value < start.value) return { error: 'The end date is before the start date.' };

  const isCruise = input.is_cruise === true || input.is_cruise === 1;
  const port = isCruise ? String(input.departure_port ?? '').trim() : '';
  if (port.length > 120) return { error: 'Port name is too long.' };
  const cabinClass = isCruise ? String(input.cabin_class ?? '').trim() : '';
  if (cabinClass.length > 60) return { error: 'Cabin class is too long.' };
  const cabinNumber = isCruise ? String(input.cabin_number ?? '').trim() : '';
  if (cabinNumber.length > 30) return { error: 'Room number is too long.' };

  return {
    value: {
      title,
      start_date: start.value,
      end_date: end.value,
      is_cruise: isCruise ? 1 : 0,
      departure_port: port || null,
      cabin_class: cabinClass || null,
      cabin_number: cabinNumber || null,
    },
  };
}

function toClientTrip(row) {
  return { ...row, is_cruise: !!row.is_cruise };
}

export async function listTrips(env) {
  const [trips, items, entries, checks, bookings, users, inbox] = await env.DB.batch([
    env.DB.prepare(
      `SELECT ${TRIP_COLUMNS},
              (SELECT version FROM trip_photos p WHERE p.trip_id = trips.id) AS photo_v,
              (SELECT credit FROM trip_photos p WHERE p.trip_id = trips.id) AS photo_credit,
              (SELECT credit_url FROM trip_photos p WHERE p.trip_id = trips.id) AS photo_credit_url
         FROM trips`,
    ),
    env.DB.prepare(
      `SELECT i.id, i.trip_id, i.type, i.status, i.is_priority, i.updated_at, u.name AS updated_by_name
         FROM items i LEFT JOIN users u ON u.id = i.updated_by`,
    ),
    env.DB.prepare(
      `SELECT id, item_id, from_place, to_place, provider, start_date, end_date, price, address, place_id, status, book_by, is_priority, pnr, flight_number, seat,
              ship, cabin_class, cabin_number, info, amount_owed, payment_due, depart_time, arrive_time, paid_with
         FROM entries
        ORDER BY start_date IS NULL, start_date, sort_order, id`,
    ),
    env.DB.prepare('SELECT entry_id, checked_at, alert FROM flight_checks'),
    env.DB.prepare(
      `SELECT item_id, pnr, paid_with, price_paid, cabin, fare_class, plus_points, travelers, who,
              price_checked_at, price_now, price_note, price_alert FROM flight_bookings`,
    ),
    env.DB.prepare('SELECT id, name FROM users ORDER BY id'),
    env.DB.prepare("SELECT COUNT(*) AS n FROM inbox WHERE status IN ('review', 'failed')"),
  ]);
  const checkOf = new Map(checks.results.map((c) => [c.entry_id, c]));
  const byTrip = new Map(trips.results.map((t) => [t.id, { ...toClientTrip(t), items: [] }]));
  const byItem = new Map();
  for (const it of items.results) {
    const item = { ...it, is_priority: !!it.is_priority, entries: [], bookings: [] };
    byItem.set(it.id, item);
    byTrip.get(it.trip_id)?.items.push(item);
  }
  for (const e of entries.results) {
    const c = checkOf.get(e.id);
    let alert = null;
    try {
      alert = c?.alert ? JSON.parse(c.alert) : null;
    } catch {}
    const check = c ? { checked_at: c.checked_at, alert } : null;
    byItem.get(e.item_id)?.entries.push({ ...e, is_priority: !!e.is_priority, check });
  }
  for (const b of bookings.results) {
    let priceAlert = null;
    try {
      priceAlert = b.price_alert ? JSON.parse(b.price_alert) : null;
    } catch {}
    byItem.get(b.item_id)?.bookings.push({
      ...b,
      plus_points: !!b.plus_points,
      price_alert: priceAlert,
      price_currency: paidAmount(b.price_paid)?.currency || 'USD',
      who: b.who ? b.who.split(',').map(Number).filter(Boolean) : null,
    });
  }
  for (const t of byTrip.values()) t.items.sort((a, b) => ITEM_TYPES.indexOf(a.type) - ITEM_TYPES.indexOf(b.type));
  return { trips: [...byTrip.values()], users: users.results, inbox: { waiting: inbox.results[0]?.n || 0, address: env.INBOX_ADDRESS || null } };
}

export async function createTrip(env, body, user) {
  const { value, error } = validateTrip(body ?? {});
  if (error) return { status: 400, data: { error } };

  const { next } = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM trips').first();
  const trip = await env.DB.prepare(
    `INSERT INTO trips (title, start_date, end_date, is_cruise, departure_port, cabin_class, cabin_number, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  )
    .bind(value.title, value.start_date, value.end_date, value.is_cruise, value.departure_port, value.cabin_class, value.cabin_number, next)
    .first();
  await env.DB.batch(
    typesFor(value.is_cruise).map((type) =>
      env.DB.prepare('INSERT INTO items (trip_id, type, updated_by) VALUES (?, ?, ?)').bind(trip.id, type, user.id),
    ),
  );
  return { status: 201, data: { id: trip.id } };
}

/** PATCH: merges the given fields onto the stored trip, then validates the whole thing. */
export async function updateTrip(env, id, body) {
  const existing = await env.DB.prepare(`SELECT ${TRIP_COLUMNS} FROM trips WHERE id = ?`).bind(id).first();
  if (!existing) return { status: 404, data: { error: 'Trip not found.' } };

  const merged = { ...toClientTrip(existing) };
  for (const k of ['title', 'start_date', 'end_date', 'is_cruise', 'departure_port', 'cabin_class', 'cabin_number']) {
    if (body && body[k] !== undefined) merged[k] = body[k];
  }
  const { value, error } = validateTrip(merged);
  if (error) return { status: 400, data: { error } };

  await env.DB.prepare(
    `UPDATE trips SET title = ?, start_date = ?, end_date = ?, is_cruise = ?, departure_port = ?,
                      cabin_class = ?, cabin_number = ? WHERE id = ?`,
  )
    .bind(value.title, value.start_date, value.end_date, value.is_cruise, value.departure_port, value.cabin_class, value.cabin_number, id)
    .run();
  // A trip that just became a cruise gets its Cruise section. Turning it off keeps the section and its
  // sailings (the app hides them) so nothing is lost if the box was unticked by mistake.
  if (value.is_cruise) {
    await env.DB.prepare("INSERT OR IGNORE INTO items (trip_id, type) VALUES (?, 'cruise')").bind(id).run();
  }
  return { status: 200, data: { ok: true } };
}

/** Statements that remove a trip and everything under it; the last one deletes the trip row. */
export function deleteTripStatements(env, id) {
  return [
    env.DB.prepare('DELETE FROM entries WHERE item_id IN (SELECT id FROM items WHERE trip_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM items WHERE trip_id = ?').bind(id),
    env.DB.prepare('DELETE FROM trip_photos WHERE trip_id = ?').bind(id),
    env.DB.prepare('DELETE FROM trips WHERE id = ?').bind(id),
  ];
}

export async function deleteTrip(env, id) {
  const results = await env.DB.batch(deleteTripStatements(env, id));
  const res = results[results.length - 1];
  if (!res.meta.changes) return { status: 404, data: { error: 'Trip not found.' } };
  return { status: 200, data: { ok: true } };
}
