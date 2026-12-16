/* =====================================================================
 * Ultimate Texas Hold'em table: a hub game. The rules live in
 * uth-engine.js; this file draws the felt (dealer, board, your cards,
 * the Ante / Blind / Trips / Play spots), runs the streets with quick,
 * skippable card animations, the optional strategy coach and the menu.
 * ===================================================================== */
(function () {
  'use strict';

  var SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  var SUIT_NAME = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
  var RANK_NAME = { A: 'Ace', K: 'King', Q: 'Queen', J: 'Jack', T: 'Ten' };
  var SPOT_NAME = { ante: 'Ante', blind: 'Blind', play: 'Play', trips: 'Trips' };
  var PAY_SHORT = { 3: 'Trips', 4: 'Straight', 5: 'Flush', 6: 'Full house', 7: 'Quads', 8: 'Str. flush', 9: 'Royal' };
  var PAY_LABEL = { 3: 'Trips', 4: 'Straight', 5: 'Flush', 6: 'Full house', 7: 'Four of a kind', 8: 'Straight flush', 9: 'Royal flush' };
  var LOG_MAX = 20;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  window.CasinoHub.define('uth', function (ctx) {
    var shell = ctx.shell, money = ctx.money, root = ctx.root;
    var Rules = window.UTHRules;
    var game = new window.UTHGame(shell.startBankroll);

    var ui = {
      timers: [],
      busy: false,
      view: { p: 0, d: 0, b: 0, up: false },   // what the felt shows (cards placed / turned)
      anim: {},          // keys of cards that just arrived ('p0', 'd1') or turned ('b2', 'u0')
      outcome: null,     // the settled hand once it is on show
      fresh: false,
      coach: false,
      coachMsg: null,    // { ok, text } about the last decision
      log: [],
      lastNet: null,
    };

    // =================================================================
    // DOM
    // =================================================================
    var dom = {};
    root.classList.add('uth');

    var meters = el('header', 'meters');
    meters.setAttribute('aria-label', 'Meters');
    function meter(cls, label, val) {
      var m = el('div', 'meter ' + cls);
      m.appendChild(el('span', 'm-lbl', label));
      var v = el('span', 'm-val', val);
      m.appendChild(v);
      meters.appendChild(m);
      return v;
    }
    dom.credit = meter('m-credit', 'Credit', '');
    dom.bet = meter('m-bet', 'Bet', '$0');
    dom.win = meter('m-win', 'Win', '—');
    dom.win.setAttribute('aria-live', 'polite');
    dom.hands = meter('m-point', 'Hands', '0');
    var menuBtn = el('button', 'menu-btn');
    menuBtn.type = 'button';
    menuBtn.setAttribute('aria-label', 'Open menu');
    menuBtn.setAttribute('aria-haspopup', 'dialog');
    menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span'));
    meters.appendChild(menuBtn);
    root.appendChild(meters);

    var felt = el('main', 'uth-felt');
    felt.setAttribute('aria-label', 'Ultimate Texas Hold’em table');
    root.appendChild(felt);
    dom.felt = felt;

    var table = el('div', 'uth-table');
    felt.appendChild(table);
    dom.table = table;

    function handRow(who, label) {
      var s = el('section', 'uth-hand ' + who);
      s.setAttribute('aria-label', label);
      var head = el('div', 'uth-head');
      head.appendChild(el('span', 'uth-who', label));
      var name = el('span', 'uth-name');
      name.hidden = true;
      head.appendChild(name);
      var cards = el('div', 'uth-cards');
      s.appendChild(cards);
      s.appendChild(head);
      table.appendChild(s);
      return { box: s, cards: cards, name: name };
    }
    dom.dealer = handRow('dealer', 'Dealer');
    dom.print = el('div', 'uth-print', 'Dealer qualifies with a pair or better');
    table.appendChild(dom.print);
    var boardBox = el('section', 'uth-board');
    boardBox.setAttribute('aria-label', 'Community cards');
    dom.board = boardBox;
    table.appendChild(boardBox);
    dom.msg = el('div', 'uth-msg');
    dom.msg.setAttribute('aria-live', 'polite');
    table.appendChild(dom.msg);
    dom.player = handRow('player', 'You');

    // bet spots, laid out like the printed felt: a red Trips diamond with its pays beside
    // it, the yellow Ante ring = the blue Blind ring with the Blind pays, the green Play ring
    // under the Ante with the raise sizes. Every number is read from the engine's tables.
    var spots = el('section', 'uth-spots');
    spots.setAttribute('aria-label', 'Bets');
    dom.spotBox = spots;
    dom.spots = {};
    dom.rows = { trips: {}, blind: {}, play: {} };
    function payList(key, title, brief, rows, foot) {
      var box = el('div', 'uth-list l-' + key);
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', title);
      var h = el('b', 'uth-lh');
      h.appendChild(el('span', 'lg', title));
      h.appendChild(el('span', 'sm', brief));
      h.setAttribute('aria-hidden', 'true');
      box.appendChild(h);
      var grid = el('span', 'uth-rows');
      rows.forEach(function (r) {
        var i = el('span', 'uth-row');
        // each cell carries a long and a short wording; the layout shows the one that fits
        var name = el('em', ''), val = el('u', '');
        name.appendChild(el('span', 'lg', r[1]));
        name.appendChild(el('span', 'sm', r[2]));
        val.appendChild(el('span', 'lg', r[3]));
        val.appendChild(el('span', 'sm', r[4]));
        i.appendChild(name);
        i.appendChild(el('i', ''));
        i.appendChild(val);
        grid.appendChild(i);
        dom.rows[key][r[0]] = i;
      });
      if (foot) grid.appendChild(el('span', 'uth-foot', foot));
      box.appendChild(grid);
      return box;
    }
    var lists = {
      trips: payList('trips', 'Trips payouts', 'Trips pays', [9, 8, 7, 6, 5, 4, 3].map(function (k) {
        return [k, PAY_LABEL[k], PAY_SHORT[k], Rules.TRIPS_PAY[k] + ' to 1', String(Rules.TRIPS_PAY[k])];
      })),
      blind: payList('blind', 'Blind payouts', 'Blind pays', [9, 8, 7, 6, 5, 4].map(function (k) {
        var p = Rules.BLIND_PAY[k];
        return [k, PAY_LABEL[k], PAY_SHORT[k], p[0] + ' to ' + p[1], p[1] === 1 ? String(p[0]) : p[0] + ':' + p[1]];
      }).concat([['push', 'Other hands', 'Others', 'Push', 'Push']]), '*Must beat dealer'),
      play: payList('play', 'Play bet', 'Play bet', [['preflop', 'Before the flop', 'Pre-flop', '3x or 4x', '3x or 4x'],
        ['flop', 'After the flop', 'Flop', '2x', '2x'], ['river', 'On the river', 'River', '1x', '1x']]),
    };
    ['trips', 'ante', 'blind', 'play'].forEach(function (k) {
      var b = el('button', 'uth-spot s-' + k);
      b.type = 'button';
      b.appendChild(el('span', 'uth-shape'));
      var lab = el('span', 'uth-lab');
      lab.appendChild(el('b', '', SPOT_NAME[k]));
      b.appendChild(lab);
      if (k === 'play') b.appendChild(el('small', 'uth-mult', ''));
      var stack = el('span', 'uth-stack');
      b.appendChild(stack);
      var amt = el('span', 'uth-amt');
      b.appendChild(amt);
      var stamp = el('span', 'uth-stamp');
      stamp.hidden = true;
      b.appendChild(stamp);
      b.addEventListener('click', function () { onSpot(k); });
      spots.appendChild(b);
      dom.spots[k] = { btn: b, stack: stack, amt: amt, stamp: stamp };
      if (k === 'ante') {
        var eq = el('span', 'uth-eq', '=');
        eq.setAttribute('aria-hidden', 'true');
        spots.appendChild(eq);
      }
      if (lists[k]) spots.appendChild(lists[k]);
    });
    spots.appendChild(el('p', 'uth-note', 'Ante pushes if the dealer has less than a pair'));
    felt.appendChild(spots);

    var tray = ctx.tray(root);

    // controls: a small row and a big row; which buttons show depends on the street
    var ctl = el('section', 'game-controls uth-controls');
    ctl.setAttribute('aria-label', 'Controls');
    var row1 = el('div', 'uth-r1'), row2 = el('div', 'uth-r2');
    ctl.appendChild(row1); ctl.appendChild(row2);
    root.appendChild(ctl);
    function button(row, cls, label, fn, sub) {
      var b = el('button', cls);
      b.type = 'button';
      b.appendChild(el('b', '', label));
      if (sub !== undefined) b.appendChild(el('small', '', sub));
      b.addEventListener('click', fn);
      row.appendChild(b);
      return b;
    }
    dom.info = el('div', 'uth-info');
    row1.appendChild(dom.info);
    dom.rebet = button(row1, 'ctl', 'Rebet', onRebet);
    dom.undo = button(row1, 'ctl', 'Undo', onUndo);
    dom.clear = button(row1, 'ctl', 'Clear', onClear);
    dom.newHand = button(row1, 'ctl', 'New hand', onNewHand);
    dom.deal = button(row2, 'roll', 'Deal', onDeal);
    dom.check = button(row2, 'ctl uth-act', 'Check', function () { act('check'); });
    dom.fold = button(row2, 'btn-danger uth-act', 'Fold', function () { act('fold'); });
    dom.x3 = button(row2, 'ctl uth-act uth-raise', '3x', function () { act(3); }, '');
    dom.x4 = button(row2, 'roll uth-act uth-raise', '4x', function () { act(4); }, '');
    dom.x2 = button(row2, 'roll uth-act uth-raise', '2x', function () { act(2); }, '');
    dom.x1 = button(row2, 'roll uth-act uth-raise', '1x', function () { act(1); }, '');
    dom.again = button(row2, 'roll', 'Rebet & Deal', onAgain);
    dom.fold.classList.add('uth-fold');

    // a tap on the felt while cards move shows the rest at once
    felt.addEventListener('click', function (e) {
      if (ui.busy && !e.target.closest('.uth-spot')) finishNow();
    });

    // =================================================================
    // Menu
    // =================================================================
    var menu = ctx.menu({ title: 'Ultimate Texas Hold’em', onNewGame: newGame });
    menuBtn.addEventListener('click', function () { menu.open(); });
    menu.onOpen = renderMenu;
    var mb = menu.body;
    var savePanel = mb.querySelector('.save-sec');
    function sec(title) {
      var s = el('section', 'sheet-sec');
      s.appendChild(el('h3', '', title));
      if (savePanel) mb.insertBefore(s, savePanel);
      else mb.appendChild(s);
      return s;
    }

    var coachSec = sec('Strategy coach');
    var coachRow = el('div', 'uth-opt');
    coachRow.appendChild(el('span', '', 'Say whether each decision matched the strategy'));
    var seg = el('div', 'uth-seg');
    var coachOff = el('button', '', 'Off'), coachOn = el('button', '', 'On');
    coachOff.type = coachOn.type = 'button';
    seg.appendChild(coachOff); seg.appendChild(coachOn);
    coachRow.appendChild(seg);
    coachSec.appendChild(coachRow);
    coachSec.appendChild(el('p', 'muted small',
      'The coach uses the Wizard of Odds’ simple strategy, which gives up only about 0.25% against perfect play.'));
    coachOff.addEventListener('click', function () { setCoach(false); });
    coachOn.addEventListener('click', function () { setCoach(true); });

    var rulesSec = sec('How to play');
    rulesSec.appendChild(el('p', 'muted small',
      'Bet the Ante; the Blind is always the same amount and goes on with it. Trips is optional. You and the dealer get two cards each, ' +
      'then five community cards come out: three on the flop, two more on the river. Best five of seven wins.'));
    var flow = el('table', 'pay-table uth-pay');
    flow.innerHTML = '<tbody>' +
      '<tr><th>Pre-flop</th><td>Check, or Play 4x or 3x the Ante</td></tr>' +
      '<tr><th>Flop</th><td>If you checked: Play 2x, or check</td></tr>' +
      '<tr><th>River</th><td>If you checked twice: Play 1x, or fold (Ante and Blind lose)</td></tr>' +
      '</tbody>';
    rulesSec.appendChild(flow);
    rulesSec.appendChild(el('p', 'muted small',
      'Only one Play bet a hand. The dealer qualifies with a pair or better. Play pays 1 to 1 if you beat the dealer. ' +
      'Ante pays 1 to 1 too, but pushes if the dealer does not qualify. A tie pushes Ante, Blind and Play.'));

    var blindSec = sec('Blind pays (when you win)');
    var bt = el('table', 'pay-table uth-pay');
    var bh = '<thead><tr><th>Your hand</th><th class="num">Pays</th></tr></thead><tbody>';
    [9, 8, 7, 6, 5, 4].forEach(function (k) { bh += '<tr><th>' + Rules.PAY_NAMES[k] + '</th><td class="num">' + Rules.BLIND_PAY[k][0] + ' to ' + Rules.BLIND_PAY[k][1] + '</td></tr>'; });
    bh += '<tr><th>Anything less</th><td class="num">push</td></tr></tbody>';
    bt.innerHTML = bh;
    blindSec.appendChild(bt);
    blindSec.appendChild(el('p', 'muted small', 'A loss loses the Blind and a tie pushes it. The Blind pays whether or not the dealer qualifies.'));

    var tripsSec = sec('Trips pays');
    var tt = el('table', 'pay-table uth-pay');
    var th = '<thead><tr><th>Your final hand</th><th class="num">Pays</th></tr></thead><tbody>';
    [9, 8, 7, 6, 5, 4, 3].forEach(function (k) { th += '<tr><th>' + Rules.PAY_NAMES[k] + '</th><td class="num">' + Rules.TRIPS_PAY[k] + ' to 1</td></tr>'; });
    tt.innerHTML = th + '</tbody>';
    tripsSec.appendChild(tt);
    tripsSec.appendChild(el('p', 'muted small',
      'Trips is a side bet on your own hand: the dealer’s cards do not matter, and it still pays if you fold. ' +
      'House edge ' + Rules.HOUSE_EDGE.trips.toFixed(2) + '% (Wizard of Odds pay table 3).'));

    var oddsSec = sec('Odds and strategy');
    oddsSec.appendChild(el('p', 'muted small',
      'With perfect play the house edge is ' + Rules.HOUSE_EDGE.game.toFixed(3) + '% of the Ante (' + Rules.HOUSE_EDGE.wizard.toFixed(2) +
      '% with the simple strategy below). Most of what you win comes from the big Play bets, so raise early with good hands.'));
    var strat = el('table', 'pay-table uth-pay');
    strat.innerHTML = '<tbody>' +
      '<tr><th>Pre-flop: 4x</th><td>Any pair but 2-2; any ace; K-x suited; K-5 offsuit or better; Q-6 suited, Q-8 offsuit or better; J-8 suited, J-10 offsuit. Otherwise check. Never 3x: 4x is always the better raise.</td></tr>' +
      '<tr><th>Flop: 2x</th><td>Two pair or better using your cards; a hidden pair (one of your cards in it), but not pocket 2s; four to a flush with your own 10 or better in the suit. Otherwise check.</td></tr>' +
      '<tr><th>River: 1x</th><td>A hidden pair or better; or fewer than 21 dealer outs, the unseen cards that would give the dealer a better hand than yours. Otherwise fold.</td></tr>' +
      '</tbody>';
    oddsSec.appendChild(strat);

    var logSec = sec('Recent hands');
    dom.logStats = el('p', 'muted small', '');
    logSec.appendChild(dom.logStats);
    dom.logList = el('ul', 'roll-list uth-log');
    logSec.appendChild(dom.logList);

    function renderMenu() {
      coachOff.setAttribute('aria-pressed', ui.coach ? 'false' : 'true');
      coachOn.setAttribute('aria-pressed', ui.coach ? 'true' : 'false');
      var st = game.getState(), bits = [];
      if (st.rounds) {
        var net = st.returned - st.wagered;
        bits.push(st.rounds + ' hand' + (st.rounds === 1 ? '' : 's'));
        bits.push('bet ' + money(st.wagered));
        bits.push('net ' + (net > 0 ? '+' + money(net, net % 1 !== 0) : net < 0 ? money(net, net % 1 !== 0) : 'even'));
      }
      setText(dom.logStats, bits.join(' · '));
      var list = dom.logList;
      list.textContent = '';
      if (!ui.log.length) { list.appendChild(el('li', 'empty', 'No hands yet.')); return; }
      ui.log.forEach(function (r) {
        var li = el('li');
        var top = el('div', 'rl-top');
        top.appendChild(el('span', 'rl-n', '#' + r.n));
        top.appendChild(el('span', 'rl-out', r.t));
        top.appendChild(el('span', 'rl-net' + (r.net > 0 ? ' pos' : r.net < 0 ? ' neg' : ''), signed(r.net)));
        li.appendChild(top);
        if (r.d) li.appendChild(el('div', 'rl-det', r.d));
        list.appendChild(li);
      });
    }

    function setCoach(on) {
      ui.coach = !!on;
      if (!on) ui.coachMsg = null;
      renderMenu();
      renderMessage();
      ctx.changed();
    }

    // =================================================================
    // Helpers
    // =================================================================
    function later(ms, fn) {
      var id = setTimeout(function () {
        var k = ui.timers.indexOf(id);
        if (k !== -1) ui.timers.splice(k, 1);
        fn();
      }, ms);
      ui.timers.push(id);
    }
    function stopTimers() { ui.timers.forEach(clearTimeout); ui.timers = []; }
    function still() { return !!(shell.reduceMotion && shell.reduceMotion.matches); }
    function visible() { return ctx.isVisible(); }
    function signed(n) {
      var c = n % 1 !== 0;
      return n > 0 ? '+' + money(n, c) : n < 0 ? money(n, c) : '$0';
    }
    function cardWord(c) {
      return (RANK_NAME[c.charAt(0)] || c.charAt(0)) + ' of ' + SUIT_NAME[c.charAt(1)];
    }
    function chipEl(amount) {
      var c = el('span', 'chip ' + shell.chipClass(amount));
      c.appendChild(el('b', '', shell.chipLabel(amount)));
      return c;
    }
    /** code: 'AS' or null (face down); slot: an empty outline */
    function cardEl(code, key, best) {
      var e = el('span');
      var a = ui.anim[key];
      if (!code) {
        e.className = 'uth-card back';
        e.setAttribute('aria-label', 'Face-down card');
      } else {
        var r = code.charAt(0), s = code.charAt(1), red = s === 'H' || s === 'D';
        e.className = 'uth-card' + (red ? ' red' : '') + (r === 'T' ? ' ten' : '') + (best ? ' best' : '');
        var g = SUIT[s] + '︎';
        e.appendChild(el('b', '', r === 'T' ? '10' : r));
        e.appendChild(el('i', '', g));
        e.appendChild(el('em', '', g));
        e.setAttribute('aria-label', cardWord(code));
      }
      if (a && !still()) e.classList.add(a);
      return e;
    }
    function slotEl() {
      var e = el('span', 'uth-card slot');
      e.setAttribute('aria-hidden', 'true');
      return e;
    }

    // what the felt should show for the engine's state
    function target() {
      var ph = game.getPhase(), st = game.getState();
      if (!st.hand) return { p: 0, d: 0, b: 0, up: false };
      return { p: 2, d: 2, b: { preflop: 0, flop: 3, river: 5, done: 5 }[ph], up: ph === 'done' };
    }

    // =================================================================
    // Render
    // =================================================================
    function render() {
      renderMeters();
      renderCards();
      renderSpots();
      renderMessage();
      renderControls();
      fit();
    }

    function renderMeters() {
      var st = game.getState();
      setText(dom.credit, money(st.balance, st.balance % 1 !== 0));
      var h = st.hand, onTable = h && !ui.outcome ? h.stakes.ante + h.stakes.blind + h.stakes.trips + h.stakes.play : h && ui.outcome ? ui.outcome.staked : st.totalBet;
      if (st.phase === 'done' && st.totalBet > 0) onTable = st.totalBet;
      setText(dom.bet, money(onTable));
      var w = dom.win;
      if (ui.lastNet !== null && ui.outcome) {
        setText(w, signed(ui.lastNet));
        w.className = 'm-val ' + (ui.lastNet > 0 ? 'pos' : ui.lastNet < 0 ? 'neg' : 'zero');
      } else {
        setText(w, '—');
        w.className = 'm-val';
      }
      setText(dom.hands, String(st.rounds));
      [dom.credit, dom.bet, dom.win].forEach(function (m) {
        m.style.fontSize = '';
        var room = m.clientWidth, need = m.scrollWidth;
        if (!room || need <= room) return;
        var base = parseFloat(getComputedStyle(m).fontSize) || 16;
        m.style.fontSize = Math.max(9, Math.floor(base * room / need * 10) / 10) + 'px';
      });
    }

    function renderCards() {
      var st = game.getState(), h = st.hand, v = ui.view, o = ui.outcome;
      var bestSet = {};
      if (o && o.winner !== 'tie' && !o.folded) (o.winner === 'player' ? o.player.best : o.dealer.best).forEach(function (c) { bestSet[c] = 1; });
      // the dealer
      var D = dom.dealer, dc = h && v.up ? dealerCards() : [];
      D.cards.textContent = '';
      for (var i = 0; i < 2; i++) {
        if (h && i < v.d) D.cards.appendChild(cardEl(v.up ? dc[i] : null, (v.up ? 'u' : 'd') + i, !!(v.up && o && o.winner === 'dealer' && bestSet[dc[i]])));
        else D.cards.appendChild(slotEl());
      }
      D.name.hidden = !(o && v.up);
      if (o && v.up) {
        setText(D.name, o.dealer.name + (o.qualifies ? '' : ' · does not qualify'));
        D.name.className = 'uth-name' + (o.qualifies ? '' : ' nq') + (o.winner === 'dealer' ? ' won' : '');
      }
      // the board
      var B = dom.board;
      B.textContent = '';
      var all = h ? fullBoard() : [];
      for (i = 0; i < 5; i++) {
        if (!h) B.appendChild(slotEl());
        else B.appendChild(cardEl(i < v.b ? all[i] : null, 'b' + i, i < v.b && o && bestSet[all[i]]));
      }
      // you
      var P = dom.player;
      P.cards.textContent = '';
      for (i = 0; i < 2; i++) {
        if (h && i < v.p) P.cards.appendChild(cardEl(h.player[i], 'p' + i, o && o.winner === 'player' && bestSet[h.player[i]]));
        else P.cards.appendChild(slotEl());
      }
      var name = '';
      if (o) name = o.player.name;
      else if (h && v.p === 2 && !ui.busy) name = h.now || '';
      P.name.hidden = !name;
      setText(P.name, name);
      P.name.className = 'uth-name' + (o && o.winner === 'player' ? ' won' : '');
      dom.player.box.classList.toggle('won', !!(o && o.winner === 'player'));
      dom.dealer.box.classList.toggle('won', !!(o && o.winner === 'dealer'));
      ui.anim = {};
    }
    // the engine shows the dealer's cards and the whole board only when the hand is over;
    // mid-animation the felt reads them from the snapshot it already has
    function fullBoard() { var s = game.snapshot(); return s.hand ? s.hand.b.match(/../g) : []; }
    function dealerCards() { var s = game.snapshot(); return s.hand ? s.hand.d.match(/../g) : []; }

    function renderSpots() {
      var st = game.getState(), h = st.hand, o = ui.outcome;
      var stakes = h && st.phase !== 'done' ? h.stakes : h && st.totalBet === 0 ? h.stakes : { ante: st.bets.ante, blind: st.bets.blind, trips: st.bets.trips, play: 0 };
      var showing = h && (st.phase !== 'done' || st.totalBet === 0);
      ['ante', 'blind', 'trips', 'play'].forEach(function (k) {
        var S = dom.spots[k];
        var amt = stakes[k] || 0;
        // the Play bet appears once the cards that settle it start turning
        if (k === 'play' && ui.busy && !o && !(h && h.stakes.play)) amt = 0;
        S.stack.textContent = '';
        if (amt > 0) S.stack.appendChild(chipEl(amt));
        setText(S.amt, amt > 0 ? money(amt) : '');
        var line = o && showing && o.lines[k];
        S.btn.classList.remove('win', 'lose', 'push');
        S.stamp.hidden = true;
        if (line) {
          S.btn.classList.add(line.result);
          S.stamp.hidden = false;
          S.stamp.className = 'uth-stamp ' + line.result + (ui.fresh && !still() ? ' pop' : '');
          setText(S.stamp, line.result === 'win' ? signed(line.net) : line.result === 'push' ? 'Push' : 'Lose');
        }
        if (k === 'play') {
          var mult = h && h.mult ? h.mult : 0;
          setText(S.btn.querySelector('.uth-mult'), mult && showing && amt > 0 ? mult + 'x' : '');
        }
        S.btn.classList.toggle('filled', amt > 0);
        S.btn.classList.toggle('locked', !!(k === 'play' || (h && st.phase !== 'done')));
        S.btn.setAttribute('aria-label', SPOT_NAME[k] + (amt ? ', ' + money(amt) + ' bet' : ', no bet') +
          (line ? ', ' + (line.result === 'win' ? 'won ' + money(line.net, line.net % 1 !== 0) : line.result === 'push' ? 'push' : 'lost') : ''));
      });
      // the printed lists light the line in play: the raise open now, and the pay that hit
      var live = o && showing ? o : null, cat = live ? live.player.cat : 0;
      var hit = {
        trips: live && live.lines.trips && live.lines.trips.result === 'win' ? cat : null,
        blind: live && live.lines.blind && live.winner === 'player' ? (Rules.BLIND_PAY[cat] ? cat : 'push') : null,
        play: !ui.busy && h && (st.phase === 'preflop' || st.phase === 'flop' || st.phase === 'river') ? st.phase : null,
      };
      Object.keys(dom.rows).forEach(function (key) {
        Object.keys(dom.rows[key]).forEach(function (id) { dom.rows[key][id].classList.toggle('hit', String(hit[key]) === id); });
      });
    }

    function renderMessage() {
      var st = game.getState(), h = st.hand, M = dom.msg, o = ui.outcome;
      M.textContent = '';
      M.className = 'uth-msg';
      if (o) {
        M.classList.add('result');
        if (ui.fresh && !still()) M.classList.add('pop');
        var head = el('b', o.net > 0 ? 'pos' : o.net < 0 ? 'neg' : '');
        var what = o.folded ? 'You fold' : o.winner === 'player' ? 'You win' : o.winner === 'dealer' ? 'Dealer wins' : 'Tie';
        var amt = o.net > 0 ? '+' + money(o.net, o.net % 1 !== 0) : o.net < 0 ? money(o.net, o.net % 1 !== 0) : 'even';
        // join only the non-empty parts, trimming any stray separator, so it never reads "X · · Y"
        head.textContent = [what, amt].map(function (p) { return String(p || '').replace(/^[\s·]+|[\s·]+$/g, ''); }).filter(Boolean).join(' · ');
        M.appendChild(head);
        var lines = el('span', 'lines');
        ['ante', 'blind', 'play', 'trips'].forEach(function (k) {
          var l = o.lines[k];
          if (!l) return;
          var t = SPOT_NAME[k] + ' ' + (l.result === 'win' ? signed(l.net) : l.result === 'push' ? 'push' : signed(l.net));
          lines.appendChild(el('span', l.result, t));
        });
        M.appendChild(lines);
      } else {
        var text = '';
        if (ui.busy) text = h && h.stakes.play ? 'Play ' + h.mult + 'x · showdown' : st.phase === 'river' && game.getPhase() === 'done' ? 'Showdown' : '';
        else if (!h || st.phase === 'done') text = st.bets.ante > 0 ? 'Press Deal' : st.bets.trips > 0 ? 'Add an Ante (the Blind matches it)' : 'Tap Ante to bet · Trips is optional';
        else if (st.phase === 'preflop') text = 'Check, or Play 4x or 3x';
        else if (st.phase === 'flop') text = 'Check, or Play 2x';
        else if (st.phase === 'river') text = 'Play 1x, or fold';
        M.appendChild(el('b', '', text));
      }
      if (ui.coach && ui.coachMsg) {
        var c = el('span', 'coach ' + (ui.coachMsg.ok ? 'ok' : 'no'));
        c.textContent = (ui.coachMsg.ok ? '✓ ' : '✗ ') + ui.coachMsg.text;
        M.appendChild(c);
      }
    }

    function show(b, on) { b.hidden = !on; }
    function renderControls() {
      var st = game.getState(), ph = st.phase, busy = ui.busy, h = st.hand;
      var betting = ph === 'betting' || (ph === 'done' && st.totalBet > 0);
      var done = ph === 'done' && st.totalBet === 0;
      var deciding = ph === 'preflop' || ph === 'flop' || ph === 'river';
      ctl.dataset.phase = deciding ? ph : done ? 'done' : 'betting';
      show(dom.info, deciding);
      show(dom.rebet, betting); show(dom.undo, betting); show(dom.clear, betting);
      show(dom.newHand, done);
      show(dom.deal, betting);
      show(dom.again, done);
      show(dom.check, ph === 'preflop' || ph === 'flop');
      show(dom.x3, ph === 'preflop'); show(dom.x4, ph === 'preflop');
      show(dom.x2, ph === 'flop');
      show(dom.fold, ph === 'river'); show(dom.x1, ph === 'river');
      var last = st.lastBets, lastSum = last ? last.ante + last.blind + last.trips : 0;
      dom.rebet.disabled = busy || !last || st.totalBet > 0 || lastSum > st.balance;
      dom.undo.disabled = busy || !st.canUndo;
      dom.clear.disabled = busy || !(st.totalBet > 0);
      dom.deal.disabled = busy || !(st.bets.ante > 0);
      dom.newHand.disabled = busy;
      dom.again.disabled = busy || !last || lastSum > st.balance;
      if (deciding) {
        var a = h.stakes.ante;
        [[dom.x4, 4], [dom.x3, 3], [dom.x2, 2], [dom.x1, 1]].forEach(function (x) {
          setText(x[0].querySelector('small'), money(a * x[1]));
          x[0].classList.toggle('short', a * x[1] > st.balance);
          x[0].setAttribute('aria-label', 'Play ' + x[1] + ' times the Ante, ' + money(a * x[1]));
        });
        setText(dom.info, h.now ? 'You: ' + h.now : '');   // credit already shows in the meter
      }
      [dom.check, dom.fold, dom.x1, dom.x2, dom.x3, dom.x4].forEach(function (b) { b.disabled = busy; });
      root.classList.toggle('uth-busy', busy);
      // chips can't be placed mid-hand: the shared tray dims (styles.css, Chip tray)
      if (busy || deciding) root.setAttribute('data-tray', 'off'); else root.removeAttribute('data-tray');
      tray.sync();
    }

    // ----- card size: everything on the felt fits without scrolling -----
    function fit() {
      var w = dom.table.clientWidth, hgt = dom.table.clientHeight;
      if (!w || !hgt) return;
      var msgH = dom.msg.offsetHeight || 34;
      var print = dom.print.offsetHeight || 0;
      var land = getComputedStyle(dom.dealer.box).flexDirection === 'row';
      // three rows of cards (dealer, board, you), each 1.4 card widths tall, and their labels
      var heads = land ? 0 : 2 * 18;
      var byH = (hgt - msgH - print - heads - 22) / 4.2;
      var byW = (w - 4 * 6 - 8) / 5;
      var cw = Math.max(24, Math.min(byW, byH, 92));
      dom.felt.style.setProperty('--cw', Math.floor(cw) + 'px');
    }

    // =================================================================
    // Betting
    // =================================================================
    function startFresh() {
      // the last hand leaves the felt when a new bet goes down
      ui.outcome = null;
      ui.coachMsg = null;
      ui.view = { p: 0, d: 0, b: 0, up: false };
    }

    function onSpot(k) {
      if (ui.busy) { finishNow(); return; }
      var ph = game.getPhase();
      if (k === 'play') {
        ctx.toast(ph === 'preflop' ? 'The Play bet goes on with the 4x or 3x button.' : ph === 'flop' ? 'The Play bet goes on with the 2x button.' :
          ph === 'river' ? 'Play 1x or fold.' : 'The Play bet is made during the hand: 4x or 3x before the flop, 2x on the flop, 1x on the river.');
        return;
      }
      if (game.inHand()) { ctx.toast('Bets are locked until the hand is over.', 'warn'); return; }
      var chip = shell.getChip();
      var spot = k === 'blind' ? 'ante' : k;
      var had = ph === 'done' && game.getTotalBet() === 0;
      var r = game.placeBet(spot, chip);
      if (!r.success) {
        // too big a chip for the credit or the limit: bet what is left, in whole dollars
        var bets = game.getBets(), bal = game.getBalance();
        var room = spot === 'ante' ? Math.min(game.rules.maxAnte - bets.ante, Math.floor(bal / 2)) : Math.min(game.rules.maxTrips - bets.trips, Math.floor(bal));
        if (room >= 1 && room < chip && game.placeBet(spot, room).success) {
          ctx.toast('Bet what is left: ' + money(room) + (spot === 'ante' ? ' each on Ante and Blind.' : ' on Trips.'), 'warn');
        } else {
          ctx.toast(r.message, 'warn');
          shell.play('tick');
          return;
        }
      }
      if (had) startFresh();
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onRebet() {
      if (ui.busy) return;
      var r = game.rebet();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      startFresh();
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onUndo() {
      if (ui.busy || !game.undoLastBet().success) return;
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onClear() {
      if (ui.busy || !game.clearBets().success) return;
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onNewHand() {
      if (ui.busy) return;
      game.clearTable();
      startFresh();
      render();
      ctx.changed();
    }
    function onAgain() {
      if (ui.busy) return;
      var r = game.rebet();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('chip');
      onDeal();
    }

    // =================================================================
    // The hand
    // =================================================================
    function onDeal() {
      if (ui.busy) return;
      var r = game.deal();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      startFresh();
      ui.lastNet = null;
      ctx.changed();
      if (!r.canPlay) ctx.toast('Your credit cannot cover even a 1x Play bet: you can check, and fold on the river.', 'warn');
      var seq = [['p', 0], ['d', 0], ['p', 1], ['d', 1]];
      if (still()) { ui.view = target(); render(); shell.play('card'); return; }
      ui.busy = true;
      ui.view = { p: 0, d: 0, b: 0, up: false };
      render();
      seq.forEach(function (s, i) {
        later(60 + i * 150, function () {
          ui.view[s[0]] = s[1] + 1;
          ui.anim[s[0] + s[1]] = 'in';
          renderCards();
          if (visible()) shell.play('card');
        });
      });
      later(60 + 4 * 150 + 120, function () { ui.busy = false; ui.view = target(); render(); });
    }

    /** a: 'check' | 'fold' | 4 | 3 | 2 | 1 */
    function act(a) {
      if (ui.busy) return;
      var ph = game.getPhase(), adv = game.advice();
      var r = a === 'check' ? game.check() : a === 'fold' ? game.fold() : game.play(a);
      if (!r.success) { ctx.toast(r.message, 'warn'); shell.play('tick'); return; }
      ui.coachMsg = adv ? judge(ph, a, adv) : null;
      if (typeof a === 'number') shell.play('chip');
      ctx.changed();
      var from = ui.view.b, to = game.getPhase() === 'done' ? 5 : target().b;
      if (still()) { ui.view = target(); finishHand(); return; }
      ui.busy = true;
      render();
      var t = typeof a === 'number' ? 220 : 80, i;
      for (i = from; i < to; i++) {
        (function (k, at) {
          later(at, function () {
            ui.view.b = k + 1;
            ui.anim['b' + k] = 'flip';
            renderCards();
            if (visible()) shell.play('card');
          });
        })(i, t);
        t += 170;
      }
      if (game.getPhase() === 'done') {
        later(t + 200, function () {
          ui.view.up = true;
          ui.anim.u0 = ui.anim.u1 = 'flip';
          renderCards();
          if (visible()) shell.play('card');
        });
        later(t + 650, finishHand);
      } else {
        later(t + 60, function () { ui.busy = false; ui.view = target(); render(); });
      }
    }

    function judge(ph, a, adv) {
      var act = a === 'check' ? 'check' : a === 'fold' ? 'fold' : a + 'x';
      if (ph === 'preflop' && adv.raise && a === 3) return { ok: false, text: 'Raising is right, but make it 4x: 3x is never the better raise. ' + adv.why };
      var ok = adv.raise ? typeof a === 'number' : a === 'check' || a === 'fold';
      return { ok: ok, text: (ok ? act + ' is the strategy play. ' : 'The strategy says ' + adv.action + '. ') + adv.why };
    }

    /** Skip the rest of the animation. */
    function finishNow() {
      if (!ui.busy) return;
      stopTimers();
      ui.anim = {};
      if (game.getPhase() === 'done' && !ui.outcome) { finishHand(); return; }
      ui.busy = false;
      ui.view = target();
      render();
    }

    function finishHand() {
      stopTimers();
      ui.busy = false;
      ui.view = target();
      var st = game.getState();
      var o = st.hand && st.hand.outcome;
      if (!o) { render(); return; }
      ui.outcome = o;
      ui.fresh = true;
      ui.lastNet = o.net;
      logHand(o, st);
      render();
      ui.fresh = false;
      if (visible()) {
        var big = o.lines.blind && o.lines.blind.result === 'win' && o.player.cat >= 7;
        shell.play(big ? 'fanfare' : o.net > 0 ? 'win' : o.net < 0 ? 'lose' : 'tick');
      }
      if (o.net !== 0 && !still()) {
        dom.win.classList.remove('bump');
        void dom.win.offsetWidth;
        dom.win.classList.add('bump');
      }
      if (menu.isOpen()) renderMenu();
      ctx.changed();
      checkBroke();
    }

    function logHand(o, st) {
      var parts = [];
      ['ante', 'blind', 'play', 'trips'].forEach(function (k) {
        var l = o.lines[k];
        if (l) parts.push(SPOT_NAME[k] + (k === 'play' ? ' ' + o.mult + 'x' : '') + ' ' + (l.result === 'push' ? 'push' : signed(l.net)));
      });
      var t = o.folded ? 'Folded ' + o.player.short.toLowerCase() : (o.winner === 'player' ? 'Won: ' : o.winner === 'dealer' ? 'Lost: ' : 'Tie: ') +
        o.player.short + ' v ' + o.dealer.short + (o.qualifies ? '' : ' (no qualify)');
      ui.log.unshift({ n: st.rounds, t: t, d: parts.join(' · '), net: o.net });
      if (ui.log.length > LOG_MAX) ui.log.length = LOG_MAX;
    }

    function checkBroke() {
      if (game.getBalance() < game.rules.minAnte * 2 && game.getTotalBet() === 0 && !game.inHand()) {
        shell.confirm('Out of credit', 'You do not have enough credit for an Ante and Blind. Start a new game with ' +
          money(shell.startBankroll) + '?', 'New Game', function () { newGame(); ctx.changed(); });
      }
    }

    function newGame() {
      stopTimers();
      ui.busy = false;
      game.reset();
      startFresh();
      ui.log = [];
      ui.lastNet = null;
      render();
      ctx.changed();
      ctx.toast('New game — ' + money(game.getBalance()) + ' credit.', 'good');
    }

    // =================================================================
    // Saving
    // =================================================================
    function snapshot() {
      return { v: 1, game: game.snapshot(), coach: ui.coach, lastNet: ui.lastNet, log: ui.log.slice() };
    }
    function validLog(list) {
      return Array.isArray(list) && list.length <= 100 && list.every(function (r) {
        return r && typeof r === 'object' && typeof r.n === 'number' && typeof r.t === 'string' && r.t.length < 120 &&
          typeof r.d === 'string' && r.d.length < 200 && typeof r.net === 'number' && isFinite(r.net);
      });
    }
    function load(snap) {
      if (!snap || typeof snap !== 'object' || snap.v !== 1) return false;
      if (!game.restore(snap.game)) return false;
      stopTimers();
      ui.busy = false;
      ui.anim = {};
      ui.log = validLog(snap.log) ? snap.log.slice(0, LOG_MAX).map(function (r) { return { n: r.n, t: r.t, d: r.d, net: r.net }; }) : [];
      ui.coach = snap.coach === true;
      ui.lastNet = typeof snap.lastNet === 'number' && isFinite(snap.lastNet) ? snap.lastNet : null;
      startFresh();
      ui.view = target();
      var st = game.getState();
      if (st.phase === 'done' && st.hand && st.totalBet === 0) ui.outcome = st.hand.outcome;
      return true;
    }

    if (ctx.saved) load(ctx.saved);

    var refit = function () { if (visible()) { fit(); renderMeters(); } };
    window.addEventListener('resize', refit);
    window.addEventListener('orientationchange', function () { setTimeout(refit, 250); });
    if (window.ResizeObserver) new ResizeObserver(function () { if (visible()) fit(); }).observe(dom.table);

    // =================================================================
    // Debug hook
    // =================================================================
    if (shell.debug) {
      window.__uth = {
        game: game,
        ui: ui,
        render: render,
        /** next deal starts with these cards, in deal order: you, you, dealer, dealer, flop x3, turn, river */
        stack: function (list) { game.stack(list); return true; },
        seed: function (n) { game.setRng(mulberry32(n >>> 0)); return true; },
        bet: function (spot, amount) { var r = game.placeBet(spot, amount); startFresh(); render(); return r; },
        deal: function () { onDeal(); return game.getState().hand; },
        act: function (a) { act(a); return game.getPhase(); },
        finish: finishNow,
        advice: function () { return game.advice(); },
        /** a whole hand at once: play(ante, trips, cards, ['check', 2]) */
        play: function (ante, trips, cards, actions) {
          if (ui.busy) finishNow();
          if (game.inHand()) return null;
          game.clearBets();
          game.placeBet('ante', ante || 10);
          if (trips) game.placeBet('trips', trips);
          if (cards) game.stack(cards);
          onDeal(); finishNow();
          (actions || [4]).forEach(function (a) { act(a); finishNow(); });
          return ui.outcome;
        },
        snapshot: snapshot,
        load: function (s) { var ok = load(s); render(); return ok; },
      };
    }

    return {
      show: function () {
        render();
        checkBroke();
        setTimeout(function () { if (visible()) fit(); }, 60);
      },
      hide: function () {
        if (ui.busy) finishNow();
        if (menu.isOpen()) menu.close();
      },
      snapshot: snapshot,
      apply: function (snap) {
        if (!load(snap)) return;
        if (visible()) { render(); checkBroke(); }
        if (menu.isOpen()) renderMenu();
      },
      canApply: function () { return !ui.busy; },
    };
  });
})();
