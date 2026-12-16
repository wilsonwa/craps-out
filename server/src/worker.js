// Save server for the craps/blackjack PWA. Cloudflare Worker, ES module, no dependencies.
//
// Storage: D1 (SQLite), bound as DB, one table `players` (SQL.createTable).
// D1 rather than KV because KV's free tier allows only 1,000 writes a day,
// which one player saving after every roll can use up in an afternoon.
// D1 also gives us an atomic compare-and-set on `rev` for conflict detection,
// and it is strongly consistent (KV is not).
//
// The table is created by the worker itself (CREATE TABLE IF NOT EXISTS, once
// per isolate), so deploying needs no separate migration step.
//
// Players are play-money only. There are no passwords: the 128-bit random
// `id` is the secret, and the 8-character `code` lets another device link
// to the same player (rate limited per IP, see LINK_LIMITER).

const MAX_BODY = 64 * 1024;
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 31 chars, no 0/O/1/I/L
const CODE_LEN = 8;
const ID_RE = /^[0-9a-f]{32}$/;

export const SQL = {
  // One row per player. `save` is the client's save object as JSON text, NULL
  // until the first PUT; `rev` is 0 until then. Times are ms epoch, server clock.
  // WITHOUT ROWID keeps a save write to one row write.
  createTable:
    'CREATE TABLE IF NOT EXISTS players (' +
    'id TEXT PRIMARY KEY, ' + // 32 lowercase hex chars, the secret
    'code TEXT NOT NULL UNIQUE, ' + // 8 chars, for linking devices
    'save TEXT, ' +
    'rev INTEGER NOT NULL DEFAULT 0, ' +
    'updated_at INTEGER, ' +
    'created_at INTEGER NOT NULL' +
    ') WITHOUT ROWID',
  insertPlayer: 'INSERT OR IGNORE INTO players (id, code, created_at) VALUES (?1, ?2, ?3)',
  getPlayer: 'SELECT save, rev, updated_at FROM players WHERE id = ?1',
  findCode: 'SELECT id, code FROM players WHERE code = ?1',
  // Compare-and-set: succeeds when the stored rev matches baseRev, or when
  // there is no save yet (rev 0). Returns no row on conflict or unknown id.
  putSave:
    'UPDATE players SET save = ?1, rev = rev + 1, updated_at = ?2 ' +
    'WHERE id = ?3 AND (rev = ?4 OR rev = 0) RETURNING rev, updated_at',
};

// ---------- CORS ----------

const FIXED_ORIGINS = new Set([
  'https://wilsonwa.github.io',
  'capacitor://localhost',
  'ionic://localhost',
]);
const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

export function isAllowedOrigin(origin) {
  return !!origin && (FIXED_ORIGINS.has(origin) || LOCAL_ORIGIN_RE.test(origin));
}

function baseHeaders(request) {
  const h = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
  const origin = request.headers.get('Origin');
  if (isAllowedOrigin(origin)) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
    h.set('Access-Control-Allow-Headers', 'Content-Type');
    h.set('Access-Control-Max-Age', '86400');
  }
  return h;
}

function json(request, status, body, extra) {
  const h = baseHeaders(request);
  h.set('Content-Type', 'application/json; charset=utf-8');
  if (extra) for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(JSON.stringify(body), { status, headers: h });
}

const err = (request, status, message, extra) => json(request, status, { error: message }, extra);

// ---------- helpers ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function randomId() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function randomCode() {
  // Rejection sampling keeps every character equally likely.
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let out = '';
  while (out.length < CODE_LEN) {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    for (const x of b) {
      if (x < limit && out.length < CODE_LEN) out += CODE_ALPHABET[x % CODE_ALPHABET.length];
    }
  }
  return out;
}

export function normalizeCode(code) {
  return String(code).replace(/[^0-9a-z]/gi, '').toUpperCase();
}

// Reads the body as JSON, refusing anything over MAX_BODY bytes.
async function readJson(request) {
  const len = Number(request.headers.get('Content-Length'));
  if (len > MAX_BODY) throw new HttpError(413, 'body too large (max 64 KB)');
  let text = '';
  if (request.body) {
    const reader = request.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      // Stop reading; the rest is dropped with the request. (No reader.cancel():
      // Node 18's fetch crashes on it, and the runtime discards the body anyway.)
      if (size > MAX_BODY) throw new HttpError(413, 'body too large (max 64 KB)');
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { all.set(c, off); off += c.byteLength; }
    text = new TextDecoder().decode(all);
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new HttpError(400, 'invalid JSON');
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

async function rateLimited(env, request) {
  const limiter = env.LINK_LIMITER;
  if (!limiter || typeof limiter.limit !== 'function') return false; // binding absent: no limit
  const key = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    const { success } = await limiter.limit({ key });
    return success === false;
  } catch (_) {
    return false; // never lock players out because the limiter failed
  }
}

// ---------- routes ----------

async function createPlayer(request, env) {
  const now = Date.now();
  for (let attempt = 0; attempt < 8; attempt++) {
    const id = randomId();
    const code = randomCode();
    const res = await env.DB.prepare(SQL.insertPlayer).bind(id, code, now).run();
    if (res && res.meta && res.meta.changes === 1) return json(request, 201, { id, code });
    // code (or, astronomically unlikely, id) collided: try again
  }
  return err(request, 503, 'could not allocate a code, try again');
}

async function getSave(request, env, id) {
  const row = await env.DB.prepare(SQL.getPlayer).bind(id).first();
  if (!row) return err(request, 404, 'unknown player');
  if (!row.rev) return err(request, 404, 'no save yet');
  return json(request, 200, { save: JSON.parse(row.save), rev: row.rev, updatedAt: row.updated_at });
}

async function putSave(request, env, id) {
  const body = await readJson(request);
  if (!isPlainObject(body)) throw new HttpError(400, 'body must be a JSON object');
  if (!isPlainObject(body.save)) throw new HttpError(400, '`save` must be an object');
  let baseRev = body.baseRev;
  if (baseRev === undefined || baseRev === null) baseRev = 0;
  if (!Number.isInteger(baseRev) || baseRev < 0) throw new HttpError(400, '`baseRev` must be a non-negative integer or null');

  const now = Date.now();
  const saveText = JSON.stringify(body.save);
  const updated = await env.DB.prepare(SQL.putSave).bind(saveText, now, id, baseRev).first();
  if (updated) return json(request, 200, { rev: updated.rev, updatedAt: updated.updated_at });

  const row = await env.DB.prepare(SQL.getPlayer).bind(id).first();
  if (!row) return err(request, 404, 'unknown player');
  return json(request, 409, { save: JSON.parse(row.save), rev: row.rev, updatedAt: row.updated_at });
}

async function link(request, env) {
  if (await rateLimited(env, request)) {
    return err(request, 429, 'too many attempts, wait a minute', { 'Retry-After': '60' });
  }
  const body = await readJson(request);
  if (!isPlainObject(body) || typeof body.code !== 'string') throw new HttpError(400, '`code` must be a string');
  const code = normalizeCode(body.code);
  if (code.length !== CODE_LEN) return err(request, 404, 'unknown code');
  const row = await env.DB.prepare(SQL.findCode).bind(code).first();
  if (!row) return err(request, 404, 'unknown code');
  return json(request, 200, { id: row.id, code: row.code });
}

async function route(request, env) {
  const { pathname } = new URL(request.url);
  const method = request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: baseHeaders(request) });

  if (pathname === '/v1/players') {
    if (method !== 'POST') return err(request, 405, 'method not allowed', { Allow: 'POST, OPTIONS' });
    return createPlayer(request, env);
  }
  if (pathname === '/v1/link') {
    if (method !== 'POST') return err(request, 405, 'method not allowed', { Allow: 'POST, OPTIONS' });
    return link(request, env);
  }
  const m = pathname.match(/^\/v1\/saves\/([^/]+)$/);
  if (m) {
    const id = m[1].toLowerCase();
    if (!ID_RE.test(id)) return err(request, 400, 'malformed id');
    if (method === 'GET') return getSave(request, env, id);
    if (method === 'PUT') return putSave(request, env, id);
    return err(request, 405, 'method not allowed', { Allow: 'GET, PUT, OPTIONS' });
  }
  return err(request, 404, 'not found');
}

// The table is created lazily: only when a query reports it missing (a brand
// new database). Running CREATE TABLE on every cold isolate, as an earlier
// version did, made roughly one request in three fail with a 500 whenever
// D1 was busy with a schema statement; the happy path now does no DDL at all.
async function createTable(db) {
  await db.prepare(SQL.createTable).run();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Errors worth one more try: a missing table (create it) or a transient D1
// failure (overload, dropped connection, timeout). Never retried for PUT:
// a repeat of a write that actually landed would look like a conflict.
function classify(e) {
  const msg = String((e && e.message) || e);
  if (/no such table/i.test(msg)) return 'schema';
  if (/D1_ERROR|overloaded|network|connection|timed? ?out|reset|unavailable|temporar|internal error/i.test(msg)) return 'transient';
  return null;
}

export default {
  async fetch(request, env) {
    // PUT is never retried (a repeat of a write that landed would look like a
    // conflict). A POST body (tiny: {} or {code}) is kept so a retry can resend it.
    const len = Number(request.headers.get('Content-Length'));
    const keepBody = request.method === 'POST' && len >= 0 && len <= 4096;
    const canRetry = request.method !== 'PUT' && (request.method !== 'POST' || keepBody);
    const body = keepBody ? await request.clone().arrayBuffer() : null;
    const make = () => (body === null ? request : new Request(request, { body: body.slice(0) }));
    for (let attempt = 0; ; attempt++) {
      try {
        return await route(attempt === 0 ? request : make(), env);
      } catch (e) {
        if (e instanceof HttpError) return err(request, e.status, e.message);
        const kind = classify(e);
        console.error('attempt ' + attempt + ' failed (' + (kind || 'other') + '): ' + (e && e.stack ? e.stack : e));
        if (kind === 'schema' && attempt < 2) {
          try { await createTable(env.DB); } catch (e2) { console.error('create table failed: ' + e2); }
          continue;
        }
        if (kind === 'transient' && canRetry && attempt < 2) {
          await sleep(80 * (attempt + 1));
          continue;
        }
        return err(request, 500, 'server error');
      }
    }
  },
};
