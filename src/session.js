// Cookie sessions stored in D1. The cookie holds a random token; D1 stores only its SHA-256.

const COOKIE = '__Host-sid';
const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL = 30 * DAY;
const REFRESH_WHEN_LEFT = 15 * DAY; // sliding expiry: extend once less than this remains

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function sessionCookie(token) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}`;
}

export function clearSessionCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export async function createSession(env, userId) {
  const now = Date.now();
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(
      await sha256Hex(token),
      userId,
      now + SESSION_TTL,
    ),
  ]);
  return token;
}

/** Returns { user, setCookie } or null. setCookie is set when the session was extended. */
export async function getSession(request, env) {
  const token = readCookie(request, COOKIE);
  if (!token) return null;
  const id = await sha256Hex(token);
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT s.expires_at, u.id, u.email, u.name
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ?`,
  )
    .bind(id, now)
    .first();
  if (!row) return null;

  let setCookie = null;
  if (row.expires_at - now < REFRESH_WHEN_LEFT) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').bind(now + SESSION_TTL, id).run();
    setCookie = sessionCookie(token);
  }
  return { user: { id: row.id, email: row.email, name: row.name }, setCookie };
}

export async function destroySession(request, env) {
  const token = readCookie(request, COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256Hex(token)).run();
}
