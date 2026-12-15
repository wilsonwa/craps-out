/* =====================================================================
 * Video poker table (hub game 'vpoker').
 *
 * A classic machine: the pay table on top with the current bet's column
 * lit, five big cards with a Hold button under each, and Bet One / Max
 * Bet / Deal-Draw underneath. Jacks or Better 9/6 or Deuces Wild (full
 * pay), coins of $1, $5, $25 or $100.
 *
 * The hold coach (optional, menu): while the player decides, the exact
 * value of all 32 holds is worked out in small slices (vpoker-engine.js
 * Analyzer.step), so the page never stalls. On Draw, a hold that is not
 * the best is flagged with what it costs, and the player keeps it or
 * switches, as the blackjack coach does.
 * ===================================================================== */
(function () {
  'use strict';

  var SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  var SUIT_NAME = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
  var STORE_COACH = 'craps.vpcoach';

  window.CasinoHub.define('vpoker', function (ctx) {
    var shell = ctx.shell;
    var money = ctx.money;
    var G = window.VideoPokerGame;
    var game = new G(shell.startBankroll, {});

    var ui = {
      busy: false,       // cards are moving; buttons wait
      timers: [],
      coach: false,
      an: null,          // the analyzer for the hand in play
      anTimer: 0,
      waitDraw: false,   // Draw was pressed while the coach was still working
      advice: null,      // { best, mine } while the coach prompt is up
      anim: null,        // { delays: {slot: ms} } cards to animate on the next render
      lastCat: -1,
    };
    try { ui.coach = localStorage.getItem(STORE_COACH) === '1'; } catch (e) { /* ignore */ }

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
    function coachOn() { return ui.coach && !game.getUltimate(); }   // the exact coach is for plain play: multipliers change the best hold
    function coinsText(n) { return n + (n === 1 ? ' coin' : ' coins'); }
    function fmtCoins(x) {
      var r = Math.round(x * 100) / 100;
      return (Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : r.toFixed(2));
    }
    function cardText(c) { return (c.r === '10' ? '10' : c.r) + SUIT[c.s] + '︎'; }
    function holdText(cards, mask) {
      if (mask === 0) return 'nothing (draw five new cards)';
      if (mask === 31) return 'all five (stand pat)';
      var out = [];
      cards.forEach(function (c, i) { if (mask & (1 << i)) out.push(cardText(c)); });
      return out.join(' ');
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
    root.classList.add('vpoker');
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

    var felt = el('main', 'vpoker-felt');
    felt.setAttribute('aria-label', 'Video poker machine');
    dom.felt = felt;
    dom.pay = el('table', 'vpoker-pay');
    dom.pay.setAttribute('aria-label', 'Pay table');
    felt.appendChild(dom.pay);
    var bar = el('div', 'vpoker-bar');
    dom.title = el('span', 'vpoker-title', '');
    dom.msg = el('span', 'vpoker-msg', '');
    dom.msg.setAttribute('aria-live', 'polite');
    dom.hud = el('span', 'vpoker-hud', '');
    dom.hud.hidden = true;
    dom.mult = el('span', 'vpoker-mult', '');
    dom.mult.hidden = true;
    bar.appendChild(dom.title);
    bar.appendChild(dom.mult);
    bar.appendChild(dom.msg);
    bar.appendChild(dom.hud);
    felt.appendChild(bar);
    dom.hand = el('div', 'vpoker-hand');
    dom.slots = [];
    for (var i = 0; i < 5; i++) {
      (function (i) {
        var slot = el('div', 'vpoker-slot');
        var card = btn('vpoker-card back');
        var held = el('span', 'vpoker-held', 'HELD');
        held.setAttribute('aria-hidden', 'true');
        var hold = btn('vpoker-hold', 'Hold');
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
    dom.banner = el('div', 'vpoker-banner');
    dom.banner.hidden = true;
    dom.bannerName = el('b', '', '');
    dom.bannerWin = el('span', '', '');
    dom.banner.appendChild(dom.bannerName);
    dom.banner.appendChild(dom.bannerWin);
    dom.hand.appendChild(dom.banner);
    dom.stage = el('div', 'vpoker-stage');
    dom.stage.appendChild(dom.hand);
    dom.minis = el('div', 'vpoker-minis');
    dom.minis.hidden = true;
    dom.minis.setAttribute('aria-label', 'The other hands');
    dom.stage.appendChild(dom.minis);
    dom.miniList = [];
    // Ultimate X: the pay table moves to the two sides of the hands, each hand with its multiplier flag
    dom.mid = el('div', 'vpoker-mid');
    dom.sideL = el('div', 'vpoker-side left');
    dom.sideR = el('div', 'vpoker-side right');
    dom.sideL.setAttribute('aria-hidden', 'true');
    dom.sideR.setAttribute('aria-hidden', 'true');
    dom.mid.appendChild(dom.sideL);
    dom.mid.appendChild(dom.stage);
    dom.mid.appendChild(dom.sideR);
    felt.appendChild(dom.mid);
    root.appendChild(felt);

    var controls = el('section', 'game-controls vpoker-controls');
    controls.setAttribute('aria-label', 'Controls');
    // like a real machine: coin value row, credits (1-5) row, then Max Bet and Deal
    dom.coinBtns = [];
    G.COIN_VALUES.forEach(function (d) {
      var b = btn('ctl vpoker-den', money(d));
      b.setAttribute('aria-label', 'Coin ' + money(d));
      b.addEventListener('click', function () { onCoin(d); });
      controls.appendChild(b);
      dom.coinBtns.push({ b: b, d: d });
    });
    dom.credBtns = [];
    for (var cn = 1; cn <= G.MAX_COINS; cn++) {
      (function (n) {
        var b = btn('ctl vpoker-cred', String(n));
        b.setAttribute('aria-label', 'Bet ' + n + (n === 1 ? ' credit' : ' credits'));
        b.addEventListener('click', function () { onCoins(n); });
        controls.appendChild(b);
        dom.credBtns.push({ b: b, n: n });
      })(cn);
    }
    dom.maxBet = btn('ctl vpoker-max', 'Max Bet');
    dom.hands = btn('ctl vpoker-hands', '1 Hand');
    dom.hands.setAttribute('aria-label', 'Number of hands');
    dom.ux = btn('ctl vpoker-ux', 'Ultimate X');
    dom.ux.setAttribute('aria-label', 'Ultimate X multipliers');
    dom.deal = btn('roll vpoker-deal', 'Deal');
    controls.appendChild(dom.maxBet);
    controls.appendChild(dom.hands);
    controls.appendChild(dom.ux);
    controls.appendChild(dom.deal);
    root.appendChild(controls);

    // the coach's prompt
    var coachBox = el('div', 'modal vpoker-coach');
    coachBox.setAttribute('role', 'alertdialog');
    coachBox.setAttribute('aria-modal', 'true');
    coachBox.hidden = true;
    var coachCard = el('div', 'card');
    dom.coachTitle = el('h2', '', '');
    dom.coachTitle.id = 'vpoker-coach-title';
    coachBox.setAttribute('aria-labelledby', dom.coachTitle.id);
    dom.coachSub = el('p', 'card-sub', '');
    dom.coachList = el('ol', 'vpoker-top');
    var coachBtns = el('div', 'dlg-btns');
    dom.coachKeep = btn('btn-sec', 'Keep mine');
    dom.coachBest = btn('btn-pri', 'Use best hold');
    coachBtns.appendChild(dom.coachKeep);
    coachBtns.appendChild(dom.coachBest);
    coachCard.appendChild(dom.coachTitle);
    coachCard.appendChild(dom.coachSub);
    coachCard.appendChild(dom.coachList);
    coachCard.appendChild(coachBtns);
    coachBox.appendChild(coachCard);
    root.appendChild(coachBox);

    // ---------------------------------------------------------------
    // Menu
    // ---------------------------------------------------------------
    var menu = ctx.menu({ title: 'Video Poker', onNewGame: newGame });
    menuBtn.addEventListener('click', function () { menu.open(); });
    menu.onOpen = renderMenu;
    var mb = menu.body;

    function seg(options, onPick) {
      var box = el('div', 'vpoker-seg');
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
    var coinRow = el('div', 'vpoker-opt');
    coinRow.appendChild(el('span', '', 'Coin value'));
    coinRow.appendChild(segCoin.el);
    secGame.appendChild(coinRow);
    var segLines = seg(G.LINE_OPTIONS.map(function (n) { return { v: String(n), label: n === 1 ? '1' : String(n) }; }), function (v) { onLines(parseInt(v, 10)); });
    var linesRow = el('div', 'vpoker-opt');
    linesRow.appendChild(el('span', '', 'Hands at once'));
    linesRow.appendChild(segLines.el);
    secGame.appendChild(linesRow);
    var segUx = seg([{ v: 'off', label: 'Off' }, { v: 'on', label: 'On' }], function (v) { onUx(v === 'on'); });
    var uxRow = el('div', 'vpoker-opt');
    uxRow.appendChild(el('span', '', 'Ultimate X'));
    uxRow.appendChild(segUx.el);
    secGame.appendChild(uxRow);
    var gameNote = el('p', 'muted small', 'Change the game, coin or hands between hands.');
    secGame.appendChild(gameNote);

    var secCoach = section('Hold coach', true);
    var coachRow = el('div', 'vpoker-opt');
    coachRow.appendChild(el('span', '', 'Check my holds'));
    var segCoach = seg([{ v: 'off', label: 'Off' }, { v: 'on', label: 'On' }], function (v) { setCoach(v === 'on'); });
    coachRow.appendChild(segCoach.el);
    secCoach.appendChild(coachRow);
    secCoach.appendChild(el('p', 'muted small', 'The coach works out the exact value of all 32 ways to hold your five cards against the 47 left in the deck, and stops you when your hold is not the best one, with what it costs.'));
    var statsTable = el('table', 'pay-table vpoker-stats');
    secCoach.appendChild(statsTable);
    var resetStats = btn('btn-sec vpoker-reset', 'Reset session stats');
    resetStats.addEventListener('click', function () {
      game.resetStats();
      renderMenu();
      ctx.changed();
    });
    secCoach.appendChild(resetStats);

    var secPays = section('Pay tables');
    var paysBox = el('div', 'vpoker-pays');
    secPays.appendChild(paysBox);

    var secRules = section('Rules & strategy');
    [
      'One 52-card deck, shuffled for every hand. You get five cards, hold any of them (tap a card or its Hold button), and Draw replaces the rest. The final hand is paid by the pay table, in coins of the value you choose.',
      'Bet One adds a coin (one to five); Max Bet bets five and deals at once. Always play five coins: the royal flush pays 800 per coin only on a five-coin bet (250 per coin otherwise), which is worth about 1.5% of return.',
      'Jacks or Better 9/6: a pair of jacks or better is the lowest paying hand. With perfect play the game returns 99.54% (house edge 0.46%). Simple strategy, take the first that applies: a pat royal, straight flush or four of a kind; four to a royal (even breaking a flush or straight); a pat full house, flush, straight or three of a kind; four to a straight flush; two pair; a high pair (jacks or better); three to a royal; four to a flush; a low pair; four to an outside straight; two suited high cards; three to a straight flush; two unsuited high cards (the lowest two if you have three); 10 with a suited J, Q or K; one high card; otherwise draw five.',
      'Deuces Wild (full pay): every 2 is wild and the lowest paying hand is three of a kind. With perfect play it returns 100.76%, one of the few casino games where the player has the edge. Never throw away a deuce. With three deuces, keep only a wild royal or five of a kind besides them; with two, keep four of a kind or better or four to a royal, otherwise just the deuces. With no deuce, hold any paying hand (from two pair keep only one pair), four to a royal, four to a straight flush, three to a royal, four to a flush, then a pair, before drawing to straights.',
      'Multi-hand play (3, 5 or 10 hands): one deal, and the cards you hold are kept on every hand. Each hand then draws its own replacements from a fresh deck, and every hand is paid separately. The bet is per hand, so ten hands at five coins is fifty coins.',
      'Ultimate X: the bet is doubled, and every winning hand earns a multiplier on the same hand of the NEXT deal, which multiplies that hand\'s win (a pair of jacks paying 5 coins at 4x pays 20). The multiplier flags are on the pay table down the sides. A losing hand earns none. Earned multipliers still pay if you turn Ultimate X off, but only once, and are lost if you change the coin value, hands or game. They are bigger the more hands you play on some hands (see the flags). These are IGT\'s published tables; Jacks or Better uses the 8/6 table for its multipliers and Deuces Wild the 25/16/13/4/3/2 table, and one hand uses the three-hand column. The best hold depends on the multipliers, so the hold coach switches off in this mode.',
      'Turn on the hold coach to check every decision exactly. It counts mistakes and what they cost in the session stats above.',
    ].forEach(function (t) { secRules.appendChild(el('p', 'small', t)); });

    function renderPays() {
      paysBox.innerHTML = '';
      G.VARIANT_IDS.forEach(function (id) {
        var v = G.VARIANTS[id];
        var h = el('p', 'vpoker-pays-h', v.name + ' · ' + v.ret.toFixed(2) + '% return');
        paysBox.appendChild(h);
        var t = el('table', 'pay-table vpoker-mtable');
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
      segUx.sync(game.getUltimate() ? 'on' : 'off', !idle || ui.busy);
      segCoach.sync(ui.coach ? 'on' : 'off', false);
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
      row('Coached holds', s.coached ? (s.coached - s.mistakes) + ' of ' + s.coached + ' best' : '—');
      row('Mistakes', s.coached ? s.mistakes + (s.mistakes ? ', costing ' + fmtCoins(s.cost) + ' coins in expected value' : '') : '—');
    }

    // ---------------------------------------------------------------
    // Rendering
    // ---------------------------------------------------------------
    function buildPayTable() {
      var variant = game.getVariant(), v = G.VARIANTS[variant];
      dom.pay.innerHTML = '';
      dom.pay.dataset.variant = variant;
      dom.payRows = {};
      dom.payCols = [];
      var body = el('tbody');
      payRows(variant).forEach(function (cat) {
        var tr = el('tr');
        tr.appendChild(el('th', '', v.cats[cat][0].replace(' Royal Flush', ' Royal')));
        var cells = [];
        for (var c = 1; c <= 5; c++) {
          var td = el('td', '', String(G.payFor(variant, cat, c)));
          tr.appendChild(td);
          cells.push(td);
        }
        dom.payRows[cat] = { tr: tr, cells: cells };
        body.appendChild(tr);
      });
      dom.pay.appendChild(body);
    }

    function buildSides() {
      var variant = game.getVariant(), v = G.VARIANTS[variant];
      dom.sideL.innerHTML = '';
      dom.sideR.innerHTML = '';
      dom.sideItems = {};
      var cats = payRows(variant), half = Math.floor(cats.length / 2);
      cats.forEach(function (cat, i) {
        var item = el('div', 'vs-item');
        var box = el('div', 'vs-box');
        var name = el('span', 'vs-name', v.cats[cat][0]);
        var pay = el('span', 'vs-pay', '');
        box.appendChild(name);
        box.appendChild(pay);
        var mx = G.uxMult(variant, game.getLines(), cat);
        var flag = el('span', 'vs-x', '×' + mx);
        if (mx >= 8) flag.classList.add('big');
        item.appendChild(box);
        item.appendChild(flag);
        (i < half ? dom.sideL : dom.sideR).appendChild(item);
        dom.sideItems[cat] = { item: item, pay: pay };
      });
      dom.sides = variant + game.getLines();
    }
    function renderSides(st, hold, made, r) {
      if (dom.sides !== st.variant + st.lines) buildSides();
      Object.keys(dom.sideItems).forEach(function (k) {
        var cat = +k, S = dom.sideItems[k];
        setText(S.pay, String(G.payFor(st.variant, cat, st.coins)));
        S.item.classList.toggle('made', hold && cat === made);
        S.item.classList.toggle('hit', !hold && !!r && r.rows && r.rows.some(function (x) { return x.cat === cat && x.pay > 0; }));
      });
    }

    function render() {
      var st = game.getState();
      if (dom.pay.dataset.variant !== st.variant) buildPayTable();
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
      Object.keys(dom.payRows).forEach(function (k) {
        var cat = +k, row = dom.payRows[k];
        row.tr.classList.toggle('made', hold && cat === made);
        row.tr.classList.toggle('hit', !hold && !!r && r.cat === cat && r.pay > 0);
        row.cells.forEach(function (td, i) { td.classList.toggle('on', i + 1 === st.coins); });
      });

      felt.classList.toggle('ux', st.ultimate);
      if (st.ultimate) renderSides(st, hold, made, r);

      // the bar over the cards
      setText(dom.title, V().name);
      var msg;
      if (hold) msg = ui.waitDraw ? 'Coach is checking…' : 'Hold, then Draw';
      else if (r) msg = r.payTotal > 0 ? 'Paid ' + coinsText(r.payTotal) : 'Deal again';
      else msg = 'Bet ' + coinsText(st.coins) + (st.lines > 1 ? ' × ' + st.lines + ' hands' : '') + (st.ultimate ? ' · X' : '') + ' · Deal';
      setText(dom.msg, msg);
      renderHud();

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

      // banner after the draw
      var showBanner = !hold && !!r && !ui.busy;
      if (showBanner) {
        dom.banner.classList.toggle('lose', r.payTotal === 0);
        var multi = st.lines > 1;
        setText(dom.bannerName, r.payTotal > 0 ? (multi ? 'Total' : r.name) : 'Game over');
        setText(dom.bannerWin, r.payTotal > 0 ? 'Win ' + money(r.win) : '');
      }
      dom.banner.hidden = !showBanner;

      // buttons
      var idle = !hold;
      setText(dom.deal, hold ? 'Draw' : 'Deal');
      dom.deal.disabled = ui.busy;
      dom.maxBet.disabled = ui.busy || !idle;
      setText(dom.hands, st.lines === 1 ? '1 Hand' : st.lines + ' Hands');
      dom.hands.disabled = ui.busy || !idle;
      dom.hands.classList.toggle('on', st.lines > 1);
      dom.ux.disabled = ui.busy || !idle;
      dom.ux.setAttribute('aria-pressed', st.ultimate ? 'true' : 'false');
      dom.ux.classList.toggle('on', st.ultimate);
      felt.classList.toggle('multi', st.lines > 1);
      renderMinis(st);
      dom.coinBtns.forEach(function (o) {
        o.b.disabled = ui.busy || !idle;
        o.b.setAttribute('aria-pressed', o.d === st.coinValue ? 'true' : 'false');
        o.b.classList.toggle('on', o.d === st.coinValue);
      });
      dom.credBtns.forEach(function (o) {
        var cur = st.coins;
        o.b.disabled = ui.busy || !idle;
        o.b.setAttribute('aria-pressed', o.n === cur ? 'true' : 'false');
        o.b.classList.toggle('on', o.n === cur);
      });
      if (menu.isOpen()) renderMenu();
    }

    // ----- the other hands of a multi-hand game, small, under the main one -----
    function buildMinis(n) {
      dom.minis.innerHTML = '';
      dom.miniList = [];
      for (var k = 0; k < n; k++) {
        var box = el('div', 'vpoker-mini');
        var head = el('div', 'vm-head');
        var mult = el('span', 'vm-mult', '');
        var name = el('span', 'vm-name', '');
        head.appendChild(mult);
        head.appendChild(name);
        var cards = el('div', 'vm-cards');
        var cs = [];
        for (var i = 0; i < 5; i++) { var c = el('span', 'vm-card back', ''); cards.appendChild(c); cs.push(c); }
        box.appendChild(head);
        box.appendChild(cards);
        dom.minis.appendChild(box);
        dom.miniList.push({ box: box, mult: mult, name: name, cards: cs, key: [] });
      }
      dom.minis.dataset.n = String(n);
      dom.minis.hidden = n === 0;
    }
    function setMini(node, c, wild, delay) {
      if (!c) { node.className = 'vm-card back'; node.textContent = ''; return; }
      node.className = 'vm-card' + (c.s === 'H' || c.s === 'D' ? ' red' : '') + (wild ? ' wild' : '');
      node.textContent = c.r + SUIT[c.s] + '︎';
      if (delay != null && !still()) {
        void node.offsetWidth;
        node.classList.add('in');
        node.style.setProperty('--d', delay + 'ms');
      }
    }
    function renderMinis(st) {
      var n = st.lines - 1;
      if (dom.miniList.length !== n) { buildMinis(n); dom.minisN = n; fit(); }
      var hold = st.phase === 'hold', r = st.result, rows = r && r.rows;
      var wildOn = st.variant === 'deuces';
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
            setMini(M.cards[i], c, c && wildOn && c.r === '2', d);
            M.key[i] = key;
          }
        }
        var row = !hold && rows && !ui.busy ? rows[line] : null;
        M.box.classList.toggle('win', !!row && row.pay > 0);
        setText(M.name, row && row.pay > 0 ? (dom.minis.dataset.cols === '1' ? row.name + ' · ' : '') + money(row.win) : '');
        M.box.title = row && row.pay > 0 ? row.name : '';
        var m = st.mults[line];
        setText(M.mult, m > 1 ? 'NEXT ×' + m : '');
        M.mult.classList.toggle('big', m >= 5);
      }
      var m0 = st.mults[0];
      dom.mult.hidden = !st.ultimate && m0 === 1;
      setText(dom.mult, m0 > 1 ? 'NEXT ×' + m0 : st.ultimate ? 'Ultimate X' : '');
      dom.mult.classList.toggle('big', m0 >= 5);
    }

    function drawCard(node, c, variant, delay) {
      node.innerHTML = '';
      node.classList.remove('in');
      if (!c) {
        node.className = 'vpoker-card back';
        node.setAttribute('aria-label', 'Card ' + (Array.prototype.indexOf.call(dom.hand.children, node.parentNode) + 1) + ', face down');
        return;
      }
      var red = c.s === 'H' || c.s === 'D';
      var wild = variant === 'deuces' && c.r === '2';
      node.className = 'vpoker-card' + (red ? ' red' : '') + (c.r === '10' ? ' ten' : '') + (wild ? ' wild' : '');
      var g = SUIT[c.s] + '︎';
      node.appendChild(el('b', '', c.r));
      node.appendChild(el('i', '', g));
      node.appendChild(el('em', '', g));
      if (wild) node.appendChild(el('u', '', 'WILD'));
      node.setAttribute('aria-label', c.r + ' of ' + SUIT_NAME[c.s] + (wild ? ', wild' : ''));
      if (delay != null && !still()) {
        void node.offsetWidth;
        node.classList.add('in');
        node.style.setProperty('--d', delay + 'ms');
      }
    }

    function renderHud() {
      var h = dom.hud;
      if (!coachOn()) { h.hidden = true; return; }
      h.hidden = false;
      var s = game.getStats();
      var txt;
      if (game.getPhase() === 'hold' && ui.an && !ui.an.done) txt = 'Coach …';
      else txt = 'Coach ' + (s.coached - s.mistakes) + '/' + s.coached;
      setText(h, txt);
    }
    function flashHud(cls) {
      dom.hud.classList.remove('good', 'bad');
      void dom.hud.offsetWidth;
      dom.hud.classList.add(cls);
      setTimeout(function () { dom.hud.classList.remove(cls); }, 800);
    }

    /** Size the cards to the room the hand area really has. */
    function fit() {
      if (!visible()) return;
      if (!dom.minis.hidden) {
        var n = dom.miniList.length, land = dom.stage.clientWidth > dom.stage.clientHeight * 1.15;
        var cols = n <= 2 ? 1 : n <= 4 ? 2 : 3;
        dom.minis.style.setProperty('--mcols', cols);
        dom.minis.dataset.cols = String(cols);
        var mwid = dom.minis.clientWidth;
        if (mwid) {
          var mw = (mwid - (cols - 1) * 6) / cols;          // one mini hand
          var cwm = Math.max(10, Math.min(cols === 1 ? 48 : 40, Math.floor((mw - 8 - 8) / 5)));
          dom.minis.style.setProperty('--mw', cwm + 'px');
        }
      }
      var w = dom.hand.clientWidth, h = dom.hand.clientHeight;
      if (!w || !h) return;
      var holdH = dom.slots[0].hold.offsetHeight || 56;
      var gap = Math.max(4, Math.min(10, w * 0.018));
      var byW = (w - gap * 4 - 4) / 5;
      var byH = (h - holdH - 22) / 1.4;
      var cw = Math.max(36, Math.min(byW, byH, 150));
      felt.style.setProperty('--cw', Math.floor(cw) + 'px');
      felt.style.setProperty('--cgap', Math.floor(gap) + 'px');
    }

    // ---------------------------------------------------------------
    // The coach's analysis
    // ---------------------------------------------------------------
    function stopAnalysis() {
      if (ui.anTimer) { clearTimeout(ui.anTimer); ui.anTimer = 0; }
      ui.an = null;
      ui.waitDraw = false;
    }
    function startAnalysis() {
      stopAnalysis();
      if (!coachOn() || game.getPhase() !== 'hold') return;
      var an = game.analyzer();
      ui.an = an;
      pump(an);
    }
    function pump(an) {
      ui.anTimer = 0;
      if (ui.an !== an) return;
      // slices of 6 ms keep each frame well under 16 ms even on a slow phone
      if (an.step(6)) {
        renderHud();
        if (ui.waitDraw) { ui.waitDraw = false; onDraw(); }
        return;
      }
      ui.anTimer = setTimeout(function () { pump(an); }, 0);
    }

    function coachCheck() {
      var an = ui.an;
      var coins = game.getCoins();
      var ranked = an.ranked(coins);
      var best = ranked[0];
      var mask = game.holdMask();
      var mine = an.ev(mask, coins);
      if (best.ev - mine > 1e-9) {
        game.recordCoach(true, best.ev - mine);
        flashHud('bad');
        openCoach(ranked, best, mask, mine, coins);
        return false;
      }
      game.recordCoach(false, 0);
      flashHud('good');
      return true;
    }
    function openCoach(ranked, best, mask, mine, coins) {
      var cards = game.getCards();
      var cost = best.ev - mine;
      var cv = game.getCoinValue();
      ui.advice = { best: best.mask, mine: mask };
      setText(dom.coachTitle, 'Best hold: ' + (best.mask === 0 ? 'draw five' : best.mask === 31 ? 'stand pat' : holdText(cards, best.mask)));
      setText(dom.coachSub, 'Best hold is ' + holdText(cards, best.mask) + ', worth ' + fmtCoins(best.ev) + ' coins; your hold (' +
        holdText(cards, mask) + ') is worth ' + fmtCoins(mine) + '. It costs you ' + fmtCoins(cost) + (Math.abs(cost - 1) < 0.005 ? ' coin (' : ' coins (') +
        money(Math.round(cost * cv * 100) / 100, true) + ') per hand.');
      // the top three holds, for context
      dom.coachList.innerHTML = '';
      var shown = 0;
      for (var k = 0; k < ranked.length && shown < 3; k++) {
        var li = el('li', ranked[k].mask === mask ? 'mine' : '');
        li.appendChild(el('span', '', holdText(cards, ranked[k].mask)));
        li.appendChild(el('b', '', fmtCoins(ranked[k].ev)));
        dom.coachList.appendChild(li);
        shown++;
      }
      if (ranked.slice(0, 3).every(function (x) { return x.mask !== mask; })) {
        var place = 1;
        ranked.forEach(function (x, j) { if (x.mask === mask) place = j + 1; });
        var li2 = el('li', 'mine');
        li2.setAttribute('value', String(place));
        li2.appendChild(el('span', '', holdText(cards, mask)));
        li2.appendChild(el('b', '', fmtCoins(mine)));
        dom.coachList.appendChild(li2);
      }
      dom.slots.forEach(function (S, i) { S.slot.classList.toggle('best', !!(best.mask & (1 << i))); });
      coachBox.hidden = false;
      try { dom.coachBest.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
    function closeCoach(useBest) {
      var a = ui.advice;
      ui.advice = null;
      coachBox.hidden = true;
      dom.slots.forEach(function (S) { S.slot.classList.remove('best'); });
      shell.heal();
      if (!a) return;
      if (useBest) { game.setHolds(a.best); render(); }
      doDraw();
    }
    dom.coachKeep.addEventListener('click', function () { closeCoach(false); });
    dom.coachBest.addEventListener('click', function () { closeCoach(true); });

    // ---------------------------------------------------------------
    // Play
    // ---------------------------------------------------------------
    function lockFor(ms, done) {
      ui.busy = true;
      render();
      later(ms, function () { ui.busy = false; if (done) done(); render(); });
    }

    function onDeal() {
      if (ui.busy || !coachBox.hidden) return;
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
      startAnalysis();
      lockFor(still() ? 0 : 4 * gap + 280);
      ctx.changed();
    }

    function soundCards(n, gap) {
      if (!visible()) return;
      if (still() || !gap) { shell.play('card'); return; }
      for (var k = 0; k < n; k++) later(k * gap, function () { shell.play('card'); });
    }

    function onDraw() {
      if (ui.busy || game.getPhase() !== 'hold' || !coachBox.hidden) return;
      if (coachOn()) {
        if (!ui.an) startAnalysis();
        if (ui.an && !ui.an.done) { ui.waitDraw = true; render(); return; }
        if (ui.an && !coachCheck()) return;
      }
      doDraw();
    }

    function doDraw() {
      if (game.getPhase() !== 'hold') return;
      stopAnalysis();
      var r = game.draw();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      var gap = still() ? 0 : 110;
      ui.anim = {};
      r.replaced.forEach(function (slot, k) { ui.anim[slot] = k * gap; });
      if (r.replaced.length) soundCards(r.replaced.length, gap);
      var wait = r.replaced.length && !still() ? (r.replaced.length - 1) * gap + 300 : 0;
      if (r.rows && r.rows.length > 1 && r.replaced.length) {
        // the other hands flip after the main one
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
      if (ui.busy || game.getPhase() !== 'hold' || !coachBox.hidden) return;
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
    function onCoins(n) {
      if (ui.busy || game.getPhase() !== 'idle') return;
      var r = game.setCoins(n);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onLines(n) {
      if (ui.busy || game.getPhase() !== 'idle') return;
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
      var list = G.LINE_OPTIONS, k = list.indexOf(game.getLines());
      onLines(list[(k + 1) % list.length]);
    }
    function onUx(on) {
      if (ui.busy || game.getPhase() !== 'idle') return;
      var r = game.setUltimate(on);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('chip');
      render();
      fit();
      requestAnimationFrame(fit);
      if (menu.isOpen()) renderMenu();
      ctx.changed();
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
    function onVariant(v) {
      if (v === game.getVariant()) return;
      var r = game.setVariant(v);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('tick');
      render();
      renderMenu();
      ctx.changed();
    }
    function setCoach(on) {
      ui.coach = !!on;
      try { localStorage.setItem(STORE_COACH, ui.coach ? '1' : '0'); } catch (e) { /* ignore */ }
      if (ui.coach && game.getPhase() === 'hold') startAnalysis();
      if (!ui.coach) stopAnalysis();
      render();
      renderMenu();
      ctx.changed();
    }

    function newGame() {
      clearTimers();
      stopAnalysis();
      ui.busy = false;
      ui.advice = null;
      coachBox.hidden = true;
      var keep = { variant: game.getVariant(), coin: game.getCoinValue() };
      game.reset();
      game.setVariant(keep.variant);
      game.setCoinValue(keep.coin);
      dom.slots.forEach(function (S) { S.key = '?'; S.slot.classList.remove('best'); });
      render();
      ctx.changed();
    }

    dom.deal.addEventListener('click', onDeal);
    dom.maxBet.addEventListener('click', onMaxBet);
    dom.hands.addEventListener('click', onHandsCycle);
    dom.ux.addEventListener('click', function () { onUx(!game.getUltimate()); });

    document.addEventListener('keydown', function (e) {
      if (!visible() || menu.isOpen() || !coachBox.hidden) return;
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
    window.addEventListener('orientationchange', onViewport);

    // ---------------------------------------------------------------
    // Saving
    // ---------------------------------------------------------------
    function snapshot() { return { v: 1, game: game.snapshot(), coach: ui.coach }; }
    function applySnap(snap) {
      if (!snap || typeof snap !== 'object' || !snap.game) return false;
      if (!game.restore(snap.game)) return false;
      if (typeof snap.coach === 'boolean') {
        ui.coach = snap.coach;
        try { localStorage.setItem(STORE_COACH, ui.coach ? '1' : '0'); } catch (e) { /* ignore */ }
      }
      return true;
    }
    function apply(snap) {
      clearTimers();
      ui.busy = false;
      ui.advice = null;
      coachBox.hidden = true;
      stopAnalysis();
      if (!applySnap(snap)) return;
      dom.slots.forEach(function (S) { S.key = '?'; S.slot.classList.remove('best'); });
      if (coachOn() && game.getPhase() === 'hold') startAnalysis();
      render();
      fit();
    }

    if (ctx.saved) applySnap(ctx.saved);
    buildPayTable();
    render();

    if (shell.debug) {
      window.__vpoker = {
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
        setCoach: setCoach,
        setVariant: onVariant,
        setCoin: onCoin,
        setLines: onLines,
        setUltimate: onUx,
        setRandom: function (fn) { game.setRandom(fn); },
        analyzer: function () { return ui.an; },
        isBusy: function () { return ui.busy; },
        coachOpen: function () { return !coachBox.hidden; },
        coachAnswer: closeCoach,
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
        if (coachOn() && game.getPhase() === 'hold' && !ui.an) startAnalysis();
      },
      hide: function () {
        if (ui.advice) { ui.advice = null; coachBox.hidden = true; dom.slots.forEach(function (S) { S.slot.classList.remove('best'); }); }
        if (ui.busy) { clearTimers(); ui.busy = false; }
        stopAnalysis();
      },
      snapshot: snapshot,
      apply: apply,
      canApply: function () { return !ui.busy && coachBox.hidden; },
    };
  });
})();
