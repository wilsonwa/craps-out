/* =====================================================================
 * Saved games: resume exactly where you left off, on this device and,
 * when a save server is configured (save-config.js), on every device that
 * shares the same sync code.
 *
 * Save document (localStorage 'craps.save', and the server copy):
 *   { v: 1, savedAt: <ms>, craps: <CrapsGame snapshot>, bj: <BlackjackGame snapshot>,
 *     prefs: { game, chip, sound, decks, coach, count, million } }
 *
 * The tables register themselves (register(name, provider)); this module
 * builds the document from them, writes it locally (debounced, and at once
 * when the page is hidden) and keeps it in step with the server:
 *   POST {base}/v1/players            -> { id, code }
 *   GET  {base}/v1/saves/{id}         -> 200 { save, rev, updatedAt } | 404
 *   PUT  {base}/v1/saves/{id}  { save, baseRev } -> 200 { rev, updatedAt }
 *                                     | 409 { save, rev, updatedAt } (server is newer)
 *   POST {base}/v1/link  { code }     -> 200 { id, code } | 404
 * Conflicts: with no unsynced local changes the server copy wins; when both
 * changed, the copy with the later savedAt wins. Network trouble is silent
 * and retried with backoff; play never waits for the network.
 * ===================================================================== */
(function () {
  'use strict';

  var LOCAL_KEY = 'craps.save';
  var PLAYER_KEY = 'craps.player';
  var SYNC_KEY = 'craps.sync';
  var SECTIONS = ['craps', 'bj', 'roulette', 'baccarat', 'holdem', 'vpoker', 'ultimatex', 'uth'];
  var PREF_KEYS = ['game', 'chip', 'sound', 'decks', 'coach', 'count', 'million'];
  var LOCAL_DELAY = 300;
  var PUSH_DELAY = 2000;
  var TIMEOUT = 8000;
  var BACKOFF = [5000, 15000, 30000, 60000, 120000, 300000];
  var APPLY_RETRY = 400;

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function readJSON(key) {
    try { var s = localStorage.getItem(key); return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }
  function writeJSON(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch (e) { return false; }
  }
  function base() {
    var u = window.CRAPS_SAVE_URL;
    return typeof u === 'string' ? u.trim().replace(/\/+$/, '') : '';
  }
  function validDoc(d) {
    return isObj(d) && d.v === 1 && typeof d.savedAt === 'number' && Number.isFinite(d.savedAt);
  }
  function validPlayer(p) {
    return isObj(p) && typeof p.id === 'string' && /^[0-9a-f]{32}$/i.test(p.id) &&
      typeof p.code === 'string' && /^[0-9A-Z]{8}$/.test(p.code);
  }
  function normPrefs(p) {
    var out = {};
    if (!isObj(p)) return out;
    PREF_KEYS.forEach(function (k) { if (p[k] !== undefined && p[k] !== null) out[k] = p[k]; });
    return out;
  }
  /** What a document holds, without the time stamp: equal bodies need no save. */
  function bodyOf(d) {
    var o = {};
    SECTIONS.forEach(function (n) { o[n] = d[n] || null; });
    o.prefs = normPrefs(d.prefs);
    return JSON.stringify(o);
  }
  /** Just the tables: savedAt moves only when these change, so a preference alone never outranks play. */
  function tablesOf(d) {
    var o = {};
    SECTIONS.forEach(function (n) { o[n] = d[n] || null; });
    return JSON.stringify(o);
  }
  function normalizeCode(s) { return String(s || '').replace(/[^0-9a-z]/gi, '').toUpperCase(); }
  function showCode(c) { return c ? c.slice(0, 4) + '-' + c.slice(4) : ''; }

  // ===================================================================
  // State
  // ===================================================================
  var doc = readJSON(LOCAL_KEY);
  if (!validDoc(doc)) doc = null;
  var lastBody = doc ? bodyOf(doc) : null;
  var player = readJSON(PLAYER_KEY);
  if (!validPlayer(player)) player = null;
  var sync = readJSON(SYNC_KEY);
  if (!isObj(sync)) sync = {};
  sync = {
    rev: Number.isInteger(sync.rev) ? sync.rev : null,
    dirty: !!sync.dirty,
    syncedAt: typeof sync.syncedAt === 'number' ? sync.syncedAt : 0,
  };
  var regs = {};          // name -> provider
  var pending = null;     // { doc, names } a server copy waiting for the tables to be idle
  var localTimer = 0, pushTimer = 0, retryTimer = 0, applyTimer = 0;
  var failed = false, backoff = 0, linking = false, started = false;
  var chain = Promise.resolve();
  var panels = [];

  function writeSync() { writeJSON(SYNC_KEY, sync); }
  function writeLocal() { if (doc) writeJSON(LOCAL_KEY, doc); }

  // ===================================================================
  // Building and writing the local save
  // ===================================================================
  function build() {
    var d = { v: 1, savedAt: 0 };
    var prefs = normPrefs(doc && doc.prefs);
    SECTIONS.forEach(function (n) {
      var r = regs[n], snap = null;
      if (r) {
        try { snap = r.snapshot(); } catch (e) { snap = null; }
        try {
          var p = r.prefs ? r.prefs() : null;
          if (isObj(p)) Object.keys(p).forEach(function (k) { prefs[k] = p[k]; });
        } catch (e) { /* ignore */ }
      }
      // a table that is not running keeps what the save already had
      d[n] = snap || (doc ? doc[n] || null : null);
    });
    d.prefs = normPrefs(prefs);
    return d;
  }

  /** Write the local save now if anything changed. Returns true if it did. */
  function flush() {
    clearTimeout(localTimer);
    localTimer = 0;
    if (pending) return false; // a server copy is about to replace the tables
    if (!SECTIONS.some(function (n) { return !!regs[n]; })) return false;
    var d = build();
    var body = bodyOf(d);
    if (body === lastBody) return false;
    d.savedAt = doc && tablesOf(d) === tablesOf(doc) ? doc.savedAt : Math.max(Date.now(), doc ? doc.savedAt + 1 : 0);
    doc = d;
    lastBody = body;
    writeLocal();
    sync.dirty = true;
    writeSync();
    schedulePush(PUSH_DELAY);
    updatePanels();
    return true;
  }

  function touch() {
    if (localTimer) return;
    localTimer = setTimeout(flush, LOCAL_DELAY);
  }

  // ===================================================================
  // Server
  // ===================================================================
  function request(method, path, body, keepalive) {
    var url = base() + path;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, TIMEOUT);
    var opts = { method: method, cache: 'no-store', credentials: 'omit', mode: 'cors' };
    if (body !== undefined) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    if (keepalive) opts.keepalive = true;
    if (ctrl) opts.signal = ctrl.signal;
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
        clearTimeout(timer);
        return { status: r.status, data: data };
      });
    }, function (err) { clearTimeout(timer); throw err; });
  }

  function httpError(r) { var e = new Error('HTTP ' + r.status); e.status = r.status; return e; }

  /** Run tasks one after another so two requests never race each other. */
  function serial(task) {
    var p = chain.then(function () { return task(); });
    chain = p.catch(function () {});
    return p;
  }
  function background(task) {
    return serial(task).then(succeeded, failedNow);
  }
  function succeeded() {
    failed = false;
    backoff = 0;
    clearTimeout(retryTimer);
    retryTimer = 0;
    updatePanels();
  }
  function failedNow(err) {
    if (!base()) return;
    failed = true;
    clearTimeout(retryTimer);
    var wait = BACKOFF[Math.min(backoff, BACKOFF.length - 1)];
    backoff++;
    retryTimer = setTimeout(function () { retryTimer = 0; background(pullTask); }, wait);
    updatePanels();
    if (err && window.console && console.debug) console.debug('[save] sync failed, retrying in ' + wait / 1000 + 's:', err && err.message);
  }
  function markSynced() {
    sync.syncedAt = Date.now();
    writeSync();
  }
  function forgetPlayer() {
    player = null;
    try { localStorage.removeItem(PLAYER_KEY); } catch (e) { /* ignore */ }
    sync.rev = null;
    sync.dirty = true;
    writeSync();
  }

  function ensurePlayer() {
    if (player) return Promise.resolve(player);
    if (!base()) return Promise.resolve(null);
    return request('POST', '/v1/players', {}).then(function (r) {
      if (r.status >= 200 && r.status < 300 && r.data && validPlayer({ id: r.data.id, code: normalizeCode(r.data.code) })) {
        player = { id: r.data.id, code: normalizeCode(r.data.code) };
        writeJSON(PLAYER_KEY, player);
        // a brand-new player has nothing on the server yet: this device's game goes up
        sync.rev = null;
        sync.dirty = true;
        writeSync();
        updatePanels();
        return player;
      }
      throw httpError(r);
    });
  }

  function pullTask() {
    if (!base()) return null;
    return ensurePlayer().then(function (p) {
      if (!p) return null;
      return request('GET', '/v1/saves/' + p.id).then(function (r) {
        if (r.status === 200 && r.data) return receive(r.data, 0);
        if (r.status === 404) {
          if (r.data && /unknown player/i.test(String(r.data.error || ''))) {
            // the server no longer knows this player: start again with a new code
            forgetPlayer();
            return pushTask(0);
          }
          // no save on the server yet: send ours
          sync.rev = null;
          sync.dirty = true;
          return pushTask(0);
        }
        throw httpError(r);
      });
    });
  }

  /** A server copy arrived (from a pull, or with a 409). Decide who wins. */
  function receive(data, tries) {
    var server = data.save, rev = Number.isInteger(data.rev) ? data.rev : null;
    if (!validDoc(server)) {
      // unreadable server copy: ours replaces it
      sync.rev = rev;
      sync.dirty = true;
      return pushTask(tries + 1);
    }
    if (rev !== null && rev === sync.rev && !tries) {
      if (sync.dirty) return pushTask(0);
      markSynced();
      return null;
    }
    flush(); // make sure the local copy is current before comparing
    var localNewer = sync.dirty && doc && doc.savedAt > server.savedAt;
    if (localNewer) {
      sync.rev = rev;
      writeSync();
      return pushTask(tries + 1);
    }
    sync.rev = rev;
    sync.dirty = false;
    markSynced();
    // announce it only when the tables themselves change
    if (!doc || bodyOf(server) !== lastBody) adopt(server, doc && tablesOf(server) === tablesOf(doc) ? false : undefined);
    return null;
  }

  function pushTask(tries, keepalive) {
    tries = tries || 0;
    if (!base()) return null;
    if (tries > 4) throw new Error('too many save conflicts');
    if (!doc) flush();
    if (!sync.dirty || !doc || pending) return null;
    return ensurePlayer().then(function (p) {
      if (!p) return null;
      var sent = doc;
      return request('PUT', '/v1/saves/' + p.id, { save: sent, baseRev: sync.rev }, keepalive).then(function (r) {
        if (r.status === 200 && r.data) {
          if (Number.isInteger(r.data.rev)) sync.rev = r.data.rev;
          if (doc === sent) sync.dirty = false;
          else schedulePush(PUSH_DELAY);
          markSynced();
          return null;
        }
        if (r.status === 409 && r.data) return receive(r.data, tries + 1);
        if (r.status === 404) {
          forgetPlayer();
          return pushTask(tries + 1, keepalive);
        }
        throw httpError(r);
      });
    });
  }

  function schedulePush(delay) {
    if (!base()) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { pushTimer = 0; background(function () { return pushTask(0); }); }, delay);
  }

  /** Pull, then push anything unsynced. */
  function syncNow() {
    if (!base()) { updatePanels(); return Promise.resolve(); }
    clearTimeout(retryTimer);
    retryTimer = 0;
    return background(pullTask);
  }

  // ===================================================================
  // Putting a save from elsewhere on the tables
  // ===================================================================
  function adopt(server, announce) {
    clearTimeout(pushTimer);
    pushTimer = 0;
    clearTimeout(localTimer);
    localTimer = 0;
    pending = { doc: server, names: SECTIONS.filter(function (n) { return !!regs[n]; }), announce: announce };
    applyPending();
  }

  function applyPending() {
    clearTimeout(applyTimer);
    applyTimer = 0;
    if (!pending) return;
    var p = pending, left = [], prefs = normPrefs(p.doc.prefs);
    p.names.forEach(function (n) {
      var r = regs[n], ready = true;
      try { ready = !r.canApply || r.canApply(); } catch (e) { ready = true; }
      if (!ready) { left.push(n); return; }
      try { r.apply(p.doc[n] || null, prefs); } catch (e) { if (window.console) console.error('[save] could not apply ' + n, e); }
    });
    if (left.length) {
      p.names = left;
      applyTimer = setTimeout(applyPending, APPLY_RETRY);
      return;
    }
    pending = null;
    var live = build();
    if (tablesOf(live) === tablesOf(p.doc)) {
      // both tables took it; device-only differences (which table is showing) need no upload
      live.savedAt = p.doc.savedAt;
      doc = live;
      lastBody = bodyOf(doc);
      writeLocal();
    } else {
      // a table could not take its part: the live state goes back up
      doc = p.doc;
      lastBody = bodyOf(doc);
      writeLocal();
      flush();
    }
    updatePanels();
    if (p.announce !== false) notify(p.announce || 'Loaded your latest game from another device.', 'good');
  }

  function notify(msg, kind) {
    var shown = false;
    SECTIONS.forEach(function (n) {
      var r = regs[n];
      if (shown || !r || !r.toast) return;
      var vis = true;
      try { vis = !r.visible || r.visible(); } catch (e) { /* ignore */ }
      if (vis) { r.toast(msg, kind); shown = true; }
    });
  }

  // ===================================================================
  // Linking another device's code
  // ===================================================================
  function link(code, ctx) {
    linking = true;
    updatePanels();
    var fail = function (msg) { ctx.toast(msg, 'warn'); };
    return serial(function () {
      return request('POST', '/v1/link', { code: code }).then(function (r) {
        if (r.status === 404) { fail('No save found for code ' + showCode(code) + '.'); return; }
        if (r.status === 429) { fail('Too many tries. Wait a minute and try again.'); return; }
        var got = r.data && { id: r.data.id, code: normalizeCode(r.data.code) };
        if (r.status !== 200 || !validPlayer(got)) throw httpError(r);
        player = got;
        writeJSON(PLAYER_KEY, player);
        clearTimeout(pushTimer);
        pushTimer = 0;
        sync.rev = null;
        sync.dirty = false;
        writeSync();
        return request('GET', '/v1/saves/' + got.id).then(function (g) {
          if (g.status === 200 && g.data && validDoc(g.data.save)) {
            sync.rev = Number.isInteger(g.data.rev) ? g.data.rev : null;
            markSynced();
            if (ctx.close) ctx.close();
            adopt(g.data.save, 'Linked: now playing the save from the other device.');
          } else if (g.status === 404) {
            sync.dirty = true;
            writeSync();
            ctx.toast('Linked. That code has no save yet, so this device’s game was kept.', 'good');
            schedulePush(0);
          } else throw httpError(g);
        });
      });
    }).then(function () { succeeded(); }, function () {
      fail('Could not reach the sync server. Try again when you are online.');
    }).then(function () { linking = false; updatePanels(); });
  }

  // ===================================================================
  // Menu panel ("Save & sync"), shared by both tables
  // ===================================================================
  function ago(ms) {
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 45) return 'just now';
    var m = Math.round(s / 60);
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    if (h < 24) return h + ' h ago';
    return Math.round(h / 24) + ' d ago';
  }

  function statusText() {
    if (!base()) return 'Saved on this device · Sync server not set up yet';
    if (linking) return 'Linking…';
    var offline = failed || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (offline) return 'Offline — will sync when back online';
    if (!sync.dirty && sync.syncedAt) return 'Synced ' + ago(sync.syncedAt);
    return 'Saved on this device · syncing…';
  }

  function mountPanel(sec, ctx) {
    if (!sec || sec.dataset.mounted) return;
    sec.dataset.mounted = '1';
    sec.classList.add('save-sec');
    sec.innerHTML =
      '<h3>Save &amp; sync</h3>' +
      '<p class="save-status" aria-live="polite"></p>' +
      '<div class="save-sync">' +
        '<div class="save-row">' +
          '<span class="save-lbl">Your sync code</span>' +
          '<code class="save-code"></code>' +
          '<button type="button" class="btn-sec save-copy">Copy</button>' +
        '</div>' +
        '<label class="save-lbl save-lbl-in">Use a code from another device</label>' +
        '<div class="save-row">' +
          '<input class="save-input" type="text" inputmode="text" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="XXXX-XXXX" aria-label="Sync code from another device">' +
          '<button type="button" class="btn-sec save-use">Use</button>' +
        '</div>' +
        '<p class="muted small">Enter your code on another iPhone or browser to play the same game there.</p>' +
      '</div>';
    var P = {
      sec: sec, ctx: ctx,
      status: sec.querySelector('.save-status'),
      syncBox: sec.querySelector('.save-sync'),
      code: sec.querySelector('.save-code'),
      copy: sec.querySelector('.save-copy'),
      input: sec.querySelector('.save-input'),
      use: sec.querySelector('.save-use'),
    };
    var id = 'save-in-' + panels.length;
    P.input.id = id;
    sec.querySelector('.save-lbl-in').setAttribute('for', id);
    P.copy.addEventListener('click', function () {
      if (!player) return;
      copyText(showCode(player.code)).then(function () { ctx.toast('Sync code copied.', 'good'); },
        function () { ctx.toast('Your sync code is ' + showCode(player.code) + '.'); });
    });
    var submit = function () {
      var code = normalizeCode(P.input.value);
      if (code.length !== 8) { ctx.toast('A sync code is 8 letters and numbers, like ABCD-2345.', 'warn'); return; }
      if (!base()) { ctx.toast('Sync server not set up yet.', 'warn'); return; }
      if (player && player.code === code) { ctx.toast('That is this device’s own code.', 'warn'); return; }
      try { P.input.blur(); } catch (e) { /* ignore */ }
      ctx.confirm('Use code ' + showCode(code) + '?',
        'This replaces this device’s balance and both tables with the save from the other device. What is on this device now will be lost.',
        'Use Code', function () { P.input.value = ''; link(code, ctx); });
    };
    P.use.addEventListener('click', submit);
    P.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      e.stopPropagation(); // table shortcuts (H, S, D, P, Enter) must not fire while typing
    });
    panels.push(P);
    updatePanel(P);
  }

  function updatePanel(P) {
    var on = !!base();
    P.status.textContent = statusText();
    P.syncBox.hidden = !on;
    if (!on) return;
    P.code.textContent = player ? showCode(player.code) : (failed ? '—' : 'getting a code…');
    P.copy.disabled = !player;
    P.use.disabled = linking;
  }
  function updatePanels() { panels.forEach(updatePanel); }

  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).catch(function () { return legacyCopy(t); });
    }
    return legacyCopy(t);
  }
  function legacyCopy(t) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }

  // ===================================================================
  // Lifecycle
  // ===================================================================
  function onHide() {
    flush();
    if (base() && sync.dirty && doc && !pending) {
      clearTimeout(pushTimer);
      pushTimer = 0;
      // the page may be frozen any moment now: send it straight away, keepalive
      try { Promise.resolve(pushTask(0, true)).catch(function () {}); } catch (e) { /* ignore */ }
    }
  }
  var lastPull = 0;
  function onShow() {
    if (Date.now() - lastPull < 3000) return;
    lastPull = Date.now();
    syncNow();
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') onHide();
    else if (document.visibilityState === 'visible') onShow();
  });
  window.addEventListener('pagehide', onHide);
  window.addEventListener('online', function () { syncNow(); });
  window.addEventListener('offline', updatePanels);

  function start() {
    if (started) return;
    started = true;
    flush();
    lastPull = Date.now();
    syncNow();
  }
  if (document.readyState === 'complete') setTimeout(start, 0);
  else window.addEventListener('load', function () { setTimeout(start, 0); });

  // ===================================================================
  // Public
  // ===================================================================
  window.CasinoSave = {
    /** A table's saved snapshot, or null. */
    section: function (name) { return doc && doc[name] ? doc[name] : null; },
    /** A saved preference, or undefined. */
    pref: function (key) { return doc && isObj(doc.prefs) ? doc.prefs[key] : undefined; },
    /**
     * provider: { snapshot(), prefs(), apply(snapshot, prefs), canApply(),
     *             toast(msg, kind), visible() }
     */
    register: function (name, provider) { regs[name] = provider; },
    /** Something changed: save soon. */
    touch: touch,
    /** Save now. */
    save: function () { flush(); },
    sync: syncNow,
    mountPanel: mountPanel,
    refreshPanels: updatePanels,
    normalizeCode: normalizeCode,
    formatCode: showCode,
    status: function () {
      return {
        server: base(), player: player ? { code: player.code } : null, rev: sync.rev,
        dirty: sync.dirty, syncedAt: sync.syncedAt, failed: failed, pending: !!pending,
        savedAt: doc ? doc.savedAt : 0, text: statusText(),
      };
    },
  };
})();
