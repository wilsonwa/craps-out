/* =====================================================================
 * Roulette table UI (hub game). Rules live in roulette-engine.js.
 *
 * Betting: a tap on a number is a straight-up bet; a tap on an outside box
 * bets it. Press and hold a number (or right-click it) for the inside-bet
 * picker: every split, street, corner, six line (and the bets with the
 * zeros) that covers it, as big buttons. A tap on a chip already on the
 * layout adds the selected chip to that same bet.
 *
 * The board is drawn in "layout units": u runs across the three columns
 * (0..3, column 1 = 1, 4, 7 ... at u 0..1) with the outside lanes at
 * u < 0, v runs along the streets (0..12) with the zeros at v -1..0 and
 * the 2 to 1 boxes at v 12..13. Portrait stands the layout up (v down the
 * screen), landscape lays it down (v across, like a real table).
 *
 * Sections: helpers · build · board geometry · render · wheel · betting ·
 *           spin · menu · controller
 * ===================================================================== */
(function () {
  'use strict';

  var P = 'roulette-';
  var DZ = 37;
  var HOLD_MS = 430;
  var MOVE_TOL = 12;
  var SPIN_MS = 4600;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function svg(tag, attrs) {
    var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function pct(x) { return (Math.round(x * 10000) / 100).toFixed(2) + '%'; }

  window.CasinoHub.define('roulette', function (ctx) {
    var shell = ctx.shell, money = ctx.money;
    var RG = window.RouletteGame;
    var label = RG.label, colorOf = RG.colorOf;
    var game = new RG(shell.startBankroll);
    if (ctx.saved && !game.restore(ctx.saved)) game = new RG(shell.startBankroll);

    var ui = {
      spinning: null,   // { res, shownBets, start } while the ball is rolling
      settle: null,     // the bets of the last spin, shown won / lost for a moment
      settleTimer: 0,
      hit: null,        // the winning number, marked on the layout
      hold: null,       // a press on the board waiting to become a hold
      picker: null,     // the number the inside-bet picker is open for
      wheelAngle: 0,
      ballAngle: 0,
      raf: 0,
      hideTimer: 0,
      geo: null,
      fit: {},
      coachBasket: false,
    };
    var dom = {};

    function still() { return shell.reduceMotion && shell.reduceMotion.matches; }
    function busy() { return !!ui.spinning; }

    // ===================================================================
    // Build
    // ===================================================================
    var root = ctx.root;
    root.classList.add(P + 'root');

    function meter(cls, lbl) {
      var m = el('div', 'meter ' + cls);
      m.appendChild(el('span', 'm-lbl', lbl));
      var v = el('span', 'm-val');
      v.id = 'roulette-' + cls.slice(2);
      m.appendChild(v);
      return { box: m, val: v };
    }
    var head = el('header', 'meters');
    head.setAttribute('aria-label', 'Meters');
    var mc = meter('m-credit', 'Credit'), mb = meter('m-bet', 'Bet'), mw = meter('m-win', 'Win'), ml = meter('m-point', 'Last');
    mw.val.setAttribute('aria-live', 'polite');
    [mc, mb, mw, ml].forEach(function (m) { head.appendChild(m.box); });
    var menuBtn = el('button', 'menu-btn');
    menuBtn.type = 'button';
    menuBtn.setAttribute('aria-label', 'Open menu');
    menuBtn.setAttribute('aria-haspopup', 'dialog');
    menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span'));
    head.appendChild(menuBtn);
    root.appendChild(head);
    dom.credit = mc.val; dom.bet = mb.val; dom.win = mw.val; dom.last = ml.val;

    var felt = el('main', P + 'felt');
    felt.setAttribute('aria-label', 'Roulette table');
    var hist = el('div', P + 'hist');
    hist.setAttribute('aria-label', 'Last results');
    var histBalls = el('div', P + 'hist-balls');
    var hint = el('span', P + 'hint', 'Tap a number · hold & slide: splits, corners, streets');
    hint.title = 'Tap a number for a straight-up bet; hold it and slide for splits, corners and streets';
    hist.appendChild(histBalls);
    hist.appendChild(hint);
    var scroller = el('div', P + 'scroll');
    var board = el('div', P + 'board');
    board.setAttribute('role', 'group');
    board.setAttribute('aria-label', 'Betting layout');
    var chipLayer = el('div', P + 'chips');
    scroller.appendChild(board);
    felt.appendChild(hist);
    felt.appendChild(scroller);
    root.appendChild(felt);
    dom.felt = felt; dom.hist = histBalls; dom.hint = hint; dom.scroller = scroller; dom.board = board;

    // the inside-bet picker (press and hold)
    var pick = el('div', P + 'pick');
    pick.hidden = true;
    pick.setAttribute('role', 'dialog');
    pick.setAttribute('aria-label', 'Inside bets');
    var pickHead = el('div', P + 'pick-head');
    var pickTitle = el('b', '', '');
    var pickX = el('button', P + 'pick-x', '×');
    pickX.type = 'button';
    pickX.setAttribute('aria-label', 'Close');
    pickHead.appendChild(pickTitle);
    pickHead.appendChild(pickX);
    var pickGrid = el('div', P + 'pick-grid');
    pick.appendChild(pickHead);
    pick.appendChild(pickGrid);
    felt.appendChild(pick);

    // the wheel, over the felt while the ball rolls
    var wheelWrap = el('div', P + 'wheel-wrap');
    wheelWrap.hidden = true;
    wheelWrap.setAttribute('aria-hidden', 'true');
    var wheelBox = el('div', P + 'wheel-box');
    var wheelSvg = svg('svg', { viewBox: '-100 -100 200 200', class: P + 'wheel' });
    var wheelG = svg('g');
    var ballG = svg('g');
    var ball = svg('circle', { cx: 0, cy: -89, r: 4.2, class: P + 'ball' });
    ballG.appendChild(ball);
    wheelSvg.appendChild(wheelG);
    wheelSvg.appendChild(ballG);
    var resultBadge = el('div', P + 'result');
    wheelBox.appendChild(wheelSvg);
    wheelBox.appendChild(resultBadge);
    wheelWrap.appendChild(wheelBox);
    felt.appendChild(wheelWrap);

    // the hub put the toast box at the top of the table; on the felt it does not cover the meters
    var toastBox = root.querySelector('.toasts');
    if (toastBox) felt.appendChild(toastBox);

    var tray = ctx.tray(root, function () { renderControls(); });

    var controls = el('section', 'game-controls ' + P + 'controls');
    controls.setAttribute('aria-label', 'Controls');
    function ctl(text, cls) {
      var b = el('button', cls, text);
      b.type = 'button';
      controls.appendChild(b);
      return b;
    }
    dom.undo = ctl('Undo', 'ctl');
    dom.clear = ctl('Clear', 'ctl');
    dom.double = ctl('Double', 'ctl');
    dom.rebet = ctl('Rebet', 'ctl');
    dom.spin = ctl('Spin', 'roll');
    root.appendChild(controls);

    // ===================================================================
    // Board geometry
    // ===================================================================
    // [key, u0, u1, v0, v1, text, extra class]
    function outsideBoxes() {
      var list = [];
      for (var k = 0; k < 3; k++) list.push(['dozen' + (k + 1), -1, 0, 4 * k, 4 * k + 4, ['1st 12', '2nd 12', '3rd 12'][k], 'dozen']);
      var even = [['low', '1–18'], ['even', 'Even'], ['red', ''], ['black', ''], ['odd', 'Odd'], ['high', '19–36']];
      even.forEach(function (e, j) { list.push([e[0], -2, -1, 2 * j, 2 * j + 2, e[1], 'even-money']); });
      for (var c = 0; c < 3; c++) list.push(['col' + (c + 1), c, c + 1, 12, 13, '2 to 1', 'column']);
      return list;
    }
    function cellUV(n) {
      if (n === 0) return game.getWheel() === 'american' ? [0, 1.5, -1, 0] : [0, 3, -1, 0];
      if (n === DZ) return [1.5, 3, -1, 0];
      var c = (n - 1) % 3, s = Math.floor((n - 1) / 3);
      return [c, c + 1, s, s + 1];
    }
    function centerUV(n) {
      var r = cellUV(n);
      return [(r[0] + r[1]) / 2, (r[2] + r[3]) / 2];
    }
    // where the chips of the bets that touch the zeros sit
    var ZERO_SPOTS = {
      european: {
        'split:0-1': [0.5, 0], 'split:0-2': [1.5, 0], 'split:0-3': [2.5, 0],
        'street:0-1-2': [1, 0], 'street:0-2-3': [2, 0], 'corner:0-1-2-3': [0, 0],
      },
      american: {
        'split:0-1': [0.5, 0], 'split:0-2': [1.2, 0], 'split:00-2': [1.8, 0], 'split:00-3': [2.5, 0], 'split:0-00': [1.5, -0.5],
        'street:0-1-2': [1, 0], 'street:0-00-2': [1.5, 0], 'street:00-2-3': [2, 0], 'basket:0-00-1-2-3': [0, 0],
      },
    };
    function spotUV(key) {
      var d = game.describe(key);
      if (!d) return null;
      var z = ZERO_SPOTS[game.getWheel()][d.key];
      if (z) return z;
      if (!d.inside) {
        var box = outsideBoxes().filter(function (b) { return b[0] === d.key; })[0];
        return [(box[1] + box[2]) / 2, (box[3] + box[4]) / 2];
      }
      var first = d.numbers[0];
      if (d.type === 'street') return [0, Math.floor((first - 1) / 3) + 0.5];
      if (d.type === 'line') return [0, Math.floor((first - 1) / 3) + 1];
      var u = 0, v = 0;
      d.numbers.forEach(function (n) { var c = centerUV(n); u += c[0]; v += c[1]; });
      return [u / d.numbers.length, v / d.numbers.length];
    }

    /** Sizes the board to the room in the felt and picks its orientation. */
    function measure() {
      var W = scroller.clientWidth, H = scroller.clientHeight;
      if (!W || !H) return null;
      // the orientation whose smaller cell side (the tap target) is bigger; a portrait
      // screen leans to the stood-up layout, which scrolls (if it must) along the thumb
      var tallUnit = Math.min(W / 4, H / 14), wideUnit = Math.min(W / 14, H / 4);
      var portrait = (window.innerHeight || H) >= (window.innerWidth || W);
      var tall = tallUnit * (portrait ? 1.2 : 1) >= wideUnit;
      var g = { tall: tall };
      if (tall) {
        // across: two outside lanes (half a column each) + three columns; down: zero row + 12 + 2 to 1 row
        var wn = Math.min(W / 4, 120), hn = Math.min(H / 14, wn * 0.8, 64);
        if (hn < 25) hn = 25; // too short: the felt scrolls rather than shrink the targets further
        g.wn = wn; g.hn = hn; g.wo = wn / 2;
        g.w = 4 * wn; g.h = 14 * hn;
        g.unit = Math.min(wn, hn);
      } else {
        var wn2 = Math.min(W / 14, 90), hn2 = Math.min(H / 4, wn2 * 1.7, 110);
        if (wn2 < 28) wn2 = 28;
        g.wn = wn2; g.hn = hn2; g.ho = hn2 / 2;
        g.w = 14 * wn2; g.h = 4 * hn2;
        g.unit = Math.min(wn2, hn2);
      }
      g.ox = Math.max(0, (W - g.w) / 2);
      g.oy = Math.max(0, (H - g.h) / 2);
      return g;
    }
    function xy(u, v) {
      var g = ui.geo;
      if (g.tall) return { x: (u >= 0 ? 2 * g.wo + u * g.wn : (u + 2) * g.wo), y: (v + 1) * g.hn };
      return { x: (v + 1) * g.wn, y: (u >= 0 ? (3 - u) * g.hn : 3 * g.hn - u * g.ho) };
    }
    function rect(u0, u1, v0, v1) {
      var a = xy(u0, v0), b = xy(u1, v1);
      return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
    }
    function place(node, r) {
      node.style.left = r.left + 'px';
      node.style.top = r.top + 'px';
      node.style.width = r.width + 'px';
      node.style.height = r.height + 'px';
    }

    // ===================================================================
    // Board: built once per wheel, placed on every resize
    // ===================================================================
    var cells = {};   // key -> element (numbers by 'straight:n', outside by their key)
    var builtFor = null;
    function buildBoard() {
      board.textContent = '';
      cells = {};
      var nums = game.getWheel() === 'american' ? [0, DZ] : [0];
      for (var n = 1; n <= 36; n++) nums.push(n);
      nums.forEach(function (n) {
        var key = 'straight:' + label(n);
        var c = el('button', P + 'cell ' + P + colorOf(n));
        c.type = 'button';
        c.dataset.key = key;
        c.dataset.num = String(n);
        c.setAttribute('aria-label', label(n) + (n === 0 || n === DZ ? '' : ' ' + colorOf(n)) + ', straight up. Hold for more bets.');
        c.appendChild(el('span', P + 'num', label(n)));
        board.appendChild(c);
        cells[key] = c;
      });
      outsideBoxes().forEach(function (b) {
        var c = el('button', P + 'cell ' + P + 'out ' + P + b[6]);
        c.type = 'button';
        c.dataset.key = b[0];
        var d = game.describe(b[0]);
        c.setAttribute('aria-label', (b[0] === 'red' || b[0] === 'black' ? d.name : b[5]) + ', pays ' + d.pays + ' to 1');
        if (b[0] === 'red' || b[0] === 'black') c.appendChild(el('i', P + 'diamond ' + P + b[0]));
        else c.appendChild(el('span', P + 'lbl', b[5]));
        board.appendChild(c);
        cells[b[0]] = c;
      });
      board.appendChild(chipLayer);
      builtFor = game.getWheel();
    }

    function layoutBoard() {
      var g = measure();
      if (!g) return false;
      if (builtFor !== game.getWheel()) buildBoard();
      ui.geo = g;
      board.classList.toggle(P + 'tall', g.tall);
      board.classList.toggle(P + 'wide', !g.tall);
      board.style.width = g.w + 'px';
      board.style.height = g.h + 'px';
      board.style.marginLeft = g.ox + 'px';
      board.style.marginTop = g.oy + 'px';
      board.style.setProperty('--u', g.unit + 'px');
      board.style.setProperty('--cs', Math.max(18, Math.min(34, Math.round(g.unit * 0.74))) + 'px');
      Object.keys(cells).forEach(function (k) {
        var c = cells[k], r;
        if (c.dataset.num !== undefined) {
          var uv = cellUV(parseInt(c.dataset.num, 10));
          r = rect(uv[0], uv[1], uv[2], uv[3]);
        } else {
          var b = outsideBoxes().filter(function (x) { return x[0] === k; })[0];
          r = rect(b[1], b[2], b[3], b[4]);
        }
        place(c, r);
      });
      scroller.classList.toggle(P + 'scrolls', g.w > scroller.clientWidth + 1 || g.h > scroller.clientHeight + 1);
      renderChips();
      return true;
    }

    // ===================================================================
    // Render
    // ===================================================================
    var CHIPS = shell.chips.slice().sort(function (a, b) { return b - a; });
    /** The chips a dealer would stack for an amount, largest at the bottom. */
    function breakdown(amount) {
      var out = [], left = amount;
      CHIPS.forEach(function (c) { while (left >= c && out.length < 40) { out.push(c); left -= c; } });
      if (left > 0 || !out.length) out.push(amount);
      return out;
    }
    function stackEl(key, amount, state) {
      var g = ui.geo, uv = spotUV(key);
      if (!uv) return null;
      var p = xy(uv[0], uv[1]);
      var s = el('button', P + 'stack' + (state ? ' ' + P + state.cls : ''));
      s.type = 'button';
      s.dataset.key = key;
      var d = game.describe(key);
      s.setAttribute('aria-label', (d ? d.name + ' ' + d.numbers.map(label).join(', ') : key) + ': ' + money(amount));
      s.style.left = p.x + 'px';
      s.style.top = p.y + 'px';
      var parts = breakdown(amount);
      var layers = Math.min(4, parts.length);
      for (var i = 0; i < layers; i++) {
        var last = i === layers - 1;
        var v = last ? amount : parts[i];
        var c = el('span', 'chip ' + shell.chipClass(v) + (last ? '' : ' ' + P + 'under'));
        c.style.setProperty('--i', String(i));
        if (last) {
          var lab = shell.chipLabel(amount);
          c.appendChild(el('b', '', lab));
          if (lab.length > 3) c.classList.add('small-text');
        }
        s.appendChild(c);
      }
      if (state && state.text) s.appendChild(el('em', P + 'paid', state.text));
      void g;
      return s;
    }

    function renderChips() {
      if (!ui.geo) return;
      chipLayer.textContent = '';
      var list;
      if (ui.spinning) list = ui.spinning.shownBets.map(function (b) { return { key: b.key, amount: b.amount }; });
      else if (ui.settle) {
        list = ui.settle.map(function (b) {
          return { key: b.key, amount: b.won ? b.returned : b.amount, state: b.won ? { cls: 'won', text: '+' + money(b.net) } : { cls: 'lost' } };
        });
      } else list = game.getBets();
      // outside first, then inside from the widest bet to the straight-ups, so small spots stay on top
      var rank = { line: 1, basket: 2, street: 3, corner: 4, split: 5, straight: 6 };
      list.sort(function (a, b) {
        var da = game.describe(a.key), db = game.describe(b.key);
        return (da ? rank[da.type] || 0 : 0) - (db ? rank[db.type] || 0 : 0);
      });
      list.forEach(function (b) {
        var s = stackEl(b.key, b.amount, b.state);
        if (s) chipLayer.appendChild(s);
      });
      Object.keys(cells).forEach(function (k) {
        var c = cells[k];
        var n = c.dataset.num !== undefined ? parseInt(c.dataset.num, 10) : null;
        c.classList.toggle(P + 'hit', !ui.spinning && n !== null && n === ui.hit);
        c.classList.toggle(P + 'held', ui.picker !== null && n === ui.picker);
      });
    }

    function ballEl(n, cls) {
      var b = el('span', P + 'ball-n ' + P + colorOf(n) + (cls ? ' ' + cls : ''), label(n));
      return b;
    }

    function renderHistory() {
      var h = game.getHistory();
      if (ui.spinning) h = h.slice(1); // the new number shows once the ball has landed
      dom.hist.textContent = '';
      h.slice(0, 18).forEach(function (n, i) { dom.hist.appendChild(ballEl(n, i === 0 ? P + 'newest' : '')); });
      dom.hint.hidden = h.length > 0 && game.getTotalBet() > 0;
      if (!h.length) dom.hist.appendChild(el('span', P + 'nohist', game.getWheel() === 'american' ? 'American wheel' : 'European wheel'));
    }

    function fitMeters(force) {
      [dom.credit, dom.bet, dom.win].forEach(function (m) {
        var txt = m.textContent;
        if (!force && ui.fit[m.id] === txt) return;
        ui.fit[m.id] = txt;
        m.style.fontSize = '';
        var room = m.clientWidth, need = m.scrollWidth;
        if (!room) { ui.fit[m.id] = null; return; }
        if (need <= room) return;
        var base = parseFloat(getComputedStyle(m).fontSize) || 16;
        m.style.fontSize = Math.max(9, Math.floor(base * room / need * 10) / 10) + 'px';
      });
    }

    function renderMeters() {
      var sp = ui.spinning;
      var credit = sp ? sp.res.balance - sp.res.returned : game.getBalance();
      setText(dom.credit, money(credit));
      setText(dom.bet, money(sp ? sp.res.totalBet : game.getTotalBet()));
      var lr = game.getLastResult();
      dom.win.classList.remove('pos', 'neg', 'zero');
      if (sp || !lr) setText(dom.win, '—');
      else {
        setText(dom.win, (lr.net > 0 ? '+' : '') + money(lr.net));
        dom.win.classList.add(lr.net > 0 ? 'pos' : lr.net < 0 ? 'neg' : 'zero');
      }
      var last = sp ? game.getHistory()[1] : game.getHistory()[0];
      setText(dom.last, last === undefined ? '—' : label(last));
      dom.last.className = 'm-val' + (last === undefined ? '' : ' on ' + P + 'last-' + colorOf(last));
      fitMeters();
    }

    function renderControls() {
      var sp = busy();
      var bets = game.getTotalBet() > 0;
      dom.undo.disabled = sp || !game.canUndo();
      dom.clear.disabled = sp || !bets;
      dom.double.disabled = sp || !bets;
      dom.rebet.disabled = sp || !game.hasLastBets();
      dom.spin.disabled = sp;
      dom.spin.textContent = sp ? 'Spinning' : 'Spin';
      var bal = game.getBalance();
      tray.el.querySelectorAll('.tchip').forEach(function (b) {
        b.classList.toggle('poor', parseInt(b.dataset.v, 10) > bal);
      });
    }

    function render() {
      if (!ui.geo || builtFor !== game.getWheel()) layoutBoard();
      else renderChips();
      renderHistory();
      renderMeters();
      renderControls();
      if (menu.isOpen()) renderMenu();
    }

    // ===================================================================
    // The wheel
    // ===================================================================
    var wheelFor = null;
    function buildWheel() {
      var pockets = game.getPockets(), N = pockets.length, step = 360 / N;
      wheelG.textContent = '';
      wheelG.appendChild(svg('circle', { r: 99, class: P + 'w-rim' }));
      wheelG.appendChild(svg('circle', { r: 94, class: P + 'w-track' }));
      function pt(r, a) { var t = (a - 90) * Math.PI / 180; return (r * Math.cos(t)).toFixed(3) + ' ' + (r * Math.sin(t)).toFixed(3); }
      pockets.forEach(function (n, i) {
        var a0 = i * step - step / 2, a1 = a0 + step;
        var d = 'M ' + pt(83, a0) + ' A 83 83 0 0 1 ' + pt(83, a1) + ' L ' + pt(56, a1) + ' A 56 56 0 0 0 ' + pt(56, a0) + ' Z';
        wheelG.appendChild(svg('path', { d: d, class: P + 'w-' + colorOf(n) }));
        var t = svg('text', { x: 0, y: -75.5, transform: 'rotate(' + (i * step) + ')', class: P + 'w-num' });
        t.textContent = label(n);
        wheelG.appendChild(t);
        wheelG.appendChild(svg('line', { x1: 0, y1: -56, x2: 0, y2: -69, transform: 'rotate(' + (a0) + ')', class: P + 'w-fret' }));
      });
      wheelG.appendChild(svg('circle', { r: 69, class: P + 'w-ring' }));
      wheelG.appendChild(svg('circle', { r: 56, class: P + 'w-cone' }));
      wheelG.appendChild(svg('circle', { r: 30, class: P + 'w-cone2' }));
      for (var k = 0; k < 4; k++) {
        wheelG.appendChild(svg('rect', { x: -2.2, y: -40, width: 4.4, height: 80, rx: 2, transform: 'rotate(' + (45 + k * 45) + ')', class: P + 'w-spoke' }));
      }
      wheelG.appendChild(svg('circle', { r: 9, class: P + 'w-hub' }));
      wheelFor = game.getWheel();
    }

    function pose(w, b, r) {
      wheelG.setAttribute('transform', 'rotate(' + w.toFixed(2) + ')');
      ballG.setAttribute('transform', 'rotate(' + b.toFixed(2) + ')');
      ball.setAttribute('cy', String(-r));
    }

    function showResultBadge(res) {
      resultBadge.textContent = '';
      resultBadge.className = P + 'result ' + P + res.color;
      resultBadge.appendChild(el('b', '', res.label));
      resultBadge.appendChild(el('span', '', res.color === 'green' ? 'Green' : res.color === 'red' ? 'Red' : 'Black'));
      resultBadge.hidden = false;
    }

    /** Rolls the ball onto the engine's result, then calls done. */
    function animateWheel(res, done) {
      if (wheelFor !== game.getWheel()) buildWheel();
      var N = game.getPockets().length, step = 360 / N;
      wheelWrap.hidden = false;
      resultBadge.hidden = true;
      wheelWrap.classList.remove(P + 'leaving');
      var w0 = ui.wheelAngle % 360, b0 = ui.ballAngle % 360;
      if (still()) {
        // no rolling: the ball is simply shown in its pocket
        ui.wheelAngle = w0;
        ui.ballAngle = w0 + res.pocket * step;
        pose(ui.wheelAngle, ui.ballAngle, 62.5);
        showResultBadge(res);
        ui.raf = 0;
        later(450, done);
        return;
      }
      var w1 = w0 + 400 + Math.random() * 60;
      var target = w1 + res.pocket * step;
      // the ball runs the other way, at least three laps
      var b1 = target - 360 * Math.ceil((target - (b0 - 1080)) / 360);
      var t0 = 0;
      function frame(now) {
        if (!t0) t0 = now;
        var t = Math.min(1, (now - t0) / SPIN_MS);
        var ew = 1 - Math.pow(1 - t, 3);
        var eb = 1 - Math.pow(1 - t, 4);
        var r = 89;
        if (t > 0.62) {
          var k = Math.min(1, (t - 0.62) / 0.24);
          r = 89 - (89 - 62.5) * k + Math.sin(k * Math.PI * 3) * (1 - k) * 4;
        }
        ui.wheelAngle = w0 + (w1 - w0) * ew;
        ui.ballAngle = b0 + (b1 - b0) * eb;
        pose(ui.wheelAngle, ui.ballAngle, r);
        if (t < 1) ui.raf = requestAnimationFrame(frame);
        else { ui.raf = 0; showResultBadge(res); done(); }
      }
      ui.raf = requestAnimationFrame(frame);
    }

    function hideWheel(now) {
      clearTimeout(ui.hideTimer);
      if (wheelWrap.hidden) return;
      if (now || still()) { wheelWrap.hidden = true; return; }
      wheelWrap.classList.add(P + 'leaving');
      ui.hideTimer = setTimeout(function () { wheelWrap.hidden = true; wheelWrap.classList.remove(P + 'leaving'); }, 260);
    }

    var timers = [];
    function later(ms, fn) {
      var id = setTimeout(function () {
        var i = timers.indexOf(id);
        if (i !== -1) timers.splice(i, 1);
        fn();
      }, ms);
      timers.push(id);
    }

    // ===================================================================
    // Betting
    // ===================================================================
    function endSettle() {
      if (!ui.settle) return;
      ui.settle = null;
      clearTimeout(ui.settleTimer);
    }

    function bet(key) {
      if (busy()) return;
      endSettle();
      hideWheel();
      var amt = shell.getChip();
      var r = game.placeBet(key, amt);
      if (!r.success) {
        // the chip is too big for what is left: offer the rest of the spot or the credit instead
        var d = game.describe(key);
        var room = d ? Math.min(d.max - game.getBet(key), game.getBalance()) : 0;
        room = Math.floor(room / 5) * 5;
        if (room >= game.rules.minBet && room < amt) r = game.placeBet(key, room);
        if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      }
      shell.play('chip');
      var dd = game.describe(r.key);
      if (dd && dd.type === 'basket' && !ui.coachBasket) {
        ui.coachBasket = true;
        ctx.toast('Five number: 7.89% house edge, the worst bet on this wheel (the rest are 5.26%).', 'warn');
      }
      render();
      ctx.changed();
    }

    function action(name) {
      if (busy()) return;
      endSettle();
      var r = game[name]();
      if (!r.success) { ctx.toast(r.message, 'warn'); render(); return; }
      shell.play('chip');
      render();
      ctx.changed();
    }

    // ----- the inside-bet picker -----
    function betName(d) {
      if (d.type === 'street' && d.numbers.indexOf(0) !== -1 || d.numbers.indexOf(DZ) !== -1 && d.type === 'street') return 'Trio';
      if (d.type === 'corner' && d.numbers[0] === 0) return 'First four';
      return d.name;
    }
    function highlight(nums) {
      Object.keys(cells).forEach(function (k) {
        var c = cells[k];
        var n = c.dataset.num !== undefined ? parseInt(c.dataset.num, 10) : null;
        c.classList.toggle(P + 'cover', !!nums && n !== null && nums.indexOf(n) !== -1);
      });
    }
    function openPicker(n) {
      if (busy()) return;
      endSettle();
      hideWheel(true);
      ui.picker = n;
      pickTitle.textContent = 'Bets with ' + label(n) + ' · ' + money(shell.getChip()) + ' chip';
      pickGrid.textContent = '';
      game.betsCovering(n).forEach(function (key) {
        var d = game.describe(key);
        var b = el('button', P + 'opt');
        b.type = 'button';
        b.appendChild(el('b', '', betName(d)));
        b.appendChild(el('span', P + 'opt-nums', d.type === 'line' ? label(d.numbers[0]) + '–' + label(d.numbers[d.numbers.length - 1]) : d.numbers.map(label).join('·')));
        b.appendChild(el('span', P + 'opt-pay', d.pays + ':1'));
        var on = game.getBet(key);
        if (on) b.appendChild(el('span', P + 'opt-on', money(on)));
        b._nums = d.numbers;
        b.addEventListener('pointerenter', function () { highlight(d.numbers); });
        b.addEventListener('focus', function () { highlight(d.numbers); });
        b.addEventListener('pointerleave', function () { highlight(null); });
        b.addEventListener('click', function () { closePicker(); bet(key); });
        pickGrid.appendChild(b);
      });
      // the sheet goes on the half of the felt away from the number, so the numbers each option covers stay in sight
      var held = cells['straight:' + label(n)];
      if (held) {
        var hr = held.getBoundingClientRect(), fr = felt.getBoundingClientRect();
        var wide = ui.geo && !ui.geo.tall;
        var right = hr.left + hr.width / 2 > fr.left + fr.width / 2;
        // stood up: top or bottom; laid down (landscape): a full-height sheet on the far side
        pick.classList.toggle(P + 'pick-top', !wide && hr.top + hr.height / 2 > fr.top + fr.height / 2);
        pick.classList.toggle(P + 'pick-left', wide && right);
        pick.classList.toggle(P + 'pick-right', wide && !right);
      }
      pick.hidden = false;
      renderChips();
      shell.play('tick');
    }
    function closePicker() {
      if (pick.hidden && ui.picker === null) return;
      pick.hidden = true;
      ui.picker = null;
      highlight(null);
      renderChips();
    }
    pickX.addEventListener('click', closePicker);

    // ----- taps and holds on the layout -----
    function target(e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-key]') : null;
      return t && board.contains(t) ? t : null;
    }
    function holdNumber(t) {
      if (t.dataset.num !== undefined) return parseInt(t.dataset.num, 10);
      var d = game.describe(t.dataset.key);
      return d && d.inside ? d.numbers[d.numbers.length - 1] : null;
    }
    board.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      var t = target(e);
      if (!t) return;
      clearTimeout(ui.hold && ui.hold.timer);
      var h = { t: t, x: e.clientX, y: e.clientY, fired: false, id: e.pointerId };
      var n = holdNumber(t);
      if (n !== null) {
        h.timer = setTimeout(function () {
          h.fired = true;
          try { board.setPointerCapture(h.id); } catch (err) { /* ignore */ }
          openPicker(n);
        }, HOLD_MS);
      }
      t.classList.add(P + 'press');
      ui.hold = h;
    });
    function dropHold() {
      if (!ui.hold) return;
      clearTimeout(ui.hold.timer);
      ui.hold.t.classList.remove(P + 'press');
      ui.hold = null;
    }
    // After the hold has opened the picker, keep the finger down and slide onto a bet:
    // it lights up, and letting go places it. Lifting elsewhere leaves the picker open to tap.
    function optUnder(e) {
      var u = document.elementFromPoint(e.clientX, e.clientY);
      var o = u && u.closest ? u.closest('.' + P + 'opt') : null;
      return o && pick.contains(o) ? o : null;
    }
    function dragOpt(o) {
      if (ui.dragOpt === o) return;
      if (ui.dragOpt) ui.dragOpt.classList.remove(P + 'opt-hot');
      ui.dragOpt = o;
      if (o) { o.classList.add(P + 'opt-hot'); highlight(o._nums); }
      else highlight(null);
    }
    board.addEventListener('pointermove', function (e) {
      var h = ui.hold;
      if (!h || h.id !== e.pointerId) return;
      var far = Math.abs(e.clientX - h.x) > MOVE_TOL || Math.abs(e.clientY - h.y) > MOVE_TOL;
      if (h.fired) {
        if (far) h.moved = true;
        if (h.moved) dragOpt(optUnder(e));
        return;
      }
      if (far) dropHold();
    });
    // once the picker is open, a drag must not scroll the layout out from under the finger
    board.addEventListener('touchmove', function (e) {
      if (ui.hold && ui.hold.fired && e.cancelable) e.preventDefault();
    }, { passive: false });
    board.addEventListener('pointerup', function (e) {
      var h = ui.hold;
      if (!h || h.id !== e.pointerId) return;
      var fired = h.fired;
      var t = h.t;
      var opt = fired && h.moved ? (optUnder(e) || ui.dragOpt) : null;
      dragOpt(null);
      dropHold();
      if (fired) { if (opt && optUnder(e)) opt.click(); return; }
      if (!pick.hidden) closePicker();
      bet(t.dataset.key);
    });
    board.addEventListener('pointercancel', function () { dragOpt(null); dropHold(); });
    board.addEventListener('click', function (e) { e.preventDefault(); }); // pointerup did the work
    board.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      var t = target(e);
      dropHold();
      if (!t) return;
      var n = holdNumber(t);
      if (n !== null) openPicker(n);
    });
    // keyboard: Enter / Space on a focused spot bets it
    board.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var t = target(e);
      if (!t) return;
      e.preventDefault();
      bet(t.dataset.key);
    });

    // ===================================================================
    // Spin
    // ===================================================================
    function onSpin() {
      if (busy()) return;
      if (!game.getTotalBet()) {
        ctx.toast(game.hasLastBets() ? 'Place a bet, or Rebet the last spin.' : 'Place a bet first.', 'warn');
        return;
      }
      endSettle();
      closePicker();
      var shown = game.getBets();
      var res = game.spin();
      if (!res.success) { ctx.toast(res.message, 'warn'); return; }
      ui.spinning = { res: res, shownBets: shown };
      ui.hit = null;
      shell.play('tick');
      render();
      animateWheel(res, function () { landed(res); });
    }

    function landed(res) {
      if (!ui.spinning || ui.spinning.res !== res) return;
      ui.spinning = null;
      ui.hit = res.number;
      ui.settle = res.bets;
      clearTimeout(ui.settleTimer);
      ui.settleTimer = setTimeout(function () { ui.settle = null; renderChips(); }, 1900);
      var straight = res.bets.some(function (b) { return b.won && b.key.indexOf('straight:') === 0; });
      if (res.net > 0) {
        shell.play(straight ? 'fanfare' : 'win');
        ctx.toast(res.label + ' ' + res.color + ' · you win ' + money(res.net), 'good');
      } else if (res.returned > 0) {
        shell.play('win');
        ctx.toast(res.label + ' ' + res.color + ' · ' + (res.net === 0 ? 'you break even' : 'back ' + money(res.returned) + ', down ' + money(-res.net)));
      } else {
        shell.play('lose');
        ctx.toast(res.label + ' ' + res.color + ' · you lose ' + money(res.totalBet));
      }
      render();
      ctx.changed();
      if (!still()) ui.hideTimer = setTimeout(function () { hideWheel(); }, 1500);
      else ui.hideTimer = setTimeout(function () { hideWheel(true); }, 1300);
      if (game.getBalance() < game.rules.minBet && !game.getTotalBet()) {
        later(1600, function () {
          if (!ctx.isVisible()) return;
          shell.confirm('Out of credit', 'Start a new game with ' + money(shell.startBankroll) + '?', 'New Game', newGame);
        });
      }
    }

    /** Ends a spin at once (the table was hidden, or a tap on the wheel). */
    function finishSpin() {
      if (ui.raf) { cancelAnimationFrame(ui.raf); ui.raf = 0; }
      var sp = ui.spinning;
      if (!sp) return;
      var step = 360 / game.getPockets().length;
      ui.ballAngle = ui.wheelAngle + sp.res.pocket * step;
      pose(ui.wheelAngle, ui.ballAngle, 62.5);
      showResultBadge(sp.res);
      landed(sp.res);
    }
    wheelWrap.addEventListener('click', function () {
      if (ui.spinning) finishSpin();
      else hideWheel();
    });

    function newGame() {
      if (ui.raf) { cancelAnimationFrame(ui.raf); ui.raf = 0; }
      timers.forEach(clearTimeout); timers = [];
      ui.spinning = null;
      endSettle();
      closePicker();
      hideWheel(true);
      ui.hit = null;
      game.reset();
      render();
      ctx.changed();
    }

    dom.undo.addEventListener('click', function () { action('undo'); });
    dom.clear.addEventListener('click', function () { action('clearBets'); });
    dom.double.addEventListener('click', function () { action('double'); });
    dom.rebet.addEventListener('click', function () { action('rebet'); });
    dom.spin.addEventListener('click', onSpin);

    // ===================================================================
    // Menu
    // ===================================================================
    var menu = ctx.menu({ title: 'Roulette', onNewGame: newGame });
    menuBtn.addEventListener('click', function () { closePicker(); menu.open(); });

    function sec(title) {
      var s = el('section', 'sheet-sec');
      var h = el('h3', '', title);
      s.appendChild(h);
      menu.body.appendChild(s);
      return s;
    }

    var secWheel = sec('Wheel');
    var wheelOpt = el('div', P + 'opt-row');
    var seg = el('div', P + 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Wheel');
    var segBtns = {};
    [['european', 'European 0'], ['american', 'American 0 00']].forEach(function (w) {
      var b = el('button', '', w[1]);
      b.type = 'button';
      b.addEventListener('click', function () { chooseWheel(w[0]); });
      seg.appendChild(b);
      segBtns[w[0]] = b;
    });
    wheelOpt.appendChild(seg);
    secWheel.appendChild(wheelOpt);
    var wheelNote = el('p', 'muted small', '');
    secWheel.appendChild(wheelNote);

    function chooseWheel(w) {
      if (w === game.getWheel()) return;
      if (busy()) return;
      var r = game.setWheel(w);
      if (!r.success) { ctx.toast(r.message, 'warn'); renderMenu(); return; }
      ui.hit = null;
      endSettle();
      ui.geo = null;
      render();
      ctx.changed();
      ctx.toast(w === 'american' ? 'American wheel: 0 and 00, house edge 5.26%.' : 'European wheel: single zero, house edge 2.70%.');
    }

    var secHow = sec('How to bet');
    var how = el('table', 'pay-table');
    var howRows = [
      ['Tap a number', 'Straight up on it with the selected chip'],
      ['Hold a number', 'Press and hold (or right-click) for every split, street, corner and six line that covers it, plus the bets with the zero' + '. Tap one to bet it.'],
      ['Tap a chip', 'Adds the selected chip to that same bet, so a split or corner is easy to build up'],
      ['Outside', 'Tap a dozen, a column (2 to 1), red, black, odd, even, 1–18 or 19–36'],
      ['Buttons', 'Undo takes back the last chip or action · Clear takes every bet down · Double doubles every bet · Rebet repeats the bets of the last spin'],
    ];
    var howBody = el('tbody');
    howRows.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(el('th', '', r[0]));
      tr.appendChild(el('td', '', r[1]));
      howBody.appendChild(tr);
    });
    how.appendChild(howBody);
    secHow.appendChild(how);

    var secOdds = sec('Payouts and house edge');
    var odds = el('table', 'pay-table ' + P + 'odds');
    secOdds.appendChild(odds);
    var oddsNote = el('p', 'muted small', '');
    secOdds.appendChild(oddsNote);

    var secHot = sec('Hot and cold numbers');
    var hotBox = el('div', P + 'hotcold');
    secHot.appendChild(hotBox);

    var secRecent = sec('Recent spins');
    var recentBox = el('div', P + 'recent');
    secRecent.appendChild(recentBox);

    function renderOdds() {
      var eu = RG.edges('european'), am = RG.edges('american');
      var rows = [
        ['Straight up', 1, 'straight'],
        ['Split', 2, 'split'],
        ['Street / trio', 3, 'street'],
        ['Corner / first four', 4, 'corner'],
        ['Five number (00)', 5, 'basket'],
        ['Six line', 6, 'line'],
        ['Dozen / column', 12, 'dozen'],
        ['Red, black, odd, even, 1–18, 19–36', 18, 'red'],
      ];
      odds.textContent = '';
      var th = el('thead'), hr = el('tr');
      ['Bet', 'Pays', 'Euro', 'Amer.'].forEach(function (t) { hr.appendChild(el('th', '', t)); });
      th.appendChild(hr);
      odds.appendChild(th);
      var tb = el('tbody');
      var w = game.getWheel();
      rows.forEach(function (r) {
        var tr = el('tr');
        tr.appendChild(el('th', '', r[0]));
        tr.appendChild(el('td', '', RG.PAYS[r[2]] + ' to 1'));
        var e1 = el('td', w === 'european' ? P + 'cur' : '', r[2] === 'basket' ? '—' : pct(eu[r[2]]));
        var e2 = el('td', w === 'american' ? P + 'cur' : '', pct(am[r[2]]));
        tr.appendChild(e1);
        tr.appendChild(e2);
        tb.appendChild(tr);
      });
      odds.appendChild(tb);
      var mx = RG.MAX;
      oddsNote.textContent = 'House edge is what the casino keeps on average from every dollar bet. On a wheel every bet has the same edge except the five-number, so no mix of bets or betting system beats it; the single-zero wheel costs half as much. ' +
        'Table limits: $' + game.rules.minBet + ' minimum a spot; most a spot can hold is ' +
        money(mx.straight) + ' straight up, ' + money(mx.split) + ' split, ' + money(mx.street) + ' street, ' + money(mx.corner) + ' corner, ' +
        money(mx.basket) + ' five number, ' + money(mx.line) + ' six line, ' + money(mx.dozen) + ' outside. No la partage or en prison: an even-money bet loses on zero.';
    }

    function renderHotCold() {
      var hc = game.hotCold(5);
      hotBox.textContent = '';
      if (!hc.spins) { hotBox.appendChild(el('p', 'muted small', 'No spins yet on this wheel.')); return; }
      function row(title, list, fmt) {
        var r = el('div', P + 'hc-row');
        r.appendChild(el('span', P + 'hc-t', title));
        var balls = el('span', P + 'hc-balls');
        list.forEach(function (x) {
          var w = el('span', P + 'hc-item');
          w.appendChild(ballEl(x.number));
          w.appendChild(el('small', '', fmt(x)));
          balls.appendChild(w);
        });
        r.appendChild(balls);
        hotBox.appendChild(r);
      }
      row('Hot', hc.hot, function (x) { return x.hits + '×'; });
      row('Cold', hc.cold, function (x) { return x.ago === null ? 'not seen' : x.ago + ' ago'; });
      var t = hc.tally;
      hotBox.appendChild(el('p', 'muted small', 'Last ' + hc.spins + ' spins: red ' + t.red + ', black ' + t.black + ', green ' + t.green +
        ' · odd ' + t.odd + ', even ' + t.even + ' · low ' + t.low + ', high ' + t.high +
        '. Every spin is independent: a hot or cold number is no more or less likely next time.'));
    }

    function renderRecent() {
      recentBox.textContent = '';
      var h = game.getHistory();
      if (!h.length) { recentBox.appendChild(el('p', 'muted small', 'Nothing yet.')); return; }
      h.forEach(function (n) { recentBox.appendChild(ballEl(n)); });
    }

    function renderMenu() {
      var w = game.getWheel();
      Object.keys(segBtns).forEach(function (k) {
        segBtns[k].setAttribute('aria-pressed', k === w ? 'true' : 'false');
        segBtns[k].disabled = k !== w && (game.getTotalBet() > 0 || busy());
      });
      wheelNote.textContent = (game.getTotalBet() > 0 ? 'Take your bets down to change the wheel. ' : '') +
        'European: one zero, 37 pockets, house edge 2.70%. American: 0 and 00, 38 pockets, 5.26%. Changing the wheel starts a fresh history.';
      renderOdds();
      renderHotCold();
      renderRecent();
    }
    menu.onOpen = renderMenu;

    // ===================================================================
    // Sizing, showing, saving
    // ===================================================================
    function refit() {
      if (!ctx.isVisible()) return;
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { ui.fit = {}; layoutBoard(); fitMeters(true); });
      });
    }
    window.addEventListener('resize', refit);
    window.addEventListener('orientationchange', refit);

    document.addEventListener('keydown', function (e) {
      if (!ctx.isVisible() || menu.isOpen()) return;
      var dlg = document.getElementById('dialog');
      if (dlg && !dlg.hidden) return;
      if (e.key === 'Escape' && !pick.hidden) { closePicker(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target && (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT')) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSpin(); }
      else if ((e.key || '').toLowerCase() === 'u') action('undo');
    });

    if (shell.debug) {
      window.__roulette = {
        game: game,
        render: render,
        layout: layoutBoard,
        spin: onSpin,
        finish: finishSpin,
        bet: bet,
        picker: openPicker,
        /** The next spin lands on n (0..36, or '00'). */
        force: function (n) { return game.force(n); },
        setRng: function (fn) { game.setRng(fn); },
        isBusy: busy,
      };
    }

    return {
      show: function () {
        tray.sync();
        ui.geo = null;
        render();
        refit();
      },
      hide: function () {
        if (ui.spinning) finishSpin();
        closePicker();
        hideWheel(true);
        dropHold();
      },
      snapshot: function () { return game.snapshot(); },
      apply: function (snap) {
        if (ui.spinning) finishSpin();
        if (!game.restore(snap)) return;
        endSettle();
        closePicker();
        ui.hit = null;
        ui.geo = null;
        render();
      },
      canApply: function () { return !ui.spinning; },
    };
  });
})();
