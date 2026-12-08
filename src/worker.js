import { hashPassword, verifyPassword } from './password.js';
import { createSession, getSession, destroySession, sessionCookie, clearSessionCookie } from './session.js';
import { listTrips, createTrip, updateTrip, deleteTrip } from './trips.js';
import { updateItem, createEntry, updateEntry, deleteEntry } from './items.js';
import { searchHotels } from './places.js';
import { searchPhotos, putPhoto, deletePhoto, getPhoto } from './photos.js';
import { lookupCruise } from './cruise.js';
import { lookupFlight } from './flights.js';
import { runFlightChecks, answerFlightAlert } from './flightcheck.js';
import { saveBooking } from './bookings.js';
import { runPriceChecks, dismissPriceDrop } from './pricecheck.js';
import { reportExtras, saveStatusTarget } from './reports.js';
import { exportCruiseTrips } from './export.js';
import { receiveEmail, listInbox, applyInbox, replanInbox, dismissInbox, retryInbox, retryStuckInbox } from './inbox.js';
import { cancelTrip, cancelEntry, listCancellations, updateCancellation, deleteCancellation } from './cancellations.js';
import { isDemo, demoRoute, ensureDemo, seedDemo } from './demo.js';

// Pages and files get their security headers from public/_headers; that file doesn't reach Worker
// responses, so /api/* gets them here. API answers are JSON or a trip photo, never a page.
const API_SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};
function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(API_SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

const LOCKOUT_WINDOW = 15 * 60 * 1000;
const LOCKOUT_MAX = 10;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    let res;
    try {
      res = await handleApi(request, env, url);
    } catch (err) {
      console.error(err);
      res = json({ error: 'Something went wrong on the server.' }, 500);
    }
    return withSecurityHeaders(res);
  },

  // Forwarded receipts (Cloudflare Email Routing -> this Worker): see src/inbox.js.
  async email(message, env) {
    if (isDemo(env)) {
      message.setReject('The demo does not take email.');
      return;
    }
    try {
      await receiveEmail(message, env);
    } catch (err) {
      console.error('email handler failed', err);
    }
  },

  // Daily cron (wrangler.jsonc triggers): flight schedule changes, booking price drops, stuck inbox emails.
  async scheduled(event, env, ctx) {
    // The demo has no paid lookups to run: its daily job puts the sample trips back (src/demo.js).
    if (isDemo(env)) {
      ctx.waitUntil(seedDemo(env).catch((err) => console.error('demo reset failed', err)));
      return;
    }
    ctx.waitUntil(
      (async () => {
        for (const run of [runFlightChecks, runPriceChecks, retryStuckInbox]) {
          try {
            await run(env);
          } catch (err) {
            console.error(`${run.name} failed`, err);
          }
        }
      })(),
    );
  },
};

async function handleApi(request, env, url) {
  const { method } = request;
  const path = url.pathname;

  // CSRF guard: browsers always send Origin on state-changing requests; reject other sites.
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'Bad origin.' }, 403);
  }

  // --- Public routes ---
  if (path === '/api/login' && method === 'POST') {
    if (isDemo(env)) return json({ error: 'This is the demo: use Try the demo to look around.' }, 403);
    return login(request, env);
  }
  // Demo only: everyone signs in to the same sample account (src/demo.js).
  if (path === '/api/demo/start' && method === 'POST') {
    if (!isDemo(env)) return json({ error: 'Not found.' }, 404);
    const user = await ensureDemo(env);
    const current = await getSession(request, env);
    if (current?.user.id === user.id) return json({ user, demo: true });
    const token = await createSession(env, user.id);
    return json({ user, demo: true }, 200, { 'Set-Cookie': sessionCookie(token) });
  }
  // Server-to-server, bearer token (EXPORT_TOKEN), not a session. Closed unless EXPORT_TOKEN is set.
  if (path === '/api/export/cruise-trips' && method === 'GET') return reply(await exportCruiseTrips(request, env));
  if (path === '/api/logout' && method === 'POST') {
    await destroySession(request, env);
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
  }

  // --- Everything below needs a session ---
  const session = await getSession(request, env);
  if (!session) return json({ error: 'Not signed in.', ...(isDemo(env) ? { demo: true } : {}) }, 401);

  const res = await route(request, env, method, path, session.user);
  if (session.setCookie) res.headers.append('Set-Cookie', session.setCookie);
  return res;
}

async function route(request, env, method, path, user) {
  if (path === '/api/me' && method === 'GET') return json({ user, ...(isDemo(env) ? { demo: true } : {}) });

  // Demo: canned answers instead of the paid lookups, and no photo uploads.
  if (isDemo(env)) {
    const canned = await demoRoute(request, env, method, path, user);
    if (canned) return reply(canned);
  }

  if (path === '/api/trips') {
    if (method === 'GET') return json(await listTrips(env));
    if (method === 'POST') return reply(await createTrip(env, await readJson(request), user));
  }

  const tripMatch = path.match(/^\/api\/trips\/(\d+)$/);
  if (tripMatch) {
    const id = Number(tripMatch[1]);
    if (method === 'PATCH') return reply(await updateTrip(env, id, await readJson(request)));
    if (method === 'DELETE') return reply(await deleteTrip(env, id));
  }

  const tripCancelMatch = path.match(/^\/api\/trips\/(\d+)\/cancel$/);
  if (tripCancelMatch && method === 'POST') return reply(await cancelTrip(env, Number(tripCancelMatch[1]), await readJson(request), user));
  const entryCancelMatch = path.match(/^\/api\/entries\/(\d+)\/cancel$/);
  if (entryCancelMatch && method === 'POST') return reply(await cancelEntry(env, Number(entryCancelMatch[1]), await readJson(request), user));

  if (path === '/api/cancellations' && method === 'GET') return json(await listCancellations(env));
  const cancellationMatch = path.match(/^\/api\/cancellations\/(\d+)$/);
  if (cancellationMatch) {
    const id = Number(cancellationMatch[1]);
    if (method === 'PATCH') return reply(await updateCancellation(env, id, await readJson(request)));
    if (method === 'DELETE') return reply(await deleteCancellation(env, id));
  }

  const photoMatch = path.match(/^\/api\/trips\/(\d+)\/photo$/);
  if (photoMatch) {
    const id = Number(photoMatch[1]);
    if (method === 'GET') return getPhoto(env, id);
    if (method === 'PUT') return reply(await putPhoto(request, env, id));
    if (method === 'DELETE') return reply(await deletePhoto(env, id));
  }

  if (path === '/api/places/hotels' && method === 'GET') return reply(await searchHotels(env, new URL(request.url)));
  if (path === '/api/photos/search' && method === 'GET') return reply(await searchPhotos(new URL(request.url)));
  if (path === '/api/cruises/lookup' && method === 'POST') return reply(await lookupCruise(request, env));
  if (path === '/api/flights/lookup' && method === 'POST') return reply(await lookupFlight(request, env));

  const itemMatch = path.match(/^\/api\/items\/(\d+)$/);
  if (itemMatch && method === 'PATCH') return reply(await updateItem(env, Number(itemMatch[1]), await readJson(request), user));

  const bookingMatch = path.match(/^\/api\/items\/(\d+)\/bookings$/);
  if (bookingMatch && method === 'PUT') return reply(await saveBooking(env, Number(bookingMatch[1]), await readJson(request), user));

  if (path === '/api/reports/extras' && method === 'GET') return reply({ status: 200, data: await reportExtras(env) });
  if (path === '/api/status-targets' && method === 'PUT') return reply(await saveStatusTarget(env, await readJson(request)));

  const dropMatch = path.match(/^\/api\/items\/(\d+)\/bookings\/dismiss-price$/);
  if (dropMatch && method === 'POST') return reply(await dismissPriceDrop(env, Number(dropMatch[1]), await readJson(request)));

  if (path === '/api/inbox' && method === 'GET') return json(await listInbox(env));
  const inboxMatch = path.match(/^\/api\/inbox\/(\d+)\/(apply|replan|dismiss|retry)$/);
  if (inboxMatch && method === 'POST') {
    const id = Number(inboxMatch[1]);
    const action = inboxMatch[2];
    if (action === 'apply') return reply(await applyInbox(env, id, await readJson(request), user));
    if (action === 'replan') return reply(await replanInbox(env, id, await readJson(request)));
    if (action === 'dismiss') return reply(await dismissInbox(env, id, user));
    return reply(await retryInbox(env, id));
  }

  const itemEntriesMatch = path.match(/^\/api\/items\/(\d+)\/entries$/);
  if (itemEntriesMatch && method === 'POST') {
    return reply(await createEntry(env, Number(itemEntriesMatch[1]), await readJson(request), user));
  }

  const alertMatch = path.match(/^\/api\/entries\/(\d+)\/flight-alert$/);
  if (alertMatch && method === 'POST') return reply(await answerFlightAlert(env, Number(alertMatch[1]), await readJson(request), user));

  const entryMatch = path.match(/^\/api\/entries\/(\d+)$/);
  if (entryMatch) {
    const id = Number(entryMatch[1]);
    if (method === 'PATCH') return reply(await updateEntry(env, id, await readJson(request), user));
    if (method === 'DELETE') return reply(await deleteEntry(env, id, user));
  }

  return json({ error: 'Not found.' }, 404);
}

async function login(request, env) {
  const body = await readJson(request);
  const email = String(body?.email ?? '').trim().toLowerCase();
  const password = String(body?.password ?? '');
  if (!email || !password) return json({ error: 'Enter your email and password.' }, 400);

  const now = Date.now();
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE email = ? AND at > ?')
    .bind(email, now - LOCKOUT_WINDOW)
    .first();
  if (n >= LOCKOUT_MAX) return json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);

  const user = await env.DB.prepare('SELECT id, email, name, password_hash FROM users WHERE email = ?')
    .bind(email)
    .first();

  let ok = false;
  if (user) ok = await verifyPassword(password, user.password_hash);
  else await hashPassword(password); // same work either way, so timing doesn't reveal which emails exist

  if (!ok) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM login_failures WHERE at < ?').bind(now - LOCKOUT_WINDOW),
      env.DB.prepare('INSERT INTO login_failures (email, at) VALUES (?, ?)').bind(email, now),
    ]);
    return json({ error: 'Wrong email or password.' }, 401);
  }

  await env.DB.prepare('DELETE FROM login_failures WHERE email = ?').bind(email).run();
  const token = await createSession(env, user.id);
  return json(
    { user: { id: user.id, email: user.email, name: user.name } },
    200,
    { 'Set-Cookie': sessionCookie(token) },
  );
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function reply({ status, data }) {
  return json(data, status);
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}
