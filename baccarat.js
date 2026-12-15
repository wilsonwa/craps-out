/* =====================================================================
 * Baccarat table (punto banco): a hub game. The rules live in
 * baccarat-engine.js; this file draws the felt, deals the coup card by
 * card, keeps the scoreboard (bead plate and big road) and the menu.
 * ===================================================================== */
(function () {
  'use strict';

  var SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  var SUIT_NAME = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
  var RANK_NAME = { A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King' };
  var SPOT_NAME = { player: 'Player', banker: 'Banker', tie: 'Tie', ppair: 'Player Pair', bpair: 'Banker Pair' };
  var SPOT_SHORT = { player: 'Player', banker: 'Banker', tie: 'Tie', ppair: 'P Pair', bpair: 'B Pair' };
  var SPOT_PAYS = { player: '1 to 1', banker: '0.95 to 1', tie: '8 to 1', ppair: '11 to 1', bpair: '11 to 1' };
  var WIN_WORD = { player: 'Player wins', banker: 'Banker wins', tie: 'Tie' };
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

  window.CasinoHub.define('baccarat', function (ctx) {
    var shell = ctx.shell, money = ctx.money, root = ctx.root;
    var Rules = window.BaccaratRules, Roads = window.BaccaratRoads;
    var game = new window.BaccaratGame(shell.startBankroll);

    var ui = {
      timers: [],
      busy: false,       // cards are being dealt and turned
      steps: [],         // the coup on the table, in dealing order
      placed: 0,         // how many of the steps are on the felt
      turned: 0,         // how many of them are face up
      anim: -1,          // the card that just arrived (gets the deal-in animation)
      flip: -1,          // the card that was just turned
      outcome: null,     // the settled coup (for the banner and the spot stamps)
      fresh: false,      // the banner and stamps just appeared (animate them once)
      log: [],
      hint: false,
      resume: false,     // a restored coup still to be paid
      lastNet: null,
    };

    // =================================================================
    // DOM
    // =================================================================
    var dom = {};
    root.classList.add('baccarat');

    // meters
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
    dom.shoe = meter('m-point', 'Shoe', '');
    var menuBtn = el('button', 'menu-btn');
    menuBtn.type = 'button';
    menuBtn.setAttribute('aria-label', 'Open menu');
    menuBtn.setAttribute('aria-haspopup', 'dialog');
    menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span')); menuBtn.appendChild(el('span'));
    meters.appendChild(menuBtn);
    root.appendChild(meters);

    // the felt area: scoreboard above the table
    var main = el('div', 'baccarat-main');
    root.appendChild(main);

    var board = el('section', 'baccarat-board');
    board.setAttribute('aria-label', 'Scoreboard');
    function roadPanel(cls, label) {
      var p = el('div', 'baccarat-roadwrap ' + cls);
      var sc = el('div', 'baccarat-scroll');
      sc.setAttribute('role', 'img');
      sc.setAttribute('aria-label', label);
      var grid = el('div', 'baccarat-grid');
      sc.appendChild(grid);
      p.appendChild(sc);
      board.appendChild(p);
      return { scroll: sc, grid: grid };
    }
    dom.bead = roadPanel('bead', 'Bead plate');
    dom.road = roadPanel('road', 'Big road');
    dom.stats = el('div', 'baccarat-stats');
    board.appendChild(dom.stats);
    main.appendChild(board);

    var felt = el('main', 'baccarat-felt');
    felt.setAttribute('aria-label', 'Baccarat table');
    main.appendChild(felt);
    dom.felt = felt;

    var hands = el('div', 'baccarat-hands');
    function handBox(who, label) {
      var s = el('section', 'baccarat-hand ' + who);
      s.setAttribute('aria-label', label + ' hand');
      s.appendChild(el('span', 'baccarat-who', label));
      var cards = el('div', 'baccarat-cards');
      s.appendChild(cards);
      var tot = el('span', 'baccarat-tot');
      tot.hidden = true;
      s.appendChild(tot);
      hands.appendChild(s);
      return { box: s, cards: cards, tot: tot };
    }
    dom.player = handBox('player', 'Player');
    dom.banker = handBox('banker', 'Banker');
    felt.appendChild(hands);
    dom.hands = hands;

    var mid = el('div', 'baccarat-mid');
    mid.innerHTML =
      '<svg class="baccarat-arc" viewBox="0 0 400 46" preserveAspectRatio="xMidYMid meet" role="img"' +
      ' aria-label="Banker pays 19 to 20. Tie pays 8 to 1. Pairs pay 11 to 1.">' +
      '<defs><path id="baccarat-arc-1" d="M 20 8 Q 200 40 380 8"/><path id="baccarat-arc-2" d="M 50 26 Q 200 54 350 26"/></defs>' +
      '<text class="a1" text-anchor="middle"><textPath href="#baccarat-arc-1" startOffset="50%">BANKER PAYS 19 TO 20</textPath></text>' +
      '<text class="a2" text-anchor="middle"><textPath href="#baccarat-arc-2" startOffset="50%">TIE PAYS 8 TO 1 · PAIRS PAY 11 TO 1</textPath></text>' +
      '</svg>';
    dom.msg = el('span', 'baccarat-msg', 'Place your bets');
    dom.msg.setAttribute('aria-live', 'polite');
    mid.appendChild(dom.msg);
    dom.banner = el('div', 'baccarat-result');
    dom.banner.hidden = true;
    dom.banner.setAttribute('aria-live', 'polite');
    mid.appendChild(dom.banner);
    felt.appendChild(mid);

    var spots = el('section', 'baccarat-spots');
    spots.setAttribute('aria-label', 'Bets');
    dom.spots = {};
    ['ppair', 'tie', 'bpair', 'player', 'banker'].forEach(function (k) {
      var b = el('button', 'baccarat-spot s-' + k);
      b.type = 'button';
      b.dataset.k = k;
      var lab = el('span', 'baccarat-lab');
      lab.appendChild(el('b', '', SPOT_SHORT[k]));
      lab.appendChild(el('small', '', SPOT_PAYS[k]));
      b.appendChild(lab);
      var edge = el('span', 'baccarat-edge', 'edge ' + Rules.houseEdge[k].toFixed(2) + '%');
      edge.hidden = true;
      b.appendChild(edge);
      var stack = el('span', 'baccarat-stack');
      b.appendChild(stack);
      var amt = el('span', 'baccarat-amt');
      b.appendChild(amt);
      var stamp = el('span', 'baccarat-stamp');
      stamp.hidden = true;
      b.appendChild(stamp);
      b.addEventListener('click', function () { onSpot(k); });
      spots.appendChild(b);
      dom.spots[k] = { btn: b, stack: stack, amt: amt, stamp: stamp, edge: edge };
    });
    felt.appendChild(spots);

    // tray and buttons
    var tray = ctx.tray(root);
    var ctl = el('section', 'game-controls baccarat-controls');
    ctl.setAttribute('aria-label', 'Controls');
    function button(cls, text, fn) {
      var b = el('button', cls, text);
      b.type = 'button';
      b.addEventListener('click', fn);
      ctl.appendChild(b);
      return b;
    }
    dom.rebet = button('ctl', 'Rebet', onRebet);
    dom.undo = button('ctl', 'Undo', onUndo);
    dom.clear = button('ctl', 'Clear', onClear);
    dom.deal = button('roll', 'Deal', onDeal);
    root.appendChild(ctl);

    // tapping the felt while the cards are turned shows the rest at once
    felt.addEventListener('click', function (e) {
      if (ui.busy && !e.target.closest('.baccarat-spot')) finishNow();
    });

    // =================================================================
    // Menu
    // =================================================================
    var menu = ctx.menu({ title: 'Baccarat', onNewGame: newGame });
    menuBtn.addEventListener('click', function () { menu.open(); });
    menu.onOpen = renderMenu;
    var mb = menu.body;
    var savePanel = mb.querySelector('.save-sec');

    // the table's own sections go above Save & sync
    function sec(title) {
      var s = el('section', 'sheet-sec');
      s.appendChild(el('h3', '', title));
      if (savePanel) mb.insertBefore(s, savePanel);
      else mb.appendChild(s);
      return s;
    }

    var hintSec = sec('Odds hint');
    var hintRow = el('div', 'baccarat-opt');
    hintRow.appendChild(el('span', '', 'Show the house edge on each bet'));
    var seg = el('div', 'baccarat-seg');
    var hintOff = el('button', '', 'Off'), hintOn = el('button', '', 'On');
    hintOff.type = hintOn.type = 'button';
    seg.appendChild(hintOff); seg.appendChild(hintOn);
    hintRow.appendChild(seg);
    hintSec.appendChild(hintRow);
    hintSec.appendChild(el('p', 'muted small',
      'Every bet loses in the long run; the edge is how much per $100 bet. Banker is the best bet on the table even after the commission, ' +
      'Player is close behind, and Tie and the pairs cost ten times as much.'));
    hintOff.addEventListener('click', function () { setHint(false); });
    hintOn.addEventListener('click', function () { setHint(true); });

    var rulesSec = sec('Rules');
    var pay = el('table', 'pay-table baccarat-pay');
    pay.innerHTML = '<thead><tr><th>Bet</th><th>Pays</th><th>House edge</th></tr></thead>';
    var pbody = el('tbody');
    [['banker', 'Banker', '1 to 1 less 5% commission (19 to 20)'], ['player', 'Player', '1 to 1'], ['tie', 'Tie', '8 to 1; Player and Banker bets push'],
      ['ppair', 'Player Pair', '11 to 1 if Player’s first two cards are a pair'], ['bpair', 'Banker Pair', '11 to 1 if Banker’s first two cards are a pair']].forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(el('th', '', r[1]));
      tr.appendChild(el('td', '', r[2]));
      tr.appendChild(el('td', 'num', Rules.houseEdge[r[0]].toFixed(2) + '%'));
      pbody.appendChild(tr);
    });
    pay.appendChild(pbody);
    rulesSec.appendChild(pay);
    rulesSec.appendChild(el('p', 'muted small',
      'Cards count A = 1, 2 to 9 at face value, 10 and pictures 0; only the last digit of a total counts (7 + 8 = 5). ' +
      'Player and Banker get two cards each. Nobody chooses anything: the third card follows the rules below. ' +
      'Pairs are two cards of the same rank (K-K, not K-Q). Commission is 5% of a winning Banker bet, rounded to the cent.'));

    var third = sec('Third-card rules');
    var tr1 = el('table', 'pay-table baccarat-pay');
    tr1.innerHTML =
      '<tbody>' +
      '<tr><th>Natural</th><td>An 8 or 9 on either first two cards: both stand, the coup is over.</td></tr>' +
      '<tr><th>Player 0–5</th><td>draws a third card</td></tr>' +
      '<tr><th>Player 6–7</th><td>stands</td></tr>' +
      '<tr><th>Player stood</th><td>Banker draws on 0–5 and stands on 6–7</td></tr>' +
      '</tbody>';
    third.appendChild(tr1);
    third.appendChild(el('p', 'muted small', 'If Player drew, Banker looks at Player’s third card:'));
    var tab = el('table', 'baccarat-tableau');
    var thead = '<thead><tr><th class="corner">Banker \\ 3rd</th>';
    for (var v = 0; v <= 9; v++) thead += '<th>' + v + '</th>';
    thead += '</tr></thead><tbody>';
    for (var t = 0; t <= 7; t++) {
      thead += '<tr><th>' + t + '</th>';
      for (v = 0; v <= 9; v++) {
        var d = Rules.bankerDraws(t, v);
        thead += '<td class="' + (d ? 'd' : 's') + '">' + (d ? 'D' : 'S') + '</td>';
      }
      thead += '</tr>';
    }
    tab.innerHTML = thead + '</tbody>';
    third.appendChild(tab);
    third.appendChild(el('p', 'muted small',
      'D = Banker draws, S = Banker stands. Short form: Banker 0–2 always draws; 3 draws unless the card was an 8; ' +
      '4 draws on 2–7; 5 on 4–7; 6 on 6–7; 7 stands.'));

    var shoeSec = sec('The shoe');
    dom.shoeInfo = el('p', 'muted small', '');
    shoeSec.appendChild(dom.shoeInfo);

    var roadSec = sec('The roads');
    roadSec.appendChild(el('p', 'muted small',
      'The bead plate lists every coup of this shoe in order, down each column: blue P for Player, red B for Banker, green T for Tie, with the winning total. ' +
      'The big road is the same results drawn as streaks: a column runs down while one side keeps winning and a new column starts when it changes ' +
      '(a streak too long for the board turns right along the bottom). A green slash marks a tie, a red dot a Banker pair, a blue dot a Player pair.'));
    roadSec.appendChild(el('p', 'muted small',
      'What they do not tell you: the next coup. The cards have no memory; a run of Bankers does not make Player “due” and does not make Banker “hot”. ' +
      'The odds of the next coup are the same whatever the road looks like (removing a few cards moves them by a hair, far too little to beat the edge). ' +
      'The roads are a record, not a forecast.'));

    var logSec = sec('Recent coups');
    dom.logStats = el('p', 'muted small', '');
    logSec.appendChild(dom.logStats);
    dom.logList = el('ul', 'roll-list baccarat-log');
    logSec.appendChild(dom.logList);

    function renderMenu() {
      hintOff.setAttribute('aria-pressed', ui.hint ? 'false' : 'true');
      hintOn.setAttribute('aria-pressed', ui.hint ? 'true' : 'false');
      var sh = game.getShoe();
      setText(dom.shoeInfo,
        'Eight decks (416 cards). Shoe #' + sh.shoeNo + ': ' + sh.remaining + ' cards left. The burn card was ' +
        (sh.burnCard ? cardWord(sh.burnCard) + ', ' + sh.burned + ' cards burned' : 'not used') +
        '. The cut card sits ' + sh.cut + ' cards from the end; the coup after it shows is dealt from a fresh shoe, and the scoreboard starts again.');
      var st = game.getState();
      var bits = [];
      if (st.rounds) {
        var net = st.returned - st.wagered;
        bits.push(st.rounds + ' coup' + (st.rounds === 1 ? '' : 's'));
        bits.push('bet ' + money(st.wagered));
        bits.push('net ' + (net > 0 ? '+' + money(net, true) : net < 0 ? money(net, true) : 'even'));
      }
      setText(dom.logStats, bits.join(' · '));
      var list = dom.logList;
      list.textContent = '';
      if (!ui.log.length) { list.appendChild(el('li', 'empty', 'No coups yet.')); return; }
      ui.log.forEach(function (r) {
        var li = el('li');
        var top = el('div', 'rl-top');
        top.appendChild(el('span', 'rl-n', '#' + r.n));
        var out = el('span', 'rl-out');
        out.appendChild(el('span', 'baccarat-dot w-' + r.w, r.w));
        out.appendChild(document.createTextNode(' ' + (r.w === 'T' ? 'Tie ' + r.p + '–' + r.b : (r.w === 'P' ? 'Player ' : 'Banker ') +
          (r.w === 'P' ? r.p + ' over ' + r.b : r.b + ' over ' + r.p)) + (r.nat ? ', natural' : '') + (r.pp ? ', P pair' : '') + (r.bp ? ', B pair' : '')));
        top.appendChild(out);
        top.appendChild(el('span', 'rl-net' + (r.net > 0 ? ' pos' : r.net < 0 ? ' neg' : ''),
          r.net > 0 ? '+' + money(r.net, r.net % 1 !== 0) : r.net < 0 ? money(r.net, r.net % 1 !== 0) : '—'));
        li.appendChild(top);
        if (r.items && r.items.length) {
          var det = el('div', 'rl-det');
          r.items.forEach(function (it, i) {
            var txt = SPOT_NAME[it.k] + ' ' + money(it.s) + ' ' + (it.r === 'win' ? 'won +' + money(it.n, it.n % 1 !== 0) : it.r === 'push' ? 'push' : 'lost') +
              (it.c ? ' (commission ' + money(it.c, true) + ')' : '');
            det.appendChild(el('span', it.r === 'win' ? 'w' : it.r === 'lose' ? 'l' : '', txt));
            if (i < r.items.length - 1) det.appendChild(document.createElement('br'));
          });
          li.appendChild(det);
        }
        list.appendChild(li);
      });
    }

    function setHint(on) {
      ui.hint = !!on;
      renderSpots();
      renderMenu();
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
    function cardWord(c) {
      var m = /^(10|[2-9AJQK])([SHDC])$/.exec(c);
      if (!m) return c;
      return (RANK_NAME[m[1]] || m[1]) + ' of ' + SUIT_NAME[m[2]];
    }
    function chipEl(amount) {
      var c = el('span', 'chip ' + shell.chipClass(amount));
      c.appendChild(el('b', '', shell.chipLabel(amount)));
      return c;
    }
    function cardEl(step, faceUp, arriving, flipping) {
      var e = el('span');
      if (!faceUp) {
        e.className = 'baccarat-card back';
        e.setAttribute('aria-label', 'Face-down card');
      } else {
        var red = step.s === 'H' || step.s === 'D';
        e.className = 'baccarat-card' + (red ? ' red' : '') + (step.r === '10' ? ' ten' : '');
        var g = SUIT[step.s] + '︎';
        e.appendChild(el('b', '', step.r));
        e.appendChild(el('i', '', g));
        e.appendChild(el('em', '', g));
        e.setAttribute('aria-label', cardWord(step.card));
      }
      if (step.index === 2) e.classList.add('third');
      if (!still()) {
        if (arriving) e.classList.add('in');
        if (flipping) e.classList.add('flip');
      }
      return e;
    }

    // =================================================================
    // Render
    // =================================================================
    function render() {
      renderMeters();
      renderHands();
      renderSpots();
      renderMessage();
      renderBanner();
      renderControls();
      renderRoads();
      fit();
    }

    function renderMeters() {
      var st = game.getState();
      setText(dom.credit, money(st.balance, true));
      var onTable = st.phase === 'reveal' ? st.round.outcome.staked : st.totalBet;
      setText(dom.bet, money(onTable));
      var w = dom.win;
      if (ui.lastNet !== null && st.phase === 'done') {
        var n = ui.lastNet;
        setText(w, n > 0 ? '+' + money(n, n % 1 !== 0) : n < 0 ? money(n, n % 1 !== 0) : '$0');
        w.className = 'm-val ' + (n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero');
      } else {
        setText(w, '—');
        w.className = 'm-val';
      }
      setText(dom.shoe, String(st.shoe.remaining));
      fitMeters();
    }

    // shrink a meter's type rather than clip a long figure
    function fitMeters() {
      [dom.credit, dom.bet, dom.win].forEach(function (m) {
        m.style.fontSize = '';
        var room = m.clientWidth, need = m.scrollWidth;
        if (!room || need <= room) return;
        var base = parseFloat(getComputedStyle(m).fontSize) || 16;
        m.style.fontSize = Math.max(9, Math.floor(base * room / need * 10) / 10) + 'px';
      });
    }

    function renderHands() {
      ['player', 'banker'].forEach(function (who) {
        var H = dom[who];
        H.cards.textContent = '';
        var total = null;
        ui.steps.forEach(function (s, i) {
          if (s.who !== who || i >= ui.placed) return;
          var up = i < ui.turned;
          H.cards.appendChild(cardEl(s, up, i === ui.anim, i === ui.flip));
          if (up) total = s.total;
        });
        H.tot.hidden = total === null;
        if (total !== null) setText(H.tot, String(total));
        var o = ui.outcome;
        H.box.classList.toggle('won', !!(o && o.winner === who));
        H.box.classList.toggle('tied', !!(o && o.winner === 'tie'));
        H.tot.classList.toggle('natural', !!(o && o[who].natural));
      });
      ui.anim = -1;
      ui.flip = -1;
    }

    function renderSpots() {
      var st = game.getState();
      var o = ui.outcome;
      var stakes = st.phase === 'betting' ? st.bets : (st.round ? st.round.stakes : st.bets);
      Object.keys(dom.spots).forEach(function (k) {
        var S = dom.spots[k];
        var amt = stakes[k] || 0;
        S.stack.textContent = '';
        if (amt > 0) S.stack.appendChild(chipEl(amt));
        setText(S.amt, amt > 0 ? money(amt) : '');
        S.edge.hidden = !ui.hint;
        var line = o && o.lines[k];
        S.btn.classList.remove('win', 'lose', 'push', 'hit');
        S.stamp.hidden = true;
        if (line) {
          S.btn.classList.add(line.result);
          S.stamp.hidden = false;
          S.stamp.className = 'baccarat-stamp ' + line.result + (ui.fresh && !still() ? ' pop' : '');
          setText(S.stamp, line.result === 'win' ? '+' + money(line.net, line.net % 1 !== 0) : line.result === 'push' ? 'Push' : 'Lose');
          if (line.result === 'win' && ui.fresh && !still()) {
            // paid in the stake's colour; the exact amount is on the stamp
            var paid = chipEl(line.stake);
            paid.classList.add('paid');
            S.stack.appendChild(paid);
          }
        } else if (o && isHit(k, o)) {
          S.btn.classList.add('hit'); // the bet would have won: lights the spot even with no chips on it
        }
        var label = SPOT_NAME[k] + ', pays ' + SPOT_PAYS[k] + (amt ? ', ' + money(amt) + ' bet' : '') +
          (ui.hint ? ', house edge ' + Rules.houseEdge[k].toFixed(2) + '%' : '');
        S.btn.setAttribute('aria-label', label);
      });
    }
    function isHit(k, o) {
      if (k === 'player' || k === 'banker' || k === 'tie') return o.winner === k;
      return k === 'ppair' ? o.player.pair : o.banker.pair;
    }

    function renderMessage() {
      var st = game.getState(), text = '', cls = '';
      if (ui.busy) {
        var last = ui.steps[ui.placed - 1];
        if (ui.turned >= 4 && ui.placed === 4 && ui.outcome === null) {
          var o = st.round && st.round.outcome;
          if (o && (o.player.natural || o.banker.natural)) {
            text = 'Natural ' + Math.max(o.player.natural ? o.player.total : 0, o.banker.natural ? o.banker.total : 0);
            cls = 'gold';
          } else text = '';
        }
        if (!text && last && last.index === 2) text = (last.who === 'player' ? 'Player' : 'Banker') + ' draws';
        if (!text) text = 'No more bets';
      } else if (st.phase === 'betting') {
        text = st.totalBet > 0 ? 'Press Deal' : 'Place your bets';
      } else if (st.phase === 'done') {
        text = st.totalBet > 0 ? 'Press Deal' : 'Place your bets';
      }
      setText(dom.msg, text);
      dom.msg.className = 'baccarat-msg' + (cls ? ' ' + cls : '');
      dom.msg.hidden = !!ui.outcome;
    }

    function renderBanner() {
      var o = ui.outcome;
      var B = dom.banner;
      if (!o) { B.hidden = true; return; }
      B.hidden = false;
      B.className = 'baccarat-result w-' + o.winner + (ui.fresh && !still() ? ' pop' : '');
      B.textContent = '';
      var top = WIN_WORD[o.winner] + ' ' + (o.winner === 'banker' ? o.banker.total + ' over ' + o.player.total :
        o.winner === 'player' ? o.player.total + ' over ' + o.banker.total : o.player.total + ' to ' + o.banker.total);
      B.appendChild(el('b', '', top));
      var sub = [];
      if (o.player.natural || o.banker.natural) sub.push('natural');
      if (o.player.pair) sub.push('Player pair');
      if (o.banker.pair) sub.push('Banker pair');
      var line = el('span', 'sub');
      if (o.staked > 0) {
        var n = o.net;
        var cents = n % 1 !== 0;
        var you = n > 0 ? 'You win ' + money(n, cents) : n < 0 ? 'You lose ' + money(-n, cents) : 'Your bets push';
        line.appendChild(el('span', n > 0 ? 'pos' : n < 0 ? 'neg' : '', you));
        if (o.commission > 0) line.appendChild(el('span', 'com', ' · commission ' + money(o.commission, true)));
      }
      if (sub.length) line.appendChild(el('span', 'note', (o.staked > 0 ? ' · ' : '') + sub.join(', ')));
      B.appendChild(line);
    }

    function renderControls() {
      var st = game.getState();
      var betting = !ui.busy && st.phase !== 'reveal';
      var last = st.lastBets;
      var lastSum = last ? last.player + last.banker + last.tie + last.ppair + last.bpair : 0;
      dom.rebet.disabled = !betting || !last || st.totalBet > 0 || lastSum > st.balance;
      dom.undo.disabled = !betting || !st.canUndo;
      dom.clear.disabled = !betting || !(st.totalBet > 0);
      dom.deal.disabled = !betting || !(st.totalBet > 0);
      root.classList.toggle('dealing', ui.busy);
      tray.sync();
    }

    // ----- scoreboard -----
    function rcPx() {
      var v = parseFloat(getComputedStyle(board).getPropertyValue('--rc'));
      return v > 0 ? v : 13;
    }
    function fillGrid(R, cols) {
      var rc = rcPx();
      var room = Math.floor((R.scroll.clientWidth || 0) / rc);
      var n = Math.max(cols + 1, room);
      R.grid.style.width = (n * rc) + 'px';
    }
    function at(node, col, row) {
      node.style.left = 'calc(var(--rc) * ' + col + ')';
      node.style.top = 'calc(var(--rc) * ' + row + ')';
    }
    function renderRoads() {
      var hist = game.getHistory();
      // bead plate
      var bead = Roads.beadPlate(hist, 6);
      var g = dom.bead.grid;
      g.textContent = '';
      bead.forEach(function (c) {
        var d = el('span', 'bp w-' + c.w, c.w === 'P' ? String(c.p) : c.w === 'B' ? String(c.b) : String(c.p));
        at(d, c.col, c.row);
        if (c.bp) d.appendChild(el('i', 'pb'));
        if (c.pp) d.appendChild(el('i', 'pp'));
        g.appendChild(d);
      });
      fillGrid(dom.bead, bead.length ? bead[bead.length - 1].col + 1 : 0);
      // big road
      var big = Roads.bigRoad(hist, 6);
      var r = dom.road.grid;
      r.textContent = '';
      big.cells.forEach(function (c) {
        var d = el('span', 'br w-' + c.w);
        at(d, c.col, c.row);
        if (c.ties) {
          d.appendChild(el('i', 'tie'));
          if (c.ties > 1) d.appendChild(el('u', '', String(c.ties)));
        }
        if (c.bp) d.appendChild(el('i', 'pb'));
        if (c.pp) d.appendChild(el('i', 'pp'));
        r.appendChild(d);
      });
      if (big.leadTies) {
        // only ties so far: show them on the first cell
        var t0 = el('span', 'br w-none');
        at(t0, 0, 0);
        t0.appendChild(el('i', 'tie'));
        if (big.leadTies > 1) t0.appendChild(el('u', '', String(big.leadTies)));
        r.appendChild(t0);
      }
      fillGrid(dom.road, big.cols);
      dom.bead.scroll.setAttribute('aria-label', 'Bead plate, ' + hist.length + ' coups');
      dom.road.scroll.setAttribute('aria-label', 'Big road, ' + big.cols + ' columns');
      var nP = 0, nB = 0, nT = 0;
      hist.forEach(function (h) { if (h.w === 'P') nP++; else if (h.w === 'B') nB++; else nT++; });
      dom.stats.innerHTML = '';
      [['B', 'Banker', nB], ['P', 'Player', nP], ['T', 'Tie', nT]].forEach(function (x) {
        var s = el('span', 'st');
        s.appendChild(el('span', 'baccarat-dot w-' + x[0], x[0]));
        s.appendChild(document.createTextNode(' ' + x[2]));
        s.setAttribute('aria-label', x[1] + ' ' + x[2]);
        dom.stats.appendChild(s);
      });
      dom.stats.appendChild(el('span', 'st n', 'Coup ' + hist.length + ' · shoe ' + game.getShoe().shoeNo));
      // keep the newest results in view
      [dom.bead.scroll, dom.road.scroll].forEach(function (sc) { sc.scrollLeft = sc.scrollWidth; });
    }

    // ----- card size: fit three cards across each hand box -----
    function fit() {
      // a short portrait felt (small phone, or a tall notch and home bar) drops
      // the printed arc and tucks the totals beside the hand names, so the
      // cards keep a readable size. Felt height does not depend on this class.
      var fh = dom.felt.clientHeight;
      if (fh) dom.felt.classList.toggle('baccarat-tight', fh < 340);
      var w = dom.hands.clientWidth, h = dom.hands.clientHeight;
      if (!w || !h) return;
      var label = dom.player.box.querySelector('.baccarat-who').offsetHeight || 12;
      var tot = dom.felt.classList.contains('baccarat-tight') && window.innerHeight > window.innerWidth ? 0 : 22;
      var byW = (w / 2 - 14) / 2.8;
      // with the total tucked up top, leave room for the lower third card too
      var byH = tot ? (h - label - tot - 10) / 1.4 : (h - label - 8) / 1.68;
      if (getComputedStyle(dom.player.box).flexDirection === 'row') {
        // phone landscape: name (turned on its side), cards and total lie in a
        // row, so the name and total take width, not height; the third card
        // sits 0.28 of a card lower
        var who = dom.player.box.querySelector('.baccarat-who').offsetWidth || 12;
        byW = (w / 2 - who - 38 - 18) / 2.72;
        byH = (h - 8) / 1.68;
      }
      var cw = Math.max(22, Math.min(byW, byH, 86));
      dom.felt.style.setProperty('--cw', Math.floor(cw) + 'px');
    }

    // =================================================================
    // The coup
    // =================================================================
    function onSpot(k) {
      if (ui.busy) { finishNow(); return; }
      var chip = shell.getChip();
      var had = game.getPhase() === 'done';
      var r = game.placeBet(k, chip);
      if (!r.success) {
        // top up to the table limit or what credit allows, if the chip is too big for it
        var bets = game.getBets(), room = game.rules.maxBet[k] - bets[k];
        var can = Math.min(room, Math.floor(game.getBalance()));
        if (can >= 1 && can < chip && bets[k] + can >= game.rules.minBet && game.placeBet(k, can).success) {
          r = { success: true };
          ctx.toast(room <= can ? 'Table limit on ' + SPOT_NAME[k] + ' is ' + money(game.rules.maxBet[k]) + '.' : 'Bet what credit allows: ' + money(can) + '.', 'warn');
        } else {
          ctx.toast(r.message, 'warn');
          shell.play('tick');
          return;
        }
      }
      if (had) clearCoup();
      shell.play('chip');
      render();
      ctx.changed();
    }

    function clearCoup() {
      ui.steps = [];
      ui.placed = ui.turned = 0;
      ui.outcome = null;
      ui.fresh = false;
    }

    function onRebet() {
      if (ui.busy) return;
      var had = game.getPhase() === 'done';
      var r = game.rebet();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      if (had) clearCoup();
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onUndo() {
      if (ui.busy) return;
      var r = game.undoLastBet();
      if (!r.success) return;
      shell.play('chip');
      render();
      ctx.changed();
    }
    function onClear() {
      if (ui.busy) return;
      var r = game.clearBets();
      if (!r.success) return;
      shell.play('chip');
      render();
      ctx.changed();
    }

    function onDeal() {
      if (ui.busy) return;
      var r = game.deal();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      clearCoup();
      ui.steps = r.steps;
      ui.lastNet = null;
      ctx.changed();
      if (r.shuffled) {
        ctx.toast('New shoe' + (r.burn ? ': burn card ' + cardWord(r.burn.card) + ', ' + r.burn.count + ' cards burned' : '') + '. The scoreboard starts again.', 'good');
      }
      reveal(0);
    }

    /** Deal and turn the coup's cards one at a time, from step `from`. */
    function reveal(from) {
      ui.busy = true;
      if (still()) {
        ui.placed = ui.turned = ui.steps.length;
        render();
        shell.play('card');
        later(250, settle);
        return;
      }
      ui.placed = ui.turned = from;
      render();
      var t = 150;
      ui.steps.forEach(function (s, i) {
        if (i < from) return;
        if (i === 4 || (i === 5 && ui.steps[4] && ui.steps[4].who === 'banker')) t += 450; // a breath before a third card
        if (i === 5) t += 150;
        later(t, function () {
          ui.placed = i + 1;
          ui.anim = i;
          renderHands(); renderMessage();
          if (visible()) shell.play('card');
        });
        later(t + 380, function () {
          ui.turned = i + 1;
          ui.flip = i;
          renderHands(); renderMessage();
        });
        t += 760;
      });
      later(t + 150, settle);
    }

    /** Skip the rest of the reveal. */
    function finishNow() {
      if (!ui.busy) return;
      stopTimers();
      ui.placed = ui.turned = ui.steps.length;
      settle();
    }

    function settle() {
      stopTimers();
      var o = game.settle();
      ui.busy = false;
      ui.placed = ui.turned = ui.steps.length;
      if (!o.success) { render(); return; }
      ui.outcome = o;
      ui.fresh = true;
      ui.lastNet = o.staked > 0 ? o.net : null;
      logCoup(o);
      render();
      ui.fresh = false;
      if (visible()) shell.play(o.net > 0 ? 'win' : o.net < 0 ? 'lose' : 'tick');
      if (o.net !== 0 && !still()) {
        dom.win.classList.remove('bump');
        void dom.win.offsetWidth;
        dom.win.classList.add('bump');
      }
      if (menu.isOpen()) renderMenu();
      ctx.changed();
      checkBroke();
    }

    function logCoup(o) {
      var items = [];
      Object.keys(o.lines).forEach(function (k) {
        var l = o.lines[k];
        items.push({ k: k, s: l.stake, r: l.result, n: l.net, c: l.commission });
      });
      ui.log.unshift({
        n: game.getState().rounds,
        w: o.winner === 'player' ? 'P' : o.winner === 'banker' ? 'B' : 'T',
        p: o.player.total, b: o.banker.total,
        nat: o.player.natural || o.banker.natural,
        pp: o.player.pair, bp: o.banker.pair,
        net: o.net, items: items,
      });
      if (ui.log.length > LOG_MAX) ui.log.length = LOG_MAX;
    }

    function checkBroke() {
      if (game.getBalance() < game.rules.minBet && game.getTotalBet() === 0 && !game.inRound()) {
        shell.confirm('Out of credit', 'You have no credit left at the baccarat table. Start a new game with ' +
          money(shell.startBankroll) + '?', 'New Game', function () { newGame(); ctx.changed(); });
      }
    }

    function newGame() {
      stopTimers();
      ui.busy = false;
      game.reset();
      clearCoup();
      ui.log = [];
      ui.lastNet = null;
      ui.resume = false;
      render();
      ctx.changed();
      ctx.toast('New game — ' + money(game.getBalance()) + ' credit.', 'good');
    }

    // =================================================================
    // Saving
    // =================================================================
    function snapshot() {
      return {
        v: 1,
        game: game.snapshot(),
        hint: ui.hint,
        lastNet: ui.lastNet,
        log: ui.log.map(function (r) {
          // bet lines as short arrays: [spot, stake, result, net, commission]
          return { n: r.n, w: r.w, p: r.p, b: r.b, nat: !!r.nat, pp: !!r.pp, bp: !!r.bp, net: r.net,
            items: r.items.map(function (it) { return [it.k, it.s, it.r, it.n, it.c]; }) };
        }),
      };
    }

    function validLog(list) {
      return Array.isArray(list) && list.length <= 100 && list.every(function (r) {
        return r && typeof r === 'object' && typeof r.n === 'number' && /^[PBT]$/.test(r.w) &&
          typeof r.p === 'number' && typeof r.b === 'number' && typeof r.net === 'number' && isFinite(r.net) &&
          Array.isArray(r.items) && r.items.length <= 5 && r.items.every(function (it) {
            return Array.isArray(it) && it.length === 5 && Rules.spots.indexOf(it[0]) !== -1 && typeof it[1] === 'number' &&
              (it[2] === 'win' || it[2] === 'lose' || it[2] === 'push') && typeof it[3] === 'number' && typeof it[4] === 'number';
          });
      });
    }

    /** Load a saved table. Returns false (and changes nothing) on a bad one. */
    function load(snap) {
      if (!snap || typeof snap !== 'object' || snap.v !== 1) return false;
      var log = validLog(snap.log) ? snap.log.slice(0, LOG_MAX).map(function (r) {
        return { n: r.n, w: r.w, p: r.p, b: r.b, nat: !!r.nat, pp: !!r.pp, bp: !!r.bp, net: r.net,
          items: r.items.map(function (it) { return { k: it[0], s: it[1], r: it[2], n: it[3], c: it[4] }; }) };
      }) : [];
      if (!game.restore(snap.game)) return false;
      stopTimers();
      ui.busy = false;
      ui.log = log;
      ui.hint = snap.hint === true;
      ui.lastNet = typeof snap.lastNet === 'number' && isFinite(snap.lastNet) ? snap.lastNet : null;
      clearCoup();
      var st = game.getState();
      ui.steps = game.steps();
      ui.placed = ui.turned = ui.steps.length;
      if (st.phase === 'done' && st.round) ui.outcome = st.round.outcome;
      // a coup that was being turned when the app closed is paid once the table is in view
      ui.resume = st.phase === 'reveal';
      return true;
    }

    function resume() {
      if (!ui.resume) return;
      ui.resume = false;
      ui.busy = true;
      render();
      later(still() ? 100 : 500, settle);
    }

    if (ctx.saved) load(ctx.saved);

    // keep the layout fitted
    var refit = function () { if (visible()) { fit(); fitMeters(); renderRoads(); } };
    window.addEventListener('resize', refit);
    window.addEventListener('orientationchange', function () { setTimeout(refit, 250); });
    if (window.ResizeObserver) new ResizeObserver(function () { if (visible()) fit(); }).observe(dom.hands);

    // =================================================================
    // Debug hook
    // =================================================================
    if (shell.debug) {
      window.__baccarat = {
        game: game,
        ui: ui,
        render: render,
        /** put cards on top of the shoe, first listed dealt first: stack(['9H','2S','KD','3C']) */
        stack: function (list) { game.stack(list); render(); return game.getShoe().remaining; },
        /** a deterministic shuffle: seed(n) reshuffles a fresh shoe from that seed */
        seed: function (n) { game.setRng(mulberry32(n >>> 0)); var r = game.shuffle(); clearCoup(); render(); return r; },
        bet: function (spot, amount) { var r = game.placeBet(spot, amount); if (game.getPhase() === 'betting') clearCoup(); render(); return r; },
        deal: function () { onDeal(); return ui.steps.map(function (s) { return s.who.charAt(0) + ':' + s.card; }); },
        finish: finishNow,
        play: function (spot, amount, cards) {
          if (cards) game.stack(cards);
          game.placeBet(spot || 'banker', amount || 100);
          clearCoup();
          onDeal();
          finishNow();
          return ui.outcome;
        },
        snapshot: snapshot,
        load: function (s) { var ok = load(s); render(); if (ok && visible()) { if (ui.resume) resume(); else checkBroke(); } return ok; },
      };
    }

    // =================================================================
    // Controller
    // =================================================================
    return {
      show: function () {
        render();
        if (ui.resume) resume();
        else checkBroke();
        // the roads need the real width: draw them again once the layout has settled
        setTimeout(function () { if (visible()) { fit(); renderRoads(); } }, 60);
      },
      hide: function () {
        if (ui.busy) finishNow();
        if (menu.isOpen()) menu.close();
      },
      snapshot: snapshot,
      apply: function (snap) {
        if (!load(snap)) return;
        if (visible()) { render(); if (ui.resume) resume(); else checkBroke(); }
        if (menu.isOpen()) renderMenu();
      },
      canApply: function () { return !ui.busy; },
    };
  });
})();
