// Schedule-change checker. A daily cron re-checks booked, upcoming flights that have a flight #
// against OAG: each one weekly, and daily in its last week. A change (times, airports, arrival date)
// or a flight that can no longer be found (renumbered or cancelled) becomes an alert on the flight,
// which a person accepts or dismisses in the app. Nothing here changes a booking by itself.
// New alerts are emailed to the app's users through Resend (RESEND_API_KEY; skipped when unset).
import { flightQuery, fetchFlight } from './flights.js';
import { emailUsers, escHtml as esc, appUrl } from './email.js';

const DAY = 86_400_000;
const MAX_CALLS_PER_RUN = 60; // OAG free tier: 1,000 calls per 30 days
const HORIZON_DAYS = 330; // OAG has schedules about 11 months out

const isoDay = (d) => d.toISOString().slice(0, 10);
const parseJson = (s) => {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

/** Due when never checked, a week since the last check, or (in its final week) a day since. */
function isDue(row, now) {
  if (!row.checked_at) return true;
  const since = now - Date.parse(row.checked_at);
  const daysOut = (Date.parse(`${row.start_date}T00:00:00Z`) - now) / DAY;
  return daysOut <= 7 ? since >= 20 * 3600_000 : since >= 6.5 * DAY;
}

/** The leg that is this flight: same airports as before, else the only leg. */
function pickLeg(flights, base, row) {
  if (!flights.length) return null;
  const codes = (v) => (/^[A-Z]{3}$/.test(String(v || '').trim().toUpperCase()) ? String(v).trim().toUpperCase() : null);
  const from = base?.from || codes(row.from_place);
  const to = base?.to || codes(row.to_place);
  return (
    flights.find((f) => f.from === from && f.to === to) ||
    flights.find((f) => (from && f.from === from) || (to && f.to === to)) ||
    (flights.length === 1 ? flights[0] : null)
  );
}

/** Compare a fresh lookup with what the app has saved. Returns an alert or null. */
export function compare(row, flights, base) {
  if (!flights.length) return { kind: 'not_found', changes: [] };
  const leg = pickLeg(flights, base, row);
  if (!leg) return null; // several legs and none clearly ours: nothing to say
  const changes = [];
  const add = (field, label, was, now) => {
    if (was && now && was !== now) changes.push({ field, label, was, now });
  };
  const hasTimes = !!(row.depart_time || row.arrive_time);
  add('from', 'From', base?.from, leg.from);
  add('to', 'To', base?.to, leg.to);
  add('depart_time', 'Departs', row.depart_time || base?.depart_time, leg.depart_time);
  add('arrive_time', 'Arrives', row.arrive_time || base?.arrive_time, leg.arrive_time);
  add('arrive_date', 'Arrival date', hasTimes ? row.end_date || row.start_date : base?.arrive_date, leg.arrive_date);
  return changes.length ? { kind: 'changed', changes, flight: leg } : { kind: 'same', flight: leg };
}

const signature = (a) => (a ? JSON.stringify([a.kind, a.changes.map((c) => [c.field, c.now])]) : null);

export async function runFlightChecks(env, { now = Date.now() } = {}) {
  if (!env.OAG_API_KEY) return { skipped: 'no OAG_API_KEY' };
  const today = isoDay(new Date(now));
  const until = isoDay(new Date(now + HORIZON_DAYS * DAY));
  const { results } = await env.DB.prepare(
    `SELECT e.id, e.flight_number, e.provider, e.start_date, e.end_date, e.depart_time, e.arrive_time, e.from_place, e.to_place, e.info,
            t.title AS trip_title, fc.checked_at, fc.result, fc.alert, fc.alert_sig, fc.dismissed_sig
       FROM entries e
       JOIN items i ON i.id = e.item_id AND i.type = 'airfare'
       JOIN trips t ON t.id = i.trip_id
       LEFT JOIN flight_checks fc ON fc.entry_id = e.id
      WHERE e.status = 'booked' AND e.flight_number IS NOT NULL AND e.start_date >= ? AND e.start_date <= ?
      ORDER BY e.start_date`,
  )
    .bind(today, until)
    .all();

  const due = results.filter((r) => !flightQuery(r.flight_number, r.provider).error && isDue(r, now)).slice(0, MAX_CALLS_PER_RUN);
  const fresh = []; // alerts raised this run, for the email
  let calls = 0;
  for (const row of due) {
    const q = flightQuery(row.flight_number, row.provider);
    calls++;
    const res = await fetchFlight(env, { ...q, date: row.start_date });
    if (res.error) {
      if (res.status === 429) break; // out of lookups for now; the rest stay due for tomorrow
      continue; // try again next run
    }
    const base = parseJson(row.info)?.flight || parseJson(row.result)?.flight || null;
    const outcome = compare(row, res.flights, base);
    let alert = outcome && outcome.kind !== 'same' ? { ...outcome, raised_at: new Date(now).toISOString() } : null;
    let sig = signature(alert);
    if (sig && sig === row.dismissed_sig) {
      alert = null; // someone already dismissed exactly this
      sig = null;
    }
    if (alert && sig === row.alert_sig) alert.raised_at = parseJson(row.alert)?.raised_at || alert.raised_at;
    else if (alert) fresh.push({ row, alert });
    // Keep the baseline from before the change, so an unanswered alert keeps showing what it was.
    const keepBase = alert && base ? base : outcome?.flight || base;
    await env.DB.prepare(
      `INSERT INTO flight_checks (entry_id, checked_at, result, alert, alert_sig, dismissed_sig)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (entry_id) DO UPDATE SET checked_at = ?2, result = ?3, alert = ?4, alert_sig = ?5`,
    )
      .bind(row.id, new Date(now).toISOString(), keepBase ? JSON.stringify({ flight: keepBase }) : null,
        alert ? JSON.stringify(alert) : null, sig, row.dismissed_sig ?? null)
      .run();
  }

  let emailed = 0;
  if (fresh.length) emailed = await emailAlerts(env, fresh);
  const summary = { flights: results.length, due: due.length, calls, new_alerts: fresh.length, emailed };
  console.log('flight check', JSON.stringify(summary));
  return summary;
}

// ---------- accept / dismiss (from the app) ----------
export async function answerFlightAlert(env, entryId, body, user) {
  const action = body?.action;
  if (action !== 'accept' && action !== 'dismiss') return { status: 400, data: { error: 'Unknown action.' } };
  const row = await env.DB.prepare(
    `SELECT fc.alert, fc.alert_sig, e.start_date, e.from_place, e.to_place
       FROM flight_checks fc JOIN entries e ON e.id = fc.entry_id WHERE fc.entry_id = ?`,
  )
    .bind(entryId)
    .first();
  const alert = parseJson(row?.alert);
  if (!alert) return { status: 404, data: { error: 'That change has already been handled.' } };

  if (action === 'dismiss') {
    await env.DB.prepare('UPDATE flight_checks SET dismissed_sig = alert_sig, alert = NULL, alert_sig = NULL WHERE entry_id = ?')
      .bind(entryId)
      .run();
    return { status: 200, data: { ok: true } };
  }

  if (alert.kind !== 'changed' || !alert.flight) return { status: 400, data: { error: 'There is nothing to accept for this one.' } };
  const f = alert.flight;
  const was = (field) => alert.changes.find((c) => c.field === field)?.was;
  // Airports: replace only what matches the old code (or is empty), so typed city names are left alone.
  const place = (cur, field, now) => (!cur || cur.trim().toUpperCase() === was(field) ? now : cur);
  const info = JSON.stringify({ source: 'oag', checked_at: new Date().toISOString(), flight: f });
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE entries SET depart_time = ?, arrive_time = ?, end_date = ?, from_place = ?, to_place = ?, info = ?,
              updated_at = datetime('now'), updated_by = ? WHERE id = ?`,
    ).bind(
      f.depart_time || null,
      f.arrive_time || null,
      f.arrive_date && f.arrive_date !== row.start_date ? f.arrive_date : null,
      place(row.from_place, 'from', f.from),
      place(row.to_place, 'to', f.to),
      info,
      user.id,
      entryId,
    ),
    env.DB.prepare(
      'UPDATE flight_checks SET alert = NULL, alert_sig = NULL, dismissed_sig = NULL, result = ? WHERE entry_id = ?',
    ).bind(JSON.stringify({ flight: f }), entryId),
  ]);
  return { status: 200, data: { ok: true } };
}

// ---------- email ----------
function time12(t) {
  if (!/^\d{2}:\d{2}$/.test(t || '')) return t;
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function day(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return s;
  return new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
const shown = (c, v) => (c.field.endsWith('_time') ? time12(v) : c.field === 'arrive_date' ? day(v) : v);

function alertLines({ row, alert }) {
  const head = `${row.flight_number} · ${day(row.start_date)} · ${row.trip_title}`;
  const lines =
    alert.kind === 'not_found'
      ? [`This flight no longer shows up on that date. The airline may have renumbered or cancelled it. Check with the airline.`]
      : alert.changes.map((c) => `${c.label}: ${shown(c, c.was)} → now ${shown(c, c.now)}`);
  return { head, lines };
}

async function emailAlerts(env, fresh) {
  const items = fresh.map(alertLines);
  const subject = fresh.length === 1 ? `Flight change: ${items[0].head}` : `${fresh.length} flight changes`;
  const text = `${items.map((i) => `${i.head}\n${i.lines.map((l) => `  - ${l}`).join('\n')}`).join('\n\n')}\n\nAccept or dismiss each change in the app: ${appUrl(env)}\n`;
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;color:#1d2427">
    <p><strong>${fresh.length === 1 ? 'A flight has changed.' : `${fresh.length} flights have changed.`}</strong></p>
    ${items.map((i) => `<p style="margin:14px 0 4px"><strong>${esc(i.head)}</strong></p><ul style="margin:0 0 0 18px;padding:0">${i.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`).join('')}
    <p style="margin-top:18px"><a href="${appUrl(env)}" style="color:#0f4c5c">Open Things to Book</a> to accept or dismiss each change.</p>
  </div>`;
  return emailUsers(env, { subject, text, html });
}
