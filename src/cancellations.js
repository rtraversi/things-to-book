// Cancellations: cancelling a trip or one booking (sailing, flight, hotel, rental car) takes it off
// the trips list and keeps a snapshot of its details, with the reason and the cancellation #,
// for the Cancelled screen. Each cancel is one D1 batch, so the copy and the removal happen together.
import { deleteTripStatements } from './trips.js';
import { syncItemStatus } from './items.js';

function validate(body) {
  const reason = String(body?.reason ?? '').trim();
  if (!reason) return { error: 'Say why it was cancelled.' };
  if (reason.length > 1000) return { error: 'The reason is too long.' };
  const number = String(body?.cancellation_number ?? '').trim().toUpperCase();
  if (number.length > 60) return { error: 'The cancellation number is too long.' };
  return { value: { reason, cancellation_number: number || null } };
}

const insert = (env, c, user) =>
  env.DB.prepare(
    `INSERT INTO cancellations (kind, trip_title, start_date, end_date, reason, cancellation_number, details, cancelled_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(c.kind, c.trip_title, c.start_date, c.end_date, c.reason, c.cancellation_number, JSON.stringify(c.details), user.id);

export async function cancelTrip(env, id, body, user) {
  const { value, error } = validate(body);
  if (error) return { status: 400, data: { error } };

  const trip = await env.DB.prepare('SELECT id, title, start_date, end_date, is_cruise FROM trips WHERE id = ?').bind(id).first();
  if (!trip) return { status: 404, data: { error: 'Trip not found.' } };
  const [items, entries, bookings] = await env.DB.batch([
    env.DB.prepare('SELECT id, type, status FROM items WHERE trip_id = ?').bind(id),
    env.DB.prepare(
      `SELECT e.* FROM entries e JOIN items i ON i.id = e.item_id WHERE i.trip_id = ?
        ORDER BY e.start_date IS NULL, e.start_date, e.sort_order, e.id`,
    ).bind(id),
    env.DB.prepare(
      `SELECT b.item_id, b.pnr, b.paid_with, b.price_paid, b.cabin, b.fare_class, b.plus_points
         FROM flight_bookings b JOIN items i ON i.id = b.item_id WHERE i.trip_id = ?`,
    ).bind(id),
  ]);
  const snapshot = {
    trip: { ...trip, is_cruise: !!trip.is_cruise },
    items: items.results
      .filter((i) => i.type !== 'cruise' || trip.is_cruise)
      .map((i) => ({
        type: i.type,
        status: i.status,
        entries: entries.results.filter((e) => e.item_id === i.id),
        bookings: bookings.results.filter((b) => b.item_id === i.id),
      })),
  };

  await env.DB.batch([
    insert(env, { kind: 'trip', trip_title: trip.title, start_date: trip.start_date, end_date: trip.end_date, ...value, details: snapshot }, user),
    ...deleteTripStatements(env, id),
  ]);
  return { status: 200, data: { ok: true } };
}

export async function cancelEntry(env, id, body, user) {
  const { value, error } = validate(body);
  if (error) return { status: 400, data: { error } };

  const entry = await env.DB.prepare(
    `SELECT e.*, i.type AS item_type, t.id AS t_id, t.title AS t_title, t.start_date AS t_start, t.end_date AS t_end, t.is_cruise AS t_cruise
       FROM entries e JOIN items i ON i.id = e.item_id JOIN trips t ON t.id = i.trip_id
      WHERE e.id = ?`,
  )
    .bind(id)
    .first();
  if (!entry) return { status: 404, data: { error: 'Booking not found.' } };
  const { item_type, t_id, t_title, t_start, t_end, t_cruise, ...row } = entry;
  const snapshot = { trip: { id: t_id, title: t_title, start_date: t_start, end_date: t_end, is_cruise: !!t_cruise }, entry: row };
  if (item_type === 'airfare' && row.pnr) {
    snapshot.booking = await env.DB.prepare(
      'SELECT pnr, paid_with, price_paid, cabin, fare_class, plus_points FROM flight_bookings WHERE item_id = ? AND pnr = ?',
    )
      .bind(row.item_id, String(row.pnr).toUpperCase())
      .first();
  }

  await env.DB.batch([
    insert(env, { kind: item_type, trip_title: t_title, start_date: row.start_date, end_date: row.end_date, ...value, details: snapshot }, user),
    env.DB.prepare('DELETE FROM entries WHERE id = ?').bind(id),
    syncItemStatus(env, row.item_id, user),
    // With its last booking cancelled, the section goes back to To book rather than staying Completed.
    env.DB.prepare(
      `UPDATE items SET status = 'not_booked', updated_at = datetime('now'), updated_by = ?2
        WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM entries WHERE item_id = ?1)`,
    ).bind(row.item_id, user.id),
  ]);
  return { status: 200, data: { ok: true } };
}

export async function listCancellations(env) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.kind, c.trip_title, c.start_date, c.end_date, c.reason, c.cancellation_number, c.details,
            c.cancelled_at, u.name AS cancelled_by_name
       FROM cancellations c LEFT JOIN users u ON u.id = c.cancelled_by
      ORDER BY c.cancelled_at DESC, c.id DESC`,
  ).all();
  return {
    cancellations: results.map((r) => {
      let details = null;
      try {
        details = JSON.parse(r.details);
      } catch {}
      return { ...r, details };
    }),
  };
}

/** Fix the reason or cancellation # afterwards (it often arrives by email later). */
export async function updateCancellation(env, id, body) {
  const { value, error } = validate(body);
  if (error) return { status: 400, data: { error } };
  const res = await env.DB.prepare('UPDATE cancellations SET reason = ?, cancellation_number = ? WHERE id = ?')
    .bind(value.reason, value.cancellation_number, id)
    .run();
  if (!res.meta.changes) return { status: 404, data: { error: 'Not found.' } };
  return { status: 200, data: { ok: true } };
}

export async function deleteCancellation(env, id) {
  const res = await env.DB.prepare('DELETE FROM cancellations WHERE id = ?').bind(id).run();
  if (!res.meta.changes) return { status: 404, data: { error: 'Not found.' } };
  return { status: 200, data: { ok: true } };
}
