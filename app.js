/**
 * Bubble Craps — UI controller.
 * Drives the CrapsGame engine (craps-engine.js) and owns every pixel on screen.
 *
 * Sections: config · debug hooks · helpers · sound · DOM build · render ·
 *           dice · roll flow · placing bets · odds popup · popover · gestures ·
 *           buttons · menu · dialogs · boot
 */
(function () {
  'use strict';

  // ===================================================================
  // Config
  // ===================================================================
  // Every number box the table can show. 2, 3, 11 and 12 (XNUM) are shown only
  // on a crapless table; the standard table shows the six classic points.
  var POINTS = [2, 3, 4, 5, 6, 8, 9, 10, 11, 12];
  var XNUM = { 2: 1, 3: 1, 11: 1, 12: 1 };
  var HORN = ['horn-2', 'horn-3', 'horn-11', 'horn-12'];
  var CHIPS = [5, 25, 100, 500, 1000, 5000, 10000];
  var START_BANKROLL = 50000; // also the New Game reset value (engine reset() reuses it)
  var HOLD_MS = 420;
  var DRAG_TOL = 14; // px (Euclidean) a press on a draggable bet must travel to become a drag
  var TUMBLE_MS = 900;
  var STORE = { sound: 'craps.sound', chip: 'craps.chip', million: 'craps.million' };
  var MILLION = 1000000; // easter egg: one-time celebration the first time credit reaches this

  var TRUE_ODDS = { 2: '6:1', 3: '2:1', 4: '2:1', 5: '3:2', 6: '6:5', 8: '6:5', 9: '3:2', 10: '2:1', 11: '2:1', 12: '6:1' };
  var PLACE_PAY = { 2: '11:2', 3: '11:4', 4: '9:5', 5: '7:5', 6: '7:6', 8: '7:6', 9: '7:5', 10: '9:5', 11: '11:4', 12: '11:2' };
  var LAY_PAY = { 2: '1:6', 3: '1:2', 4: '1:2', 5: '2:3', 6: '5:6', 8: '5:6', 9: '2:3', 10: '1:2', 11: '1:2', 12: '1:6' };

  var PROPS = [
    { spot: 'hard-4', area: 'h4', name: 'Hard 4', dice: [2, 2], pay: '7 to 1' },
    { spot: 'hard-6', area: 'h6', name: 'Hard 6', dice: [3, 3], pay: '9 to 1' },
    { spot: 'hard-8', area: 'h8', name: 'Hard 8', dice: [4, 4], pay: '9 to 1' },
    { spot: 'hard-10', area: 'h10', name: 'Hard 10', dice: [5, 5], pay: '7 to 1' },
    { spot: 'any-seven', area: 'a7', name: 'Any 7', pay: '4 to 1' },
    { spot: 'any-craps', area: 'ac', name: 'Any Craps', pay: '7 to 1' },
    { spot: 'horn-2', area: 'y2', name: '2', dice: [1, 1], pay: '30 to 1' },
    { spot: 'horn-3', area: 'y3', name: '3', dice: [1, 2], pay: '15 to 1' },
    { spot: 'horn-11', area: 'y11', name: '11', dice: [5, 6], pay: '15 to 1' },
    { spot: 'horn-12', area: 'y12', name: '12', dice: [6, 6], pay: '30 to 1' },
    { spot: 'horn', area: 'hn', name: 'Horn', pay: '2 · 3 · 11 · 12' },
  ];

  var NAMES = {
    'pass': 'Pass Line', 'dont-pass': "Don't Pass", 'come': 'Come', 'dont-come': "Don't Come",
    'pass-odds': 'Pass Odds', 'dont-pass-odds': "Don't Pass Odds", 'come-odds': 'Come Odds',
    'dont-come-odds': "Don't Come Odds", 'field': 'Field', 'big-6': 'Big 6', 'big-8': 'Big 8',
    'any-seven': 'Any 7', 'any-craps': 'Any Craps', 'horn-2': '2 (Aces)', 'horn-3': '3 (Ace-Deuce)',
    'horn-11': '11 (Yo)', 'horn-12': '12 (Boxcars)', 'put': 'Put', 'small': 'Small', 'tall': 'Tall',
    'all': 'All', 'horn': 'Horn',
  };
  POINTS.forEach(function (n) {
    NAMES['place-' + n] = 'Place ' + n;
    NAMES['buy-' + n] = 'Buy ' + n;
    NAMES['lay-' + n] = 'Lay ' + n;
  });
  [4, 6, 8, 10].forEach(function (n) { NAMES['hard-' + n] = 'Hard ' + n; });

  var TOGGLEABLE = /^(place|buy|lay)-\d+$|^big-[68]$|^hard-\d+$/;
  var POINTED = { 'come': 1, 'dont-come': 1, 'come-odds': 1, 'dont-come-odds': 1 };

  // ===================================================================
  // Engine + debug hooks
  // ===================================================================
  var params = new URLSearchParams(location.search);
  var DEBUG = params.get('debug') === '1';
  var SAFE_TEST = DEBUG && params.get('safe') === '1';
  var rollQueue = [];

  var game = DEBUG
    ? new CrapsGame(START_BANKROLL, { randomFn: function () { return rollQueue.length ? rollQueue.shift() : Math.random(); } })
    : new CrapsGame(START_BANKROLL);

  // ===================================================================
  // State
  // ===================================================================
  var ui = {
    chip: 25,
    rolling: false,
    sound: true,
    log: [],          // per-roll records for the menu
    offers: [],       // queued odds offers
    odds: null,       // open odds popup context
    pop: null,        // open popover context
    gesture: null,    // active pointer gesture
    spin: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    lastPointerType: 'mouse',
  };
  var landscapeMQ = window.matchMedia ? window.matchMedia('(orientation: landscape)') : null;
  var reduceMotion = window.matchMedia ?window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  // Saved games (save.js). Optional: without it the tables simply start fresh.
  var Save = window.CasinoSave || null;
  function saveSoon() { if (Save) Save.touch(); }

  // preferences: the save first, then the older one-key-per-setting store
  try {
    var savedSound = Save ? Save.pref('sound') : undefined;
    var savedChip = Save ? Save.pref('chip') : undefined;
    if (typeof savedSound === 'boolean') ui.sound = savedSound;
    else if (localStorage.getItem(STORE.sound) === '0') ui.sound = false;
    var c = CHIPS.indexOf(savedChip) !== -1 ? savedChip : parseInt(localStorage.getItem(STORE.chip), 10);
    if (CHIPS.indexOf(c) !== -1) ui.chip = c;
    ui.millionDone = (Save && Save.pref('million') === true) || localStorage.getItem(STORE.million) === '1';
  } catch (e) { /* storage unavailable */ }

  // ===================================================================
  // Helpers
  // ===================================================================
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function cents(x) { return Math.round(x * 100); }
  function money(x, forceCents) {
    var neg = x < 0; x = Math.abs(x);
    var whole = cents(x) % 100 === 0;
    var s = (whole && !forceCents)
      ? Math.round(x).toLocaleString('en-US')
      : x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (neg ? '−' : '') + '$' + s;
  }
  function chipClass(a) {
    if (a >= 10000) return 'c10000'; // rectangular plaque
    if (a >= 5000) return 'c5000';
    if (a >= 1000) return 'c1000';
    if (a >= 500) return 'c500';
    if (a >= 100) return 'c100';
    if (a >= 25) return 'c25';
    if (a >= 5) return 'c5';
    return 'c1';
  }
  function chipLabel(a) {
    if (a >= 10000) return Math.floor(a / 1000) + 'K';
    if (a >= 1000) return (Math.floor(a / 100) / 10).toString().replace(/\.0$/, '') + 'K';
    return String(Math.round(a));
  }
  function name(t, p) {
    var n = NAMES[t] || t;
    if (p != null && POINTED[t]) n += ' ' + p;
    return n;
  }
  // getBets() deep-copies every wager. A render asks for the bets ~70 times,
  // so render() takes one snapshot and every helper reads from it.
  var betSnap = null;
  function bets() { return betSnap || game.getBets(); }
  function sumOf(t, p) {
    var arr = bets()[t] || [];
    var c = 0;
    arr.forEach(function (b) { if (p === undefined || b.point === p) c += cents(b.amount); });
    return c / 100;
  }
  function parseSpot(spot) {
    var at = spot.indexOf('@');
    if (at !== -1) return { type: spot.slice(0, at), point: parseInt(spot.slice(at + 1), 10) };
    if (spot === 'come' || spot === 'dont-come') return { type: spot, point: null };
    return { type: spot, point: undefined };
  }
  function spotAmount(spot) {
    if (spot === 'horn') { var t = 0; HORN.forEach(function (h) { t += sumOf(h); }); return t; }
    var s = parseSpot(spot);
    return sumOf(s.type, s.point);
  }
  function isOn(type) {
    var arr = bets()[type];
    if (!arr || !arr.length) return true;
    return arr.some(function (b) { return b.working; });
  }
  function pipsHtml(n, cls) {
    var map = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
    var on = map[n], h = '';
    for (var i = 0; i < 9; i++) h += on.indexOf(i) !== -1 ? '<i></i>' : '<span></span>';
    return '<span class="' + cls + '">' + h + '</span>';
  }
  function miniDice(d) { return pipsHtml(d[0], 'mdie') + pipsHtml(d[1], 'mdie'); }

  // ===================================================================
  // Sound (synthesized, unlocked on first trusted touch)
  // ===================================================================
  var Sound = {
    ctx: null,
    noise: null,
    stale: false, // the page was in the background: the next tap rebuilds the audio
    make: function () {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      var len = this.ctx.sampleRate * 0.5;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      var d = this.noise.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      return true;
    },
    unlock: function (e) {
      if (e && e.isTrusted === false) return;
      if (navigator.userActivation && !navigator.userActivation.isActive) return;
      try {
        // After a trip to the background iOS can leave the context 'interrupted'
        // or silently dead while it still says 'running'. A context made inside
        // a tap always works, so start over once on the first tap back.
        if (this.ctx && (this.stale || this.ctx.state === 'closed')) {
          var old = this.ctx;
          this.ctx = null;
          try { old.close(); } catch (e1) { /* already gone */ }
        }
        this.stale = false;
        if (!this.ctx && !this.make()) return;
        // anything but 'running' (suspended, interrupted) needs a resume
        if (this.ctx.state !== 'running') {
          var r = this.ctx.resume();
          if (r && r.catch) r.catch(function () {});
        }
        // a silent blip finishes the iOS unlock
        var c = this.ctx, b = c.createBufferSource();
        b.buffer = c.createBuffer(1, 1, c.sampleRate);
        b.connect(c.destination);
        b.start(0);
      } catch (err) { this.ctx = null; }
    },
    // Leaving the page: audio is stale. Coming back: try to wake it at once
    // (works where the browser allows it). The next tap rebuilds it for sure, because
    // iOS can say 'running' while the sound is dead.
    away: function () { if (this.ctx) this.stale = true; },
    back: function () {
      if (!this.ctx || this.ctx.state === 'running') return;
      try {
        var r = this.ctx.resume();
        if (r && r.catch) r.catch(function () {});
      } catch (err) { /* the next tap rebuilds it */ }
    },
    ready: function () { return ui.sound && this.ctx && this.ctx.state === 'running' && !this.stale; },
    tone: function (freq, t0, dur, type, vol, freqEnd) {
      var c = this.ctx, o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t0);
      if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol || 0.2, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(c.destination);
      o.start(t0); o.stop(t0 + dur + 0.02);
    },
    burst: function (t0, dur, freq, vol) {
      var c = this.ctx, src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
      src.buffer = this.noise;
      f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.2;
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(f); f.connect(g); g.connect(c.destination);
      src.start(t0, Math.random() * 0.3); src.stop(t0 + dur + 0.02);
    },
    play: function (kind) {
      if (!this.ready()) return;
      var t = this.ctx.currentTime + 0.005, i;
      if (kind === 'chip') {
        this.burst(t, 0.05, 3200, 0.35);
        this.tone(2400, t, 0.05, 'triangle', 0.08, 1500);
      } else if (kind === 'dice') {
        for (i = 0; i < 9; i++) this.burst(t + i * 0.075 + Math.random() * 0.03, 0.05, 1800 + Math.random() * 1600, 0.3);
        this.burst(t + 0.78, 0.08, 1200, 0.4);
      } else if (kind === 'win') {
        [523.25, 659.25, 783.99, 1046.5].forEach(function (f, k) { Sound.tone(f, t + k * 0.08, 0.22, 'triangle', 0.16); });
      } else if (kind === 'lose') {
        this.tone(330, t, 0.22, 'sawtooth', 0.07, 220);
        this.tone(220, t + 0.16, 0.32, 'sawtooth', 0.07, 140);
      } else if (kind === 'tick') {
        this.tone(1200, t, 0.04, 'sine', 0.06);
      } else if (kind === 'card') {
        // a card sliding off the shoe and landing
        this.burst(t, 0.07, 4200, 0.16);
        this.burst(t + 0.06, 0.03, 900, 0.22);
      } else if (kind === 'fanfare') {
        // da-da-da-DAAA, then a sparkle run
        [[523.25, 0, 0.14], [523.25, 0.16, 0.14], [523.25, 0.32, 0.14], [698.46, 0.5, 0.6],
         [622.25, 1.15, 0.18], [698.46, 1.35, 0.18], [880, 1.55, 0.9]].forEach(function (n) {
          Sound.tone(n[0], t + n[1], n[2], 'triangle', 0.2);
          Sound.tone(n[0] * 2, t + n[1], n[2], 'sine', 0.06);
        });
        for (i = 0; i < 10; i++) this.tone(1800 + i * 180, t + 2.5 + i * 0.05, 0.08, 'sine', 0.05);
      }
    },
  };

  // ===================================================================
  // DOM build
  // ===================================================================
  var dom = {};

  function buildNumbers() {
    var wrap = $('numbers');
    POINTS.forEach(function (n) {
      var box = el('div', XNUM[n] ? 'box xn' : 'box');
      box.dataset.n = n;
      box.innerHTML =
        '<button type="button" class="spot lay" data-spot="lay-' + n + '" aria-label="Lay ' + n + ', pays ' + LAY_PAY[n] + '">' +
          '<span class="lbl">Lay</span><span class="pay">' + LAY_PAY[n] + '</span><span class="cs"></span></button>' +
        '<button type="button" class="spot buy" data-spot="buy-' + n + '" aria-label="Buy ' + n + ', true odds ' + TRUE_ODDS[n] + '">' +
          '<span class="lane"><span class="travel dc-t"></span><span class="travel come-t"></span></span>' +
          '<span class="drow"><span class="num">' + n + '</span><span class="puck-slot"></span></span>' +
          '<span class="lrow"><span class="pay"><span>Buy</span> <span>' + TRUE_ODDS[n] + '</span></span><span class="cs"></span></span>' +
          '</button>' +
        '<button type="button" class="spot place" data-spot="place-' + n + '" aria-label="Place ' + n + ', pays ' + PLACE_PAY[n] + '">' +
          '<span class="lbl">Place</span><span class="pay">' + PLACE_PAY[n] + '</span><span class="cs"></span></button>';
      wrap.appendChild(box);
    });
  }

  function buildProps() {
    var wrap = $('props');
    PROPS.forEach(function (p) {
      var b = el('button', 'spot prop p-' + p.area);
      b.type = 'button';
      b.dataset.spot = p.spot;
      b.style.gridArea = p.area;
      b.setAttribute('aria-label', (p.spot === 'horn' ? 'Horn, splits four ways' : p.name) + ', pays ' + p.pay);
      var h = '';
      if (p.dice) h += '<span class="dice-pair">' + miniDice(p.dice) + '</span>';
      if (!p.dice || p.spot.indexOf('hard') === 0) h += '<span class="lbl">' + p.name + '</span>';
      else h += '<span class="lbl">' + p.name + '</span>';
      h += '<span class="pay">' + p.pay + '</span><span class="cs"></span>';
      b.innerHTML = h;
      wrap.appendChild(b);
    });
  }

  function buildBonusPips() {
    document.querySelectorAll('[data-pips]').forEach(function (p) {
      var nums = p.dataset.pips === 'small' ? [2, 3, 4, 5, 6] : [8, 9, 10, 11, 12];
      p.innerHTML = nums.map(function (n) { return '<b data-n="' + n + '">' + n + '</b>'; }).join('');
    });
    document.querySelectorAll('[data-dice]').forEach(function (s) {
      s.innerHTML = miniDice(s.dataset.dice.split(',').map(Number));
    });
  }

  function buildDice() {
    ['die1', 'die2'].forEach(function (id, k) {
      var d = $(id);
      var cube = el('div', 'cube');
      for (var f = 1; f <= 6; f++) {
        var face = el('div', 'face f' + f);
        face.innerHTML = pipsHtml(f, 'x').replace(/^<span class="x">|<\/span>$/g, '');
        cube.appendChild(face);
      }
      d.appendChild(cube);
      setDie(k, k === 0 ? 5 : 2, false);
    });
  }

  function buildPuck() {
    dom.puck = el('span', 'puck off', 'OFF');
  }

  // ===================================================================
  // Render
  // ===================================================================
  var lastPoint = null;

  // The table's spots never change after boot: look them up once.
  function cacheTable() {
    dom.spots = [];
    document.querySelectorAll('#felt .spot[data-spot]').forEach(function (s) {
      dom.spots.push({ el: s, spot: s.dataset.spot, cs: s.querySelector(':scope > .cs, :scope > .lrow > .cs'), dim: null, has: null, xn: !!s.closest('.box.xn') });
    });
    dom.boxes = {};
    POINTS.forEach(function (n) {
      var box = document.querySelector('.box[data-n="' + n + '"]');
      dom.boxes[n] = {
        box: box, buy: box.querySelector('.buy'), slot: box.querySelector('.puck-slot'),
        ct: box.querySelector('.come-t'), dt: box.querySelector('.dc-t'), sig: '', lanes: 0,
      };
    });
    dom.dpo = document.querySelector('[data-sub="dont-pass-odds"]');
    dom.dpoAmt = 0;
    dom.pips = [];
    document.querySelectorAll('[data-pips] b').forEach(function (p) { dom.pips.push({ el: p, n: parseInt(p.dataset.n, 10), hit: false }); });
    dom.tchips = [];
    document.querySelectorAll('#tray .tchip').forEach(function (t) { dom.tchips.push({ el: t, v: parseInt(t.dataset.v, 10) }); });
    dom.puckHome = $('puck-home');
    dom.menu = $('menu');
    dom.allCount = $('all-count');
    dom.btnBets = $('btn-bets');
    dom.betsState = $('bets-state');
  }

  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

  function render() {
    betSnap = game.getBets();
    try { renderTable(betSnap); } finally { betSnap = null; }
    if (!dom.menu.hidden) renderMenu();
  }

  function renderTable(b) {
    var point = game.getPoint();

    // meters
    setText(dom.credit, money(game.getBalance(), true));
    setText(dom.bet, money(game.getTotalAtRisk()));
    setText(dom.point, point ? String(point) : 'OFF');
    dom.point.classList.toggle('on', !!point);

    // puck
    var puckParent = point ? dom.boxes[point].slot : dom.puckHome;
    if (dom.puck.parentNode !== puckParent) {
      puckParent.appendChild(dom.puck);
      dom.puck.className = 'puck ' + (point ? 'on' : 'off');
      dom.puck.textContent = point ? 'ON' : 'OFF';
      if (point !== lastPoint && !reduceMotion.matches) {
        dom.puck.classList.remove('pop'); void dom.puck.offsetWidth; dom.puck.classList.add('pop');
      }
    }
    if (point !== lastPoint || !dom.pointDrawn) {
      POINTS.forEach(function (n) { dom.boxes[n].buy.classList.toggle('is-point', n === point); });
      dom.pointDrawn = true;
    }
    lastPoint = point;

    // static spots: touch the DOM only where something changed
    var crapless = game.isCrapless();
    dom.spots.forEach(function (r) {
      if (r.xn && !crapless) return; // hidden on a standard table, and never holds a bet there
      var spot = r.spot, amount, check;
      if (spot === 'horn') {
        amount = 0;
        check = game.canPlace('horn-2');
      } else {
        amount = spotAmount(spot);
        check = game.canPlace(spot);
      }
      var dim = !check.valid, has = amount > 0;
      if (dim !== r.dim) { r.el.classList.toggle('dim', dim); r.dim = dim; }
      if (has !== r.has) { r.el.classList.toggle('has-bet', has); r.has = has; }
      if (r.cs) setChip(r.cs, amount, spot, has && spot !== 'horn' && !game.isWorking(spot));
    });

    // don't pass odds rides in the don't pass bar
    var dpoAmt = sumOf('dont-pass-odds');
    var dpoChip = dom.dpo.firstChild;
    if (dpoAmt !== dom.dpoAmt || (dpoAmt > 0 && (!dpoChip || isLeaving(dpoChip)))) {
      dom.dpo.textContent = '';
      if (dpoAmt > 0) dom.dpo.appendChild(makeChip(dpoAmt, 'dont-pass-odds', false, true));
      dom.dpoAmt = dpoAmt;
    }

    // traveled come / don't come with their odds: rebuilt only when they change
    var comeOddsOff = !game.isWorking('come-odds');
    POINTS.forEach(function (n) {
      if (XNUM[n] && !crapless) return;
      var r = dom.boxes[n];
      var ca = sumOf('come', n), co = sumOf('come-odds', n), da = sumOf('dont-come', n), dco = sumOf('dont-come-odds', n);
      var sig = ca + '|' + co + '|' + da + '|' + dco + '|' + (co > 0 && comeOddsOff ? 1 : 0);
      if (sig === r.sig && !hasLeaving(r.ct) && !hasLeaving(r.dt)) return;
      r.sig = sig;
      r.ct.textContent = ''; r.dt.textContent = '';
      if (ca > 0) r.ct.appendChild(makeChip(ca, 'come@' + n, false));
      if (co > 0) r.ct.appendChild(makeChip(co, 'come-odds@' + n, comeOddsOff, true));
      if (da > 0) r.dt.appendChild(makeChip(da, 'dont-come@' + n, false));
      if (dco > 0) r.dt.appendChild(makeChip(dco, 'dont-come-odds@' + n, false, true));
      var lanes = (ca + co > 0 ? 1 : 0) + (da + dco > 0 ? 1 : 0);
      if (lanes !== r.lanes) {
        r.box.classList.toggle('lane1', lanes === 1);
        r.box.classList.toggle('lane2', lanes === 2);
        r.lanes = lanes;
      }
    });

    renderBonus(b);
    renderButtons();
    fitMeters();
  }

  // A chip that is animating away (lost / collected), or was dimmed by a drag,
  // must be redrawn rather than reused.
  function isLeaving(chip) {
    return chip.classList.contains('leave') || chip.classList.contains('collect') || chip.style.opacity !== '';
  }
  function hasLeaving(wrap) {
    for (var c = wrap.firstChild; c; c = c.nextSibling) if (isLeaving(c)) return true;
    return false;
  }

  function makeChip(amount, spot, off, odds) {
    var c = el('span', 'chip ' + chipClass(amount) + (off ? ' is-off' : '') + (odds ? ' odds-chip' : ''));
    var lbl = chipLabel(amount);
    if (lbl.length >= 4) c.classList.add('small-text');
    c.innerHTML = '<b>' + lbl + '</b>' + (off ? '<i class="off">OFF</i>' : '');
    if (spot) c.dataset.spot = spot;
    c.dataset.amt = amount;
    return c;
  }

  function setChip(cs, amount, spot, off) {
    var cur = cs.firstChild;
    if (!amount) { if (cur) cs.textContent = ''; return; }
    if (cur && cur.dataset.amt === String(amount) && cur.classList.contains('is-off') === !!off && !isLeaving(cur)) return;
    cs.textContent = '';
    var odds = spot === 'pass-odds';
    cs.appendChild(makeChip(amount, null, off, odds));
  }

  function renderBonus(b) {
    var small = b.small && b.small[0], tall = b.tall && b.tall[0], all = b.all && b.all[0];
    dom.pips.forEach(function (p) {
      var n = p.n;
      var src = n < 7 ? small : tall;
      var hit = !!((src && src.need.indexOf(n) === -1) || (all && all.need.indexOf(n) === -1));
      if (hit !== p.hit) { p.el.classList.toggle('hit', hit); p.hit = hit; }
    });
    var cnt = dom.allCount;
    setText(cnt, all ? (10 - all.need.length) + ' of 10' : '2–12');
    cnt.classList.toggle('active', !!all);
  }

  function toggleState() {
    // 'none' | 'on' (all working) | 'off' (all off) | 'mixed'
    var b = bets(), on = 0, off = 0;
    Object.keys(b).forEach(function (t) {
      if (!TOGGLEABLE.test(t)) return;
      b[t].forEach(function (w) { if (w.working) on++; else off++; });
    });
    if (!on && !off) return 'none';
    return off === 0 ? 'on' : (on === 0 ? 'off' : 'mixed');
  }

  function renderButtons() {
    var st = toggleState();
    var btn = dom.btnBets;
    if (st !== dom.toggleSt) {
      dom.toggleSt = st;
      btn.classList.toggle('is-off', st === 'off');
      btn.classList.toggle('is-mixed', st === 'mixed');
      btn.setAttribute('aria-pressed', st === 'off' ? 'false' : st === 'mixed' ? 'mixed' : 'true');
      dom.betsState.textContent = st === 'off' ? 'Bets Off' : st === 'mixed' ? 'Some Off' : 'Bets On';
    }
    var bal = game.getBalance();
    dom.tchips.forEach(function (r) {
      var sel = r.v === ui.chip, poor = r.v > bal;
      if (sel !== r.sel) {
        r.sel = sel;
        r.el.classList.toggle('sel', sel);
        r.el.setAttribute('aria-pressed', sel ? 'true' : 'false');
      }
      if (poor !== r.poor) { r.poor = poor; r.el.classList.toggle('poor', poor); }
    });
  }

  // ===================================================================
  // Toasts & effects
  // ===================================================================
  function toast(msg, kind) {
    var box = $('toasts');
    var t = el('div', 'toast' + (kind ? ' ' + kind : ''));
    t.textContent = msg;
    box.appendChild(t);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(function () {
      t.classList.add('out');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 260);
    }, kind === 'warn' ? 2600 : 2200);
  }

  // Floating win/loss amounts. Every position is measured first and every
  // node added afterwards, so a roll that settles many bets lays out once
  // instead of once per bet.
  function floatTexts(list) {
    var made = [];
    list.forEach(function (it) {
      if (!it.target) return;
      var r = it.target.getBoundingClientRect();
      var f = el('div', 'float' + (it.neg ? ' neg' : ''));
      f.textContent = it.text;
      f.style.left = (r.left + r.width / 2) + 'px';
      f.style.top = (r.top + r.height / 2) + 'px';
      made.push(f);
    });
    if (!made.length) return;
    var frag = document.createDocumentFragment();
    made.forEach(function (f) { frag.appendChild(f); });
    dom.fx.appendChild(frag);
    setTimeout(function () { made.forEach(function (f) { if (f.parentNode) f.parentNode.removeChild(f); }); }, 1300);
  }

  // Big chips make six- and seven-figure meters possible; shrink the type
  // instead of letting the value clip at the edge of its box.
  // Measuring forces a layout, so a meter is only re-measured when its text
  // has changed (or the viewport has: pass force).
  var fitSeen = {};
  function fitMeters(force) {
    [dom.credit, dom.bet, dom.win].forEach(function (m) {
      if (!m) return;
      var txt = m.textContent;
      if (!force && fitSeen[m.id] === txt) return;
      fitSeen[m.id] = txt;
      m.style.fontSize = '';
      var room = m.clientWidth, need = m.scrollWidth;
      if (!room || need <= room) return;
      var base = parseFloat(getComputedStyle(m).fontSize) || 16;
      m.style.fontSize = Math.max(9, Math.floor(base * room / need * 10) / 10) + 'px';
    });
  }

  function restart(node, cls) { restartAll([node], cls); }
  // Restart a CSS animation on several nodes with a single forced reflow.
  function restartAll(nodes, cls) {
    nodes = nodes.filter(function (n, i) { return n && nodes.indexOf(n) === i; });
    if (!nodes.length) return;
    nodes.forEach(function (n) { n.classList.remove(cls); });
    void nodes[0].offsetWidth;
    nodes.forEach(function (n) { n.classList.add(cls); });
    setTimeout(function () { nodes.forEach(function (n) { n.classList.remove(cls); }); }, 950);
  }

  // ===================================================================
  // Dice
  // ===================================================================
  var FACE = { 1: [0, 0], 2: [90, 0], 3: [0, -90], 4: [0, 90], 5: [-90, 0], 6: [0, 180] };

  function setDie(k, n, tumble) {
    var cube = (k === 0 ? $('die1') : $('die2')).firstChild;
    var s = ui.spin[k], f = FACE[n];
    if (tumble && !reduceMotion.matches) {
      var dir = Math.random() < 0.5 ? 1 : -1;
      s.x = f[0] + 360 * Math.ceil((s.x + 540 - f[0]) / 360);
      s.y = f[1] + 360 * (Math.round(s.y / 360) + dir * (1 + Math.round(Math.random())));
    } else {
      s.x = f[0] + 360 * Math.round((s.x - f[0]) / 360);
      s.y = f[1] + 360 * Math.round((s.y - f[1]) / 360);
    }
    var z = tumble ? (Math.random() * 16 - 8).toFixed(1) : 0;
    cube.style.transform = 'rotateZ(' + z + 'deg) rotateX(' + s.x + 'deg) rotateY(' + s.y + 'deg)';
  }

  function tumble(d1, d2, done) {
    if (reduceMotion.matches) {
      setDie(0, d1, false); setDie(1, d2, false);
      setTimeout(done, 180);
      return;
    }
    var dome = $('dome'), dice = [$('die1'), $('die2')];
    dome.classList.remove('shake');
    dice.forEach(function (n) { n.classList.remove('hop'); });
    void dome.offsetWidth; // one reflow restarts all three animations
    dome.classList.add('shake');
    dice.forEach(function (n) { n.classList.add('hop'); });
    setTimeout(function () { dome.classList.remove('shake'); dice.forEach(function (n) { n.classList.remove('hop'); }); }, 950);
    var cubes = document.querySelectorAll('.cube');
    cubes.forEach(function (c) { c.classList.remove('settled'); });
    setDie(0, d1, true); setDie(1, d2, true);
    setTimeout(function () {
      // land exactly on the result even if the browser throttled the transition
      cubes.forEach(function (c) { c.classList.add('settled'); });
      done();
    }, TUMBLE_MS);
  }

  function rollKind(d) {
    if (d.sum === 7) return 'seven';
    if (d.sum === 2 || d.sum === 3 || d.sum === 11 || d.sum === 12) return 'craps';
    if (d.die1 === d.die2) return 'hard';
    return 'other';
  }

  function pushStrip(d) {
    var strip = $('roll-strip');
    var li = el('li', 'rchip ' + rollKind(d) + ' new');
    li.textContent = d.sum;
    li.title = d.die1 + ' + ' + d.die2;
    li.setAttribute('aria-label', d.sum + ' (' + d.die1 + ' and ' + d.die2 + ')');
    strip.insertBefore(li, strip.firstChild);
    while (strip.children.length > 18) strip.removeChild(strip.lastChild);
  }

  function caption(res) {
    var d = res.dice, o = res.outcome;
    if (o === 'natural') return [d.sum === 7 ? 'Winner 7' : 'Yo 11', 'good'];
    if (o === 'craps') return ['Craps ' + d.sum, 'bad'];
    if (o === 'point-set') return ['Point is ' + d.sum + (XNUM[d.sum] ? ' · no craps' : ''), 'point'];
    if (o === 'point-hit') return ['Point made!', 'good'];
    if (o === 'seven-out') return ['Seven out', 'bad'];
    if (d.die1 === d.die2 && [4, 6, 8, 10].indexOf(d.sum) !== -1) return ['Hard ' + d.sum, ''];
    if ([4, 6, 8, 10].indexOf(d.sum) !== -1) return ['Easy ' + d.sum, ''];
    var nick = { 2: 'Aces', 3: 'Ace-Deuce', 11: 'Yo 11', 12: 'Boxcars' }[d.sum];
    if (nick) return [nick, ''];
    return ['No decision', ''];
  }

  // ===================================================================
  // Roll flow
  // ===================================================================
  function spotEl(betType, point) {
    var sel = (POINTED[betType] && point != null) ? betType + '@' + point : betType;
    if (betType === 'dont-pass-odds') return document.querySelector('[data-sub="dont-pass-odds"] .chip') || document.querySelector('[data-spot="dont-pass"]');
    var node = document.querySelector('[data-spot="' + sel + '"]');
    return node;
  }
  function chipIn(node) {
    if (!node) return null;
    if (node.classList.contains('chip')) return node;
    return node.querySelector(':scope > .cs > .chip, :scope > .lrow > .cs > .chip');
  }

  function doRoll() {
    if (ui.rolling) return;
    closePopover();
    ui.rolling = true;
    document.body.classList.add('rolling');
    var flatComeBefore = sumOf('come', null);
    var res = game.roll();
    Sound.play('dice');
    $('dice-caption').textContent = 'Rolling…';
    $('dice-caption').className = 'caption';
    $('dice-total').textContent = '–';
    tumble(res.dice.die1, res.dice.die2, function () { settle(res, flatComeBefore); });
  }

  function settle(res, flatComeBefore) {
    var d = res.dice;
    $('dice-total').textContent = d.sum;
    var cap = caption(res);
    $('dice-caption').textContent = cap[0];
    $('dice-caption').className = 'caption ' + cap[1];
    pushStrip(d);

    // WIN meter
    var w = dom.win;
    w.classList.remove('pos', 'neg', 'zero');
    var resolvedAny = res.resolved.wins.length + res.resolved.losses.length > 0;
    if (res.net > 0) { w.textContent = '+' + money(res.net); w.classList.add('pos'); }
    else if (res.net < 0) { w.textContent = money(res.net); w.classList.add('neg'); }
    else { w.textContent = resolvedAny ? '$0' : '—'; w.classList.add('zero'); }
    restart(w, 'bump');
    dom.credit.textContent = money(game.getBalance(), true);
    dom.bet.textContent = money(game.getTotalAtRisk());
    fitMeters();

    // flashes, floating amounts, departing chips
    // (all lookups and measurements first, then all DOM writes)
    var winSpots = {}, winFlash = [], loseFlash = [], collect = [], leave = [], floats = [];
    res.resolved.wins.forEach(function (x) {
      var node = spotEl(x.betType, x.point);
      winFlash.push(node && node.classList.contains('chip') ? node.closest('.spot') : node);
      var key = x.betType + '@' + (x.point || '');
      winSpots[key] = (winSpots[key] || 0) + x.profit;
      if (!x.stays) { var ch = chipIn(node); if (ch) collect.push(ch); }
    });
    Object.keys(winSpots).forEach(function (k) {
      var parts = k.split('@');
      floats.push({ target: spotEl(parts[0], parts[1] ? parseInt(parts[1], 10) : null), text: '+' + money(winSpots[k]) });
    });
    var lossSpots = {};
    res.resolved.losses.forEach(function (x) {
      var node = spotEl(x.betType, x.point);
      loseFlash.push(node && node.classList.contains('chip') ? node.closest('.spot') : node);
      var ch = chipIn(node); if (ch) leave.push(ch);
      lossSpots[x.betType + '@' + (x.point || '')] = node;
    });
    Object.keys(lossSpots).forEach(function (k) {
      var parts = k.split('@');
      floats.push({ target: lossSpots[k], text: money(-sumLoss(res, parts[0], parts[1])), neg: true });
    });
    floatTexts(floats);
    restartAll(winFlash, 'flash-win');
    restartAll(loseFlash, 'flash-lose');
    collect.forEach(function (ch) { ch.classList.add('collect'); });
    leave.forEach(function (ch) { ch.classList.add('leave'); });

    if (res.net > 0) Sound.play('win');
    else if (res.resolved.losses.length) Sound.play('lose');

    // returned money & pushes
    res.returned.forEach(function (r) {
      toast(name(r.betType) + ' returned (' + money(r.amount) + ') — ' + res.point + ' is the point.');
    });
    res.resolved.pushes.forEach(function (p) {
      if (p.returned) toast(name(p.betType, p.point) + ' returned (' + money(p.amount) + ') — odds are off on the come-out.');
      else if (p.betType === 'dont-pass' || p.betType === 'dont-come') toast(name(p.betType) + ' pushes on 12 (bar).');
    });
    var trav = res.outcome !== 'natural' && res.outcome !== 'craps' && flatComeBefore > 0 && game.getPointNumbers().indexOf(d.sum) !== -1;
    if (trav && !(d.sum === 7)) {
      // a flat come bet traveled to the number just rolled
      if (game.getOddsInfo('come-odds', d.sum)) ui.offers.push({ kind: 'come', point: d.sum });
    }
    if (res.outcome === 'point-set' && sumOf('pass') > 0) ui.offers.unshift({ kind: 'pass' });

    logRoll(res);

    setTimeout(function () {
      ui.rolling = false;
      document.body.classList.remove('rolling');
      render();
      checkMillion();
      nextOffer();
      if (!ui.odds) checkBroke();
    }, reduceMotion.matches ? 150 : 560);
  }

  function sumLoss(res, type, point) {
    var c = 0;
    res.resolved.losses.forEach(function (l) {
      if (l.betType === type && String(l.point || '') === String(point || '')) c += cents(l.amount);
    });
    return c / 100;
  }

  function logRoll(res, n) {
    var items = [];
    res.resolved.wins.forEach(function (w) {
      var t = name(w.betType, w.point) + ' +' + money(w.profit);
      if (w.commission) t += ' (vig ' + money(w.commission) + ')';
      if (w.stays) t += ', stays up';
      items.push({ c: 'w', t: t });
    });
    res.resolved.losses.forEach(function (l) { items.push({ c: 'l', t: name(l.betType, l.point) + ' ' + money(-l.amount) }); });
    res.resolved.pushes.forEach(function (p) { items.push({ c: '', t: name(p.betType, p.point) + (p.returned ? ' returned' : ' push') }); });
    res.returned.forEach(function (r) { items.push({ c: '', t: name(r.betType) + ' returned ' + money(r.amount) }); });
    ui.log.unshift({ n: n || game.getGameState().totalRolls, dice: res.dice, cap: caption(res)[0], net: res.net, items: items });
    if (ui.log.length > 200) ui.log.length = 200;
  }

  // ===================================================================
  // Easter egg: first time credit hits $1,000,000 — balloons + confetti, once ever
  // ===================================================================
  function millionDone() { return !!ui.millionDone; }
  function checkMillion() {
    if (game.getBalance() < MILLION || millionDone()) return;
    ui.millionDone = true;
    try { localStorage.setItem(STORE.million, '1'); } catch (e) { /* ignore */ }
    saveSoon();
    celebrate();
  }

  function celebrate() {
    var old = $('party');
    if (old) old.parentNode.removeChild(old);
    var layer = el('div', 'party');
    layer.id = 'party';
    layer.setAttribute('role', 'alert');
    var banner = el('div', 'party-banner');
    banner.innerHTML = '<span class="pb-top">Jackpot!</span><span class="pb-big">MILLIONAIRE</span>' +
      '<span class="pb-sub">' + money(game.getBalance(), true) + ' &middot; tap to keep rolling</span>';
    layer.appendChild(banner);

    if (!reduceMotion.matches) {
      var colors = ['#f2c34a', '#e8473b', '#2fa86a', '#3b82f6', '#a855f7', '#ffffff', '#ff7ab6'];
      var i, n;
      for (i = 0; i < 14; i++) {
        var b = el('span', 'balloon');
        var c = colors[i % colors.length];
        b.style.setProperty('--bc', c === '#ffffff' ? '#f7efd8' : c);
        b.style.left = (Math.random() * 92) + '%';
        b.style.setProperty('--sway', (Math.random() * 60 - 30).toFixed(0) + 'px');
        b.style.setProperty('--s', (0.75 + Math.random() * 0.5).toFixed(2));
        b.style.animationDuration = (5 + Math.random() * 3).toFixed(2) + 's';
        b.style.animationDelay = (Math.random() * 1.6).toFixed(2) + 's';
        layer.appendChild(b);
      }
      for (n = 0; n < 120; n++) {
        var p = el('i', 'confetti');
        p.style.background = colors[n % colors.length];
        p.style.left = (Math.random() * 100) + '%';
        p.style.setProperty('--dx', (Math.random() * 160 - 80).toFixed(0) + 'px');
        p.style.setProperty('--rot', (Math.random() * 1080 - 540).toFixed(0) + 'deg');
        p.style.animationDuration = (2.6 + Math.random() * 2.4).toFixed(2) + 's';
        p.style.animationDelay = (Math.random() * 1.8).toFixed(2) + 's';
        if (n % 3 === 0) p.style.borderRadius = '50%';
        layer.appendChild(p);
      }
    }
    document.body.appendChild(layer);
    Sound.play('fanfare');

    var gone = false;
    function dismiss() {
      if (gone) return;
      gone = true;
      layer.classList.add('out');
      setTimeout(function () { if (layer.parentNode) layer.parentNode.removeChild(layer); }, 500);
    }
    layer.addEventListener('pointerdown', function (e) { e.preventDefault(); dismiss(); });
    setTimeout(dismiss, 9000);
  }

  function checkBroke() {
    if (game.getBalance() < 1 && game.getTotalAtRisk() === 0) {
      confirmDialog('Out of credit', 'You have no credit left and nothing on the table. Start a new game with ' + money(START_BANKROLL) + '?', 'New Game', newGame);
    }
  }

  // ===================================================================
  // Placing bets
  // ===================================================================
  function reason(type) {
    var phase = game.getPhase();
    var bal = game.getBalance();
    if (bal < 1) return 'Not enough credit.';
    switch (type) {
      case 'pass': return 'The Pass Line is locked while the point is on. Try Come or Put.';
      case 'dont-pass': return "Don't Pass can only be bet on the come-out roll.";
      case 'come': return 'Come bets open once a point is set. Bet the Pass Line now.';
      case 'dont-come': return "Don't Come bets open once a point is set.";
      case 'put': return 'Put bets need a point. Bet the Pass Line on the come-out.';
      case 'small': case 'tall': case 'all':
        return phase !== 'come-out'
          ? 'Bonus bets open on the come-out roll.'
          : 'Bonus bets open only before any number has rolled since the last 7.';
      case 'pass-odds':
        if (!sumOf('pass')) return 'Bet the Pass Line first, then take odds.';
        if (phase !== 'point') return 'Odds open once a point is set.';
        return 'Odds are already at the 2× maximum.';
    }
    var c = game.canPlace(type);
    return c.message;
  }

  function placeAmount(type, amount) {
    var bal = game.getBalance();
    if (amount > bal) {
      if (bal < 1) { toast('Not enough credit.', 'warn'); return false; }
      toast('Not enough credit for a ' + money(amount) + ' chip (' + money(bal, true) + ' left).', 'warn');
      return false;
    }
    var res = game.placeBet(type, amount);
    if (!res.success) { toast(res.message, 'warn'); return false; }
    return true;
  }

  function tapSpot(spot, node) {
    if (ui.rolling) return;
    var s = parseSpot(spot);
    if (spot === 'pass-odds') return openOdds('pass');
    if (spot === 'dont-pass-odds') return openOdds('dont-pass');
    if (s.point != null && (s.type === 'come' || s.type === 'come-odds')) return openOdds('come', s.point);
    if (s.point != null && (s.type === 'dont-come' || s.type === 'dont-come-odds')) return openOdds('dont-come', s.point);
    if (spot === 'horn') return placeHorn();

    var check = game.canPlace(spot);
    if (!check.valid) { toast(reason(spot), 'warn'); Sound.play('tick'); return; }
    if (placeAmount(spot, ui.chip)) {
      Sound.play('chip');
      render();
      var ch = chipIn(node);
      if (ch && !reduceMotion.matches) restart(ch, 'drop');
    }
  }

  function placeHorn() {
    var check = game.canPlace('horn-2');
    if (!check.valid) { toast(reason('horn-2'), 'warn'); return; }
    var per = Math.floor(ui.chip / 4);
    if (per < 1) { toast('The Horn splits four ways — it needs at least $4. Pick a bigger chip.', 'warn'); return; }
    if (per * 4 > game.getBalance()) { toast('Not enough credit for a ' + money(per * 4) + ' Horn.', 'warn'); return; }
    HORN.forEach(function (h) { game.placeBet(h, per); });
    Sound.play('chip');
    var extra = ui.chip - per * 4;
    toast('Horn: ' + money(per) + ' each on 2, 3, 11, 12' + (extra ? ' (' + money(per * 4) + ' total)' : '') + '.', 'good');
    render();
  }

  function takeDown(spot) {
    var refund = 0, ok = false, msg = '';
    if (spot === 'horn') {
      HORN.forEach(function (h) { if (game.canRemove(h)) { var r = game.removeBet(h); if (r.success) { ok = true; refund += r.refund; } } });
    } else {
      var s = parseSpot(spot);
      var r = game.removeBet(s.type, s.point != null ? { point: s.point } : undefined);
      ok = r.success; refund = r.refund; msg = r.message;
    }
    if (ok) {
      Sound.play('chip');
      toast(name(spot === 'horn' ? 'horn' : parseSpot(spot).type, parseSpot(spot).point) + ' taken down — ' + money(refund) + ' back.');
    } else {
      toast(msg || 'That bet is locked in play.', 'warn');
    }
    render();
  }

  function toggleBet(type) {
    var r = game.toggleWorking(type);
    if (r.success) toast(name(type) + (r.working ? ' is ON.' : ' is OFF — it will not work until you turn it on.'));
    else toast(r.message, 'warn');
    render();
  }

  // ===================================================================
  // Odds popup
  // ===================================================================
  function oddsCtx(kind, point) {
    var type = kind + '-odds';
    var info = game.getOddsInfo(type, point);
    if (!info) return null;
    var isDont = kind === 'dont-pass' || kind === 'dont-come';
    var pointed = kind === 'come' || kind === 'dont-come';
    // 1x / 2x are target LEVELS: a multiple of the flat (for lay odds, the lay
    // that wins that multiple). Never above the engine's max.
    var t1 = Math.min(info.max, isDont ? Math.floor(info.flat * info.ratio[1] / info.ratio[0] + 1e-9) : info.flat);
    var t2 = info.max;
    return {
      kind: kind, type: type, isDont: isDont, info: info,
      point: pointed ? point : game.getPoint(),
      opts: pointed ? { point: point } : undefined,
      targets: { 1: t1, 2: t2 },
    };
  }

  function winFor(ctx, amount) {
    var r = ctx.info.ratio;
    return Math.floor(cents(amount) * r[0] / r[1]) / 100;
  }

  function openOdds(kind, point) {
    if (ui.rolling) return;
    closePopover();
    var ctx = oddsCtx(kind, point);
    if (!ctx) {
      if (kind === 'pass') toast(reason('pass-odds'), 'warn');
      else if (kind === 'dont-pass') toast("Lay odds need a Don't Pass bet and a point.", 'warn');
      else toast('No odds available on that bet right now.', 'warn');
      return;
    }
    ui.odds = ctx;
    var p = ctx.point, cur = ctx.info.current, fresh = cur === 0;
    var title = fresh ? {
      'pass': 'Point is ' + p + ' — take odds?',
      'come': 'Come bet on ' + p + ' — take odds?',
      'dont-pass': 'Lay odds against ' + p + '?',
      'dont-come': "Lay odds on Don't Come " + p + '?',
    }[kind] : {
      'pass': 'Pass line on ' + p + ' — odds',
      'come': 'Come bet on ' + p + ' — odds',
      'dont-pass': "Don't Pass vs " + p + ' — lay odds',
      'dont-come': "Don't Come " + p + ' — lay odds',
    }[kind];
    $('odds-title').textContent = title;
    var r = ctx.info.ratio;
    var sub = (ctx.isDont ? 'Lay pays ' : 'True odds pay ') + r[0] + ' to ' + r[1] + ' on ' + money(ctx.info.flat) + ' flat.';
    sub += fresh ? '' : ' Your odds now: ' + money(cur) + '.';
    if (ctx.kind === 'come' && game.getPhase() === 'come-out') sub += ' Come odds are off on the come-out roll.';
    $('odds-sub').textContent = sub;

    var btns = document.querySelectorAll('#odds .odds-opt');
    var b1 = btns[0], b2 = btns[1], b0 = btns[2];
    setOddsBtn(b1, ctx, 1);
    setOddsBtn(b2, ctx, 2);
    b0.querySelector('.o-amt').textContent = fresh ? 'flat only' : 'take down ' + money(cur);
    b0.disabled = false;
    $('odds-keep').hidden = fresh;
    $('odds').hidden = false;
    var first = !b2.disabled && !b2.classList.contains('current') ? b2 : b0;
    try { first.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  function setOddsBtn(btn, ctx, m) {
    var amt = btn.querySelector('.o-amt');
    var target = ctx.targets[m], cur = ctx.info.current, delta = target - cur;
    btn.classList.remove('current');
    btn.disabled = false;
    var line = money(target) + ' · wins ' + money(winFor(ctx, target));
    if (delta === 0) {
      btn.classList.add('current');
      amt.textContent = line + ' · current';
    } else if (delta > 0) {
      amt.textContent = line + (cur > 0 ? ' · +' + money(delta) : '');
      if (delta > game.getBalance()) { btn.disabled = true; amt.textContent = line + ' · need ' + money(delta); }
    } else {
      amt.textContent = line + ' · ' + money(-delta) + ' back';
    }
  }

  function chooseOdds(m) {
    var ctx = ui.odds;
    if (!ctx) return;
    var cur = ctx.info.current;
    if (m === 0) {
      if (cur > 0) {
        var r = game.removeBet(ctx.type, ctx.opts);
        if (r.success) { Sound.play('chip'); toast(name(ctx.type, ctx.point) + ' taken down — ' + money(r.refund) + ' back.'); }
        else toast(r.message, 'warn');
      }
    } else {
      var target = ctx.targets[m], delta = target - cur, res;
      if (delta > 0) {
        res = game.placeBet(ctx.type, delta, ctx.opts);
      } else if (delta < 0) {
        // lower the odds: take them down and put the new level back up
        var rm = game.removeBet(ctx.type, ctx.opts);
        res = rm.success ? game.placeBet(ctx.type, target, ctx.opts) : rm;
      }
      if (res) {
        if (res.success) { Sound.play('chip'); toast(name(ctx.type, ctx.point) + ' set to ' + money(target) + ' (' + m + '×).', 'good'); }
        else toast(res.message, 'warn');
      }
    }
    closeOdds();
  }

  function closeOdds() {
    if (!ui.odds) { $('odds').hidden = true; healViewport(); return; }
    ui.odds = null;
    $('odds').hidden = true;
    healViewport();
    render();
    setTimeout(function () { nextOffer(); if (!ui.odds) checkBroke(); }, 0);
  }

  function nextOffer() {
    while (ui.offers.length && !ui.odds) {
      var o = ui.offers.shift();
      var ctx = oddsCtx(o.kind, o.point);
      if (ctx && ctx.info.current === 0 && ctx.info.remaining >= 1 && game.getBalance() >= 1) {
        openOdds(o.kind, o.point);
        return;
      }
    }
  }

  // ===================================================================
  // Hold popover
  // ===================================================================
  function popoverItems(spot) {
    var items = [];
    var s = parseSpot(spot);
    var amount = spotAmount(spot);
    if (amount <= 0) return null;
    var head = '', note = '';
    var phase = game.getPhase();

    if (spot === 'horn') {
      head = 'Horn · ' + money(amount);
      if (HORN.some(function (h) { return game.canRemove(h); })) items.push({ t: 'Take down ' + money(amount), f: function () { takeDown('horn'); }, cls: 'danger' });
    } else {
      var t = s.type, p = s.point;
      head = name(t, p) + ' · ' + money(amount);
      if (game.canRemove(t, p != null ? p : undefined)) {
        items.push({ t: 'Take down', f: function () { takeDown(spot); }, cls: 'danger' });
      } else {
        note = t === 'pass' ? 'Locked while the point is on.'
          : t === 'come' ? 'Locked once it travels to a number.'
          : (t === 'small' || t === 'tall' || t === 'all') ? 'Locked in play after a roll.'
          : 'Locked in play.';
      }
      if (TOGGLEABLE.test(t)) {
        var on = isOn(t);
        items.push({ t: on ? 'Turn off' : 'Turn on', f: function () { toggleBet(t); } });
        if (!game.isWorking(t) && on) note = 'Off on the come-out roll.';
      }
      if ((t === 'pass' || t === 'pass-odds') && phase === 'point') items.push({ t: 'Odds…', f: function () { openOdds('pass'); } });
      if ((t === 'come' || t === 'come-odds') && p != null) items.push({ t: 'Odds…', f: function () { openOdds('come', p); } });
      if ((t === 'dont-pass' || t === 'dont-pass-odds') && phase === 'point') items.push({ t: 'Lay odds…', f: function () { openOdds('dont-pass'); } });
      if ((t === 'dont-come' || t === 'dont-come-odds') && p != null) items.push({ t: 'Lay odds…', f: function () { openOdds('dont-come', p); } });
      if (t === 'come-odds' && phase === 'come-out') note = 'Come odds are off on the come-out.';
    }
    items.push({ t: 'Cancel', f: function () {}, cls: 'cancel' });
    return { head: head, note: note, items: items };
  }

  function openPopover(spot, anchor) {
    var model = popoverItems(spot);
    if (!model) return false;
    closePopover();
    var pop = $('popover');
    $('pop-head').innerHTML = '';
    $('pop-head').appendChild(document.createTextNode(model.head));
    if (model.note) { var sm = el('small'); sm.textContent = model.note; $('pop-head').appendChild(sm); }
    var list = $('pop-items');
    list.innerHTML = '';
    model.items.forEach(function (it) {
      var b = el('button', it.cls || '');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = it.t;
      b.addEventListener('click', function () { closePopover(); it.f(); });
      list.appendChild(b);
    });
    $('pop-backdrop').hidden = false;
    pop.hidden = false;
    // position near the anchor, inside the safe area. The popover is absolute
    // inside the fixed <body>, so convert viewport coords to body coords
    // (body sits at 0,0, so this is normally a no-op) and clamp to the body's
    // size, which is the pinned shell height in an installed iPhone app.
    var br = document.body.getBoundingClientRect();
    var a = anchor.getBoundingClientRect();
    var r = { left: a.left - br.left, top: a.top - br.top, bottom: a.bottom - br.top, width: a.width };
    var pw = pop.offsetWidth, ph = pop.offsetHeight;
    var vw = br.width, vh = br.height;
    var cs = getComputedStyle(document.documentElement);
    var st = parseFloat(cs.getPropertyValue('--safe-top')) || 0;
    var sb = parseFloat(cs.getPropertyValue('--safe-bottom')) || 0;
    var sl = parseFloat(cs.getPropertyValue('--safe-left')) || 0;
    var sr = parseFloat(cs.getPropertyValue('--safe-right')) || 0;
    var left = r.left + r.width / 2 - pw / 2;
    left = Math.max(sl + 8, Math.min(left, vw - sr - pw - 8));
    var top = r.top - ph - 8;
    if (top < st + 8) top = r.bottom + 8;
    if (top + ph > vh - sb - 8) top = Math.max(st + 8, vh - sb - ph - 8);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    ui.pop = { spot: spot };
    var firstBtn = list.querySelector('button');
    try { firstBtn.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    return true;
  }

  function closePopover() {
    if (!ui.pop) return;
    ui.pop = null;
    $('popover').hidden = true;
    $('pop-backdrop').hidden = true;
    healViewport();
  }

  // ===================================================================
  // Gestures: tap · hold · drag-to-tray · drag-to-another-spot
  // ===================================================================
  function canDrag(spot) {
    if (spotAmount(spot) <= 0) return false;
    if (spot === 'horn') return HORN.some(function (h) { return game.canRemove(h); });
    var s = parseSpot(spot);
    return game.canRemove(s.type, s.point != null ? s.point : undefined);
  }

  function onFeltDown(e) {
    ui.lastPointerType = e.pointerType || 'mouse';
    if (e.button > 0) return;
    if (ui.gesture) endGesture();
    var node = e.target.closest ? e.target.closest('[data-spot]') : null;
    if (!node || ui.rolling) return;
    var spot = node.dataset.spot;
    var g = { id: e.pointerId, node: node, spot: spot, x: e.clientX, y: e.clientY, held: false, moved: false, drag: null, timer: 0 };
    if (spotAmount(spot) > 0) {
      g.timer = setTimeout(function () {
        if (ui.gesture !== g || g.drag || g.moved) return;
        g.held = true;
        openPopover(spot, node);
      }, HOLD_MS);
    }
    ui.gesture = g;
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function onMove(e) {
    var g = ui.gesture;
    if (!g || e.pointerId !== g.id) return;
    var dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.drag && !g.moved && !g.held && Math.sqrt(dx * dx + dy * dy) > DRAG_TOL) {
      // a real slide: stop the hold timer; only a draggable bet turns into a drag
      clearTimeout(g.timer);
      if (canDrag(g.spot)) {
        var amt = spotAmount(g.spot);
        var ghost = makeChip(amt, null, false);
        ghost.classList.add('ghost');
        dom.fx.appendChild(ghost);
        g.drag = ghost;
        document.body.classList.add('dragging');
        g.trayRect = dom.tray.getBoundingClientRect(); // read once, not on every move
        var src = chipIn(g.node);
        if (src) src.style.opacity = '0.35';
        g.src = src;
      } else {
        g.moved = true;
      }
    }
    if (g.drag) {
      e.preventDefault();
      g.drag.style.left = e.clientX + 'px';
      g.drag.style.top = e.clientY + 'px';
      dom.tray.classList.toggle('over', overTray(e.clientX, e.clientY, g.trayRect));
      // light up the spot the chip would land on (at most once a frame)
      g.hx = e.clientX; g.hy = e.clientY;
      if (!g.hoverQueued) {
        g.hoverQueued = true;
        requestAnimationFrame(function () {
          g.hoverQueued = false;
          if (ui.gesture === g && g.drag) markDrop(g);
        });
      }
    }
  }

  function markDrop(g) {
    var hit = document.elementFromPoint(g.hx, g.hy);
    var n = hit && hit.closest ? hit.closest('[data-spot]') : null;
    if (n && (n.dataset.spot === g.spot || !canMoveTo(n.dataset.spot) || !game.canPlace(n.dataset.spot).valid)) n = null;
    if (n === g.hover) return;
    if (g.hover) g.hover.classList.remove('drop');
    if (n) n.classList.add('drop');
    g.hover = n;
  }

  // Spots a chip can be dragged onto: plain bet spots, not the odds spots,
  // travelling come bets, or the Horn (which splits four ways).
  function canMoveTo(spot) {
    if (spot === 'horn' || /-odds$/.test(spot)) return false;
    var s = parseSpot(spot);
    return !(s.point != null && (s.type === 'come' || s.type === 'dont-come'));
  }

  // Drop a dragged chip on another spot: take the bet down and put the same
  // amount on the new spot. If the new spot refuses it, the bet goes back.
  function moveBet(from, hit) {
    var node = hit && hit.closest ? hit.closest('[data-spot]') : null;
    var to = node && node.dataset.spot;
    if (!to || to === from) { render(); return; }
    if (from === 'horn' || !canMoveTo(to)) {
      toast(from === 'horn' ? 'The Horn moves as a whole: drag it to the tray, then bet again.' : 'Drop it on another bet spot, or on the tray to take it down.', 'warn');
      render();
      return;
    }
    var f = parseSpot(from), t = parseSpot(to);
    var fOpts = f.point != null ? { point: f.point } : undefined;
    var wasOn = isOn(f.type);
    var destEmpty = !(bets()[t.type] && bets()[t.type].length);
    var r = game.removeBet(f.type, fOpts);
    if (!r.success) { toast(r.message || 'That bet is locked in play.', 'warn'); render(); return; }
    var amt = r.refund, ok = false, msg = '';
    var check = game.canPlace(to);
    if (!check.valid) msg = reason(to);
    else {
      var pr = game.placeBet(to, amt);
      ok = pr.success;
      msg = pr.message;
    }
    if (!ok) {
      game.placeBet(f.type, amt, fOpts); // back where it was
      if (!wasOn) game.setWorking(f.type, false);
      toast('Can\u2019t move it there: ' + (msg || 'not allowed right now.'), 'warn');
      render();
      return;
    }
    if (!wasOn && destEmpty) game.setWorking(t.type, false); // an OFF bet stays OFF
    Sound.play('chip');
    render();
    toast(name(f.type, f.point) + ' moved to ' + name(t.type, t.point) + ' \u2014 ' + money(amt) + '.');
    var ch = chipIn(document.querySelector('[data-spot="' + to + '"]'));
    if (ch && !reduceMotion.matches) restart(ch, 'drop');
  }

  function overTray(x, y, rect) {
    var r = rect || dom.tray.getBoundingClientRect();
    return x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 10 && y <= r.bottom + 6;
  }

  function onUp(e) {
    var g = ui.gesture;
    if (!g || e.pointerId !== g.id) return;
    endGesture();
    if (g.drag) {
      if (overTray(e.clientX, e.clientY, g.trayRect)) takeDown(g.spot);
      else moveBet(g.spot, document.elementFromPoint(e.clientX, e.clientY));
      return;
    }
    if (g.held) return;
    // A press with no drag is a tap if it ends over the same spot, however much
    // the finger wobbled on the way.
    var over = document.elementFromPoint(e.clientX, e.clientY);
    var overSpot = over && over.closest ? over.closest('[data-spot]') : null;
    if (!overSpot || overSpot.dataset.spot !== g.spot) return;
    tapSpot(g.spot, overSpot);
  }

  function onCancel(e) {
    var g = ui.gesture;
    if (!g || e.pointerId !== g.id) return;
    endGesture();
    render();
  }

  function endGesture() {
    var g = ui.gesture;
    ui.gesture = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    if (!g) return;
    clearTimeout(g.timer);
    if (g.drag && g.drag.parentNode) g.drag.parentNode.removeChild(g.drag);
    if (g.src) g.src.style.opacity = '';
    if (g.hover) g.hover.classList.remove('drop');
    document.body.classList.remove('dragging');
    dom.tray.classList.remove('over');
  }

  // keyboard: Enter/Space on a spot = tap; context-menu key / right-click = hold
  function onFeltClick(e) {
    if (e.detail !== 0) return; // pointer taps are handled by pointer events
    var node = e.target.closest('[data-spot]');
    if (node) tapSpot(node.dataset.spot, node);
  }
  function onFeltContext(e) {
    e.preventDefault();
    if (ui.lastPointerType === 'touch' || ui.lastPointerType === 'pen') return; // long-press handled by hold timer
    var node = e.target.closest('[data-spot]');
    if (!node || ui.rolling) return;
    if (ui.gesture) endGesture();
    if (!openPopover(node.dataset.spot, node)) toast('No bet here yet — tap to bet.');
  }

  // ===================================================================
  // Buttons
  // ===================================================================
  function onRepeat() {
    if (ui.rolling) return;
    var r = game.repeatBets();
    if (r.success) { Sound.play('chip'); toast(r.message.replace(/^Repeated/, 'Repeated'), 'good'); }
    else toast(r.message, r.skipped ? 'warn' : '');
    render();
  }
  function onUndo() {
    if (ui.rolling) return;
    var r = game.undoLastBet();
    if (r.success) { Sound.play('chip'); toast('Undid ' + name(r.betType) + ' — ' + money(r.refund) + ' back.'); }
    else toast('Nothing to undo since the last roll.', 'warn');
    render();
  }
  function onClear() {
    if (ui.rolling) return;
    var r = game.clearRemovableBets();
    if (r.refund > 0) { Sound.play('chip'); toast('Cleared ' + money(r.refund) + '. Bets in play stay up.'); }
    else toast(game.getTotalAtRisk() > 0 ? 'Those bets are in play and stay up.' : 'Nothing to clear.', 'warn');
    render();
  }
  function onBetsToggle() {
    if (ui.rolling) return;
    var st = toggleState();
    if (st === 'none') { toast('No Place, Buy, Lay, Big or Hardway bets to turn off.', 'warn'); return; }
    var on = st !== 'on'; // all on -> off; all off or mixed -> on
    game.setAllWorking(on);
    Sound.play('tick');
    toast(on ? 'Bets are ON.' : 'Bets are OFF — Place, Buy, Lay, Big and Hardways will not work.');
    render();
  }
  function onChip(e) {
    var v = parseInt(e.currentTarget.dataset.v, 10);
    ui.chip = v;
    try { localStorage.setItem(STORE.chip, String(v)); } catch (err) { /* ignore */ }
    saveSoon();
    Sound.play('chip');
    renderButtons();
  }

  // ===================================================================
  // Menu
  // ===================================================================
  function openMenu() {
    closePopover();
    renderMenu();
    renderDiag();
    if (Save) Save.refreshPanels();
    $('menu').hidden = false;
    $('sheet-body').scrollTop = 0;
  }
  function closeMenu() { $('menu').hidden = true; healViewport(); }

  // One muted line at the bottom of the menu, for remote debugging from screenshots.
  function renderDiag() {
    var cs = getComputedStyle(document.documentElement);
    function px(n) { var v = parseFloat(cs.getPropertyValue(n)); return isNaN(v) ? '?' : String(Math.round(v)); }
    var vv = window.visualViewport;
    var dm = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    var appH = cs.getPropertyValue('--app-h').trim();
    $('diag').textContent = 'v38 · win ' + window.innerWidth + '×' + window.innerHeight +
      ' · vv ' + (vv ? Math.round(vv.width) + '×' + Math.round(vv.height) + ' @' + Math.round(vv.offsetTop) : 'n/a') +
      ' · scr ' + screen.width + '×' + screen.height +
      ' · safe ' + px('--safe-top') + '/' + px('--safe-right') + '/' + px('--safe-bottom') + '/' + px('--safe-left') +
      ' · sy ' + Math.round(window.scrollY || 0) +
      ' · standalone ' + String(navigator.standalone) + '/' + (dm ? 'dm' : 'no-dm') +
      ' · h ' + (appH || '-') +
      ' · doc ' + document.documentElement.clientHeight + '/' + document.documentElement.scrollHeight +
      ' · body ' + Math.round(document.body.getBoundingClientRect().height);
  }

  function renderMenu() {
    var b = bets(), list = $('menu-bets');
    list.innerHTML = '';
    var any = false;
    Object.keys(b).forEach(function (t) {
      b[t].forEach(function (w) {
        any = true;
        var li = el('li');
        var nm = el('span');
        nm.textContent = name(t, w.point);
        if (!game.isWorking(t, w.point) || (t === 'come-odds' && game.getPhase() === 'come-out')) {
          var st = el('span', 'st', 'OFF'); nm.appendChild(st);
        }
        if (w.need) { var nd = el('span', 'muted'); nd.textContent = ' · needs ' + w.need.join(' '); nm.appendChild(nd); }
        var am = el('span');
        am.textContent = money(w.amount);
        li.appendChild(nm); li.appendChild(am);
        list.appendChild(li);
      });
    });
    if (!any) list.innerHTML = '<li class="empty">No bets on the table.</li>';
    $('menu-atrisk').textContent = any ? money(game.getTotalAtRisk()) : '';

    var rl = $('menu-rolls');
    rl.innerHTML = '';
    if (!ui.log.length) rl.innerHTML = '<li class="empty">No rolls yet.</li>';
    ui.log.slice(0, 100).forEach(function (r) {
      var li = el('li');
      var top = el('div', 'rl-top');
      top.innerHTML = '<span class="rl-n">#' + r.n + '</span>';
      var rc = el('span', 'rchip ' + rollKind(r.dice));
      rc.textContent = r.dice.sum;
      top.appendChild(rc);
      var out = el('span', 'rl-out');
      out.textContent = r.dice.die1 + ' + ' + r.dice.die2 + ' · ' + r.cap;
      top.appendChild(out);
      var net = el('span', 'rl-net' + (r.net > 0 ? ' pos' : r.net < 0 ? ' neg' : ''));
      net.textContent = r.net > 0 ? '+' + money(r.net) : r.net < 0 ? money(r.net) : '—';
      top.appendChild(net);
      li.appendChild(top);
      if (r.items.length) {
        var det = el('div', 'rl-det');
        r.items.forEach(function (it, i) {
          var sp = el('span', it.c);
          sp.textContent = it.t;
          det.appendChild(sp);
          if (i < r.items.length - 1) det.appendChild(document.createTextNode(' · '));
        });
        li.appendChild(det);
      }
      rl.appendChild(li);
    });

    var sb = $('btn-sound');
    sb.textContent = 'Sound: ' + (ui.sound ? 'On' : 'Off');
    sb.setAttribute('aria-pressed', ui.sound ? 'true' : 'false');
  }

  // ---- table mode: standard / crapless ----
  /** Show the table (number row, labels, rules) for the engine's current mode. */
  function applyMode() {
    var on = game.isCrapless();
    document.documentElement.classList.toggle('crapless', on);
    $('felt').setAttribute('aria-label', on ? 'Crapless craps table' : 'Craps table');
    document.querySelectorAll('#craps-table-seg button').forEach(function (b) {
      b.setAttribute('aria-pressed', (b.dataset.v === 'crapless') === on ? 'true' : 'false');
    });
  }

  function setTableMode(on) {
    on = !!on;
    if (on === game.isCrapless()) return { success: true, crapless: on, message: '' };
    if (ui.rolling) { toast('Wait for the dice to settle.', 'warn'); return { success: false, crapless: !on, message: 'rolling' }; }
    var res = game.setCrapless(on);
    var msg = $('table-mode-msg');
    if (!res.success) {
      toast(res.message, 'warn');
      // the toast sits under the menu sheet: say it in the menu as well
      msg.textContent = res.message + ' The table changes only on a come-out with no bets down.';
      msg.classList.add('warn');
      applyMode();
      return res;
    }
    msg.textContent = 'Changes only on a come-out with no bets down.';
    msg.classList.remove('warn');
    closePopover();
    ui.offers = [];
    applyMode();
    render();
    toast(on ? 'Crapless table: 7 is the only come-out winner; every other number is a point.' : 'Standard table: 7/11 win, 2/3/12 lose on the come-out.', 'good');
    return res;
  }

  function toggleSound(e) {
    ui.sound = !ui.sound;
    try { localStorage.setItem(STORE.sound, ui.sound ? '1' : '0'); } catch (err) { /* ignore */ }
    saveSoon();
    Sound.unlock(e);
    Sound.play('tick');
    renderMenu();
  }

  // ===================================================================
  // Dialogs / new game
  // ===================================================================
  var dlgOk = null;
  // opts (optional): { destructive: true|false }. Left out, an OK that starts with a
  // destructive verb (New game, Reset, Start over, Delete, ...) gets the red treatment.
  var DESTRUCTIVE_OK = /^\s*(new game|reset|start over|delete|erase|clear|discard|remove)\b/i;
  function confirmDialog(title, text, okText, onOk, opts) {
    $('dlg-title').textContent = title;
    $('dlg-text').textContent = text;
    $('dlg-ok').textContent = okText || 'OK';
    var danger = opts && typeof opts.destructive === 'boolean' ? opts.destructive : DESTRUCTIVE_OK.test(okText || '');
    $('dlg-ok').classList.toggle('is-destructive', danger);
    dlgOk = onOk;
    $('dialog').hidden = false;
    try { $('dlg-ok').focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }
  function closeDialog() { $('dialog').hidden = true; dlgOk = null; healViewport(); }

  function newGame() {
    closeMenu(); closePopover();
    ui.offers = [];
    if (ui.odds) { ui.odds = null; $('odds').hidden = true; }
    game.reset();
    ui.log = [];
    $('roll-strip').innerHTML = '';
    $('dice-total').textContent = '–';
    $('dice-caption').textContent = 'Place your bets';
    $('dice-caption').className = 'caption';
    dom.win.textContent = '—';
    dom.win.className = 'm-val';
    render();
    if (Save) Save.save();
    toast('New game — ' + money(game.getBalance()) + ' credit.', 'good');
  }

  // ===================================================================
  // Saved games
  // ===================================================================
  /** Redraw what the table shows of past rolls (dice, strip, roll log) from the engine's history. */
  function showHistory() {
    var hist = game.getHistory();
    var total = game.getGameState().totalRolls;
    ui.log = [];
    $('roll-strip').innerHTML = '';
    hist.forEach(function (h, i) {
      var rs = h.resolved || { wins: [], losses: [], pushes: [] };
      var c = 0;
      rs.wins.forEach(function (w) { c += cents(w.profit || 0); });
      rs.losses.forEach(function (l) { c -= cents(l.amount); });
      logRoll({ dice: h.dice, outcome: h.outcome, resolved: rs, returned: [], net: c / 100 }, total - (hist.length - 1 - i));
      if (i >= hist.length - 18) pushStrip(h.dice);
    });
    $('roll-strip').querySelectorAll('.new').forEach(function (n) { n.classList.remove('new'); });
    var last = hist[hist.length - 1];
    if (last) {
      setDie(0, last.dice.die1, false);
      setDie(1, last.dice.die2, false);
      $('dice-total').textContent = last.dice.sum;
      var cap = caption({ dice: last.dice, outcome: last.outcome });
      $('dice-caption').textContent = cap[0];
      $('dice-caption').className = 'caption ' + cap[1];
    } else {
      $('dice-total').textContent = '–';
      $('dice-caption').textContent = 'Place your bets';
      $('dice-caption').className = 'caption';
    }
    dom.win.textContent = '—';
    dom.win.className = 'm-val';
  }

  /** Put a saved table back. Returns true if the snapshot was usable. */
  function restoreTable(snap) {
    if (!snap || !game.restore(snap)) return false;
    showHistory();
    return true;
  }

  /** A newer save arrived from another device while this page is open. */
  function applySaved(snap, prefs) {
    if (prefs) {
      if (CHIPS.indexOf(prefs.chip) !== -1) ui.chip = prefs.chip;
      if (typeof prefs.sound === 'boolean') ui.sound = prefs.sound;
      if (prefs.million === true) ui.millionDone = true;
    }
    if (snap) {
      if (ui.gesture) endGesture();
      closePopover();
      ui.offers = [];
      if (ui.odds) { ui.odds = null; $('odds').hidden = true; }
      restoreTable(snap);
      applyMode(); // a save from another device may be on the other kind of table
    }
    render();
  }

  // ===================================================================
  // Safe-area test override (?debug=1&safe=1)
  // ===================================================================
  function applySafeOverride() {
    // The iPhone insets per orientation live in styles.css under html.safe-test,
    // switched by an orientation media query, so they can never go stale.
    if (SAFE_TEST) document.documentElement.classList.add('safe-test');
  }

  // ===================================================================
  // Installed-iPhone shell height pin
  // ===================================================================
  // In an installed iPhone app (black-translucent status bar) WebKit can shrink
  // the layout viewport by the top inset while it still starts at the top of
  // the screen, so 100% / 100dvh / inset:0 end one inset short. Pin the shell
  // to the physical screen height instead. Everywhere else --app-h stays unset
  // and the CSS falls back to today's values.
  var PIN_SHELL = navigator.standalone === true && /iPhone/.test(navigator.userAgent || '');
  if (PIN_SHELL || (DEBUG && params.get('fade') === '1')) document.documentElement.classList.add('ios-app');
  function pinShellHeight() {
    if (!PIN_SHELL) return;
    var landscape = landscapeMQ ? landscapeMQ.matches : window.innerWidth > window.innerHeight;
    // iOS reports screen.width/height in portrait terms and does not swap them on rotation
    var h = landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    // The pin makes up for insets WebKit takes out of the window. On a folding
    // iPhone the reported screen can be the other display (the two differ by
    // well over 200pt), so only then trust the window instead. Anything closer
    // is this screen with insets missing, however many, and gets pinned.
    var win = window.innerHeight || 0;
    if (h > 0 && (!win || (h >= win - 1 && h - win <= 200))) document.documentElement.style.setProperty('--app-h', h + 'px');
    else document.documentElement.style.removeProperty('--app-h');
  }
  // After an overlay closes: undo any scroll WebKit left behind and re-pin.
  function healViewport() {
    try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
    pinShellHeight();
  }

  // ===================================================================
  // Boot
  // ===================================================================
  function init() {
    dom.credit = $('m-credit');
    dom.bet = $('m-bet');
    dom.win = $('m-win');
    dom.point = $('m-point');
    dom.fx = $('fx');
    dom.tray = $('tray');

    buildNumbers();
    buildProps();
    buildBonusPips();
    buildDice();
    buildPuck();
    cacheTable();
    applySafeOverride();
    pinShellHeight();

    var felt = $('felt');
    felt.addEventListener('pointerdown', onFeltDown);
    felt.addEventListener('click', onFeltClick);
    felt.addEventListener('contextmenu', onFeltContext);

    // sound unlock on any trusted gesture
    ['pointerdown', 'pointerup', 'touchend', 'keydown'].forEach(function (ev) {
      document.addEventListener(ev, function (e) { Sound.unlock(e); }, { capture: true, passive: true });
    });
    // audio dies when the page goes to the background: rebuild it on return
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') Sound.away(); else Sound.back();
    });
    window.addEventListener('pagehide', function () { Sound.away(); });
    window.addEventListener('pageshow', function () { Sound.back(); });
    // no pinch / double-tap zoom, no stray scrolling outside the menu
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    document.addEventListener('dblclick', function (e) { e.preventDefault(); });
    document.addEventListener('touchmove', function (e) {
      if (e.cancelable && (!e.target.closest || !e.target.closest('.sheet-body'))) e.preventDefault();
    }, { passive: false });
    document.addEventListener('contextmenu', function (e) {
      if (!e.target.closest || !e.target.closest('.sheet-body')) e.preventDefault();
    });

    document.querySelectorAll('#tray .tchip').forEach(function (t) { t.addEventListener('click', onChip); });
    $('btn-roll').addEventListener('click', doRoll);
    $('btn-repeat').addEventListener('click', onRepeat);
    $('btn-undo').addEventListener('click', onUndo);
    $('btn-clear').addEventListener('click', onClear);
    $('btn-bets').addEventListener('click', onBetsToggle);
    $('btn-menu').addEventListener('click', openMenu);
    $('menu-close').addEventListener('click', closeMenu);
    $('menu').addEventListener('click', function (e) { if (e.target === $('menu')) closeMenu(); });
    $('btn-sound').addEventListener('click', toggleSound);
    document.querySelectorAll('#craps-table-seg button').forEach(function (b) {
      b.addEventListener('click', function () { setTableMode(b.dataset.v === 'crapless'); });
    });
    $('btn-newgame').addEventListener('click', function () {
      confirmDialog('New game?', 'This clears the table and resets your credit to ' + money(START_BANKROLL) + '.', 'New Game', newGame);
    });

    // popover backdrop: close only on a fresh press that starts on it
    $('pop-backdrop').addEventListener('pointerdown', function (e) { e.preventDefault(); closePopover(); });

    document.querySelectorAll('#odds .odds-opt').forEach(function (b) {
      b.addEventListener('click', function () { chooseOdds(parseInt(b.dataset.m, 10)); });
    });
    $('odds-keep').addEventListener('click', closeOdds);
    $('dlg-cancel').addEventListener('click', closeDialog);
    $('dlg-ok').addEventListener('click', function () { var f = dlgOk; closeDialog(); if (f) f(); });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (ui.pop) closePopover();
        else if (!$('dialog').hidden) closeDialog();
        else if (ui.odds) closeOdds();
        else if (!$('menu').hidden) closeMenu();
      }
    });

    var settling = false;
    function onViewportChange() {
      applySafeOverride();
      pinShellHeight();
      closePopover();
      // the viewport may still be settling during the event; recompute in the next
      // frames, once however many resize events arrive (a drag-resize fires dozens)
      if (settling) return;
      settling = true;
      requestAnimationFrame(function () {
        applySafeOverride(); pinShellHeight();
        requestAnimationFrame(function () { applySafeOverride(); pinShellHeight(); fitMeters(true); settling = false; });
      });
    }
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);
    if (landscapeMQ) {
      if (landscapeMQ.addEventListener) landscapeMQ.addEventListener('change', onViewportChange);
      else if (landscapeMQ.addListener) landscapeMQ.addListener(onViewportChange);
    }

    if (Save) restoreTable(Save.section('craps'));
    applyMode(); // the saved table's mode, before the first render
    render();

    // Every change to the table is saved (debounced in save.js). Restoring emits none of these.
    ['bet-placed', 'dice-rolled', 'bet-removed', 'bets-cleared', 'bet-toggled', 'game-reset', 'mode-changed'].forEach(function (ev) {
      game.on(ev, saveSoon);
    });

    // The blackjack files (about a third of the page) load only when they are
    // needed: when blackjack was the last table, in debug mode, or when the
    // menu opens (so "Play Blackjack" is instant). Craps-only sessions never
    // download or parse them. The service worker keeps them for offline play.
    var bjState = 0, bjWaiters = []; // 0 not loaded, 1 loading, 2 loaded
    function loadBlackjack(cb, boot) {
      if (bjState === 2) { if (cb) cb(true); return; }
      if (cb) bjWaiters.push(cb);
      if (bjState === 1) return;
      bjState = 1;
      window.CasinoBoot = boot || (!$('app').hidden ? 'craps' : 'bj');
      var left = 2, bad = false;
      function part() {
        if (--left) return;
        bjState = bad ? 0 : 2;
        document.documentElement.classList.remove('boot-bj');
        var w = bjWaiters; bjWaiters = [];
        w.forEach(function (f) { try { f(!bad); } catch (err) { /* ignore */ } });
      }
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'blackjack.css';
      link.onload = part;
      link.onerror = function () { bad = true; part(); };
      document.head.appendChild(link);
      var files = ['blackjack-engine.js', 'blackjack.js'], i = 0;
      (function next() {
        if (i === files.length) { part(); return; }
        var sc = document.createElement('script');
        sc.src = files[i++];
        sc.onload = next;
        sc.onerror = function () { bad = true; part(); };
        document.body.appendChild(sc);
      })();
    }
    var lastTable = Save ? Save.pref('game') : undefined;
    if (!lastTable) {
      try { lastTable = localStorage.getItem('craps.game'); } catch (err) { /* ignore */ }
    }
    // the picker (hub.js) preloads blackjack; the other tables load when chosen
    if (DEBUG || lastTable === 'bj') loadBlackjack(null, lastTable === 'bj' ? 'bj' : 'craps');

    // What the blackjack table (blackjack.js) shares with this one: sound,
    // the selected chip, the confirm dialog and the viewport fixes.
    window.CasinoShell = {
      debug: DEBUG,
      chips: CHIPS,
      startBankroll: START_BANKROLL,
      reduceMotion: reduceMotion,
      money: money,
      chipClass: chipClass,
      chipLabel: chipLabel,
      play: function (kind) { Sound.play(kind); },
      soundOn: function () { return ui.sound; },
      toggleSound: toggleSound,
      getChip: function () { return ui.chip; },
      setChip: function (v) {
        if (CHIPS.indexOf(v) === -1) return;
        ui.chip = v;
        try { localStorage.setItem(STORE.chip, String(v)); } catch (err) { /* ignore */ }
        saveSoon();
        renderButtons();
      },
      confirm: confirmDialog,
      heal: healViewport,
      closeMenu: closeMenu,
      loadBlackjack: function (cb) { loadBlackjack(cb, 'craps'); },
      toast: toast,
      diag: function () { renderDiag(); return $('diag').textContent; },
      // the craps table was hidden while blackjack was up: redraw and refit it
      refresh: function () { render(); fitMeters(true); },
    };

    if (Save) {
      Save.register('craps', {
        snapshot: function () { return game.snapshot(); },
        prefs: function () { return { chip: ui.chip, sound: ui.sound, million: millionDone() }; },
        canApply: function () { return !ui.rolling; },
        apply: applySaved,
        toast: toast,
        visible: function () { return !$('app').hidden; },
      });
      Save.mountPanel($('save-panel'), { toast: toast, confirm: confirmDialog, close: closeMenu });
    }

    if (DEBUG) {
      window.__craps = {
        game: game,
        queueRolls: function (pairs) {
          (pairs || []).forEach(function (p) {
            var a = p[0] | 0, b = p[1] | 0;
            if (a < 1 || a > 6 || b < 1 || b > 6) throw new Error('Dice must be 1-6: ' + JSON.stringify(p));
            rollQueue.push((a - 0.5) / 6, (b - 0.5) / 6);
          });
          return rollQueue.length / 2;
        },
        render: render,
        roll: doRoll,
        isRolling: function () { return ui.rolling; },
        celebrate: celebrate,
        resetMillion: function () { ui.millionDone = false; try { localStorage.removeItem(STORE.million); } catch (e) { /* ignore */ } saveSoon(); },
        selectChip: function (v) { if (CHIPS.indexOf(v) !== -1) { ui.chip = v; renderButtons(); } },
        setCrapless: setTableMode,
        applySaved: applySaved, // what a save adopted from another device goes through
      };
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
