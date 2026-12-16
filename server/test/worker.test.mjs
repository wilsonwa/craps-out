// Tests for the save server. Plain `node --test` (Node 18+), no wrangler.
//
// The whole suite runs against two databases:
//   - "fake D1": an in-memory stand-in that implements each statement in SQL
//     (runs everywhere, including Node 18);
//   - "sqlite D1": the worker's real SQL (table included) on node:sqlite, wrapped in
//     the D1 API. Only on Node 22.5+ (CI uses Node 24); skipped otherwise.
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto) globalThis.crypto = webcrypto; // Node 18 has no global crypto

const { default: worker, SQL, normalizeCode, isAllowedOrigin } = await import('../src/worker.js');

const BASE = 'https://craps-save.example.workers.dev';
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;

// ---------- fake D1 ----------

function makeFakeD1() {
  const rows = new Map(); // id -> {id, code, save, rev, updated_at, created_at}
  const impl = {
    [SQL.createTable]: { run: () => { fake.schemaRuns++; return { meta: { changes: 0 } }; } },
    [SQL.insertPlayer]: { run: (id, code, now) => {
      for (const r of rows.values()) if (r.code === code) return { meta: { changes: 0 } };
      if (rows.has(id)) return { meta: { changes: 0 } };
      rows.set(id, { id, code, save: null, rev: 0, updated_at: null, created_at: now });
      return { meta: { changes: 1 } };
    } },
    [SQL.getPlayer]: { first: (id) => {
      const r = rows.get(id);
      return r ? { save: r.save, rev: r.rev, updated_at: r.updated_at } : null;
    } },
    [SQL.findCode]: { first: (code) => {
      for (const r of rows.values()) if (r.code === code) return { id: r.id, code: r.code };
      return null;
    } },
    [SQL.putSave]: { first: (save, now, id, baseRev) => {
      const r = rows.get(id);
      if (!r || !(r.rev === baseRev || r.rev === 0)) return null;
      r.save = save; r.rev += 1; r.updated_at = now;
      return { rev: r.rev, updated_at: r.updated_at };
    } },
  };
  const fake = {
    schemaRuns: 0,
    _rows: rows,
    prepare(sql) {
      const h = impl[sql];
      if (!h) throw new Error('fake D1: unexpected SQL: ' + sql);
      const bound = (args) => ({
        first: async () => { if (!h.first) throw new Error('first() not expected'); return h.first(...args); },
        run: async () => { if (!h.run) throw new Error('run() not expected'); return h.run(...args); },
      });
      return { ...bound([]), bind: (...args) => bound(args) };
    },
  };
  return fake;
}

// ---------- D1 API over node:sqlite (real SQL) ----------

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch (_) { /* Node < 22.5 */ }

function makeSqliteD1() {
  const db = new DatabaseSync(':memory:');
  const norm = (r) => (r === undefined ? null : { ...r });
  return {
    _db: db,
    prepare(sql) {
      // D1 binds ?1..?N by position; node:sqlite treats ?NNN as named and
      // skips them for positional args. Our SQL uses each ?N once, in order,
      // so plain ? is equivalent. Check that, then rewrite.
      const nums = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
      assert.deepEqual(nums, nums.map((_, i) => i + 1), 'SQL params must be ?1..?N in order: ' + sql);
      const st = db.prepare(sql.replace(/\?\d+/g, '?'));
      const bound = (args) => ({
        first: async () => norm(st.get(...args)),
        run: async () => { const r = st.run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
      });
      return { ...bound([]), bind: (...args) => bound(args) };
    },
  };
}

// ---------- helpers ----------

function req(method, path, { body, origin, headers = {}, raw } = {}) {
  const h = new Headers(headers);
  if (origin) h.set('Origin', origin);
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) payload = JSON.stringify(body);
  if (payload !== undefined && !h.has('Content-Type')) h.set('Content-Type', 'application/json');
  return new Request(BASE + path, { method, headers: h, body: payload });
}

async function call(env, method, path, opts) {
  const res = await worker.fetch(req(method, path, opts), env);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  return { status: res.status, headers: res.headers, data };
}

function fakeLimiter(limit) {
  const counts = new Map();
  return {
    keys: [],
    async limit({ key }) {
      this.keys.push(key);
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

// ---------- suite ----------

function suite(name, makeDb) {
  describe(name, () => {
    let env;
    // Node 18.10 does not run an outer describe's beforeEach inside nested
    // describes, so each nested describe registers this itself.
    const reset = () => { env = { DB: makeDb() }; };

    const newPlayer = async () => {
      const r = await call(env, 'POST', '/v1/players');
      assert.equal(r.status, 201);
      return r.data;
    };

    describe('POST /v1/players', () => {
      beforeEach(reset);

      it('returns 201 with a 32-hex id and an 8-char code', async () => {
        const r = await call(env, 'POST', '/v1/players');
        assert.equal(r.status, 201);
        assert.match(r.data.id, /^[0-9a-f]{32}$/);
        assert.match(r.data.code, CODE_RE);
        assert.equal(r.headers.get('Cache-Control'), 'no-store');
        assert.match(r.headers.get('Content-Type'), /application\/json/);
      });

      it('gives different ids and codes each time', async () => {
        const ids = new Set(), codes = new Set();
        for (let i = 0; i < 50; i++) { const p = await newPlayer(); ids.add(p.id); codes.add(p.code); }
        assert.equal(ids.size, 50);
        assert.equal(codes.size, 50);
      });

      it('retries when a code collides', async () => {
        const real = crypto.getRandomValues.bind(crypto);
        // Force the first id+code pair to repeat: replay the same random bytes twice.
        const first = await newPlayer();
        const recorded = [];
        crypto.getRandomValues = (a) => { real(a); recorded.push(Uint8Array.from(a)); return a; };
        const second = await newPlayer();
        let replay = recorded.map((b) => Uint8Array.from(b));
        crypto.getRandomValues = (a) => { if (replay.length) a.set(replay.shift()); else real(a); return a; };
        try {
          const third = await newPlayer(); // first attempt collides with `second`
          assert.notEqual(third.code, second.code);
          assert.notEqual(third.id, second.id);
          assert.notEqual(third.code, first.code);
        } finally {
          crypto.getRandomValues = real;
        }
      });

      it('rejects GET with 405', async () => {
        const r = await call(env, 'GET', '/v1/players');
        assert.equal(r.status, 405);
        assert.ok(r.data.error);
      });
    });

    describe('GET /v1/saves/:id', () => {
      beforeEach(reset);

      it('404 for an unknown id', async () => {
        const r = await call(env, 'GET', '/v1/saves/' + 'a'.repeat(32));
        assert.equal(r.status, 404);
        assert.ok(r.data.error);
      });

      it('404 for a player with no save yet', async () => {
        const p = await newPlayer();
        const r = await call(env, 'GET', '/v1/saves/' + p.id);
        assert.equal(r.status, 404);
        assert.ok(r.data.error);
      });

      it('400 for a malformed id', async () => {
        for (const bad of ['abc', 'g'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), '%ZZ' + 'a'.repeat(29)]) {
          const r = await call(env, 'GET', '/v1/saves/' + bad);
          assert.equal(r.status, 400, bad);
          assert.ok(r.data.error);
        }
      });

      it('accepts an upper-case id as the same player', async () => {
        const p = await newPlayer();
        await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { a: 1 } } });
        const r = await call(env, 'GET', '/v1/saves/' + p.id.toUpperCase());
        assert.equal(r.status, 200);
      });
    });

    describe('PUT /v1/saves/:id', () => {
      beforeEach(reset);

      it('first write with baseRev absent, null or 0 gives rev 1', async () => {
        for (const extra of [{}, { baseRev: null }, { baseRev: 0 }]) {
          const p = await newPlayer();
          const before = Date.now();
          const r = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { bank: 500 }, ...extra } });
          assert.equal(r.status, 200, JSON.stringify(extra));
          assert.equal(r.data.rev, 1);
          assert.ok(r.data.updatedAt >= before && r.data.updatedAt <= Date.now());
        }
      });

      it('round trip: PUT then GET returns the same save, rev and updatedAt', async () => {
        const p = await newPlayer();
        const save = { bank: 1234, nested: { list: [1, 2, 3], s: 'héllo' }, flag: true };
        const w = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save, baseRev: null } });
        const r = await call(env, 'GET', '/v1/saves/' + p.id);
        assert.equal(r.status, 200);
        assert.deepEqual(r.data, { save, rev: w.data.rev, updatedAt: w.data.updatedAt });
      });

      it('rev counts up when baseRev matches', async () => {
        const p = await newPlayer();
        let rev = null;
        for (let i = 1; i <= 5; i++) {
          const r = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { n: i }, baseRev: rev } });
          assert.equal(r.status, 200);
          assert.equal(r.data.rev, i);
          rev = r.data.rev;
        }
        const g = await call(env, 'GET', '/v1/saves/' + p.id);
        assert.deepEqual(g.data.save, { n: 5 });
        assert.equal(g.data.rev, 5);
      });

      it('409 with the server copy when baseRev is stale, and nothing changes', async () => {
        const p = await newPlayer();
        await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { n: 1 } } });
        const w2 = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { n: 2 }, baseRev: 1 } });
        for (const stale of [1, 0, null, undefined, 7]) {
          const body = { save: { n: 'other device' } };
          if (stale !== undefined) body.baseRev = stale;
          const r = await call(env, 'PUT', '/v1/saves/' + p.id, { body });
          assert.equal(r.status, 409, String(stale));
          assert.deepEqual(r.data, { save: { n: 2 }, rev: 2, updatedAt: w2.data.updatedAt });
        }
        const g = await call(env, 'GET', '/v1/saves/' + p.id);
        assert.equal(g.data.rev, 2);
        assert.deepEqual(g.data.save, { n: 2 });
      });

      it('after a 409 the client can write with the returned rev', async () => {
        const p = await newPlayer();
        await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { n: 1 } } });
        await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { n: 2 }, baseRev: 1 } });
        const c = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { n: 'x' }, baseRev: 1 } });
        assert.equal(c.status, 409);
        const r = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { n: 'merged' }, baseRev: c.data.rev } });
        assert.equal(r.status, 200);
        assert.equal(r.data.rev, 3);
      });

      it('404 for an id never created via /v1/players', async () => {
        const r = await call(env, 'PUT', '/v1/saves/' + 'b'.repeat(32), { body: { save: {} } });
        assert.equal(r.status, 404);
        assert.ok(r.data.error);
        const g = await call(env, 'GET', '/v1/saves/' + 'b'.repeat(32));
        assert.equal(g.status, 404);
      });

      it('400 for a malformed id', async () => {
        const r = await call(env, 'PUT', '/v1/saves/nothex', { body: { save: {} } });
        assert.equal(r.status, 400);
      });

      it('400 for bad JSON, a non-object body, or a non-object save', async () => {
        const p = await newPlayer();
        const url = '/v1/saves/' + p.id;
        assert.equal((await call(env, 'PUT', url, { raw: '{"save": ' })).status, 400);
        assert.equal((await call(env, 'PUT', url, { raw: '' })).status, 400);
        assert.equal((await call(env, 'PUT', url, { body: [1, 2] })).status, 400);
        assert.equal((await call(env, 'PUT', url, { body: 'str' })).status, 400);
        for (const save of [null, [], 'x', 5, true]) {
          const r = await call(env, 'PUT', url, { body: { save } });
          assert.equal(r.status, 400, JSON.stringify(save));
          assert.ok(r.data.error);
        }
        assert.equal((await call(env, 'PUT', url, { body: {} })).status, 400);
      });

      it('400 for a bad baseRev', async () => {
        const p = await newPlayer();
        for (const baseRev of ['1', -1, 1.5, {}]) {
          const r = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: {}, baseRev } });
          assert.equal(r.status, 400, JSON.stringify(baseRev));
        }
      });

      it('accepts a body just under 64 KB and refuses one over with 413', async () => {
        const p = await newPlayer();
        const wrap = (n) => JSON.stringify({ save: { pad: 'x'.repeat(n) } });
        const overhead = wrap(0).length;
        const ok = wrap(64 * 1024 - overhead);
        assert.equal(Buffer.byteLength(ok), 64 * 1024);
        assert.equal((await call(env, 'PUT', '/v1/saves/' + p.id, { raw: ok })).status, 200);
        const big = wrap(64 * 1024 - overhead + 1);
        const r = await call(env, 'PUT', '/v1/saves/' + p.id, { raw: big });
        assert.equal(r.status, 413);
        assert.ok(r.data.error);
        const g = await call(env, 'GET', '/v1/saves/' + p.id);
        assert.equal(g.data.rev, 1); // the oversized write did not land
      });

      it('413 when Content-Length alone says too big', async () => {
        const p = await newPlayer();
        const big = JSON.stringify({ save: { pad: 'y'.repeat(70000) } });
        const r = await call(env, 'PUT', '/v1/saves/' + p.id, { raw: big, headers: { 'Content-Length': String(big.length) } });
        assert.equal(r.status, 413);
      });

      it('counts bytes, not characters', async () => {
        const p = await newPlayer();
        // 30,000 three-byte characters = 90 KB of UTF-8 but only 30k chars
        const r = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { s: '€'.repeat(30000) } } });
        assert.equal(r.status, 413);
      });

      it('rejects DELETE with 405', async () => {
        const p = await newPlayer();
        assert.equal((await call(env, 'DELETE', '/v1/saves/' + p.id)).status, 405);
      });
    });

    describe('POST /v1/link', () => {
      beforeEach(reset);

      it('finds the player by code', async () => {
        const p = await newPlayer();
        const r = await call(env, 'POST', '/v1/link', { body: { code: p.code } });
        assert.equal(r.status, 200);
        assert.deepEqual(r.data, { id: p.id, code: p.code });
      });

      it('normalizes dashes, spaces and lower case', async () => {
        const p = await newPlayer();
        const variants = [
          p.code.slice(0, 4) + '-' + p.code.slice(4),
          ' ' + p.code.toLowerCase() + ' ',
          p.code.slice(0, 4).toLowerCase() + ' – ' + p.code.slice(4) + '\n',
        ];
        for (const code of variants) {
          const r = await call(env, 'POST', '/v1/link', { body: { code } });
          assert.equal(r.status, 200, code);
          assert.equal(r.data.id, p.id);
          assert.equal(r.data.code, p.code);
        }
      });

      it('404 for an unknown or wrong-length code', async () => {
        await newPlayer();
        for (const code of ['', 'ABCD', 'ZZZZ-ZZZZ', 'ABCDEFGHJK']) {
          const r = await call(env, 'POST', '/v1/link', { body: { code } });
          if (code === 'ZZZZ-ZZZZ' && r.status === 200) continue; // absurdly unlikely real match
          assert.equal(r.status, 404, code);
          assert.ok(r.data.error);
        }
      });

      it('400 for bad JSON or a missing code', async () => {
        assert.equal((await call(env, 'POST', '/v1/link', { raw: 'nope' })).status, 400);
        assert.equal((await call(env, 'POST', '/v1/link', { body: {} })).status, 400);
        assert.equal((await call(env, 'POST', '/v1/link', { body: { code: 12345678 } })).status, 400);
      });

      it('429 once the limiter says no, keyed by CF-Connecting-IP', async () => {
        const limiter = fakeLimiter(10);
        env.LINK_LIMITER = limiter;
        const p = await newPlayer();
        const ip = { 'CF-Connecting-IP': '203.0.113.7' };
        for (let i = 0; i < 10; i++) {
          const r = await call(env, 'POST', '/v1/link', { body: { code: 'WRONGCODE' }, headers: ip });
          assert.equal(r.status, 404);
        }
        const r = await call(env, 'POST', '/v1/link', { body: { code: p.code }, headers: ip });
        assert.equal(r.status, 429);
        assert.ok(r.data.error);
        assert.equal(r.headers.get('Retry-After'), '60');
        // another IP is unaffected
        const o = await call(env, 'POST', '/v1/link', { body: { code: p.code }, headers: { 'CF-Connecting-IP': '198.51.100.1' } });
        assert.equal(o.status, 200);
        assert.equal(limiter.keys[0], '203.0.113.7');
        assert.equal(limiter.keys.at(-1), '198.51.100.1');
      });

      it('429 applies before the body is even parsed', async () => {
        env.LINK_LIMITER = { limit: async () => ({ success: false }) };
        const r = await call(env, 'POST', '/v1/link', { raw: 'garbage' });
        assert.equal(r.status, 429);
      });

      it('works with no limiter binding, or one that throws', async () => {
        const p = await newPlayer();
        delete env.LINK_LIMITER;
        assert.equal((await call(env, 'POST', '/v1/link', { body: { code: p.code } })).status, 200);
        env.LINK_LIMITER = { limit: async () => { throw new Error('down'); } };
        assert.equal((await call(env, 'POST', '/v1/link', { body: { code: p.code } })).status, 200);
        env.LINK_LIMITER = {}; // malformed binding
        assert.equal((await call(env, 'POST', '/v1/link', { body: { code: p.code } })).status, 200);
      });

      it('rejects GET with 405', async () => {
        assert.equal((await call(env, 'GET', '/v1/link')).status, 405);
      });

      it('full link flow: second device reads and continues the first device save', async () => {
        const p = await newPlayer();
        await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { bank: 100 } } });
        const l = await call(env, 'POST', '/v1/link', { body: { code: p.code.toLowerCase() } });
        const g = await call(env, 'GET', '/v1/saves/' + l.data.id);
        assert.deepEqual(g.data.save, { bank: 100 });
        const w = await call(env, 'PUT', '/v1/saves/' + l.data.id, { body: { save: { bank: 150 }, baseRev: g.data.rev } });
        assert.equal(w.status, 200);
        assert.equal(w.data.rev, 2);
      });
    });

    describe('routing', () => {
      beforeEach(reset);

      it('does no DDL on the happy path (the table is only created when a query says it is missing)', async () => {
        const p = await newPlayer();
        await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { a: 1 } } });
        await call(env, 'GET', '/v1/saves/' + p.id);
        if ('schemaRuns' in env.DB) assert.equal(env.DB.schemaRuns, 0);
      });

      it('creates the table and carries on when a query reports "no such table"', async () => {
        const real = env.DB;
        let made = false, created = 0;
        env.DB = {
          prepare(sql) {
            if (sql === SQL.createTable) return { run: async () => { made = true; created++; return { meta: { changes: 0 } }; } };
            const h = real.prepare(sql);
            if (made) return h;
            const boom = async () => { throw new Error('D1_ERROR: no such table: players'); };
            return { bind: () => ({ first: boom, run: boom }), first: boom, run: boom };
          },
        };
        const orig = console.error; console.error = () => {};
        try {
          assert.equal((await call(env, 'POST', '/v1/players')).status, 201);
        } finally { console.error = orig; }
        assert.equal(created, 1);
      });

      it('retries a transient D1 failure once (reads and creates), but never a PUT', async () => {
        const real = env.DB;
        const p = await newPlayer();
        let fails = 1;
        const flaky = {
          prepare(sql) {
            const h = real.prepare(sql);
            const wrap = (fn) => async (...a) => { if (fails > 0) { fails--; throw new Error('D1_ERROR: Network connection lost'); } return fn(...a); };
            return { bind: (...args) => { const b = h.bind(...args); return { first: wrap(() => b.first()), run: wrap(() => b.run()) }; } };
          },
        };
        const orig = console.error; console.error = () => {};
        try {
          env.DB = flaky;
          assert.equal((await call(env, 'POST', '/v1/players')).status, 201);   // failed once, retried, fine
          fails = 1;
          assert.equal((await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { a: 1 } } })).status, 500);   // not retried
          fails = 3;
          assert.equal((await call(env, 'POST', '/v1/players')).status, 500);   // gives up after two retries
        } finally { console.error = orig; env.DB = real; }
      });

      it('OPTIONS does not touch the database', async () => {
        env.DB = { prepare() { throw new Error('should not be called'); } };
        assert.equal((await call(env, 'OPTIONS', '/v1/players', { origin: 'http://localhost:8080' })).status, 204);
      });

      it('404 for unknown routes', async () => {
        for (const path of ['/', '/v1', '/v1/saves', '/v1/saves/', '/v2/players', '/v1/players/x', '/v1/saves/' + 'a'.repeat(32) + '/x']) {
          const r = await call(env, 'GET', path);
          assert.equal(r.status, 404, path);
          assert.ok(r.data.error);
          assert.equal(r.headers.get('Cache-Control'), 'no-store');
        }
      });

      it('500 with a JSON error if the database fails', async () => {
        env.DB = { prepare() { throw new Error('boom'); } };
        const orig = console.error; console.error = () => {};
        try {
          const r = await call(env, 'POST', '/v1/players', { origin: 'https://wilsonwa.github.io' });
          assert.equal(r.status, 500);
          assert.ok(r.data.error);
          assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://wilsonwa.github.io');
        } finally { console.error = orig; }
      });
    });

    describe('CORS', () => {
      beforeEach(reset);

      const allowed = [
        'https://wilsonwa.github.io',
        'capacitor://localhost',
        'ionic://localhost',
        'http://localhost',
        'http://localhost:8080',
        'http://127.0.0.1',
        'http://127.0.0.1:5500',
      ];
      const denied = [
        'https://evil.example',
        'https://wilsonwa.github.io.evil.example',
        'http://wilsonwa.github.io',
        'https://localhost',
        'http://localhost.evil.example',
        'http://localhost:8080/x',
        'http://127.0.0.2',
        'https://other.github.io',
        'null',
      ];

      it('OPTIONS preflight from an allowed origin: 204 with the CORS headers', async () => {
        for (const origin of allowed) {
          const r = await call(env, 'OPTIONS', '/v1/saves/' + 'a'.repeat(32), {
            origin,
            headers: { 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' },
          });
          assert.equal(r.status, 204, origin);
          assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
          assert.equal(r.headers.get('Access-Control-Allow-Methods'), 'GET, PUT, POST, OPTIONS');
          assert.equal(r.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
          assert.equal(r.headers.get('Access-Control-Max-Age'), '86400');
          assert.match(r.headers.get('Vary'), /Origin/);
        }
      });

      it('OPTIONS from other origins: 204 without Allow-Origin', async () => {
        for (const origin of denied) {
          const r = await call(env, 'OPTIONS', '/v1/players', { origin });
          assert.equal(r.status, 204, origin);
          assert.equal(r.headers.get('Access-Control-Allow-Origin'), null, origin);
          assert.match(r.headers.get('Vary'), /Origin/);
        }
      });

      it('normal responses reflect only allowed origins, including errors', async () => {
        for (const origin of allowed) {
          const r = await call(env, 'POST', '/v1/players', { origin });
          assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
          const e = await call(env, 'GET', '/nope', { origin });
          assert.equal(e.status, 404);
          assert.equal(e.headers.get('Access-Control-Allow-Origin'), origin);
        }
        for (const origin of denied) {
          const r = await call(env, 'POST', '/v1/players', { origin });
          assert.equal(r.status, 201);
          assert.equal(r.headers.get('Access-Control-Allow-Origin'), null, origin);
          assert.match(r.headers.get('Vary'), /Origin/);
        }
        const none = await call(env, 'POST', '/v1/players');
        assert.equal(none.headers.get('Access-Control-Allow-Origin'), null);
        assert.match(none.headers.get('Vary'), /Origin/);
      });

      it('429 and 413 responses still carry CORS headers', async () => {
        const origin = 'https://wilsonwa.github.io';
        env.LINK_LIMITER = { limit: async () => ({ success: false }) };
        const r = await call(env, 'POST', '/v1/link', { body: { code: 'AAAAAAAA' }, origin });
        assert.equal(r.status, 429);
        assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
        const p = await newPlayer();
        const b = await call(env, 'PUT', '/v1/saves/' + p.id, { body: { save: { s: 'x'.repeat(70000) } }, origin });
        assert.equal(b.status, 413);
        assert.equal(b.headers.get('Access-Control-Allow-Origin'), origin);
      });
    });
  });
}

describe('helpers', () => {
  it('normalizeCode strips non-alphanumerics and upper-cases', () => {
    assert.equal(normalizeCode('ab2c-d3ef'), 'AB2CD3EF');
    assert.equal(normalizeCode('  x y\tz '), 'XYZ');
  });
  it('isAllowedOrigin', () => {
    assert.equal(isAllowedOrigin('https://wilsonwa.github.io'), true);
    assert.equal(isAllowedOrigin('http://localhost:3000'), true);
    assert.equal(isAllowedOrigin('http://localhost:3000.evil'), false);
    assert.equal(isAllowedOrigin(null), false);
    assert.equal(isAllowedOrigin(''), false);
  });
});

suite('worker (fake D1)', makeFakeD1);
if (DatabaseSync) suite('worker (sqlite D1, real schema and SQL)', makeSqliteD1);
else describe('worker (sqlite D1, real schema and SQL)', () => {
  it('skipped: node:sqlite needs Node 22.5+ (runs in CI)', { skip: true }, () => {});
});
