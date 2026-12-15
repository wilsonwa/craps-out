/* =====================================================================
 * Game hub: the "Choose a game" picker, on-demand loading of the extra
 * tables, and the glue they share (menu sheet, chip tray, toasts, saving).
 *
 * Craps (app.js) and blackjack (blackjack.js) predate the hub and are
 * switched with their own code; every other table is a "hub game":
 *
 *   <id>.css          styles, prefixed .<id>- (loaded on demand)
 *   <id>-engine.js    rules, no DOM, node-testable (loaded on demand; a game may name another's with engine: '<file>')
 *   <id>.js           the table UI; ends with CasinoHub.define('<id>', factory)
 *
 * See docs/adding-a-game.md for the contract.
 * ===================================================================== */
(function () {
  'use strict';

  var Save = window.CasinoSave || null;
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // The order here is the order in the picker.
  var GAMES = [
    { id: 'craps', name: 'Craps', icon: '\uD83C\uDFB2', blurb: 'Pass line, odds and place bets. Standard or crapless table.', builtin: true },
    { id: 'bj', name: 'Blackjack', icon: '\uD83C\uDCA1', blurb: 'Up to three hands, strategy coach, card-counting trainer.', builtin: true },
    { id: 'roulette', name: 'Roulette', icon: '\u25CE', blurb: 'European or American wheel. Straight-ups, splits, streets, dozens and more.' },
    { id: 'baccarat', name: 'Baccarat', icon: '\u2660', blurb: 'Punto Banco. Player, Banker or Tie, with a bead plate and big road.' },
    { id: 'holdem', name: 'Hold\u2019em vs Bots', icon: '\u2665', blurb: 'No-limit Texas hold\u2019em poker against computer players, not the dealer.' },
    { id: 'uth', name: 'Ultimate Texas Hold\u2019em', icon: '\u2663', blurb: 'The casino table game: Ante, Blind and Trips against the dealer, raise up to 4x.' },
    { id: 'vpoker', name: 'Video Poker', icon: '\u2666', blurb: 'Jacks or Better and Deuces Wild, with a hold coach.' },
    { id: 'ultimatex', name: 'Ultimate X Poker', icon: '\u2716', blurb: 'Three, five or ten hands at once. Every win earns a multiplier for the next deal.', engine: 'vpoker-engine.js' },
  ];
  var BY_ID = {};
  GAMES.forEach(function (g) { BY_ID[g.id] = g; });
  var STORE_GAME = 'craps.game';

  var defs = {};      // id -> { root, ctrl }
  var loading = {};   // id -> [callbacks]
  var scripts = {};   // engine src -> { done, wait } once added to the page
  var cur = 'craps';
  var picker = null;
  var shell = function () { return window.CasinoShell; };

  function setLast(id) {
    try { localStorage.setItem(STORE_GAME, id); } catch (e) { /* ignore */ }
  }
  function heal() { if (shell()) shell().heal(); }
  function touch() { if (Save) Save.touch(); }

  // ---------------------------------------------------------------
  // Loading a hub game's files
  // ---------------------------------------------------------------
  function load(id, cb) {
    if (defs[id]) { cb(true); return; }
    if (loading[id]) { loading[id].push(cb); return; }
    loading[id] = [cb];
    var g = BY_ID[id], bad = false, left = 2;
    function done() {
      if (--left) return;
      var w = loading[id]; delete loading[id];
      var ok = !bad && !!defs[id];
      w.forEach(function (f) { try { f(ok); } catch (e) { /* ignore */ } });
    }
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = id + '.css';
    link.onload = done;
    link.onerror = function () { bad = true; done(); };
    document.head.appendChild(link);
    // a game may share another's rules (engine: '<file>'); an engine already on the page is not fetched again
    var files = [g.engine || id + '-engine.js', id + '.js'], i = 0;
    (function next() {
      if (i === files.length) { done(); return; }
      var src = files[i], shared = i === 0, rec = shared ? scripts[src] : null;
      i++;
      if (rec && rec.done) { next(); return; }
      if (rec) { rec.wait.push(function (ok) { if (ok) next(); else { bad = true; done(); } }); return; }
      if (shared) rec = scripts[src] = { done: false, wait: [] };
      function fin(ok) {
        var w = rec ? rec.wait : [];
        if (rec) { rec.done = ok; if (!ok) delete scripts[src]; }
        if (ok) next(); else { bad = true; done(); }
        w.forEach(function (f) { f(ok); });
      }
      var sc = document.createElement('script');
      sc.src = src;
      sc.onload = function () { fin(true); };
      sc.onerror = function () { fin(false); };
      document.body.appendChild(sc);
    })();
  }

  // ---------------------------------------------------------------
  // What each game gets from the hub
  // ---------------------------------------------------------------
  function toaster(root) {
    var box = el('div', 'toasts');
    box.setAttribute('aria-live', 'polite');
    root.appendChild(box);
    return function (msg, kind) {
      var t = el('div', 'toast' + (kind ? ' ' + kind : ''), msg);
      box.appendChild(t);
      while (box.children.length > 2) box.removeChild(box.firstChild);
      setTimeout(function () {
        t.classList.add('out');
        setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 260);
      }, kind === 'warn' ? 2600 : 2200);
    };
  }

  /** The standard menu sheet: Choose a game, Sound, New Game, Save & sync. The game adds sections to .body. */
  function makeMenu(ctx, opts) {
    opts = opts || {};
    var wrap = el('div', 'sheet-wrap');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', ctx.name + ' menu');
    wrap.hidden = true;
    var sheet = el('div', 'sheet');
    var head = el('div', 'sheet-head');
    head.appendChild(el('h2', '', opts.title || ctx.name));
    var x = el('button', 'sheet-close', '\u00D7');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close menu');
    head.appendChild(x);
    var body = el('div', 'sheet-body');
    var games = el('button', 'btn-pri game-switch', 'Choose a game');
    games.type = 'button';
    var actions = el('div', 'sheet-actions');
    var snd = el('button', 'btn-sec');
    snd.type = 'button';
    var ng = el('button', 'btn-danger', 'New Game');
    ng.type = 'button';
    actions.appendChild(snd);
    actions.appendChild(ng);
    var savePanel = el('section', 'sheet-sec save-sec');
    savePanel.setAttribute('aria-label', 'Save and sync');
    body.appendChild(games);
    body.appendChild(actions);
    body.appendChild(savePanel);
    sheet.appendChild(head);
    sheet.appendChild(body);
    wrap.appendChild(sheet);
    ctx.root.appendChild(wrap);

    var api = {
      el: wrap,
      body: body,
      onOpen: null,
      isOpen: function () { return !wrap.hidden; },
      open: function () {
        refresh();
        if (Save) Save.refreshPanels();
        if (api.onOpen) api.onOpen();
        wrap.hidden = false;
        body.scrollTop = 0;
      },
      close: function () { wrap.hidden = true; heal(); },
      refresh: refresh,
    };
    function refresh() {
      var on = shell().soundOn();
      snd.textContent = 'Sound: ' + (on ? 'On' : 'Off');
      snd.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    x.addEventListener('click', api.close);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) api.close(); });
    snd.addEventListener('click', function (e) { shell().toggleSound(e); refresh(); });
    games.addEventListener('click', function () { api.close(); openPicker(); });
    ng.addEventListener('click', function () {
      shell().confirm('New game?', 'This clears the ' + ctx.name + ' table and resets its credit to ' + shell().money(shell().startBankroll) + '.', 'New Game', function () {
        api.close();
        if (opts.onNewGame) opts.onNewGame();
        if (Save) Save.save();
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !wrap.hidden && !ctx.root.hidden) api.close();
    });
    if (Save) Save.mountPanel(savePanel, { toast: ctx.toast, confirm: shell().confirm, close: api.close });
    return api;
  }

  /** The chip tray, kept in step with the selected chip shared by every table. */
  function makeTray(container, onPick) {
    var tray = el('section', 'tray');
    tray.setAttribute('aria-label', 'Chips');
    var btns = [];
    shell().chips.forEach(function (v) {
      var b = el('button', 'tchip c' + v);
      b.type = 'button';
      b.dataset.v = String(v);
      b.setAttribute('aria-label', shell().money(v) + ' chip');
      var lab = el('b', '', shell().chipLabel(v));
      b.appendChild(lab);
      if (v === 10000) b.appendChild(el('b', '', shell().chipLabel(v))).setAttribute('aria-hidden', 'true');
      b.addEventListener('click', function () {
        shell().setChip(v);
        sync();
        shell().play('chip');
        if (onPick) onPick(v);
      });
      tray.appendChild(b);
      btns.push(b);
    });
    function sync() {
      var c = shell().getChip();
      btns.forEach(function (b) { b.classList.toggle('sel', parseInt(b.dataset.v, 10) === c); });
    }
    sync();
    container.appendChild(tray);
    return { el: tray, sync: sync };
  }

  // ---------------------------------------------------------------
  // define(): called by <id>.js
  // ---------------------------------------------------------------
  function define(id, factory) {
    var g = BY_ID[id];
    if (!g || g.builtin || defs[id]) return;
    var root = el('div', 'game-root');
    root.id = 'g-' + id;
    root.hidden = true;
    document.body.appendChild(root);
    var ctx = {
      id: id,
      name: g.name,
      root: root,
      shell: shell(),
      saved: Save ? Save.section(id) : null,
      money: shell().money,
      toast: toaster(root),
      changed: touch,
      openPicker: function () { openPicker(); },
      isVisible: function () { return !root.hidden; },
    };
    ctx.menu = function (opts) { return makeMenu(ctx, opts); };
    ctx.tray = function (container, onPick) { return makeTray(container, onPick); };
    var ctrl = factory(ctx);
    defs[id] = { root: root, ctrl: ctrl, ctx: ctx };
    if (Save) {
      Save.register(id, {
        snapshot: function () { return ctrl.snapshot(); },
        prefs: function () { return root.hidden ? {} : { game: id }; },
        canApply: function () { return !ctrl.canApply || ctrl.canApply(); },
        apply: function (snap) { ctrl.apply(snap); },
        toast: ctx.toast,
        visible: function () { return !root.hidden; },
      });
    }
  }

  // ---------------------------------------------------------------
  // Switching
  // ---------------------------------------------------------------
  function hideExtras(except) {
    Object.keys(defs).forEach(function (id) {
      var d = defs[id];
      if (id === except || d.root.hidden) return;
      d.root.hidden = true;
      var m = d.root.querySelector('.sheet-wrap');
      if (m) m.hidden = true;
      if (d.ctrl.hide) d.ctrl.hide();
    });
  }

  function showBuiltin(id) {
    hideExtras();
    var bj = window.CasinoBlackjack;
    if (id === 'bj') {
      shell().loadBlackjack(function (ok) {
        if (ok && window.CasinoBlackjack) window.CasinoBlackjack.show('bj');
        else failed();
        finish(id);
      });
      return;
    }
    if (bj) bj.show('craps');
    else { $('app').hidden = false; shell().refresh(); setLast('craps'); }
    finish(id);
  }

  function showExtra(id) {
    load(id, function (ok) {
      if (!ok) { failed(); return; }
      var d = defs[id];
      $('app').hidden = true;
      var bj = $('bj');
      if (bj) bj.hidden = true;
      var m1 = $('menu'), m2 = $('bj-menu');
      if (m1) m1.hidden = true;
      if (m2) m2.hidden = true;
      hideExtras(id);
      d.root.hidden = false;
      setLast(id);
      heal();
      if (d.ctrl.show) d.ctrl.show();
      finish(id);
    });
  }

  function finish(id) {
    cur = id;
    document.documentElement.classList.remove('boot-bj');
    touch();
  }

  function failed() {
    document.documentElement.classList.remove('boot-bj');
    var t = shell() && shell().toast;
    if (t) t('Could not load that game. Check your connection.', 'warn');
  }

  function open(id) {
    var g = BY_ID[id];
    closePicker();
    if (!g) return;
    if (g.builtin) showBuiltin(id);
    else showExtra(id);
  }

  // ---------------------------------------------------------------
  // The picker
  // ---------------------------------------------------------------
  function buildPicker() {
    var wrap = el('div', 'sheet-wrap');
    wrap.id = 'hub-picker';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Choose a game');
    wrap.hidden = true;
    var sheet = el('div', 'sheet');
    var head = el('div', 'sheet-head');
    head.appendChild(el('h2', '', 'Choose a game'));
    var x = el('button', 'sheet-close', '\u00D7');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    head.appendChild(x);
    var body = el('div', 'sheet-body');
    var grid = el('div', 'hub-grid');
    GAMES.forEach(function (g) {
      var b = el('button', 'hub-card');
      b.type = 'button';
      b.dataset.id = g.id;
      b.appendChild(el('span', 'hub-icon', g.icon));
      var t = el('span', 'hub-txt');
      t.appendChild(el('b', '', g.name));
      t.appendChild(el('small', '', g.blurb));
      b.appendChild(t);
      b.addEventListener('click', function () { open(g.id); });
      grid.appendChild(b);
    });
    body.appendChild(grid);
    body.appendChild(el('p', 'muted small', 'Every table keeps its own credit and is saved separately. Play money only, no real stakes.'));
    sheet.appendChild(head);
    sheet.appendChild(body);
    wrap.appendChild(sheet);
    document.body.appendChild(wrap);
    x.addEventListener('click', closePicker);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closePicker(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !wrap.hidden) closePicker(); });
    return wrap;
  }
  function whichIsUp() {
    var up = 'craps', bj = $('bj');
    if (bj && !bj.hidden) up = 'bj';
    Object.keys(defs).forEach(function (id) { if (!defs[id].root.hidden) up = id; });
    return up;
  }
  function openPicker() {
    if (!picker) picker = buildPicker();
    cur = whichIsUp();
    picker.querySelectorAll('.hub-card').forEach(function (b) {
      var on = b.dataset.id === cur;
      b.classList.toggle('on', on);
      b.setAttribute('aria-current', on ? 'true' : 'false');
    });
    var m1 = $('menu'), m2 = $('bj-menu');
    if (m1) m1.hidden = true;
    if (m2) m2.hidden = true;
    picker.hidden = false;
    // the two older tables' files are fetched while the picker is up, so a tap on Blackjack is instant
    if (shell() && shell().loadBlackjack) shell().loadBlackjack(null);
  }
  function closePicker() { if (picker) picker.hidden = true; heal(); }

  function wire() {
    ['btn-games', 'bj-btn-games'].forEach(function (id) {
      var b = $(id);
      if (b) b.addEventListener('click', openPicker);
    });
  }
  wire();

  function bootLast() {
    var last = Save ? Save.pref('game') : undefined;
    if (!last) { try { last = localStorage.getItem(STORE_GAME); } catch (e) { /* ignore */ } }
    var g = BY_ID[last];
    if (g && !g.builtin && window.CasinoShell) open(last);
    else document.documentElement.classList.remove('boot-bj');
  }
  // app.js builds CasinoShell on DOMContentLoaded; this listener is registered after it
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootLast);
  else setTimeout(bootLast, 0);

  window.CasinoHub = {
    games: GAMES,
    define: define,
    open: open,
    openPicker: openPicker,
    closePicker: closePicker,
    current: function () { return whichIsUp(); },
  };
})();
