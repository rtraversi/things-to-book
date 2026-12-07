// Flight bookings: details shared by the flights on one confirmation # (price paid, cash or points,
// cabin bought, fare class, PlusPoints upgrade). Saved per Airfare section + confirmation #.

const PAID_WITH = ['cash', 'points'];
const CABINS = ['economy', 'premium_economy', 'front'];
// In ON CONFLICT DO UPDATE, bare column names are the stored row and ?n the new values.
const CHANGED = '(paid_with IS NOT ?3 OR price_paid IS NOT ?4 OR cabin IS NOT ?5 OR plus_points IS NOT ?7 OR travelers IS NOT ?9)';

export async function saveBooking(env, itemId, body, user) {
  const item = await env.DB.prepare('SELECT type FROM items WHERE id = ?').bind(itemId).first();
  if (!item || item.type !== 'airfare') return { status: 404, data: { error: 'Airfare section not found.' } };

  const pnr = String(body?.pnr ?? '').trim().toUpperCase();
  if (!pnr) return { status: 400, data: { error: 'Booking details need a confirmation #.' } };
  if (pnr.length > 40) return { status: 400, data: { error: 'The confirmation # is too long.' } };
  const paidWith = body?.paid_with || null;
  if (paidWith && !PAID_WITH.includes(paidWith)) return { status: 400, data: { error: 'Choose cash or points.' } };
  const cabin = body?.cabin || null;
  if (cabin && !CABINS.includes(cabin)) return { status: 400, data: { error: 'Unknown cabin.' } };
  const price = String(body?.price_paid ?? '').trim();
  if (price.length > 60) return { status: 400, data: { error: 'The price is too long.' } };
  const fareClass = String(body?.fare_class ?? '').trim().toUpperCase();
  if (fareClass.length > 4) return { status: 400, data: { error: 'The fare class is a letter or two, like D.' } };
  // Who is on it: user ids; null/absent = not set.
  let who = null;
  if (Array.isArray(body?.who)) {
    const ids = [...new Set(body.who.map(Number))].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
    if (ids.length) {
      const { n } = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).first();
      if (n !== ids.length) return { status: 400, data: { error: 'Unknown traveler.' } };
      who = ids.join(',');
    }
  }
  const plus = body?.plus_points === true || body?.plus_points === 1 ? 1 : 0;
  const travelers = body?.travelers === undefined || body?.travelers === null || body?.travelers === '' ? 2 : Number(body.travelers);
  if (!Number.isInteger(travelers) || travelers < 1 || travelers > 9) return { status: 400, data: { error: 'Travelers is a number from 1 to 9.' } };

  await env.DB.prepare(
    `INSERT INTO flight_bookings (item_id, pnr, paid_with, price_paid, cabin, fare_class, plus_points, travelers, who, updated_by)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?9, ?10, ?8)
     ON CONFLICT (item_id, pnr) DO UPDATE SET
       -- What's priced changed (rebooked, new price, cabin, travelers...): start the price check afresh.
       price_checked_at = CASE WHEN ${CHANGED} THEN NULL ELSE price_checked_at END,
       price_now        = CASE WHEN ${CHANGED} THEN NULL ELSE price_now END,
       price_alert      = CASE WHEN ${CHANGED} THEN NULL ELSE price_alert END,
       price_dismissed  = CASE WHEN ${CHANGED} THEN NULL ELSE price_dismissed END,
       paid_with = ?3, price_paid = ?4, cabin = ?5, fare_class = ?6, plus_points = ?7, travelers = ?9, who = ?10,
       updated_at = datetime('now'), updated_by = ?8`,
  )
    .bind(itemId, pnr, paidWith, price || null, cabin, fareClass || null, plus, user.id, travelers, who)
    .run();
  return { status: 200, data: { ok: true } };
}
