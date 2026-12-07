// Item status/priority, and the detail entries under each item (flights, hotels, rental cars).
import { optionalDate } from './trips.js';

const STATUSES = ['not_booked', 'booked', 'na'];

export async function updateItem(env, id, body, user) {
  const item = await env.DB.prepare(
    'SELECT status, is_priority, (SELECT COUNT(*) FROM entries e WHERE e.item_id = items.id) AS n FROM items WHERE id = ?',
  )
    .bind(id)
    .first();
  if (!item) return { status: 404, data: { error: 'Item not found.' } };
  if (body?.status !== undefined && body.status !== item.status && item.n > 0) {
    return { status: 409, data: { error: 'This section follows its entries. Mark each one booked or to book instead.' } };
  }

  let status = item.status;
  let priority = item.is_priority;
  if (body?.status !== undefined) {
    if (!STATUSES.includes(body.status)) return { status: 400, data: { error: 'Unknown status.' } };
    status = body.status;
  }
  if (body?.is_priority !== undefined) priority = body.is_priority ? 1 : 0;
  if (status !== 'not_booked') priority = 0; // stars only mean something on things still to book

  await env.DB.prepare(
    "UPDATE items SET status = ?, is_priority = ?, updated_at = datetime('now'), updated_by = ? WHERE id = ?",
  )
    .bind(status, priority, user.id, id)
    .run();
  return { status: 200, data: { ok: true } };
}

function text(raw, max, label, { required = false } = {}) {
  const v = String(raw ?? '').trim();
  if (required && !v) return { error: `Add the ${label}.` };
  if (v.length > max) return { error: `The ${label} is too long.` };
  return { value: v || null };
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function optionalTime(raw, label) {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  const v = String(raw).slice(0, 5);
  return TIME_RE.test(v) ? { value: v } : { error: `The ${label} time is not valid.` };
}

/** Looked-up details (Find cruise info / Find flight), kept as JSON text. Null or a small object. */
function lookupInfo(raw) {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  const s = typeof raw === 'string' ? raw : JSON.stringify(raw);
  if (s.length > 20000) return { error: 'The cruise details are too long.' };
  try {
    const v = JSON.parse(s);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
  } catch {
    return { error: 'The cruise details are not valid.' };
  }
  return { value: s };
}

/** Validates an entry for the given item type. Fields that don't apply to the type are dropped. */
function validateEntry(type, input = {}, currentStatus = 'not_booked') {
  const status = input.status === undefined ? currentStatus : input.status;
  if (!ENTRY_STATUSES.includes(status)) return { error: 'Unknown status.' };
  const fields = { status };
  const bookBy = optionalDate(input.book_by);
  if (bookBy.error) return { error: 'The book-by date is not valid.' };
  fields.book_by = status === 'not_booked' ? bookBy.value : null; // a deadline only matters until it is booked
  fields.is_priority = status === 'not_booked' && (input.is_priority === true || input.is_priority === 1) ? 1 : 0;
  const take = (key, result) => {
    if (result.error) throw result.error;
    fields[key] = result.value;
  };
  try {
    // Fields only some types use; each branch below fills in its own.
    Object.assign(fields, { ship: null, cabin_class: null, cabin_number: null, info: null, amount_owed: null, payment_due: null, depart_time: null, arrive_time: null, paid_with: null });
    if (type === 'cruise') {
      take('provider', text(input.provider, 80, 'cruise line'));
      take('ship', text(input.ship, 80, 'ship'));
      take('from_place', text(input.from_place, 120, 'departure port'));
      take('to_place', text(input.to_place, 120, 'end port'));
      take('start_date', optionalDate(input.start_date));
      take('end_date', optionalDate(input.end_date));
      take('pnr', text(input.pnr, 40, 'booking number'));
      take('cabin_class', text(input.cabin_class, 60, 'cabin class'));
      take('cabin_number', text(input.cabin_number, 30, 'room number'));
      take('price', text(input.price, 40, 'price'));
      take('amount_owed', text(input.amount_owed, 40, 'amount owed'));
      const due = optionalDate(input.payment_due);
      if (due.error) throw 'The payment due date is not valid.';
      fields.payment_due = due.value;
      take('info', lookupInfo(input.info));
      fields.flight_number = null;
      fields.seat = null;
      fields.address = null;
      fields.place_id = null;
      if (fields.start_date && fields.end_date && fields.end_date < fields.start_date) {
        throw 'The return date is before the sail date.';
      }
    } else if (type === 'airfare') {
      take('from_place', text(input.from_place, 80, 'departure city or airport'));
      take('to_place', text(input.to_place, 80, 'arrival city or airport'));
      take('provider', text(input.provider, 80, 'airline'));
      take('start_date', optionalDate(input.start_date));
      take('flight_number', text(input.flight_number, 20, 'flight number'));
      take('pnr', text(input.pnr, 40, 'confirmation code'));
      take('seat', text(input.seat, 40, 'seat'));
      take('depart_time', optionalTime(input.depart_time, 'departure'));
      take('arrive_time', optionalTime(input.arrive_time, 'arrival'));
      // Arrival date: only kept when it differs from the flight date (overnight / date-line flights).
      take('end_date', optionalDate(input.end_date));
      if (!fields.start_date || fields.end_date === fields.start_date) fields.end_date = null;
      if (fields.end_date && fields.end_date < fields.start_date) throw 'The arrival date is before the flight date.';
      take('info', lookupInfo(input.info));
      fields.price = null;
      fields.address = null;
      fields.place_id = null;
    } else {
      const label = type === 'hotel' ? 'hotel name' : 'rental car company';
      take('provider', text(input.provider, 120, label));
      take('start_date', optionalDate(input.start_date));
      take('end_date', optionalDate(input.end_date));
      take('price', text(input.price, 40, 'price'));
      fields.from_place = null;
      // Hotels keep the area they should be in ("Near"), so a hotel can be added before it is chosen.
      if (type === 'hotel') take('to_place', text(input.to_place, 120, 'location'));
      else fields.to_place = null;
      fields.flight_number = null;
      fields.pnr = null;
      fields.seat = null;
      if (type === 'hotel') {
        take('address', text(input.address, 250, 'address'));
        take('place_id', text(input.place_id, 300, 'place id'));
        if (input.paid_with && !['cash', 'points'].includes(input.paid_with)) throw 'Choose cash or points.';
        fields.paid_with = input.paid_with || null;
      } else {
        fields.address = null;
        fields.place_id = null;
      }
      if (fields.start_date && fields.end_date && fields.end_date < fields.start_date) {
        throw type === 'hotel' ? 'Check-out is before check-in.' : 'Drop-off is before pick-up.';
      }
    }
  } catch (error) {
    return { error };
  }
  return { value: fields };
}

const ENTRY_FIELDS = ['from_place', 'to_place', 'provider', 'start_date', 'end_date', 'price', 'address', 'place_id', 'status', 'book_by', 'is_priority', 'pnr', 'flight_number', 'seat',
  'ship', 'cabin_class', 'cabin_number', 'info', 'amount_owed', 'payment_due', 'depart_time', 'arrive_time', 'paid_with'];
const ENTRY_STATUSES = ['not_booked', 'booked'];

/**
 * A section with entries takes its status from them: anything still to book -> not_booked,
 * otherwise booked. With no entries left, the section keeps whatever it was set to.
 */
export function syncItemStatus(env, itemId, user) {
  return env.DB.prepare(
    `UPDATE items
        SET status = CASE WHEN EXISTS (SELECT 1 FROM entries WHERE item_id = ?1 AND status = 'not_booked')
                          THEN 'not_booked' ELSE 'booked' END,
            is_priority = CASE WHEN EXISTS (SELECT 1 FROM entries WHERE item_id = ?1 AND status = 'not_booked')
                               THEN is_priority ELSE 0 END,
            updated_at = datetime('now'), updated_by = ?2
      WHERE id = ?1 AND EXISTS (SELECT 1 FROM entries WHERE item_id = ?1)`,
  ).bind(itemId, user.id);
}

export async function createEntry(env, itemId, body, user) {
  const item = await env.DB.prepare('SELECT type FROM items WHERE id = ?').bind(itemId).first();
  if (!item) return { status: 404, data: { error: 'Item not found.' } };
  const { value, error } = validateEntry(item.type, body ?? {});
  if (error) return { status: 400, data: { error } };

  const { next } = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM entries WHERE item_id = ?')
    .bind(itemId)
    .first();
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO entries (item_id, ${ENTRY_FIELDS.join(', ')}, sort_order, updated_by)
       VALUES (?, ${ENTRY_FIELDS.map(() => '?').join(', ')}, ?, ?) RETURNING id`,
    ).bind(itemId, ...ENTRY_FIELDS.map((k) => value[k]), next, user.id),
    syncItemStatus(env, itemId, user),
  ]);
  return { status: 201, data: { id: inserted.results[0].id } };
}

export async function updateEntry(env, id, body, user) {
  const entry = await env.DB.prepare(
    `SELECT e.item_id, e.status, i.type, e.flight_number, e.start_date, e.end_date, e.depart_time, e.arrive_time
       FROM entries e JOIN items i ON i.id = e.item_id WHERE e.id = ?`,
  )
    .bind(id)
    .first();
  if (!entry) return { status: 404, data: { error: 'Entry not found.' } };

  let update;
  if (body && Object.keys(body).length === 1 && body.status !== undefined) {
    // Quick toggle from the entry row: status only. Booking it also takes it off the Priority List.
    if (!ENTRY_STATUSES.includes(body.status)) return { status: 400, data: { error: 'Unknown status.' } };
    update = env.DB.prepare(
      `UPDATE entries SET status = ?1, book_by = CASE WHEN ?1 = 'booked' THEN NULL ELSE book_by END,
              is_priority = CASE WHEN ?1 = 'booked' THEN 0 ELSE is_priority END,
              updated_at = datetime('now'), updated_by = ?2 WHERE id = ?3`,
    ).bind(body.status, user.id, id);
  } else {
    const { value, error } = validateEntry(entry.type, body ?? {}, entry.status);
    if (error) return { status: 400, data: { error } };
    update = env.DB.prepare(
      `UPDATE entries SET ${ENTRY_FIELDS.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now'), updated_by = ?
        WHERE id = ?`,
    ).bind(...ENTRY_FIELDS.map((k) => value[k]), user.id, id);
  }
  const statements = [update, syncItemStatus(env, entry.item_id, user)];
  // A flight edited by hand (new number, date or times) starts its schedule checks afresh,
  // so an old alert about the previous details doesn't linger.
  const statusOnly = Object.keys(body ?? {}).length === 1 && body.status !== undefined;
  if (entry.type === 'airfare' && !statusOnly) {
    const keys = ['flight_number', 'start_date', 'end_date', 'depart_time', 'arrive_time'];
    const norm = (k, v) => (v === undefined || v === '' ? null : k === 'flight_number' && v ? String(v).trim().toUpperCase() : v);
    if (keys.some((k) => norm(k, body?.[k]) !== norm(k, entry[k]))) {
      statements.push(env.DB.prepare('DELETE FROM flight_checks WHERE entry_id = ?').bind(id));
    }
  }
  await env.DB.batch(statements);
  return { status: 200, data: { ok: true } };
}

export async function deleteEntry(env, id, user) {
  const entry = await env.DB.prepare('SELECT item_id FROM entries WHERE id = ?').bind(id).first();
  if (!entry) return { status: 404, data: { error: 'Entry not found.' } };
  await env.DB.batch([
    env.DB.prepare('DELETE FROM entries WHERE id = ?').bind(id),
    syncItemStatus(env, entry.item_id, user),
  ]);
  return { status: 200, data: { ok: true } };
}
