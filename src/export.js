// Optional read-only export of cruise trips for another app or site you run. Off unless the
// secret EXPORT_TOKEN is set.
//
// Called server-to-server with a bearer token (secret EXPORT_TOKEN),
// not by a browser session. It returns only what is fit for a public trip listing:
// trip name, cruise line, ship, dates, departure/arrival ports and ports of call.
// Never cabin numbers, booking numbers, prices, amounts owed or payment dates.

export async function exportCruiseTrips(request, env) {
  if (!(await authorized(request, env))) return { status: 401, data: { error: 'Not authorized.' } };

  const { results } = await env.DB.prepare(
    `SELECT t.id AS trip_id, t.title, e.provider, e.ship, e.start_date, e.end_date,
            e.from_place, e.to_place, e.info
       FROM trips t
       JOIN items i ON i.trip_id = t.id AND i.type = 'cruise'
       JOIN entries e ON e.item_id = i.id
      WHERE t.is_cruise = 1
      ORDER BY t.id, e.start_date, e.sort_order, e.id`,
  ).all();

  const trips = new Map();
  for (const r of results) {
    if (!trips.has(r.trip_id)) trips.set(r.trip_id, { id: r.trip_id, title: r.title, sailings: [] });
    const info = parseInfo(r.info);
    trips.get(r.trip_id).sailings.push({
      line: r.provider || null,
      ship: r.ship || null,
      start_date: r.start_date || null,
      end_date: r.end_date || null,
      from_place: r.from_place || null,
      to_place: r.to_place || null,
      nights: Number.isInteger(info?.nights) ? info.nights : null,
      ports: portsOfCall(info),
    });
  }
  return { status: 200, data: { trips: [...trips.values()] } };
}

async function authorized(request, env) {
  // Trimmed: a secret piped in from a shell can pick up a trailing newline.
  const expected = String(env.EXPORT_TOKEN ?? '').trim();
  if (!expected) return false; // not configured (or empty): export stays closed
  const header = request.headers.get('Authorization') || '';
  const given = (header.startsWith('Bearer ') ? header.slice(7) : '').trim();
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  if (a.byteLength !== b.byteLength) return false;
  return crypto.subtle.timingSafeEqual(a, b);
}

function parseInfo(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Ports in itinerary order, without sea days or repeats. */
function portsOfCall(info) {
  const days = Array.isArray(info?.itinerary) ? info.itinerary : [];
  const out = [];
  for (const d of days) {
    const port = String(d?.port ?? '').trim();
    if (!port || /at sea|cruising|scenic/i.test(port)) continue;
    if (!out.includes(port)) out.push(port);
  }
  return out.slice(0, 30);
}
