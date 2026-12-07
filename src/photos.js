// Trip photos: a tiny thumbnail per trip, either picked from Wikipedia search results or uploaded
// (the browser shrinks uploads to ~200px before sending). Stored in D1 as base64.
// Wikipedia, not Google Places: Google's terms don't allow storing its photos; Wikipedia's do.

const MAX_BYTES = 400 * 1024;
const UA = 'ThingsToBook/1.0 (private trip planner)';
const WIKI_API = 'https://en.wikipedia.org/w/api.php';
const WIKI_IMAGE_HOSTS = ['upload.wikimedia.org', 'thumb.wikimedia.org'];

/** Image type from the file's first bytes. Anything else (SVG, HTML, ...) is refused. */
function sniffMime(bytes) {
  const b = bytes;
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  return null;
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** GET /api/photos/search?q= : Wikipedia pages matching the words, with their lead picture. */
export async function searchPhotos(url) {
  const q = (url.searchParams.get('q') || '').trim();
  if (q.length < 2) return { status: 400, data: { error: 'Type a place, ship or city to search for.' } };
  if (q.length > 120) return { status: 400, data: { error: 'That search is too long.' } };

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'search',
    gsrsearch: q,
    gsrlimit: '16',
    gsrnamespace: '0',
    prop: 'pageimages|info',
    piprop: 'thumbnail',
    pithumbsize: '240',
    pilimit: '16',
    inprop: 'url',
  });
  const res = await fetch(`${WIKI_API}?${params}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) {
    console.error('Wikipedia search failed', res.status);
    return { status: 502, data: { error: 'Photo search is not responding right now. Try again, or upload one.' } };
  }
  const data = await res.json();
  const results = (data.query?.pages || [])
    .filter((p) => p.thumbnail?.source)
    .sort((a, b) => a.index - b.index)
    .slice(0, 12)
    .map((p) => ({ title: p.title, thumb: p.thumbnail.source, page: p.fullurl }));
  return { status: 200, data: { results } };
}

async function tripExists(env, id) {
  return !!(await env.DB.prepare('SELECT 1 FROM trips WHERE id = ?').bind(id).first());
}

async function store(env, tripId, bytes, credit, creditUrl) {
  if (bytes.length > MAX_BYTES) return { status: 400, data: { error: 'That picture is too big.' } };
  const mime = sniffMime(bytes);
  if (!mime) return { status: 400, data: { error: "That file isn't a picture we can use (JPEG, PNG, WebP or GIF)." } };
  const version = crypto.randomUUID().slice(0, 8);
  await env.DB.prepare(
    `INSERT INTO trip_photos (trip_id, mime, data, credit, credit_url, version, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))
     ON CONFLICT (trip_id) DO UPDATE SET mime = ?2, data = ?3, credit = ?4, credit_url = ?5, version = ?6,
                                          updated_at = datetime('now')`,
  )
    .bind(tripId, mime, toBase64(bytes), credit, creditUrl, version)
    .run();
  return { status: 200, data: { ok: true, version } };
}

/**
 * PUT /api/trips/:id/photo
 *  - an image body (image/*): an upload, already shrunk by the browser
 *  - JSON { url, title, page }: a Wikipedia thumbnail from searchPhotos, fetched here
 */
export async function putPhoto(request, env, tripId) {
  if (!(await tripExists(env, tripId))) return { status: 404, data: { error: 'Trip not found.' } };
  const type = request.headers.get('Content-Type') || '';

  if (type.startsWith('image/')) {
    const bytes = new Uint8Array(await request.arrayBuffer());
    return store(env, tripId, bytes, null, null);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return { status: 400, data: { error: 'Send a picture.' } };
  }
  let src;
  try {
    src = new URL(String(body?.url ?? ''));
  } catch {
    return { status: 400, data: { error: 'That picture link is not valid.' } };
  }
  // Only Wikipedia's image servers: this Worker must not fetch arbitrary URLs for the browser.
  const wikiHost = (u) => u.protocol === 'https:' && WIKI_IMAGE_HOSTS.includes(u.hostname);
  if (!wikiHost(src)) return { status: 400, data: { error: 'Pick one of the search results.' } };
  const res = await fetch(src, { headers: { 'User-Agent': UA } });
  if (!res.ok || !wikiHost(new URL(res.url || src.href))) {
    return { status: 502, data: { error: "Couldn't load that picture. Try another." } };
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const title = String(body?.title ?? '').slice(0, 200);
  let page = null;
  try {
    const p = new URL(String(body?.page ?? ''));
    if (p.protocol === 'https:' && p.hostname.endsWith('.wikipedia.org')) page = p.href;
  } catch {
    // no link, credit text only
  }
  return store(env, tripId, bytes, title ? `Wikipedia: ${title}` : 'Wikipedia', page);
}

export async function deletePhoto(env, tripId) {
  await env.DB.prepare('DELETE FROM trip_photos WHERE trip_id = ?').bind(tripId).run();
  return { status: 200, data: { ok: true } };
}

/** GET /api/trips/:id/photo?v=... : the image itself. The URL carries the version, so cache it for good. */
export async function getPhoto(env, tripId) {
  const row = await env.DB.prepare('SELECT mime, data FROM trip_photos WHERE trip_id = ?').bind(tripId).first();
  if (!row) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new Response(fromBase64(row.data), {
    headers: {
      'Content-Type': row.mime,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    },
  });
}
