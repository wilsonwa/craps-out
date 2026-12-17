/* =====================================================================
 * Ultimate X Poker (hub game 'ultimatex').
 *
 * A multi-hand video poker machine in the style of IGT's Triple Play /
 * Five Play / Ten Play Ultimate X: 3, 5 or 10 hands from one deal, the
 * dealt hand at the bottom and the others above it, the pay table split
 * in two with the multiplier each paying hand earns, and under it the
 * machine's buttons (Hands, Bet One, Denomination, Game, Max Bet and
 * Deal/Draw). The bet is always doubled and every winning hand earns a
 * multiplier for the same hand of the next deal.
 *
 * The rules are vpoker-engine.js (shared with the plain Video Poker
 * table), always with Ultimate X on and never one hand.
 * ===================================================================== */
(function () {
  'use strict';

  var SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  var SUIT_NAME = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
  var LINES = [3, 5, 10];

  window.CasinoHub.define('ultimatex', function (ctx) {
    var shell = ctx.shell;
    var money = ctx.money;
    var G = window.VideoPokerGame;
    var game = new G(shell.startBankroll, { lines: 3, ultimate: true });

    var ui = {
      busy: false,       // cards are moving; buttons wait
      timers: [],
      anim: null,        // { delays: {slot: ms} } cards to animate on the next render
      layoutKey: '',
      tight: false,      // the small hands are too narrow for 'Next' before an earned multiplier
    };

    // ---------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------
    function el(tag, cls, text) {
      var e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    }
    function btn(cls, text) { var b = el('button', cls, text); b.type = 'button'; return b; }
    function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
    function later(ms, fn) {
      var id = setTimeout(function () {
        var k = ui.timers.indexOf(id);
        if (k !== -1) ui.timers.splice(k, 1);
        fn();
      }, ms);
      ui.timers.push(id);
    }
    function clearTimers() { ui.timers.forEach(clearTimeout); ui.timers = []; }
    function still() { return !!(shell.reduceMotion && shell.reduceMotion.matches); }
    function visible() { return ctx.isVisible(); }
    function V() { return G.VARIANTS[game.getVariant()]; }
    function coinsText(n) { return n + (n === 1 ? ' coin' : ' coins'); }
    /** The line over a hand: its multiplier on the left, what it made and won on the right. */
    function laneHead() {
      var head = el('div', 'uxm-head');
      var mult = el('span', 'uxm-mult', '');
      var name = el('span', 'uxm-name', '');
      var win = el('span', 'uxm-win', '');
      head.appendChild(mult);
      head.appendChild(name);
      head.appendChild(win);
      return { head: head, mult: mult, name: name, win: win, multTxt: '', flip: false };
    }
    function shortName(n) {
      return n.replace(' Royal Flush', ' Royal').replace('Three of a Kind', '3 of a Kind').replace('Four of a Kind', '4 of a Kind')
        .replace('Five of a Kind', '5 of a Kind').replace('Straight Flush', 'Str. Flush').replace('Jacks or Better', 'Jacks+');
    }
    // rows of the pay table, best hand first (category 0 pays nothing)
    function payRows(variant) {
      var v = G.VARIANTS[variant], rows = [];
      for (var c = v.cats.length - 1; c >= 1; c--) rows.push(c);
      return rows;
    }

    // ---------------------------------------------------------------
    // DOM
    // ---------------------------------------------------------------
    var root = ctx.root;
    root.classList.add('ultimatex');
    var dom = {};

    var meters = el('header', 'meters');
    meters.setAttribute('aria-label', 'Meters');
    function meter(cls, label) {
      var m = el('div', 'meter ' + cls);
      m.appendChild(el('span', 'm-lbl', label));
      var v = el('span', 'm-val', '');
      m.appendChild(v);
      meters.appendChild(m);
      return v;
    }
    dom.credit = meter('m-credit', 'Credit');
    dom.bet = meter('m-bet', 'Bet');
    dom.win = meter('m-win', 'Win');
    dom.win.setAttribute('aria-live', 'polite');
    dom.coin = meter('m-point', 'Coin');
    var menuBtn = btn('menu-btn');
    menuBtn.setAttribute('aria-label', 'Open menu');
    menuBtn.setAttribute('aria-haspopup', 'dialog');
    menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span'));
    meters.appendChild(menuBtn);
    root.appendChild(meters);

    var felt = el('main', 'ultimatex-felt');
    felt.setAttribute('aria-label', 'Video poker machine');
    dom.felt = felt;
    var bar = el('div', 'ultimatex-bar');
    dom.title = el('span', 'ultimatex-title', '');
    dom.msg = el('span', 'ultimatex-msg', '');
    dom.msg.setAttribute('aria-live', 'polite');
    dom.badge = el('span', 'ultimatex-badge', '');
    dom.badge.appendChild(el('b', '', 'Ultimate X'));
    dom.badge.appendChild(el('i', '', 'Active'));
    bar.appendChild(dom.title);
    bar.appendChild(dom.msg);
    bar.appendChild(dom.badge);
    felt.appendChild(bar);
    dom.hand = el('div', 'ultimatex-hand');
    dom.slots = [];
    for (var i = 0; i < 5; i++) {
      (function (i) {
        var slot = el('div', 'ultimatex-slot');
        var card = btn('ultimatex-card back');
        var held = el('span', 'ultimatex-held', 'HELD');
        held.setAttribute('aria-hidden', 'true');
        var hold = btn('ultimatex-hold', 'Hold');
        hold.setAttribute('aria-pressed', 'false');
        card.addEventListener('click', function () { onHold(i); });
        hold.addEventListener('click', function () { onHold(i); });
        slot.appendChild(card);
        slot.appendChild(held);
        slot.appendChild(hold);
        dom.hand.appendChild(slot);
        dom.slots.push({ slot: slot, card: card, held: held, hold: hold, key: '' });
      })(i);
    }
    dom.stage = el('div', 'ultimatex-stage');
    dom.minis = el('div', 'ultimatex-minis');
    dom.minis.hidden = true;
    dom.minis.setAttribute('aria-label', 'The other hands');
    dom.stage.appendChild(dom.minis);
    dom.miniList = [];
    // the dealt hand sits at the bottom, as on the machines, under a line for its multiplier and result
    dom.main = el('div', 'ultimatex-main');
    dom.mainLane = laneHead();
    dom.mainLane.box = dom.main;
    dom.main.appendChild(dom.mainLane.head);
    dom.main.appendChild(dom.hand);
    dom.stage.appendChild(dom.main);
    // multi-hand and Ultimate X: the pay table is split in two (a strip over the hands in portrait,
    // a column each side in landscape), each hand with the multiplier it earns
    dom.mid = el('div', 'ultimatex-mid');
    dom.sideL = el('div', 'ultimatex-side left');
    dom.sideR = el('div', 'ultimatex-side right');
    dom.sideL.setAttribute('aria-hidden', 'true');
    dom.sideR.setAttribute('aria-hidden', 'true');
    dom.mid.appendChild(dom.sideL);
    dom.mid.appendChild(dom.stage);
    dom.mid.appendChild(dom.sideR);
    felt.appendChild(dom.mid);
    root.appendChild(felt);

    var controls = el('section', 'game-controls ultimatex-controls');
    controls.setAttribute('aria-label', 'Controls');
    // like a real machine: the settings in a row (Hands, Bet One, DENOMINATION, Ultimate X), then
    // Max Bet beside the big Deal/Draw button
    function mbtn(cls, cap, label, pips) {
      var b = btn('ctl ultimatex-mb ' + cls, '');
      var c = el('span', 'uxb-cap', cap), v = el('span', 'uxb-val', '');
      b.appendChild(c); b.appendChild(v);
      b._pips = [];
      if (pips) {
        var row = el('span', 'uxb-pips');
        for (var k = 0; k < pips; k++) { var d = el('i'); row.appendChild(d); b._pips.push(d); }
        b.appendChild(row);
      }
      b.setAttribute('aria-label', label);
      b._v = v;
      return b;
    }
    function setPips(b, on, single) {
      b._pips.forEach(function (d, k) { d.classList.toggle('on', single ? k === on : k <= on); });
    }
    dom.hands = mbtn('ultimatex-hands', 'Hands', 'Number of hands', LINES.length);
    dom.betOne = mbtn('ultimatex-betone', 'Bet one', 'Bet one coin', G.MAX_COINS);
    dom.denom = mbtn('ultimatex-denom', 'Denom', 'Coin value');
    dom.gameBtn = mbtn('ultimatex-game', 'Game', 'Change the game');
    dom.maxBet = mbtn('ultimatex-max', 'Max', 'Max bet and deal');
    dom.deal = btn('roll ultimatex-deal', 'Deal');
    controls.appendChild(dom.hands);
    controls.appendChild(dom.betOne);
    controls.appendChild(dom.denom);
    controls.appendChild(dom.gameBtn);
    controls.appendChild(dom.maxBet);
    controls.appendChild(dom.deal);
    root.appendChild(controls);

    // ---------------------------------------------------------------
    // Menu
    // ---------------------------------------------------------------
    var menu = ctx.menu({ title: 'Ultimate X Poker', onNewGame: newGame });
    menuBtn.addEventListener('click', function () { menu.open(); });
    menu.onOpen = renderMenu;
    var mb = menu.body;

    function seg(options, onPick) {
      var box = el('div', 'ultimatex-seg');
      var bs = options.map(function (o) {
        var b = btn('', o.label);
        b.dataset.v = o.v;
        b.addEventListener('click', function () { onPick(o.v); });
        box.appendChild(b);
        return b;
      });
      return {
        el: box,
        sync: function (cur, disabled) {
          bs.forEach(function (b) {
            b.setAttribute('aria-pressed', b.dataset.v === String(cur) ? 'true' : 'false');
            b.disabled = !!disabled;
          });
        },
      };
    }
    function section(title, early) {
      var s = el('section', 'sheet-sec');
      s.appendChild(el('h3', '', title));
      // the game's own settings go above Save & sync; the reference pages below it
      var save = early ? mb.querySelector('.save-sec') : null;
      if (save) mb.insertBefore(s, save);
      else mb.appendChild(s);
      return s;
    }

    var secGame = section('Game', true);
    var segVariant = seg(G.VARIANT_IDS.map(function (id) { return { v: id, label: G.VARIANTS[id].short }; }), onVariant);
    secGame.appendChild(segVariant.el);
    var segCoin = seg(G.COIN_VALUES.map(function (d) { return { v: String(d), label: money(d) }; }), function (v) { onCoin(parseFloat(v)); });
    var coinRow = el('div', 'ultimatex-opt');
    coinRow.appendChild(el('span', '', 'Coin value'));
    coinRow.appendChild(segCoin.el);
    secGame.appendChild(coinRow);
    var segLines = seg(LINES.map(function (n) { return { v: String(n), label: String(n) }; }), function (v) { onLines(parseInt(v, 10)); });
    var linesRow = el('div', 'ultimatex-opt');
    linesRow.appendChild(el('span', '', 'Hands'));
    linesRow.appendChild(segLines.el);
    secGame.appendChild(linesRow);
    var gameNote = el('p', 'muted small', 'Change the game, coin or hands between hands.');
    secGame.appendChild(gameNote);

    var secCoach = section('Session', true);
    var statsTable = el('table', 'pay-table ultimatex-stats');
    secCoach.appendChild(statsTable);
    var resetStats = btn('btn-sec ultimatex-reset', 'Reset session stats');
    resetStats.addEventListener('click', function () {
      game.resetStats();
      renderMenu();
      ctx.changed();
    });
    secCoach.appendChild(resetStats);

    var secPays = section('Pay tables');
    var paysBox = el('div', 'ultimatex-pays');
    secPays.appendChild(paysBox);

    var secRules = section('Rules & strategy');
    [
      'One 52-card deck, shuffled for every deal. You get five cards, hold any of them (tap a card or its Hold button), and the cards you hold are kept on every hand. Draw then gives each hand its own replacements from its own shuffle of the 47 cards left, and every hand is paid separately by the pay table, in coins of the value you choose.',
      'Ultimate X: the bet is doubled (ten coins a hand at Max Bet, paid as a five-coin bet), and every winning hand earns a multiplier on the same hand of the NEXT deal, which multiplies whatever that hand wins (a pair of jacks paying 5 coins at 4x pays 20). The multiplier each hand earns is beside it on the pay table. A losing hand earns none, and a multiplier is used up by the next deal whether that hand wins or not.',
      'Earned multipliers are lost if you change the coin value, the number of hands or the game, so play them first. They are larger with more hands on some pays. These are IGT\'s published tables; Jacks or Better uses the 8/6 table for its multipliers and Deuces Wild the 25/16/13/4/3/2 table.',
      'Bet One adds a coin a hand (one to five); Max Bet bets five and deals at once. Always play five coins: the royal flush pays 800 per coin only on a five-coin bet (250 per coin otherwise).',
      'Jacks or Better 9/6: a pair of jacks or better is the lowest paying hand. Deuces Wild (full pay): every 2 is wild and the lowest paying hand is three of a kind; never throw away a deuce.',
      'Strategy: plain video poker strategy is a good guide, and holding every paying hand matters more here because each win also buys a multiplier. The exact best hold depends on the multipliers on all the hands, so there is no hold coach at this machine; practise holds with the coach at the Video Poker table.',
    ].forEach(function (t) { secRules.appendChild(el('p', 'small', t)); });

    function renderPays() {
      paysBox.innerHTML = '';
      G.VARIANT_IDS.forEach(function (id) {
        var v = G.VARIANTS[id];
        var h = el('p', 'ultimatex-pays-h', v.name + ' · ' + v.ret.toFixed(2) + '% return');
        paysBox.appendChild(h);
        var t = el('table', 'pay-table ultimatex-mtable');
        var tr = el('tr');
        tr.appendChild(el('th', '', 'Hand'));
        for (var c = 1; c <= 5; c++) tr.appendChild(el('th', 'n', String(c)));
        t.appendChild(tr);
        payRows(id).forEach(function (cat) {
          var r = el('tr');
          r.appendChild(el('td', '', v.cats[cat][0]));
          for (var c = 1; c <= 5; c++) r.appendChild(el('td', 'n', String(G.payFor(id, cat, c))));
          t.appendChild(r);
        });
        paysBox.appendChild(t);
      });
      paysBox.appendChild(el('p', 'muted small', 'Returns are for perfect play with five coins bet.'));
    }
    renderPays();

    function renderMenu() {
      var idle = game.getPhase() === 'idle';
      segVariant.sync(game.getVariant(), !idle || ui.busy);
      segCoin.sync(String(game.getCoinValue()), !idle || ui.busy);
      segLines.sync(String(game.getLines()), !idle || ui.busy);
      gameNote.textContent = idle ? 'Change the game, coin or hands between hands.' : 'Finish the hand in play to change these.';
      var s = game.getStats();
      statsTable.innerHTML = '';
      function row(k, v) {
        var tr = el('tr');
        tr.appendChild(el('th', '', k));
        tr.appendChild(el('td', '', v));
        statsTable.appendChild(tr);
      }
      row('Hands played', String(s.hands));
      row('Coins in / out', s.coinsIn + ' / ' + s.coinsOut + '  (' + money(s.moneyIn) + ' / ' + money(s.moneyOut) + ')');
      row('Return', s.returnPct == null ? '—' : s.returnPct.toFixed(1) + '%');
    }

    // ---------------------------------------------------------------
    // Rendering
    // ---------------------------------------------------------------
    function buildSides() {
      var variant = game.getVariant(), v = G.VARIANTS[variant];
      dom.sideL.innerHTML = '';
      dom.sideR.innerHTML = '';
      dom.sideItems = {};
      var cats = payRows(variant), half = Math.ceil(cats.length / 2);
      cats.forEach(function (cat, i) {
        var item = el('div', 'uxs-item');
        var mx = G.uxMult(variant, game.getLines(), cat);
        var flag = el('span', 'uxs-x', mx + '×');
        if (mx >= 8) flag.classList.add('big');
        var name = el('span', 'uxs-name', v.cats[cat][0].replace(' Royal Flush', ' Royal'));
        var pay = el('span', 'uxs-pay', '');
        item.appendChild(flag);
        item.appendChild(name);
        item.appendChild(pay);
        (i < half ? dom.sideL : dom.sideR).appendChild(item);
        dom.sideItems[cat] = { item: item, pay: pay };
      });
      // an odd table leaves one cell free in the strip: it says which bet the pays are for
      dom.sideNote = null;
      if (cats.length % 2) {
        dom.sideNote = el('div', 'uxs-note', '');
        dom.sideR.appendChild(dom.sideNote);
      }
      dom.sides = variant + game.getLines();
    }
    function renderSides(st, hold, made, r) {
      if (dom.sides !== st.variant + st.lines) buildSides();
      Object.keys(dom.sideItems).forEach(function (k) {
        var cat = +k, S = dom.sideItems[k];
        setText(S.pay, String(G.payFor(st.variant, cat, st.coins)));
        S.item.classList.toggle('made', hold && cat === made);
        S.item.classList.toggle('hit', !hold && !ui.busy && !!r && !!r.rows && r.rows.some(function (x) { return x.cat === cat && x.pay > 0; }));
      });
      if (dom.sideNote) setText(dom.sideNote, 'Pays for ' + coinsText(st.coins));
    }

    function render() {
      var st = game.getState();
      var hold = st.phase === 'hold';

      // meters
      setText(dom.credit, money(st.balance));
      setText(dom.bet, money(st.bet));
      setText(dom.coin, money(st.coinValue));
      var r = st.result;
      if (hold) { setText(dom.win, '—'); dom.win.className = 'm-val zero'; }
      else if (r) {
        setText(dom.win, r.win > 0 ? money(r.win) : '—');
        dom.win.className = 'm-val ' + (r.win > 0 ? 'pos' : 'zero');
      } else { setText(dom.win, '—'); dom.win.className = 'm-val zero'; }

      // pay table: the bet's column, and the hand made (lit while holding, flashing once paid)
      var made = -1;
      if (st.cards.length === 5) made = G.evaluate(st.cards, st.variant).cat;
      felt.classList.toggle('holding', hold);
      felt.classList.toggle('won', !hold && !!r && !ui.busy && r.payTotal > 0);
      renderSides(st, hold, made, r);

      // the bar over the cards
      setText(dom.title, V().name);
      var msg;
      if (hold) msg = 'Hold, then Draw';
      else if (r && ui.busy) msg = 'Good luck';
      else if (r) msg = r.payTotal > 0 ? 'Win ' + money(r.win) : 'Game over';
      else msg = 'Bet ' + coinsText(st.coins) + ' × ' + st.lines + ' hands';
      setText(dom.msg, msg);
      dom.msg.classList.toggle('win', !hold && !!r && !ui.busy && r.payTotal > 0);

      // cards
      var anim = ui.anim;
      ui.anim = null;
      for (var i = 0; i < 5; i++) {
        var S = dom.slots[i], c = st.cards[i];
        var key = c ? c.r + c.s + (st.variant === 'deuces' ? 'w' : '') : '';
        var d = anim && anim[i] != null ? anim[i] : null;
        if (key !== S.key || d != null) {
          drawCard(S.card, c, st.variant, d);
          S.key = key;
        }
        var on = hold && st.held[i];
        S.slot.classList.toggle('held', on);
        S.hold.setAttribute('aria-pressed', on ? 'true' : 'false');
        S.hold.disabled = !hold || ui.busy;
        S.card.disabled = !hold || ui.busy;
        S.card.setAttribute('aria-pressed', on ? 'true' : 'false');
      }

      // buttons
      var idle = !hold;
      setText(dom.deal, hold ? 'Draw' : 'Deal');
      dom.deal.disabled = ui.busy;
      dom.deal.classList.toggle('draw', hold);
      renderMinis(st);
      [dom.maxBet, dom.hands, dom.betOne, dom.denom, dom.gameBtn].forEach(function (b) { b.disabled = ui.busy || !idle; });
      setText(dom.hands._v, String(st.lines));
      setPips(dom.hands, LINES.indexOf(st.lines), true);
      setText(dom.betOne._v, String(st.coins));
      setPips(dom.betOne, st.coins - 1, false);
      setText(dom.denom._v, money(st.coinValue));
      setText(dom.maxBet._v, 'Bet');
      setText(dom.gameBtn._v, st.variant === 'deuces' ? 'Deuces' : 'Jacks');
      if (menu.isOpen()) renderMenu();
      // the room the hands have depends on these: size the cards again when they change
      var lk = st.lines + st.variant;
      if (lk !== ui.layoutKey) { ui.layoutKey = lk; fit(); }
    }

    // ----- the other hands of a multi-hand game, over the dealt one -----
    function buildMinis(n) {
      dom.minis.innerHTML = '';
      dom.miniList = [];
      for (var k = 0; k < n; k++) {
        var L = laneHead();
        var box = el('div', 'ultimatex-mini');
        var cards = el('div', 'uxm-cards');
        var cs = [];
        for (var i = 0; i < 5; i++) { var c = el('span', 'ultimatex-card back', ''); cards.appendChild(c); cs.push(c); }
        box.appendChild(L.head);
        box.appendChild(cards);
        dom.minis.appendChild(box);
        L.box = box; L.cards = cs; L.key = [];
        dom.miniList.push(L);
      }
      dom.minis.dataset.cols = String(n <= 2 ? 1 : n <= 4 ? 2 : 3);   // fit() has the last word
      dom.minis.hidden = n === 0;
    }
    /** A hand's label line: the multiplier it plays at (or has earned for the next deal), and its result. */
    function setLane(L, st, line, row, style) {
      var hold = st.phase === 'hold';
      var m = st.mults[line] || 1;
      if (hold || !ui.busy) {   // an earned multiplier appears with the result, not while the cards still turn
        var txt = m > 1 ? (hold || (ui.tight && L !== dom.mainLane) ? m + '×' : 'Next ' + m + '×') : '';
        if (txt !== L.multTxt) {
          L.multTxt = txt;
          L.flip = !L.flip;
          L.mult.textContent = txt;
          // two names for one animation: switching between them restarts it without forcing a layout
          L.mult.className = 'uxm-mult' + (hold ? ' live' : '') + (m >= 8 ? ' big' : '') + (txt && !still() ? (L.flip ? ' pop-a' : ' pop-b') : '');
        }
      }
      var won = !!row && row.pay > 0;
      var label = '';
      if (won && style !== 'none') {
        if (style === 'full') label = row.name + (row.mult > 1 ? ' ×' + row.mult : '');
        else if (style === 'short') label = shortName(row.name);
      }
      setText(L.name, label);
      setText(L.win, won && style !== 'none' ? money(row.win) : '');
      L.box.classList.toggle('win', won);
      L.box.classList.toggle('boosted', won && row.mult > 1);
    }
    function renderMinis(st) {
      var n = st.lines - 1;
      if (dom.miniList.length !== n) buildMinis(n);
      var hold = st.phase === 'hold', r = st.result, rows = r && r.rows;
      var cols = +dom.minis.dataset.cols || 1;
      var anim = ui.miniAnim;
      ui.miniAnim = null;
      for (var k = 0; k < n; k++) {
        var M = dom.miniList[k], line = k + 1;
        for (var i = 0; i < 5; i++) {
          var c = null, key = '';
          if (hold) { if (st.held[i] && st.cards[i]) { c = st.cards[i]; key = c.r + c.s; } }
          else if (rows && rows[line]) { c = rows[line].cards[i]; key = c.r + c.s; }
          var d = anim && !hold && rows ? anim(i) : null;
          if (key !== M.key[i] || d != null) {
            face(M.cards[i], c, st.variant, d);
            M.key[i] = key;
          }
        }
        var row = !hold && rows && !ui.busy ? rows[line] : null;
        setLane(M, st, line, row, cols === 1 ? 'full' : cols === 2 ? 'short' : 'amount');
        M.box.title = row && row.pay > 0 ? row.name : '';
      }
      var row0 = !hold && rows && !ui.busy ? rows[0] : null;
      setLane(dom.mainLane, st, 0, row0, 'full');
    }

    /** Draw a card face (or its back) into a node; delay != null deals it in. */
    function face(node, c, variant, delay) {
      node.innerHTML = '';
      if (!c) { node.className = 'ultimatex-card back'; return false; }
      var red = c.s === 'H' || c.s === 'D';
      var wild = variant === 'deuces' && c.r === '2';
      node.className = 'ultimatex-card' + (red ? ' red' : '') + (c.r === '10' ? ' ten' : '') + (wild ? ' wild' : '');
      var g = SUIT[c.s] + '︎';
      node.appendChild(el('b', '', c.r));
      node.appendChild(el('i', '', g));
      node.appendChild(el('em', '', g));
      if (wild) node.appendChild(el('u', '', 'WILD'));
      if (delay != null && !still()) {
        void node.offsetWidth;
        node.classList.add('in');
        node.style.setProperty('--d', delay + 'ms');
        // drop the class once dealt, so showing the table again doesn't replay the deal
        node.addEventListener('animationend', function done(e) { if (e.target !== node) return; node.removeEventListener('animationend', done); node.classList.remove('in'); });
      }
      return wild;
    }
    function drawCard(node, c, variant, delay) {
      var wild = face(node, c, variant, delay);
      if (!c) {
        node.setAttribute('aria-label', 'Card ' + (Array.prototype.indexOf.call(dom.hand.children, node.parentNode) + 1) + ', face down');
        return;
      }
      node.setAttribute('aria-label', c.r + ' of ' + SUIT_NAME[c.s] + (wild ? ', wild' : ''));
    }

    /**
     * Size the cards to the room the hands really have. One read of the stage, then only
     * custom properties are written: --cw (the dealt hand), --mw (the other hands), and the
     * Hold buttons' height and the gaps, which take up what room is left over.
     */
    function fit() {
      if (!visible()) return;
      var W = dom.stage.clientWidth, H = dom.stage.clientHeight;
      if (!W || !H) return;
      // lay out for the room the stage reports, then check what the hands really took: if they
      // still run past the stage (a phone that reported its size late, a long label wrapping),
      // lay out again for that much less, so the Hold buttons are never pushed off the screen
      var h = H;
      for (var i = 0; i < 6; i++) {
        layout(W, h);
        var first = dom.minis.hidden ? dom.main : dom.minis;
        var over = dom.main.getBoundingClientRect().bottom - first.getBoundingClientRect().top - H;
        if (over <= 0.5) break;
        h -= Math.ceil(over) + 1;
        if (h < 120) break;
      }
    }
    function layout(W, H) {
      var big = W >= 520;
      var n = dom.miniList.length;
      var R = 1.4;                                   // a card's height over its width
      var headH = big ? 24 : 18;                     // a hand's label line
      var holdH = big ? 58 : 44;
      var gap = Math.max(4, Math.min(10, W * 0.016));
      var sgap = big ? 8 : 5;                        // between the hands
      var pad = big ? 6 : 4;                         // inside a hand's panel
      var byW = Math.min(150, (W - gap * 4 - 2 * pad - 2) / 5);
      var mainFixed = headH + pad + 6 + holdH;
      // 3 hands: all the same size, as on a Triple Play machine; 5 hands: a 2 by 2 grid over the dealt hand;
      // 10 hands: 3 by 3. A screen too short for three full rows puts the two other hands side by side.
      var cols = n <= 2 ? 1 : n <= 4 ? 2 : 3;
      var cw = Math.min(byW, (H - mainFixed - n * (headH + pad + sgap)) / (R * (n + 1)));
      var mw = cw, mgap = gap, mheadH = headH, tight = false, fan = 0;
      if (cols === 1 && cw < 0.72 * byW) cols = 2;
      var rows = Math.ceil(n / cols);
      if (cols > 1) {
        mheadH = big ? 20 : 15;
        var wb = (W - (cols - 1) * sgap) / cols - 2 * pad;
        tight = wb < (cols === 3 ? 104 : 150);
        mgap = big ? 4 : 2;
        mw = cols === 2 ? (wb - 4 * mgap) / 5 : wb / 3.8;        // 3 across: fanned, each card showing 70% at least
        var rest = H - mainFixed - sgap - rows * (mheadH + pad) - (rows - 1) * sgap;   // for all the cards' heights
        // the dealt hand is the big one: at least 1.7 of the small ones, when the room is short
        var want = Math.min(byW, Math.max(1.7 * mw, 56));
        cw = Math.min(byW, (rest - rows * R * mw) / R);
        if (cw < want) {
          mw = Math.min(mw, rest / (R * (rows + 1.7)));
          cw = Math.min(byW, (rest - rows * R * mw) / R);
        }
        mw = Math.max(12, Math.floor(mw));
        // ten hands: the cards overlap only as far as the width makes them
        if (cols === 3) fan = Math.min(3, Math.floor((wb - 5 * mw) / 4));
      }
      cw = Math.floor(Math.max(30, cw));
      mw = Math.floor(mw);
      // room left over (the width was the limit) makes the Hold buttons taller and opens the gaps a little
      var spare = H - (mainFixed + R * cw + rows * (mheadH + pad + R * mw) + rows * sgap);
      var more = Math.max(0, Math.min(big ? 14 : 10, Math.floor(spare * 0.4)));
      holdH += more;
      sgap += Math.max(0, Math.min(big ? 16 : 10, Math.floor((spare - more) / rows)));
      var st = felt.style;
      st.setProperty('--cw', cw + 'px');
      st.setProperty('--sw', Math.floor(Math.max(cw, Math.min(byW, 46))) + 'px');   // a Hold button stays wide enough to tap under a small card
      st.setProperty('--cgap', Math.floor(gap) + 'px');
      st.setProperty('--mw', mw + 'px');
      st.setProperty('--mgap', Math.floor(mgap) + 'px');
      st.setProperty('--sgap', sgap + 'px');
      st.setProperty('--lane-pad', pad + 'px');
      st.setProperty('--hh', headH + 'px');
      st.setProperty('--mh', mheadH + 'px');
      st.setProperty('--holdh', holdH + 'px');
      st.setProperty('--fan', fan + 'px');
      // the labels depend on how the hands are laid out: write them again when that changes
      if (tight !== ui.tight || String(cols) !== dom.minis.dataset.cols) {
        ui.tight = tight;
        dom.minis.dataset.cols = String(cols);
        dom.miniList.forEach(function (L) { L.multTxt = '?'; });
        render();
      }
    }

    // ---------------------------------------------------------------
    // Play
    // ---------------------------------------------------------------
    function lockFor(ms, done) {
      ui.busy = true;
      render();
      later(ms, function () { ui.busy = false; if (done) done(); render(); });
    }

    function onDeal() {
      if (ui.busy) return;
      if (game.getPhase() === 'hold') { onDraw(); return; }
      if (!game.canDeal()) {
        var cv = game.getCoinValue(), bal = game.getBalance();
        if (bal < 1) { checkBroke(); return; }
        if (bal >= cv) ctx.toast('Not enough credit for that bet. Bet fewer coins or hands.', 'warn');
        else ctx.toast('Not enough credit for a ' + money(cv) + ' coin. Pick a smaller coin.', 'warn');
        return;
      }
      var r = game.deal();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('chip');
      var gap = still() ? 0 : 90;
      ui.anim = {};
      for (var i = 0; i < 5; i++) ui.anim[i] = i * gap;
      soundCards(5, gap);
      lockFor(still() ? 0 : 4 * gap + 280);
      ctx.changed();
    }

    function soundCards(n, gap) {
      if (!visible()) return;
      if (still() || !gap) { shell.play('card'); return; }
      for (var k = 0; k < n; k++) later(k * gap, function () { shell.play('card'); });
    }

    function onDraw() {
      if (ui.busy || game.getPhase() !== 'hold') return;
      var r = game.draw();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      var gap = still() ? 0 : 110;
      ui.anim = {};
      r.replaced.forEach(function (slot, k) { ui.anim[slot] = k * gap; });
      if (r.replaced.length) soundCards(r.replaced.length, gap);
      var wait = r.replaced.length && !still() ? (r.replaced.length - 1) * gap + 300 : 0;
      if (r.replaced.length) {
        // the other hands turn their cards after the dealt one
        var rep = r.replaced;
        ui.miniAnim = function (slot) { return rep.indexOf(slot) >= 0 ? 120 + slot * 30 : null; };
        wait = Math.max(wait, still() ? 0 : 120 + 4 * 30 + 300);
      }
      lockFor(wait, function () { settle(r); });
      ctx.changed();
    }

    function settle(r) {
      if (visible()) {
        if (r.payTotal > 0) {
          var big = r.payTotal >= 50 * r.coins || (r.variant === 'deuces' && r.cat >= 8);
          shell.play(big ? 'fanfare' : 'win');
        }
      }
      if (r.payTotal > 0 && !still()) {
        dom.win.classList.remove('bump');
        void dom.win.offsetWidth;
        dom.win.classList.add('bump');
      }
      later(60, checkBroke);
    }

    function checkBroke() {
      if (game.getPhase() !== 'idle' || ui.busy) return;
      var bal = game.getBalance();
      if (bal >= G.COIN_VALUES[0]) return;
      shell.confirm('Out of credit', 'You have no credit left at the video poker machine. Start a new game with ' +
        money(shell.startBankroll) + '?', 'New Game', newGame);
    }

    function onHold(i) {
      if (ui.busy || game.getPhase() !== 'hold') return;
      game.toggleHold(i);
      shell.play('tick');
      render();
      ctx.changed();
    }

    function onBetOne() {
      if (ui.busy || game.getPhase() !== 'idle') return;
      game.betOne();
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onLines(n) {
      if (ui.busy || game.getPhase() !== 'idle' || LINES.indexOf(n) < 0) return;
      var r = game.setLines(n);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('chip');
      dom.slots.forEach(function (S) { S.key = '?'; });
      render();
      fit();
      if (menu.isOpen()) renderMenu();
      ctx.changed();
    }
    function onHandsCycle() {
      onLines(LINES[(LINES.indexOf(game.getLines()) + 1) % LINES.length]);
    }
    function onMaxBet() {
      if (ui.busy || game.getPhase() !== 'idle') return;
      game.setCoins(G.MAX_COINS);
      render();
      onDeal();
    }
    function onCoinCycle() {
      if (ui.busy || game.getPhase() !== 'idle') return;
      var list = G.COIN_VALUES, k = list.indexOf(game.getCoinValue());
      onCoin(list[(k + 1) % list.length]);
    }
    function onCoin(d) {
      var r = game.setCoinValue(d);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('chip');
      render();
      if (menu.isOpen()) renderMenu();
      ctx.changed();
    }
    function onVariantCycle() {
      var list = G.VARIANT_IDS, k = list.indexOf(game.getVariant());
      onVariant(list[(k + 1) % list.length]);
    }
    function onVariant(v) {
      if (ui.busy || game.getPhase() !== 'idle' || v === game.getVariant()) return;
      var r = game.setVariant(v);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('tick');
      dom.slots.forEach(function (S) { S.key = '?'; });
      render();
      if (menu.isOpen()) renderMenu();
      ctx.changed();
    }

    function newGame() {
      clearTimers();
      ui.busy = false;
      var keep = { variant: game.getVariant(), coin: game.getCoinValue(), lines: game.getLines() };
      game.reset();
      game.setVariant(keep.variant);
      game.setCoinValue(keep.coin);
      game.setLines(keep.lines);
      game.setUltimate(true);
      dom.slots.forEach(function (S) { S.key = '?'; });
      render();
      fit();
      ctx.changed();
    }

    dom.deal.addEventListener('click', onDeal);
    dom.maxBet.addEventListener('click', onMaxBet);
    dom.hands.addEventListener('click', onHandsCycle);
    dom.betOne.addEventListener('click', onBetOne);
    dom.denom.addEventListener('click', onCoinCycle);
    dom.gameBtn.addEventListener('click', onVariantCycle);

    document.addEventListener('keydown', function (e) {
      if (!visible() || menu.isOpen()) return;
      var dlg = document.getElementById('dialog');
      if (dlg && !dlg.hidden) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      var k = e.key || '';
      if (k >= '1' && k <= '5') { onHold(+k - 1); e.preventDefault(); }
      else if ((k === 'Enter' || k === ' ') && !(e.target && e.target.tagName === 'BUTTON')) { onDeal(); e.preventDefault(); }
      else if (k === 'b' || k === 'B') onBetOne();
      else if (k === 'm' || k === 'M') onMaxBet();
    });

    function onViewport() {
      if (!visible()) return;
      requestAnimationFrame(function () { requestAnimationFrame(fit); });
    }
    window.addEventListener('resize', onViewport);
    window.addEventListener('orientationchange', function () {
      onViewport();
      // iOS reports the rotated size a beat late: look again once it has settled
      later(350, onViewport);
    });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', onViewport);
    // the stage itself changing size (rotation, split view, the browser's bars) is the surest signal
    if (typeof ResizeObserver !== 'undefined') {
      var ro = new ResizeObserver(function () { onViewport(); });
      ro.observe(dom.stage);
    }

    // ---------------------------------------------------------------
    // Saving
    // ---------------------------------------------------------------
    function snapshot() { return { v: 1, game: game.snapshot() }; }
    /** Only an Ultimate X save of 3, 5 or 10 hands is this machine's (the plain Video Poker table has its own). */
    function applySnap(snap) {
      if (!snap || typeof snap !== 'object' || !snap.game) return false;
      if (snap.game.ux !== true || LINES.indexOf(snap.game.lines) < 0) return false;
      return game.restore(snap.game);
    }
    function apply(snap) {
      clearTimers();
      ui.busy = false;
      if (!applySnap(snap)) return;
      dom.slots.forEach(function (S) { S.key = '?'; });
      render();
      fit();
    }

    if (ctx.saved) applySnap(ctx.saved);
    render();

    if (shell.debug) {
      window.__ultimatex = {
        game: game,
        render: render,
        /** Stack the next deck: cards dealt first, then the draw order. ['As','Ks',...] */
        stack: function (list) { game.stack(list); },
        deal: function (list) { if (list) game.stack(list); onDeal(); return game.getState(); },
        hold: onHold,
        setHolds: function (m) { game.setHolds(m); render(); },
        draw: onDraw,
        maxBet: onMaxBet,
        betOne: onBetOne,
        setVariant: onVariant,
        setCoin: onCoin,
        setLines: onLines,
        setRandom: function (fn) { game.setRandom(fn); },
        isBusy: function () { return ui.busy; },
        snapshot: snapshot,
        apply: apply,
        fit: fit,
      };
    }

    return {
      show: function () {
        render();
        fit();
        requestAnimationFrame(fit);
      },
      hide: function () {
        if (ui.busy) { clearTimers(); ui.busy = false; }
      },
      snapshot: snapshot,
      apply: apply,
      canApply: function () { return !ui.busy; },
    };
  });
})();
