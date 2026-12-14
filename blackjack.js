/* =====================================================================
 * Blackjack table UI. Rules live in blackjack-engine.js; sound, the chip
 * selection, the confirm dialog and the viewport fixes are shared with the
 * craps table through window.CasinoShell (set up by app.js).
 *
 * Sections: setup · helpers · render · sizing · round flow · betting ·
 *           insurance · menu · switching tables · boot
 * ===================================================================== */
(function () {
  'use strict';

  // app.js publishes CasinoShell from its own boot, so these are filled in by init()
  var shell = null, money = null, game = null;
  // Saved games (save.js). Optional: without it the table simply starts fresh.
  var Save = window.CasinoSave || null;
  function saveSoon() { if (Save) Save.touch(); }

  var SEATS = 3;
  var DEAL_GAP = 170;     // ms between cards coming off the shoe
  var DEALER_GAP = 620;   // ms between dealer actions
  var STORE_GAME = 'craps.game';
  var STORE_DECKS = 'craps.bjdecks';
  var STORE_COACH = 'craps.bjcoach';
  var STORE_COUNT = 'craps.bjcount';
  var PLAY = { hit: 'Hit', stand: 'Stand', double: 'Double', split: 'Split', surrender: 'Surrender' };
  var CODE = { H: 'H', S: 'S', D: 'D', d: 'Ds', P: 'P', R: 'R', r: 'Rs' };
  var DECK_WORD = { 1: 'One deck', 2: 'Two decks', 4: 'Four decks', 6: 'Six decks', 8: 'Eight decks' };
  var SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
  var SUIT_NAME = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
  var RESULT = {
    win: 'Win', lose: 'Lose', bust: 'Bust', push: 'Push',
    blackjack: 'Blackjack', surrender: 'Surrender', even: 'Even money',
  };

  var ui = {
    busy: false,      // cards are moving or the dealer is playing: no input
    seen: {},         // card ids already on the table (new ones are dealt in)
    stamped: {},      // hands whose result has already been stamped
    holeBack: 0,      // id of the hole card while it is face down
    timers: [],
    ins: null,        // insurance choices while the prompt is open
    coach: false,     // training: stop on plays that are not basic strategy
    count: 'off',     // training: 'off' | 'show' (count on the table) | 'quiz' (asked after each hand)
    plays: { n: 0, ok: 0 },
    quiz: { n: 0, ok: 0, guess: 0 },
    advice: null,     // the book play waiting on the coach prompt
    resume: false,    // a restored hand waits for the table to be shown before it carries on
    log: [],
    fit: {},
  };
  var dom = {};

  // ===================================================================
  // Helpers
  // ===================================================================
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function later(ms, fn) {
    var id = setTimeout(function () {
      var k = ui.timers.indexOf(id);
      if (k !== -1) ui.timers.splice(k, 1);
      fn();
    }, ms);
    ui.timers.push(id);
  }
  function still() { return shell.reduceMotion && shell.reduceMotion.matches; }
  function visible() { return !dom.root.hidden; }

  function toast(msg, kind) {
    var box = dom.toasts;
    var t = el('div', 'toast' + (kind ? ' ' + kind : ''), msg);
    box.appendChild(t);
    while (box.children.length > 2) box.removeChild(box.firstChild);
    setTimeout(function () {
      t.classList.add('out');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 260);
    }, kind === 'warn' ? 2600 : 2200);
  }

  function chipEl(amount) {
    var c = el('span', 'chip ' + shell.chipClass(amount));
    c.appendChild(el('b', '', shell.chipLabel(amount)));
    return c;
  }

  function cardEl(c, delay, flip) {
    var e = el('span');
    if (c.hidden) {
      e.className = 'bj-card back';
      e.setAttribute('aria-label', 'Face-down card');
    } else {
      var red = c.s === 'H' || c.s === 'D';
      e.className = 'bj-card' + (red ? ' red' : '') + (c.r === '10' ? ' ten' : '');
      var g = SUIT[c.s] + '︎'; // text style: never the emoji glyph
      e.appendChild(el('b', '', c.r));
      e.appendChild(el('i', '', g));
      e.appendChild(el('em', '', g));
      if (ui.count === 'show') {
        var v = BlackjackStrategy.hiLo(c.r);
        e.appendChild(el('u', v > 0 ? 'pos' : v < 0 ? 'neg' : '', v > 0 ? '+1' : v < 0 ? '\u22121' : '0'));
      }
      e.setAttribute('aria-label', c.r + ' of ' + SUIT_NAME[c.s]);
    }
    if (delay != null) { e.classList.add('in'); e.style.setProperty('--d', delay + 'ms'); }
    if (flip) e.classList.add('flip');
    return e;
  }

  function totalText(h) {
    if (h.blackjack) return 'BJ';
    // a soft hand still being played reads both ways, as a dealer would call it
    if (h.soft && !h.done && h.total < 21) return (h.total - 10) + '/' + h.total;
    return String(h.total);
  }

  // ===================================================================
  // Render
  // ===================================================================
  /** Draws the whole table. Returns how long the new cards take to land (ms). */
  function render() {
    var st = game.getState();
    var betting = st.phase === 'betting' || st.phase === 'done';

    // cards not seen before are dealt in one after another, in shoe order
    var fresh = [];
    st.hands.forEach(function (h) { h.cards.forEach(function (c) { if (!ui.seen[c.id]) fresh.push(c.id); }); });
    st.dealer.cards.forEach(function (c) { if (!ui.seen[c.id]) fresh.push(c.id); });
    fresh.sort(function (a, b) { return a - b; });
    var gap = still() ? 0 : DEAL_GAP;
    var delay = {};
    fresh.forEach(function (id, k) { delay[id] = k * gap; ui.seen[id] = 1; });
    var wait = fresh.length && !still() ? (fresh.length - 1) * gap + 300 : 0;
    if (fresh.length && visible()) {
      if (still()) shell.play('card');
      else fresh.forEach(function (id, k) { later(k * gap, function () { shell.play('card'); }); });
    }

    // ----- dealer -----
    var dc = dom.dcards;
    dc.textContent = '';
    st.dealer.cards.forEach(function (c) {
      var flip = !c.hidden && ui.holeBack === c.id;
      if (flip) ui.holeBack = 0;
      if (c.hidden) ui.holeBack = c.id;
      dc.appendChild(cardEl(c, still() ? null : delay[c.id], flip));
    });
    var dt = dom.dtot;
    dt.hidden = !st.dealer.cards.length;
    if (st.dealer.cards.length) {
      setText(dt, st.dealer.blackjack ? 'BJ' : String(st.dealer.total));
      dt.className = 'bj-tot' + (st.dealer.bust ? ' bust' : st.dealer.blackjack ? ' bjk' : '');
      var lastD = 0;
      st.dealer.cards.forEach(function (c) { if (delay[c.id] != null) lastD = Math.max(lastD, delay[c.id] + 200); });
      if (lastD && !still()) { dt.classList.add('bj-late'); dt.style.setProperty('--d', lastD + 'ms'); }
    }

    // ----- seats -----
    var anyBet = false, anyHands = st.hands.length > 0;
    st.bets.forEach(function (b) { if (b > 0) anyBet = true; });
    // a seat that has split gets a wider share of the felt, an empty one a narrower share
    var cols = dom.seats.map(function (S, i) {
      var k = 0;
      st.hands.forEach(function (h) { if (h.seat === i) k++; });
      return 'minmax(0, ' + (anyHands ? SEAT_SHARE[k] : 1) + 'fr)';
    }).join(' ');
    if (cols !== ui.cols) { ui.cols = cols; dom.seatsWrap.style.gridTemplateColumns = cols; }

    dom.seats.forEach(function (S, i) {
      var hs = st.hands.filter(function (h) { return h.seat === i; });
      S.hands.textContent = '';
      var turn = false;
      hs.forEach(function (h) {
        var active = st.phase === 'player' && st.active === h.index;
        if (active) turn = true;
        S.hands.appendChild(handEl(h, active, delay, hs.length > 1));
      });
      S.el.classList.toggle('turn', turn);
      S.seat.classList.toggle('turn', turn);
      S.el.classList.toggle('open', betting && !anyBet && !anyHands);

      // The betting circle shows the bet waiting for the deal, the money riding
      // on this seat during the hand, and afterwards what the seat won or lost:
      // the dealer's chips paid in beside the bet, or the bet taken away.
      var riding = 0, staked = 0, net = 0;
      hs.forEach(function (h) {
        if (!betting) riding += h.bet + (h.insuranceResult === null ? h.insurance : 0);
        staked += h.bet + h.insurance;
        net += h.payout - h.bet + (h.insuranceResult === 'win' ? h.insurance * 2 : -h.insurance);
      });
      var settled = st.phase === 'done' && hs.length > 0 && st.bets[i] === 0;
      var amount = betting ? st.bets[i] : riding;
      var sig = settled ? 'r' + staked + ':' + net : 'a' + amount;
      if (S.sig !== sig) {
        S.sig = sig;
        S.ring.textContent = '';
        S.amt.className = 'bj-amt';
        if (settled) {
          var kept = staked + Math.min(net, 0);           // what is left of the bet
          if (kept > 0) S.ring.appendChild(chipEl(kept));
          if (net > 0) {
            var won = chipEl(net);
            won.classList.add('won');
            S.ring.appendChild(won);
          } else if (net < 0) {
            var lost = chipEl(-net);
            lost.classList.add('lost');
            S.ring.appendChild(lost);
          }
          setText(S.amt, net > 0 ? '+' + money(net) : net < 0 ? money(net) : 'Push');
          S.amt.classList.add(net > 0 ? 'pos' : net < 0 ? 'neg' : 'zero');
        } else {
          if (amount > 0) S.ring.appendChild(chipEl(amount));
          else S.ring.textContent = 'Bet';
          setText(S.amt, amount > 0 ? money(amount) : '');
        }
      }
      S.el.setAttribute('aria-label', 'Hand ' + (i + 1) + (amount > 0 ? ', ' + money(amount) + ' bet' : ', no bet'));
    });

    renderMeters(st, betting);
    renderHud(st);
    renderMessage(st);
    renderControls(st);
    fitTable(st);
    saveSoon(); // every action ends in a render; save.js skips it when nothing changed
    return wait;
  }

  function handEl(h, active, delay, crowded) {
    var lost = h.result === 'lose' || h.result === 'bust' || h.result === 'surrender';
    var e = el('div', 'bj-hand' + (active ? ' active' : '') + (lost ? ' over' : ''));
    var cards = el('div', 'bj-cards');
    var last = 0;
    h.cards.forEach(function (c) {
      if (delay[c.id] != null) last = Math.max(last, delay[c.id] + 200);
      cards.appendChild(cardEl(c, still() ? null : delay[c.id]));
    });
    e.appendChild(cards);

    var meta = el('div', 'bj-meta');
    var tot = el('span', 'bj-tot' + (h.bust ? ' bust' : h.blackjack ? ' bjk' : ''), totalText(h));
    meta.appendChild(tot);
    // once a hand is decided the bet gives way to what it won or lost
    var net = h.payout - h.bet;
    var netText = net > 0 ? '+' + money(net) : net < 0 ? money(net) : 'Push';
    var netCls = net > 0 ? ' pos' : net < 0 ? ' neg' : '';
    // split hands all carry the seat's bet (the circle shows the total), so only a double is marked
    if (!crowded) meta.appendChild(el('span', 'bj-wager' + (h.result ? netCls : ''), h.result ? netText : money(h.bet)));
    else if (h.doubled && !h.result) meta.appendChild(el('span', 'bj-wager', '×2'));
    if (last && !still()) { meta.classList.add('bj-late'); meta.style.setProperty('--d', last + 'ms'); }
    e.appendChild(meta);

    if (h.result) {
      var cls = h.result === 'even' ? 'win' : h.result;
      // a split hand has no room for a second label, so its stamp carries the money
      var res = el('span', 'bj-res ' + cls, crowded ? netText : RESULT[h.result]);
      // stamp it once; later redraws show it without the pop
      var key = h.cards[0].id;
      if (!ui.stamped[key] && !still()) {
        res.classList.add('pop');
        if (last) res.style.setProperty('--d', last + 'ms');
      }
      ui.stamped[key] = 1;
      e.appendChild(res);
    }
    return e;
  }

  function renderMeters(st, betting) {
    setText(dom.credit, money(st.balance, true));
    setText(dom.bet, money(game.getTotalAtRisk()));
    var w = dom.win;
    if (st.phase === 'done') {
      var n = st.roundNet;
      setText(w, n > 0 ? '+' + money(n) : n < 0 ? money(n) : '$0');
      w.className = 'm-val ' + (n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero');
    } else {
      setText(w, '—');
      w.className = 'm-val';
    }
    setText(dom.shoe, String(st.shoe));
    fitMeters(false);
    void betting;
  }

  function signed(n) { return n > 0 ? '+' + n : n < 0 ? '\u2212' + Math.abs(n) : '0'; }

  // Training read-outs in the top corners of the felt
  function renderHud(st) {
    st = st || game.getState();
    var c = dom.hudCoach, k = dom.hudCount;
    c.hidden = !ui.coach;
    if (ui.coach) setText(c, 'Coach ' + ui.plays.ok + '/' + ui.plays.n);
    k.hidden = ui.count === 'off';
    if (ui.count === 'show') setText(k, 'Count ' + signed(st.count.running) + ' \u00b7 True ' + signed(st.count.trueCount));
    else if (ui.count === 'quiz') setText(k, 'Count quiz ' + ui.quiz.ok + '/' + ui.quiz.n);
  }
  function flashHud(node, cls) {
    node.classList.remove('good', 'bad');
    node.classList.add(cls);
    setTimeout(function () { node.classList.remove(cls); }, 700);
  }

  // Shrink a meter's type rather than let a long figure clip (same idea as the craps table).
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

  function renderMessage(st) {
    var text = '', cls = '';
    if (st.phase === 'betting') text = game.getTotalBet() > 0 ? 'Press Deal' : 'Place your bets';
    else if (st.phase === 'insurance') text = 'Insurance?';
    else if (st.phase === 'peek') text = 'Good luck';
    else if (st.phase === 'player') {
      var h = st.hands[st.active];
      text = (st.hands.length > 1 ? 'Hand ' + (st.active + 1) + ' of ' + st.hands.length + ' · ' : 'Your move · ') + totalText(h);
    } else if (st.phase === 'dealer') text = 'Dealer plays';
    else if (st.phase === 'done') {
      var n = st.roundNet;
      var lead = st.dealer.blackjack ? 'Dealer blackjack · ' : st.dealer.bust ? 'Dealer busts · ' : '';
      if (n > 0) { text = lead + 'You win ' + money(n); cls = 'pos'; }
      else if (n < 0) { text = lead + 'You lose ' + money(-n); cls = 'neg'; }
      else text = lead + 'Push';
    }
    setText(dom.msg, text);
    dom.msg.className = 'bj-msg' + (cls ? ' ' + cls : '');
  }

  function renderControls(st) {
    st = st || game.getState();
    var betting = st.phase === 'betting' || st.phase === 'done';
    dom.betRow.hidden = !betting;
    dom.playRow.hidden = betting;
    var o = game.getOptions();
    var can = st.phase === 'player' && !ui.busy;
    dom.hit.disabled = !(can && o.hit);
    dom.stand.disabled = !(can && o.stand);
    dom.dbl.disabled = !(can && o.double);
    dom.split.disabled = !(can && o.split);
    dom.surrender.disabled = !(can && o.surrender);
    var bet = game.getTotalBet() > 0;
    dom.deal.disabled = ui.busy;
    dom.repeat.disabled = ui.busy || bet || !st.lastBets;
    dom.undo.disabled = ui.busy || !bet;
    dom.clear.disabled = ui.busy || !bet;

    var chip = shell.getChip();
    dom.tchips.forEach(function (r) {
      var sel = r.v === chip, poor = r.v > st.balance;
      if (sel !== r.sel) { r.sel = sel; r.el.classList.toggle('sel', sel); r.el.setAttribute('aria-pressed', sel ? 'true' : 'false'); }
      if (poor !== r.poor) { r.poor = poor; r.el.classList.toggle('poor', poor); }
    });
  }

  // ===================================================================
  // Sizing: fit the cards to the room each seat has
  // ===================================================================
  // Every seat holds one to four hands of two or more overlapped cards. Rather
  // than a size per phone, measure the seat and pick the arrangement (hands
  // side by side or stacked) that leaves the cards largest.
  var SEAT_SHARE = [0.7, 1, 1.5, 2, 2.4]; // by number of hands on the seat
  var SHOW = 0.44; // share of a card left showing under the next one (see .bj-card + .bj-card)

  function fitBox(box, counts, metaH, cap) {
    var W = box.clientWidth, H = box.clientHeight;
    if (!W || !H) return;
    var m = Math.max(1, counts.length);
    // width of each hand in card-widths; a lone hand is sized for three cards
    // from the start so a hit does not shrink it
    var floor = m > 1 ? 2 : 3;
    var spans = [];
    for (var i = 0; i < m; i++) spans.push(1 + SHOW * (Math.max(floor, counts[i] || 0) - 1));
    var best = 0, cols = 1;
    for (var c = 1; c <= m; c++) {
      var r = Math.ceil(m / c);
      // the grid makes each column as wide as its widest hand
      var across = 0;
      for (var j = 0; j < c; j++) {
        var widest = 0;
        for (var k = j; k < m; k += c) if (spans[k] > widest) widest = spans[k];
        across += widest;
      }
      var w = (W - (c - 1) * 3 - c * 11) / across;   // 11 = hand padding + border
      var h = ((H - (r - 1) * 4) / r - metaH - 9) / 1.4;
      var cw = Math.min(w, h, cap);
      if (cw > best + 0.5) { best = cw; cols = c; }
    }
    box.style.setProperty('--cw', Math.max(16, Math.floor(best)) + 'px');
    if (box !== dom.dealer) box.style.gridTemplateColumns = 'repeat(' + cols + ', auto)';
  }

  // The table is half-round, so a betting circle near the side has to sit
  // higher than one in the middle. Each seat is lifted by exactly as much as
  // the curve rises under its circle, wherever the seat currently is (a seat
  // that has split is wider, which moves its neighbours).
  function liftSeats() {
    var f = dom.felt.getBoundingClientRect();
    if (!f.width) return;
    var bow = parseFloat(getComputedStyle(dom.felt).getPropertyValue('--bow')) / 100 || 0;
    var ry = bow * f.height, rx = f.width / 2 - 10, cx = f.left + f.width / 2;
    function riseAt(off) {
      var t = Math.min(0.985, off / rx);
      return ry * (1 - Math.sqrt(1 - t * t));
    }
    dom.seats.forEach(function (S) {
      var r = S.seat.getBoundingClientRect();
      var d = Math.abs(r.left + r.width / 2 - cx);
      // the amount under the circle is the lowest thing on the seat; the circle
      // is wider but starts that much higher
      var under = S.amt.offsetHeight + 2;
      var rise = Math.round(Math.max(
        riseAt(d + S.amt.offsetWidth / 2 + 3),
        riseAt(d + S.ring.offsetWidth / 2 + 3) - under, 0));
      if (S.rise !== rise) { S.rise = rise; S.seat.style.paddingBottom = rise + 'px'; }
    });
  }

  function fitTable(st) {
    if (!visible()) return;
    st = st || game.getState();
    liftSeats();
    var big = window.innerWidth >= 600 && window.innerHeight >= 600;
    var cap = big ? 96 : 68, metaH = big ? 23 : 19;
    // what the dealer's label and total take from the height (none where the
    // total sits beside the cards: see --extra in blackjack.css)
    var extra = parseFloat(getComputedStyle(dom.dealer).getPropertyValue('--extra'));
    fitBox(dom.dealer, [st.dealer.cards.length], isNaN(extra) ? metaH + 18 : extra, cap);
    dom.seats.forEach(function (S, i) {
      var counts = [];
      st.hands.forEach(function (h) { if (h.seat === i) counts.push(h.cards.length); });
      fitBox(S.hands, counts, metaH, cap);
    });
  }

  // ===================================================================
  // Round flow
  // ===================================================================
  function lock() { ui.busy = true; renderControls(); }
  function unlock() { ui.busy = false; renderControls(); }

  /** After any change: wait for the cards to land, then do what the phase asks. */
  function proceed(wait) {
    var ph = game.getPhase();
    if (ph === 'player') {
      if (!wait) { unlock(); return; }
      lock();
      later(Math.min(wait, 260), unlock);
    } else if (ph === 'insurance') {
      lock();
      later(wait + 200, openInsurance);
    } else if (ph === 'peek') {
      lock();
      later(wait + 120, function () {
        var insured = game.getState().hands.some(function (h) { return h.insurance > 0; });
        var r = game.peek();
        if (r.dealerBlackjack) toast('Dealer has blackjack.' + (insured ? ' Insurance pays 2 to 1.' : ''), insured ? 'good' : 'warn');
        else if (insured) toast('No dealer blackjack — insurance loses.');
        proceed(render());
      });
    } else if (ph === 'dealer') {
      lock();
      later(wait + 380, dealerTick);
    } else if (ph === 'done') {
      lock();
      later(wait + 200, finishRound);
    } else unlock();
  }

  function dealerTick() {
    var r = game.dealerStep();
    if (!r.success) { unlock(); return; }
    if (r.type === 'reveal') shell.play('card');
    if (r.type === 'settle') { finishRound(); return; }
    render();
    later(still() ? 200 : DEALER_GAP, dealerTick);
  }

  function finishRound() {
    ui.busy = false;
    render();
    var st = game.getState();
    var n = st.roundNet;
    if (visible()) shell.play(n > 0 ? 'win' : n < 0 ? 'lose' : 'tick');
    if (n !== 0 && !still()) {
      dom.win.classList.remove('bump');
      void dom.win.offsetWidth;
      dom.win.classList.add('bump');
    }
    logRound(st);
    if (!$('bj-menu').hidden) renderMenu();
    if (ui.count === 'quiz' && visible()) later(900, openQuiz);
    else checkBroke();
  }

  function logRound(st) {
    var items = st.hands.map(function (h, i) {
      var net = h.payout - h.bet;
      var t = (st.hands.length > 1 ? 'Hand ' + (i + 1) + ': ' : '') + totalText(h) + ' · ' + RESULT[h.result] +
        (net > 0 ? ' +' + money(net) : net < 0 ? ' ' + money(net) : '');
      if (h.insurance) t += ' · insurance ' + (h.insuranceResult === 'win' ? '+' + money(h.insurance * 2) : money(-h.insurance));
      return { c: net > 0 ? 'w' : net < 0 ? 'l' : '', t: t };
    });
    ui.log.unshift({
      n: st.rounds, net: st.roundNet, items: items,
      dealer: st.dealer.blackjack ? 'blackjack' : st.dealer.bust ? 'busts with ' + st.dealer.total : String(st.dealer.total),
    });
    if (ui.log.length > 100) ui.log.length = 100;
  }

  function checkBroke() {
    if (game.getBalance() < game.rules.minBet && game.getTotalBet() === 0 && !game.inRound()) {
      shell.confirm('Out of credit', 'You have no credit left at the blackjack table. Start a new game with ' +
        money(shell.startBankroll) + '?', 'New Game', newGame);
    }
  }

  // ----- strategy coach -----
  function handName(adv, cards) {
    if (adv.kind === 'pair') {
      var r = cards[0].r;
      return 'a pair of ' + (r === 'A' ? 'aces' : adv.key === '10' ? 'tens' : r + 's');
    }
    return (adv.kind === 'soft' ? 'soft ' : 'hard ') + adv.total;
  }
  function upName(rank) {
    if (rank === 'A') return 'an ace';
    if (rank === '8') return 'an 8';
    if (rank === '10' || rank === 'J' || rank === 'Q' || rank === 'K') return 'a ten';
    return 'a ' + rank;
  }
  function why(adv, cards, upRank) {
    var up = upRank === 'A' ? 11 : Math.min(10, parseInt(upRank, 10) || 10);
    var a = adv.action;
    if (a === 'surrender') return 'This hand loses more than half the bet on average, so giving up half is the cheaper way out.';
    if (a === 'split') {
      if (cards[0].r === 'A') return 'Two aces together are a weak 12; apart they are two strong starts.';
      if (adv.key === '8') return 'Sixteen is the worst total there is. Two eights played apart are each a fair start.';
      return 'Against this dealer card, two hands starting from ' + adv.key + ' earn more than one hand of ' + adv.total + '.';
    }
    if (a === 'double') return 'You are the favourite here, so get more money on the table while you can. One card is all you need.';
    if (a === 'stand') {
      if (adv.kind === 'pair') return adv.key === '10' ? 'Twenty wins far too often to break up.' : 'Eighteen is good enough against this card; splitting gives some of that away.';
      if (adv.kind === 'soft') return 'This is already a good total, and drawing more often makes it worse than better.';
      if (adv.total >= 17) return 'With ' + adv.total + ' another card busts you too often.';
      return 'The dealer must draw with ' + upName(upRank) + ' showing and busts often. Do not risk busting first.';
    }
    if (adv.kind === 'soft') return 'A soft hand cannot bust with one card, and ' + adv.total + ' is not enough to stand on here.';
    if (adv.total <= 11) return 'You cannot bust, and this total is far too low to stand on.';
    if (up >= 7) return 'The dealer most likely has 17 or better, so ' + adv.total + ' will not win by standing.';
    return 'Against ' + upName(upRank) + ', a ' + adv.total + ' does better drawing than standing.';
  }
  function openCoach(adv, chosen, cards, upRank) {
    ui.advice = { book: adv.action, chosen: chosen };
    setText($('bj-coach-title'), 'The book says ' + PLAY[adv.action].toLowerCase());
    setText($('bj-coach-sub'), 'You have ' + handName(adv, cards) + ' against ' + upName(upRank) + '. ' + why(adv, cards, upRank));
    setText($('bj-coach-keep'), 'Keep ' + PLAY[chosen]);
    setText($('bj-coach-book'), PLAY[adv.action]);
    $('bj-coach').hidden = false;
  }
  function closeCoach(useBook) {
    var a = ui.advice;
    ui.advice = null;
    $('bj-coach').hidden = true;
    shell.heal();
    if (a) play(useBook ? a.book : a.chosen, true);
  }

  function play(action, coached) {
    if (ui.busy || game.getPhase() !== 'player') return;
    if (ui.coach && !coached) {
      var o = game.getOptions();
      if (o[action]) {
        var cs = game.getState(), ch = cs.hands[cs.active], upRank = cs.dealer.cards[0].r;
        var adv = BlackjackStrategy.advise(ch.cards, upRank, o, game.rules.decks);
        ui.plays.n++;
        if (adv.action !== action) {
          renderHud(cs);
          flashHud(dom.hudCoach, 'bad');
          openCoach(adv, action, ch.cards, upRank);
          return;
        }
        ui.plays.ok++;
        flashHud(dom.hudCoach, 'good');
      }
    }
    var r = game[action]();
    if (!r.success) { toast(r.message, 'warn'); return; }
    if (action === 'double' || action === 'split') shell.play('chip');
    else if (action === 'stand' || action === 'surrender') shell.play('tick');
    proceed(render());
  }

  // ===================================================================
  // Betting
  // ===================================================================
  function onSeat(i) {
    if (ui.busy || game.inRound()) return;
    var r = game.placeBet(i, shell.getChip());
    if (!r.success) { toast(r.message, 'warn'); return; }
    shell.play('chip');
    render();
  }

  function onDeal() {
    if (ui.busy || game.inRound()) return;
    if (game.getTotalBet() === 0) {
      // Deal with an empty table plays the same bets again
      var rep = game.repeatBets();
      if (!rep.success) { toast(game.hasLastBets() ? rep.message : 'Tap a circle to place a bet first.', 'warn'); return; }
      shell.play('chip');
    }
    var d = game.deal();
    if (!d.success) { toast(d.message, 'warn'); return; }
    ui.seen = {};
    ui.stamped = {};
    if (d.shuffled) toast('New shoe — the cards were shuffled.' + (ui.count !== 'off' ? ' The count starts again at 0.' : ''));
    proceed(render());
  }

  function onRepeat() {
    if (ui.busy || game.inRound()) return;
    var r = game.repeatBets();
    if (!r.success) { toast(r.message, 'warn'); return; }
    shell.play('chip');
    render();
  }
  function onUndo() {
    if (ui.busy || game.inRound()) return;
    var r = game.undoLastBet();
    if (!r.success) { toast('Nothing to undo.', 'warn'); return; }
    shell.play('chip');
    render();
  }
  function onClear() {
    if (ui.busy || game.inRound()) return;
    var r = game.clearBets();
    if (!r.success) { toast('Nothing to clear.', 'warn'); return; }
    shell.play('chip');
    render();
  }

  function onChip(e) {
    shell.setChip(parseInt(e.currentTarget.dataset.v, 10));
    shell.play('chip');
    renderControls();
  }

  // ===================================================================
  // Insurance
  // ===================================================================
  function openInsurance() {
    var st = game.getState();
    var hands = st.hands;
    var rows = $('bj-ins-rows');
    rows.textContent = '';
    ui.ins = hands.map(function () { return false; });
    var one = hands.length === 1;
    var allBJ = hands.every(function (h) { return h.blackjack; });
    setText($('bj-ins-title'), allBJ ? 'Even money?' : 'Insurance?');
    setText($('bj-ins-sub'), allBJ
      ? 'You have blackjack and the dealer shows an ace. Take even money now, or risk a push for 3 to 2.'
      : 'The dealer shows an ace. Insurance costs half your bet and pays 2 to 1 if the dealer has blackjack.');
    if (!one) {
      hands.forEach(function (h, i) {
        var b = el('button', h.blackjack ? 'even' : '');
        b.type = 'button';
        b.setAttribute('aria-pressed', 'false');
        b.appendChild(el('span', '', 'Hand ' + (i + 1) + ' · ' + (h.blackjack ? 'Blackjack' : totalText(h) + ' · ' + money(h.bet / 2))));
        b.addEventListener('click', function () {
          ui.ins[i] = !ui.ins[i];
          b.setAttribute('aria-pressed', ui.ins[i] ? 'true' : 'false');
          labelInsure(hands);
        });
        rows.appendChild(b);
      });
    }
    $('bj-ins-no').textContent = allBJ ? 'No Thanks' : 'No Insurance';
    labelInsure(hands);
    $('bj-ins').hidden = false;
  }
  function labelInsure(hands) {
    var yes = $('bj-ins-yes');
    var picked = ui.ins.some(Boolean);
    if (hands.length === 1) {
      yes.textContent = hands[0].blackjack ? 'Even Money' : 'Insure ' + money(hands[0].bet / 2);
      yes.disabled = !hands[0].blackjack && hands[0].bet / 2 > game.getBalance();
    } else {
      yes.textContent = picked ? 'Insure Selected' : 'Insure All';
      yes.disabled = false;
    }
  }
  function answerInsurance(yes) {
    if (!ui.ins || game.getPhase() !== 'insurance') return;
    var choice = !yes ? false : ui.ins.some(Boolean) ? ui.ins : true;
    if (ui.coach) {
      // insurance is only worth taking at a true count of +3 or more, which you can only know by counting
      var tc = ui.count !== 'off' ? game.getCount().trueCount : undefined;
      var should = BlackjackStrategy.insure(tc);
      ui.plays.n++;
      if (should === !!yes) { ui.plays.ok++; flashHud(dom.hudCoach, 'good'); }
      else {
        flashHud(dom.hudCoach, 'bad');
        toast(should ? 'The book says insure: the true count is +3 or more, so the deck is rich in tens.'
          : 'The book says no insurance: it loses money unless the true count is +3 or more.', 'warn');
      }
    }
    ui.ins = null;
    $('bj-ins').hidden = true;
    shell.heal();
    var r = game.insurance(choice);
    if (r.skipped) toast('Not enough credit to insure every hand.', 'warn');
    if (r.taken) shell.play('chip');
    proceed(render());
  }

  // ===================================================================
  // Count quiz
  // ===================================================================
  function openQuiz() {
    if (game.inRound() || !visible() || ui.count !== 'quiz') { checkBroke(); return; }
    setText($('bj-quiz-val'), signed(ui.quiz.guess));
    $('bj-quiz').hidden = false;
  }
  function stepQuiz(by) {
    ui.quiz.guess = Math.max(-99, Math.min(99, ui.quiz.guess + by));
    setText($('bj-quiz-val'), signed(ui.quiz.guess));
    shell.play('tick');
  }
  function closeQuiz(check) {
    if ($('bj-quiz').hidden) return;
    $('bj-quiz').hidden = true;
    shell.heal();
    if (check) {
      var c = game.getCount();
      var right = c.running === ui.quiz.guess;
      ui.quiz.n++;
      if (right) {
        ui.quiz.ok++;
        toast('Correct: the count is ' + signed(c.running) + ' (true ' + signed(c.trueCount) + ').', 'good');
        shell.play('win');
      } else {
        toast('The count is ' + signed(c.running) + ', not ' + signed(ui.quiz.guess) + '.', 'warn');
        ui.quiz.guess = c.running; // start the next hand from the right number
        shell.play('lose');
      }
      renderHud();
      flashHud(dom.hudCount, right ? 'good' : 'bad');
    }
    checkBroke();
  }

  function setCoach(on) {
    ui.coach = !!on;
    try { localStorage.setItem(STORE_COACH, ui.coach ? '1' : '0'); } catch (e) { /* ignore */ }
    saveSoon();
    render();
    renderMenu();
  }
  function setCount(mode) {
    if (mode !== 'show' && mode !== 'quiz') mode = 'off';
    ui.count = mode;
    if (mode === 'quiz') ui.quiz.guess = game.getCount().running;
    try { localStorage.setItem(STORE_COUNT, mode); } catch (e) { /* ignore */ }
    saveSoon();
    render();
    renderMenu();
  }

  function renderChart() {
    var decks = game.rules.decks, ch = BlackjackStrategy.chart(decks);
    setText($('bj-chart-note'), decks === 1 ? 'one deck' : decks === 2 ? 'two decks' : '4\u20138 decks');
    var box = $('bj-chart');
    if (box.dataset.decks === String(decks)) return;
    box.dataset.decks = String(decks);
    var t = document.createElement('table');
    function head(name) {
      var tr = document.createElement('tr');
      tr.appendChild(el('th', 'grp', name));
      BlackjackStrategy.ups.forEach(function (u) { tr.appendChild(el('th', '', u)); });
      t.appendChild(tr);
    }
    function row(label, codes) {
      var tr = document.createElement('tr');
      tr.appendChild(el('th', 'row', label));
      codes.split('').forEach(function (c) { tr.appendChild(el('td', 'c-' + c, CODE[c])); });
      t.appendChild(tr);
    }
    head('Hard');
    row('17+', ch.hard[17]);
    for (var h = 16; h >= 8; h--) row(String(h), ch.hard[h]);
    row('5\u20137', ch.hard[7]);
    head('Soft');
    for (var s = 20; s >= 13; s--) row('A,' + (s - 11), ch.soft[s]);
    head('Pairs');
    row('A,A', ch.pair.A);
    row('10s', 'SSSSSSSSSS');
    ['9', '8', '7', '6'].forEach(function (p) { row(p + ',' + p, ch.pair[p]); });
    row('5,5', ch.hard[10]);
    ['4', '3', '2'].forEach(function (p) { row(p + ',' + p, ch.pair[p]); });
    box.textContent = '';
    box.appendChild(t);
  }

  // ===================================================================
  // Menu
  // ===================================================================
  function openMenu() {
    renderMenu();
    if (Save) Save.refreshPanels();
    setText($('bj-diag'), shell.diag());
    $('bj-menu').hidden = false;
    $('bj-sheet-body').scrollTop = 0;
  }
  function closeMenu() { $('bj-menu').hidden = true; shell.heal(); }

  function renderMenu() {
    var sb = $('bj-sound');
    sb.textContent = 'Sound: ' + (shell.soundOn() ? 'On' : 'Off');
    sb.setAttribute('aria-pressed', shell.soundOn() ? 'true' : 'false');
    document.querySelectorAll('#bj-coach-seg button').forEach(function (b) {
      b.setAttribute('aria-pressed', (b.dataset.v === 'on') === ui.coach ? 'true' : 'false');
    });
    document.querySelectorAll('#bj-count-seg button').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.v === ui.count ? 'true' : 'false');
    });
    var bits = [];
    if (ui.plays.n) bits.push('plays ' + ui.plays.ok + '/' + ui.plays.n + ' (' + Math.round(ui.plays.ok / ui.plays.n * 100) + '%)');
    if (ui.quiz.n) bits.push('counts ' + ui.quiz.ok + '/' + ui.quiz.n);
    setText($('bj-train-stats'), bits.join(' \u00b7 '));
    renderChart();
    var decks = game.rules.decks, locked = game.inRound();
    document.querySelectorAll('#bj-decks button').forEach(function (b) {
      var on = parseInt(b.dataset.n, 10) === decks;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.disabled = locked && !on;
    });
    setText($('bj-decks-note'), locked ? 'finish the hand to change' : '');
    setText($('bj-shoe-rule'), DECK_WORD[decks] + ', shuffled when about ' +
      (decks === 1 ? 'half the deck' : decks === 2 ? 'a third of the cards' : 'a quarter of the shoe') + ' is left');
    var total = 0;
    ui.log.forEach(function (r) { total += r.net; });
    setText($('bj-stats'), ui.log.length ? (total > 0 ? '+' + money(total) : total < 0 ? money(total) : 'even') : '');
    var list = $('bj-log');
    list.textContent = '';
    if (!ui.log.length) { list.appendChild(el('li', 'empty', 'No hands yet.')); return; }
    ui.log.slice(0, 50).forEach(function (r) {
      var li = el('li');
      var top = el('div', 'rl-top');
      top.appendChild(el('span', 'rl-n', '#' + r.n));
      top.appendChild(el('span', 'rl-out', 'Dealer ' + r.dealer));
      top.appendChild(el('span', 'rl-net' + (r.net > 0 ? ' pos' : r.net < 0 ? ' neg' : ''),
        r.net > 0 ? '+' + money(r.net) : r.net < 0 ? money(r.net) : '—'));
      li.appendChild(top);
      var det = el('div', 'rl-det');
      r.items.forEach(function (it, i) {
        det.appendChild(el('span', it.c, it.t));
        if (i < r.items.length - 1) det.appendChild(document.createElement('br'));
      });
      li.appendChild(det);
      list.appendChild(li);
    });
  }

  function onDecks(n) {
    var r = game.setDecks(n);
    if (!r.success) { toast(r.message, 'warn'); return; }
    try { localStorage.setItem(STORE_DECKS, String(n)); } catch (e) { /* ignore */ }
    saveSoon();
    if (r.changed) {
      shell.play('card');
      ui.seen = {}; ui.stamped = {}; ui.holeBack = 0;
      ui.quiz.guess = 0;
      render();
      toast(DECK_WORD[n] + ' \u2014 shuffled and ready.', 'good');
    }
    renderMenu();
  }

  function newGame() {
    ui.timers.forEach(clearTimeout);
    ui.timers = [];
    ui.ins = null;
    ui.advice = null;
    ui.plays = { n: 0, ok: 0 };
    ui.quiz = { n: 0, ok: 0, guess: 0 };
    $('bj-ins').hidden = true;
    $('bj-coach').hidden = true;
    $('bj-quiz').hidden = true;
    closeMenu();
    game.reset();
    ui.busy = false;
    ui.seen = {};
    ui.stamped = {};
    ui.holeBack = 0;
    ui.log = [];
    ui.resume = false;
    render();
    if (Save) Save.save();
    toast('New game — ' + money(game.getBalance()) + ' credit.', 'good');
  }

  // ===================================================================
  // Saved games
  // ===================================================================
  /** Restore a saved table. Cards already on it are shown as they lie, not dealt in again. */
  function restoreTable(snap) {
    if (!snap || !game.restore(snap)) return false;
    var st = game.getState();
    ui.seen = {}; ui.stamped = {}; ui.holeBack = 0;
    st.hands.forEach(function (h) {
      h.cards.forEach(function (c) { ui.seen[c.id] = 1; });
      if (h.result) ui.stamped[h.cards[0].id] = 1;
    });
    st.dealer.cards.forEach(function (c) { ui.seen[c.id] = 1; if (c.hidden) ui.holeBack = c.id; });
    // a hand in progress carries on (insurance offer, peek, dealer) once the table is in view
    ui.resume = game.inRound();
    return true;
  }

  /** Carry on a restored hand, or just unlock the table. */
  function resume() {
    if (!ui.resume) return;
    ui.resume = false;
    ui.busy = false;
    proceed(render());
  }

  /** Whether a save from elsewhere may replace the table right now. */
  function canApply() {
    // not while cards move or the dealer plays; the insurance offer may be replaced
    return !ui.busy || (!$('bj-ins').hidden && game.getPhase() === 'insurance');
  }

  /** A newer save arrived from another device while this page is open. */
  function applySaved(snap, prefs) {
    if (prefs) {
      if (typeof prefs.coach === 'boolean') ui.coach = prefs.coach;
      if (prefs.count === 'off' || prefs.count === 'show' || prefs.count === 'quiz') ui.count = prefs.count;
    }
    if (snap) {
      ui.timers.forEach(clearTimeout);
      ui.timers = [];
      ui.ins = null;
      ui.advice = null;
      $('bj-ins').hidden = true;
      $('bj-coach').hidden = true;
      $('bj-quiz').hidden = true;
      ui.busy = false;
      if (restoreTable(snap)) {
        if (ui.count === 'quiz') ui.quiz.guess = game.getCount().running;
        if (visible()) { resume(); return; }
      }
    }
    if (visible()) render();
    else renderControls();
    if (!$('bj-menu').hidden) renderMenu();
  }

  // ===================================================================
  // Switching tables
  // ===================================================================
  function show(which) {
    var bj = which === 'bj';
    $('menu').hidden = true;
    $('bj-menu').hidden = true;
    $('app').hidden = bj;
    dom.root.hidden = !bj;
    try { localStorage.setItem(STORE_GAME, bj ? 'bj' : 'craps'); } catch (e) { /* ignore */ }
    shell.heal();
    if (bj) {
      ui.fit = {};
      if (ui.resume) resume();
      else render();
    } else shell.refresh();
    saveSoon();
  }

  // ===================================================================
  // Boot
  // ===================================================================
  function init() {
    shell = window.CasinoShell;
    if (!shell || typeof BlackjackGame === 'undefined') return;
    money = shell.money;
    var decks = Save ? Save.pref('decks') : undefined;
    if (typeof decks !== 'number') {
      try { decks = parseInt(localStorage.getItem(STORE_DECKS), 10); } catch (e) { /* ignore */ }
    }
    if ((window.BlackjackDecks || []).indexOf(decks) === -1) decks = 6;
    game = new BlackjackGame(shell.startBankroll, { seats: SEATS, decks: decks });
    dom.root = $('bj');
    dom.credit = $('bj-credit');
    dom.bet = $('bj-bet');
    dom.win = $('bj-win');
    dom.shoe = $('bj-shoe');
    try {
      var sc = Save ? Save.pref('coach') : undefined;
      ui.coach = typeof sc === 'boolean' ? sc : localStorage.getItem(STORE_COACH) === '1';
      var cm = Save ? Save.pref('count') : undefined;
      if (cm !== 'off' && cm !== 'show' && cm !== 'quiz') cm = localStorage.getItem(STORE_COUNT);
      if (cm === 'show' || cm === 'quiz') ui.count = cm;
    } catch (e) { /* ignore */ }
    dom.hudCoach = $('bj-hud-coach');
    dom.hudCount = $('bj-hud-count');
    dom.felt = $('bj-felt');
    dom.dealer = document.querySelector('#bj-felt .bj-dealer');
    dom.dcards = $('bj-dcards');
    dom.dtot = $('bj-dtot');
    dom.msg = $('bj-msg');
    dom.toasts = $('bj-toasts');
    dom.betRow = $('bj-bet-ctl');
    dom.playRow = $('bj-play-ctl');
    dom.hit = $('bj-hit');
    dom.stand = $('bj-stand');
    dom.dbl = $('bj-double');
    dom.split = $('bj-split');
    dom.surrender = $('bj-surrender');
    dom.deal = $('bj-deal');
    dom.repeat = $('bj-repeat');
    dom.undo = $('bj-undo');
    dom.clear = $('bj-clear');

    dom.seats = [];
    var wrap = $('bj-seats');
    dom.seatsWrap = wrap;
    for (var i = 0; i < SEATS; i++) {
      (function (i) {
        var seat = el('div', 'bj-seat');
        var hands = el('div', 'bj-hands');
        var spot = el('button', 'bj-spot');
        spot.type = 'button';
        var ring = el('span', 'bj-ring', 'Bet');
        var amt = el('span', 'bj-amt');
        spot.appendChild(ring);
        spot.appendChild(amt);
        seat.appendChild(hands);
        seat.appendChild(spot);
        seat.addEventListener('click', function () { onSeat(i); });
        wrap.appendChild(seat);
        dom.seats.push({ el: spot, seat: seat, hands: hands, ring: ring, amt: amt, sig: 'a0' });
      })(i);
    }

    dom.tchips = [];
    document.querySelectorAll('#bj-tray .tchip').forEach(function (t) {
      dom.tchips.push({ el: t, v: parseInt(t.dataset.v, 10) });
      t.addEventListener('click', onChip);
    });

    dom.deal.addEventListener('click', onDeal);
    dom.repeat.addEventListener('click', onRepeat);
    dom.undo.addEventListener('click', onUndo);
    dom.clear.addEventListener('click', onClear);
    dom.hit.addEventListener('click', function () { play('hit'); });
    dom.stand.addEventListener('click', function () { play('stand'); });
    dom.dbl.addEventListener('click', function () { play('double'); });
    dom.split.addEventListener('click', function () { play('split'); });
    dom.surrender.addEventListener('click', function () { play('surrender'); });

    $('bj-ins-no').addEventListener('click', function () { answerInsurance(false); });
    $('bj-ins-yes').addEventListener('click', function () { answerInsurance(true); });

    $('bj-menu-btn').addEventListener('click', openMenu);
    $('bj-menu-close').addEventListener('click', closeMenu);
    $('bj-menu').addEventListener('click', function (e) { if (e.target === $('bj-menu')) closeMenu(); });
    $('bj-sound').addEventListener('click', function (e) { shell.toggleSound(e); renderMenu(); });
    $('bj-newgame').addEventListener('click', function () {
      shell.confirm('New game?', 'This clears the blackjack table and resets its credit to ' + money(shell.startBankroll) + '.', 'New Game', newGame);
    });
    document.querySelectorAll('#bj-decks button').forEach(function (b) {
      b.addEventListener('click', function () { onDecks(parseInt(b.dataset.n, 10)); });
    });
    document.querySelectorAll('#bj-coach-seg button').forEach(function (b) {
      b.addEventListener('click', function () { setCoach(b.dataset.v === 'on'); });
    });
    document.querySelectorAll('#bj-count-seg button').forEach(function (b) {
      b.addEventListener('click', function () { setCount(b.dataset.v); });
    });
    $('bj-coach-keep').addEventListener('click', function () { closeCoach(false); });
    $('bj-coach-book').addEventListener('click', function () { closeCoach(true); });
    $('bj-quiz-down').addEventListener('click', function () { stepQuiz(-1); });
    $('bj-quiz-up').addEventListener('click', function () { stepQuiz(1); });
    $('bj-quiz-skip').addEventListener('click', function () { closeQuiz(false); });
    $('bj-quiz-check').addEventListener('click', function () { closeQuiz(true); });
    $('btn-to-craps').addEventListener('click', function () { show('craps'); });
    $('btn-to-bj').addEventListener('click', function () { show('bj'); });

    document.addEventListener('keydown', function (e) {
      if (!visible()) return;
      if (e.key === 'Escape') { if (!$('bj-menu').hidden) closeMenu(); return; }
      if (!$('bj-menu').hidden || !$('bj-ins').hidden || !$('dialog').hidden || !$('bj-coach').hidden || !$('bj-quiz').hidden) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      var k = (e.key || '').toLowerCase();
      if (k === 'h') play('hit');
      else if (k === 's') play('stand');
      else if (k === 'd') play('double');
      else if (k === 'p') play('split');
      else if (k === 'enter' && !(e.target && e.target.tagName === 'BUTTON')) onDeal();
    });

    function onViewportChange() {
      if (!visible()) return;
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { fitMeters(true); fitTable(); });
      });
    }
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);

    if (Save) {
      restoreTable(Save.section('bj'));
      if (ui.count === 'quiz') ui.quiz.guess = game.getCount().running;
      Save.register('bj', {
        snapshot: function () { return game.snapshot(); },
        prefs: function () {
          return { game: visible() ? 'bj' : 'craps', decks: game.rules.decks, coach: ui.coach, count: ui.count };
        },
        canApply: canApply,
        apply: applySaved,
        toast: toast,
        visible: visible,
      });
      Save.mountPanel($('bj-save-panel'), { toast: toast, confirm: shell.confirm, close: closeMenu });
    }

    // loaded on demand: app.js says which table is showing right now
    var last = window.CasinoBoot || (Save ? Save.pref('game') : undefined);
    if (last !== 'bj' && last !== 'craps') {
      try { last = localStorage.getItem(STORE_GAME); } catch (e) { /* ignore */ }
    }
    if (last === 'bj') show('bj');

    window.CasinoBlackjack = { show: show };

    if (shell.debug) {
      window.__bj = {
        game: game,
        render: render,
        show: show,
        deal: onDeal,
        play: play,
        seat: onSeat,
        insurance: answerInsurance,
        isBusy: function () { return ui.busy; },
        setCoach: setCoach,
        setCount: setCount,
      };
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
