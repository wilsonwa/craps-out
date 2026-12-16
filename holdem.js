/* =====================================================================
 * Texas Hold'em table UI (hub game "holdem"). Rules and the computer
 * players live in holdem-engine.js; this file draws the oval table, runs
 * the pace of a hand (bots think, streets are dealt, the showdown is
 * shown) and wires the action bar, the coach and the menu.
 *
 * Sections: helpers · build · layout · render · hand flow · actions ·
 *           coach · menu · saving · controller
 * ===================================================================== */
(function () {
  'use strict';

  window.CasinoHub.define('holdem', function (ctx) {
    var shell = ctx.shell, money = ctx.money, root = ctx.root;
    var Eval = window.HoldemEval;
    var STORE = { coach: 'craps.holdem.coach', fast: 'craps.holdem.fast', auto: 'craps.holdem.auto' };
    var SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
    var SUIT_NAME = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
    var RANK_NAME = { T: '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };
    // where the seats sit, as % of the felt: slot 0 is you, then clockwise
    var SLOTS = {
      tall: [[50, 85], [12, 63], [12, 28], [50, 11.5], [88, 28], [88, 63]],
      wide: [[50, 83], [13.5, 68], [13.5, 26], [50, 15], [86.5, 26], [86.5, 68]],
    };
    var USE = { 2: [0, 3], 3: [0, 2, 4], 4: [0, 2, 3, 4], 5: [0, 1, 2, 4, 5], 6: [0, 1, 2, 3, 4, 5] };
    var MID = [50, 46];

    function pref(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v === '1'; } catch (e) { return d; } }
    function setPref(k, v) { try { localStorage.setItem(k, v ? '1' : '0'); } catch (e) { /* ignore */ } }

    var game = new HoldemGame({ bankroll: shell.startBankroll });
    if (ctx.saved) { try { game.restore(ctx.saved); } catch (e) { /* a bad save: start fresh */ } }

    var ui = {
      timers: [],
      coach: pref(STORE.coach, false),
      fast: pref(STORE.fast, false),
      auto: pref(STORE.auto, false),
      seen: {},          // cards already on the table (new ones are dealt in)
      raiseTo: 0,        // the amount on the slider (dollars)
      raiseKey: '',      // which decision the slider belongs to
      advice: null, adviceKey: '',
      history: [],
      logged: 0,         // the hand number already written to the history
      wide: false,
      rig: null,
      sounded: '',
    };
    var dom = {};

    // ===================================================================
    // Helpers
    // ===================================================================
    function el(tag, cls, text) {
      var e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    }
    function btn(cls, text) { var b = el('button', cls, text); b.type = 'button'; return b; }
    function setText(n, t) { if (n.textContent !== t) n.textContent = t; }
    function still() { return shell.reduceMotion && shell.reduceMotion.matches; }
    function later(ms, fn) {
      var id = setTimeout(function () {
        var k = ui.timers.indexOf(id);
        if (k !== -1) ui.timers.splice(k, 1);
        fn();
      }, ms);
      ui.timers.push(id);
    }
    function stopTimers() { ui.timers.forEach(clearTimeout); ui.timers = []; }
    function signed(n) { return n > 0 ? '+' + money(n) : n < 0 ? money(n) : '$0'; }
    function cardText(c) { return (RANK_NAME[c.charAt(0)] || c.charAt(0)) + SUIT[c.charAt(1)]; }

    function cardEl(c, key, cls) {
      var e = el('span', 'holdem-card' + (cls ? ' ' + cls : ''));
      if (!c) {
        e.className += ' back';
        e.setAttribute('aria-label', 'Face-down card');
      } else {
        var r = c.charAt(0), s = c.charAt(1);
        if (s === 'h' || s === 'd') e.className += ' red';
        if (r === 'T') e.className += ' ten';
        var g = SUIT[s] + '︎';
        e.appendChild(el('b', '', RANK_NAME[r] || r));
        e.appendChild(el('i', '', g));
        e.appendChild(el('em', '', g));
        e.setAttribute('aria-label', (RANK_NAME[r] || r) + ' of ' + SUIT_NAME[s]);
      }
      if (key && !ui.seen[key]) {
        ui.seen[key] = 1;
        if (!still()) e.className += ' in';
        ui.newCards = true;
      }
      return e;
    }

    function chipEl(amount) {
      var c = el('span', 'chip ' + shell.chipClass(amount));
      c.appendChild(el('b', '', ''));
      return c;
    }

    // ===================================================================
    // Build
    // ===================================================================
    function build() {
      root.classList.add('holdem');
      var m = el('header', 'meters');
      m.setAttribute('aria-label', 'Meters');
      function meter(cls, lbl) {
        var d = el('div', 'meter ' + cls);
        d.appendChild(el('span', 'm-lbl', lbl));
        var v = el('span', 'm-val', '');
        d.appendChild(v);
        m.appendChild(d);
        return v;
      }
      dom.credit = meter('m-credit', 'Credit');
      dom.stack = meter('m-bet', 'Stack');
      dom.win = meter('m-win', 'Win');
      dom.win.setAttribute('aria-live', 'polite');
      dom.blinds = meter('m-point', 'Blinds');
      var mb = btn('menu-btn');
      mb.setAttribute('aria-label', 'Open menu');
      mb.setAttribute('aria-haspopup', 'dialog');
      mb.appendChild(el('span')); mb.appendChild(el('span')); mb.appendChild(el('span'));
      m.appendChild(mb);
      root.appendChild(m);

      var felt = dom.felt = el('main', 'holdem-felt');
      felt.setAttribute('aria-label', 'Poker table');
      dom.oval = el('div', 'holdem-oval');
      felt.appendChild(dom.oval);
      var center = dom.center = el('div', 'holdem-center');
      dom.pot = el('div', 'holdem-pot', '');
      dom.board = el('div', 'holdem-board');
      dom.board.setAttribute('aria-label', 'Community cards');
      dom.msg = el('div', 'holdem-msg', '');
      dom.msg.setAttribute('aria-live', 'polite');
      center.appendChild(dom.pot);
      center.appendChild(dom.board);
      center.appendChild(dom.msg);
      felt.appendChild(center);
      dom.dealer = el('span', 'holdem-dealer', 'D');
      dom.dealer.setAttribute('aria-label', 'Dealer button');
      felt.appendChild(dom.dealer);
      dom.seatBox = el('div', 'holdem-seats');
      felt.appendChild(dom.seatBox);
      root.appendChild(felt);

      // ----- the action bar -----
      var c = dom.controls = el('section', 'game-controls holdem-controls');
      c.setAttribute('aria-label', 'Actions');
      dom.coach = el('div', 'holdem-coach');
      dom.coach.setAttribute('aria-live', 'polite');
      dom.coach1 = el('div', 'hc-1');
      dom.coach2 = el('div', 'hc-2');
      dom.coach.appendChild(dom.coach1);
      dom.coach.appendChild(dom.coach2);
      c.appendChild(dom.coach);

      dom.sizer = el('div', 'holdem-sizer');
      dom.quick = el('div', 'holdem-quick');
      dom.q = {};
      [['min', 'Min'], ['half', '½ Pot'], ['threeQ', '¾ Pot'], ['full', 'Pot'], ['max', 'All-in']].forEach(function (p) {
        var b = btn('ctl', p[1]);
        b.dataset.k = p[0];
        b.addEventListener('click', function () { quick(p[0]); });
        dom.q[p[0]] = b;
        dom.quick.appendChild(b);
      });
      dom.sizer.appendChild(dom.quick);
      var row = el('div', 'holdem-slide');
      dom.minus = btn('ctl holdem-step', '−');
      dom.minus.setAttribute('aria-label', 'Less');
      dom.range = el('input');
      dom.range.type = 'range';
      dom.range.min = '0'; dom.range.max = '1000'; dom.range.step = '1';
      dom.range.setAttribute('aria-label', 'Bet amount');
      dom.plus = btn('ctl holdem-step', '+');
      dom.plus.setAttribute('aria-label', 'More');
      dom.readout = el('output', 'holdem-readout', '');
      row.appendChild(dom.minus);
      row.appendChild(dom.range);
      row.appendChild(dom.plus);
      row.appendChild(dom.readout);
      dom.sizer.appendChild(row);
      c.appendChild(dom.sizer);

      dom.acts = el('div', 'holdem-acts');
      function act(cls) {
        var b = btn('ctl holdem-act ' + cls);
        var v = el('span', 'hv', ''), a = el('span', 'ha', '');
        b.appendChild(v); b.appendChild(a);
        b._v = v; b._a = a;
        dom.acts.appendChild(b);
        return b;
      }
      dom.fold = act('fold');
      dom.call = act('call');
      dom.raise = act('raise');
      c.appendChild(dom.acts);

      dom.between = el('div', 'holdem-between');
      dom.rebuyBtn = btn('ctl holdem-rebuy', 'Rebuy');
      dom.deal = btn('roll holdem-deal', 'Deal');
      dom.between.appendChild(dom.rebuyBtn);
      dom.between.appendChild(dom.deal);
      c.appendChild(dom.between);
      root.appendChild(c);

      // ----- wiring -----
      mb.addEventListener('click', function () { menu.open(); });
      dom.fold.addEventListener('click', function () { human({ type: 'fold' }); });
      dom.call.addEventListener('click', function () {
        var L = game.legal(0);
        if (L) human({ type: L.toCall > 0 ? 'call' : 'check' });
      });
      dom.raise.addEventListener('click', function () {
        var L = game.legal(0);
        if (L && L.canRaise) human({ type: 'raise', to: ui.raiseTo });
      });
      dom.range.addEventListener('input', function () {
        var L = game.legal(0);
        if (!L || !L.canRaise) return;
        ui.raiseTo = fromSlider(L, parseInt(dom.range.value, 10));
        renderSizer(L);
      });
      dom.minus.addEventListener('click', function () { nudge(-1); });
      dom.plus.addEventListener('click', function () { nudge(1); });
      dom.deal.addEventListener('click', onDeal);
      dom.rebuyBtn.addEventListener('click', onRebuy);

      if (window.ResizeObserver) new ResizeObserver(function () { layout(); }).observe(felt);
      else window.addEventListener('resize', layout);
    }

    // ===================================================================
    // Layout: seats around the oval, card sizes from the room there is
    // ===================================================================
    function layout() {
      var W = dom.felt.clientWidth, H = dom.felt.clientHeight;
      if (!W || !H) return;
      var wide = W > H * 1.15;
      if (wide !== ui.wide) { ui.wide = wide; dom.felt.classList.toggle('wide', wide); }
      var bw = Math.max(26, Math.min(W * 0.118, H * (wide ? 0.12 : 0.088), 64));
      var sw = Math.max(18, Math.min(bw * 0.62, 34));
      var hw = Math.max(30, Math.min(wide ? bw * 1.08 : bw * 1.28, H * (wide ? 0.15 : 0.115), 72));
      var pw = Math.max(66, Math.min(W * (wide ? 0.15 : 0.22), 112));
      dom.felt.style.setProperty('--bw', bw.toFixed(1) + 'px');
      dom.felt.style.setProperty('--sw', sw.toFixed(1) + 'px');
      dom.felt.style.setProperty('--hw', hw.toFixed(1) + 'px');
      dom.felt.style.setProperty('--pw', pw.toFixed(1) + 'px');
      place();
      if (W !== ui.feltW || H !== ui.feltH) { ui.feltW = W; ui.feltH = H; fitMeters(); }
    }

    function slotOf(i, n) {
      var s = SLOTS[ui.wide ? 'wide' : 'tall'];
      return s[USE[n][i]];
    }
    function lerp(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }

    /** Positions seats, bets and the button (percent of the felt). */
    function place() {
      var st = game.getState(), n = st.seatsCount;
      var seats = dom.seatBox.children;
      for (var i = 0; i < seats.length; i++) {
        var p = slotOf(i, n);
        if (i === 0) p = heroSlot(seats[0], p);
        seats[i].style.left = p[0] + '%';
        seats[i].style.top = p[1] + '%';
        var bet = dom.bets[i];
        // on a tall table the lower side seats aim their chips a little low, clear of the message under the board
        var bp = i === 0 ? [50, ui.wide ? 63 : 67] : lerp(p, !ui.wide && p[1] > MID[1] ? [MID[0], 58] : MID, ui.wide ? 0.33 : 0.42);
        // the seat straight across from you puts its chips beside it (wide) or under it (tall), not on the board
        if (USE[n][i] === 3) bp = ui.wide ? [36, 16] : [50, 22];
        bet.style.left = bp[0] + '%';
        bet.style.top = bp[1] + '%';
      }
      // no button on the empty table: it appears with the first hand
      var b = st.handNo ? st.button : -1;
      if (b === 0 && placeHeroButton()) dom.dealer.hidden = false;
      else if (b >= 0 && b < n) {
        // beside your plate, beside the seat across, or just inside a side seat (away from its bet)
        var q = slotOf(b, n), top = USE[n][b] === 3, d = lerp(q, MID, b === 0 || top ? 0 : 0.1);
        var side = q[0] < 50 ? 1 : q[0] > 50 ? -1 : 1;
        var dx = b === 0 ? (ui.wide ? 15 : 30) : top ? (ui.wide ? 11 : 17) : 0;
        var dy = b === 0 ? (ui.wide ? 0 : 3) : top ? 1 : (q[1] < 50 ? 12 : -12);
        dom.dealer.style.left = (d[0] + side * dx) + '%';
        dom.dealer.style.top = (d[1] + dy) + '%';
        dom.dealer.hidden = false;
      } else dom.dealer.hidden = true;
    }

    /** Your seat lifts off the bottom edge when the felt is short, so the tag under your plate is never cut off. */
    function heroSlot(S, p) {
      var H = dom.felt.clientHeight, h = S.offsetHeight;
      if (!H || !h) return p;
      var room = 22;   // the tag under the plate
      var y = Math.min(p[1] / 100 * H, H - h / 2 - room);
      return [p[0], y / H * 100];
    }

    /** Your button sits just right of your name plate, measured, so it never covers your stack. */
    function placeHeroButton() {
      var S = dom.seats && dom.seats[0], plate = S && S.querySelector('.holdem-plate');
      if (!plate) return false;
      var f = dom.felt.getBoundingClientRect(), r = plate.getBoundingClientRect();
      if (!f.width || !r.width) return false;
      var d = dom.dealer.offsetWidth || 20;
      var x = Math.min(r.right - f.left + d / 2 + 5, f.width - d / 2 - 2);
      var y = r.top - f.top + r.height / 2;
      dom.dealer.style.left = (x / f.width * 100) + '%';
      dom.dealer.style.top = (y / f.height * 100) + '%';
      return true;
    }

    // ===================================================================
    // Render
    // ===================================================================
    function render() {
      var st = game.getState();
      ui.newCards = false;
      buildSeats(st);
      renderSeats(st);
      renderCenter(st);
      renderMeters(st);
      renderControls(st);
      layout();
      if (ui.newCards) shell.play('card');
      if (menu.isOpen()) renderMenu();
      return st;
    }

    function buildSeats(st) {
      var n = st.seatsCount;
      if (dom.seatBox.children.length === n && dom.bets) return;
      dom.seatBox.textContent = '';
      if (dom.bets) dom.bets.forEach(function (b) { if (b.parentNode) b.parentNode.removeChild(b); });
      dom.seats = [];
      dom.bets = [];
      for (var i = 0; i < n; i++) {
        var s = el('div', 'holdem-seat' + (i === 0 ? ' hero' : ''));
        s._cards = el('div', 'holdem-hole');
        var plate = el('div', 'holdem-plate');
        s._ava = el('span', 'holdem-ava', '');
        s._ava.setAttribute('aria-hidden', 'true');
        var txt = el('span', 'holdem-who');
        s._name = el('span', 'holdem-name', '');
        s._stack = el('span', 'holdem-stack', '');
        txt.appendChild(s._name);
        txt.appendChild(s._stack);
        plate.appendChild(s._ava);
        plate.appendChild(txt);
        s._tag = el('span', 'holdem-tag', '');
        s.appendChild(s._cards);
        s.appendChild(plate);
        s.appendChild(s._tag);
        dom.seatBox.appendChild(s);
        dom.seats.push(s);
        var b = el('div', 'holdem-bet');
        b._chip = el('span', 'holdem-chipslot');
        b._amt = el('span', 'holdem-amt', '');
        b.appendChild(b._chip);
        b.appendChild(b._amt);
        dom.felt.insertBefore(b, dom.dealer);
        dom.bets.push(b);
      }
    }

    /** The five cards that won the main pot (to light them up). */
    function winningCards(st) {
      var out = {};
      if (!st.result || !st.result.showdown) return out;
      var p = st.result.pots[0];
      p.winners.forEach(function (w) {
        Eval.best5(st.seats[w].hole.concat(st.board)).forEach(function (c) { out[c] = 1; });
      });
      return out;
    }

    function renderSeats(st) {
      var done = st.phase === 'done', hn = st.handNo;
      var lit = winningCards(st), anyLit = !!Object.keys(lit).length;
      var winners = {};
      if (st.result) st.result.pots.forEach(function (p) { p.winners.forEach(function (w) { winners[w] = 1; }); });
      st.seats.forEach(function (s, i) {
        var S = dom.seats[i];
        setText(S._ava, s.glyph);
        setText(S._name, s.name);
        setText(S._stack, s.allIn && !done ? 'All-in' : money(s.stack));
        S.classList.toggle('turn', st.phase === 'betting' && st.toAct === i);
        S.classList.toggle('thinking', st.phase === 'betting' && st.toAct === i && !s.human);
        S.classList.toggle('folded', s.inHand && s.folded);
        S.classList.toggle('won', done && !!winners[i]);
        S.setAttribute('aria-label', s.name + (s.human ? '' : ', ' + s.personaLabel) + ', ' + money(s.stack) +
          (s.folded ? ', folded' : '') + (st.toAct === i ? ', to act' : ''));
        // hole cards
        var box = S._cards;
        box.textContent = '';
        if (s.inHand && (!s.folded || s.human)) {
          var faceUp = s.human || s.show;
          s.hole.forEach(function (c, x) {
            var cls = anyLit && faceUp ? (lit[c] && winners[i] ? 'lit' : 'dim') : '';
            var key = hn + ':' + i + ':' + (faceUp ? c : x);
            // a bot's cards turning over at the showdown flip in place rather than being dealt again
            if (faceUp && !s.human && !ui.seen[key] && ui.seen[hn + ':' + i + ':' + x]) {
              ui.seen[key] = 1;
              if (!still()) cls += ' flip';
            }
            box.appendChild(cardEl(faceUp ? c : null, key, cls));
          });
          box.classList.toggle('up', faceUp && !s.human);
        }
        // the tag under the plate: last action, then the result
        var tag = '', tcls = '';
        if (done) {
          if (winners[i]) { tag = 'Won ' + money(s.won); tcls = 'win'; }
          else if (s.show && s.hand) { tag = s.hand.split(',')[0]; tcls = 'hand'; }
          else if (s.inHand && s.folded) { tag = 'Fold'; tcls = 'fold'; }
        } else if (s.last) {
          tag = s.last;
          tcls = s.last === 'Fold' ? 'fold' : s.last === 'All-in' ? 'allin' : s.last === 'Raise' || s.last === 'Bet' ? 'raise' : '';
        }
        setText(S._tag, tag);
        S._tag.className = 'holdem-tag' + (tcls ? ' ' + tcls : '');
        S._tag.hidden = !tag;
        // the bet in front of the seat
        var B = dom.bets[i];
        var amt = s.bet;
        if (amt > 0 && !done) {
          B.hidden = false;
          B._chip.textContent = '';
          B._chip.appendChild(chipEl(amt));
          setText(B._amt, money(amt));
        } else B.hidden = true;
      });
    }

    function renderCenter(st) {
      var done = st.phase === 'done';
      var lit = winningCards(st), anyLit = !!Object.keys(lit).length;
      // board: five places, the cards not out yet as faint outlines
      var b = dom.board;
      b.textContent = '';
      for (var k = 0; k < 5; k++) {
        var c = st.board[k];
        if (c) b.appendChild(cardEl(c, st.handNo + ':b:' + c, anyLit ? (lit[c] ? 'lit' : 'dim') : ''));
        else b.appendChild(el('span', 'holdem-card slot'));
      }
      // pot
      var pot = '';
      if (st.phase === 'betting' || st.phase === 'deal') {
        var pots = game.pots();
        pot = st.collected > 0 ? 'Pot ' + money(st.collected) : '';
        if (pots.length > 1 && st.phase === 'deal') pot = pots.map(function (p, x) { return (x ? 'Side ' : 'Main ') + money(p.amount); }).join(' · ');
      } else if (done && st.result) {
        pot = st.result.pots.length > 1
          ? st.result.pots.map(function (p, x) { return (x ? 'Side ' : 'Main ') + money(p.amount); }).join(' · ')
          : 'Pot ' + money(st.result.pots[0].amount);
      }
      setText(dom.pot, pot);
      dom.pot.hidden = !pot;
      // message
      var msg = '', cls = '';
      if (st.phase === 'idle') msg = st.handNo ? 'Ready for the next hand' : 'Press Deal to start';
      else if (st.phase === 'betting') {
        var who = st.seats[st.toAct];
        if (who.human) {
          var L = game.legal(0);
          msg = L && L.toCall > 0 ? 'Your turn — ' + money(L.toCall) + ' to call' : 'Your turn';
          cls = 'you';
        } else msg = who.name + ' is thinking…';
      } else if (st.phase === 'deal') {
        var live = st.seats.filter(function (s) { return s.inHand && !s.folded; });
        msg = live.length > 1 && live.every(function (s) { return s.show; }) ? 'All in — running it out' : '';
      } else if (done) {
        msg = resultLine(st);
        cls = st.net > 0 ? 'pos' : st.net < 0 ? 'neg' : '';
      }
      setText(dom.msg, msg);
      dom.msg.className = 'holdem-msg' + (cls ? ' ' + cls : '');
    }

    function resultLine(st) {
      var r = st.result;
      if (!r) return '';
      var p = r.pots[0];
      var names = p.winners.map(function (w) { return st.seats[w].human ? 'You' : st.seats[w].name; });
      var you = p.winners.length === 1 && st.seats[p.winners[0]].human;
      if (!r.showdown) return (you ? 'You win ' : names[0] + ' wins ') + money(p.amount);
      var verb = p.winners.length > 1 ? names.join(' & ') + ' split ' : (you ? 'You win ' : names[0] + ' wins ');
      var line = verb + money(p.amount) + ' — ' + p.hand;
      if (r.pots.length > 1) {
        line += '. Side: ' + r.pots.slice(1).map(function (q) {
          return q.winners.map(function (w) { return st.seats[w].human ? 'You' : st.seats[w].name; }).join(' & ') + ' ' + money(q.amount);
        }).join(', ');
      }
      return line;
    }

    function renderMeters(st) {
      setText(dom.credit, money(st.credit));
      setText(dom.stack, money(st.seats[0].stack));
      if (st.phase === 'done') {
        setText(dom.win, signed(st.net));
        dom.win.className = 'm-val ' + (st.net > 0 ? 'pos' : st.net < 0 ? 'neg' : 'zero');
      } else {
        setText(dom.win, '—');
        dom.win.className = 'm-val';
      }
      ui.blindsText = money(st.blinds.sb) + '/' + money(st.blinds.bb);
      fitMeters();
    }
    function fitMeters() {
      // the blinds meter is the narrowest: when "$50/$100" cannot fit even small, drop the second $
      if (ui.blindsText) setText(dom.blinds, ui.blindsText);
      [dom.credit, dom.stack, dom.win, dom.blinds].forEach(function (m) {
        m.style.fontSize = '';
        var room = m.clientWidth, need = m.scrollWidth;
        if (!room || need <= room) return;
        var base = parseFloat(getComputedStyle(m).fontSize) || 16;
        var size = Math.floor(base * room / need * 10) / 10;
        if (m === dom.blinds && size < 10.5 && ui.blindsText) {
          setText(m, ui.blindsText.replace('/$', '/'));
          need = m.scrollWidth;
          size = need <= room ? base : Math.floor(base * room / need * 10) / 10;
        }
        if (size < base) m.style.fontSize = Math.max(9, size) + 'px';
      });
    }

    // ----- the action bar -----
    function toSlider(L, amt) {
      if (L.maxTo <= L.minTo) return 1000;
      return Math.round(Math.sqrt((amt - L.minTo) / (L.maxTo - L.minTo)) * 1000);
    }
    function fromSlider(L, v) {
      if (v >= 1000) return L.maxTo;
      if (v <= 0) return L.minTo;
      var raw = L.minTo + (L.maxTo - L.minTo) * Math.pow(v / 1000, 2);
      var step = game.blinds().sb;
      var amt = Math.round(raw / step) * step;
      return Math.max(L.minTo, Math.min(L.maxTo, amt));
    }
    function quick(k) {
      var L = game.legal(0);
      if (!L || !L.canRaise) return;
      ui.raiseTo = k === 'min' ? L.minTo : k === 'max' ? L.maxTo : L[k];
      shell.play('tick');
      renderSizer(L);
    }
    function nudge(dir) {
      var L = game.legal(0);
      if (!L || !L.canRaise) return;
      var step = game.blinds().bb;
      var v = ui.raiseTo + dir * step;
      if (dir > 0 && v > L.maxTo) v = L.maxTo;
      ui.raiseTo = Math.max(L.minTo, Math.min(L.maxTo, Math.round(v / step) * step || v));
      if (ui.raiseTo < L.minTo) ui.raiseTo = L.minTo;
      renderSizer(L);
    }

    function renderSizer(L) {
      var on = !!L && L.canRaise;
      dom.range.disabled = !on;
      dom.minus.disabled = !on || ui.raiseTo <= L.minTo;
      dom.plus.disabled = !on || ui.raiseTo >= L.maxTo;
      Object.keys(dom.q).forEach(function (k) { dom.q[k].disabled = !on; });
      if (on) {
        dom.range.value = String(toSlider(L, ui.raiseTo));
        setText(dom.readout, money(ui.raiseTo));
        var all = ui.raiseTo >= L.maxTo;
        setText(dom.raise._v, all ? 'All-in' : L.currentBet > 0 ? 'Raise to' : 'Bet');
        setText(dom.raise._a, money(ui.raiseTo));
        dom.range.style.setProperty('--fill', (toSlider(L, ui.raiseTo) / 10) + '%');
      } else {
        setText(dom.readout, '');
        dom.range.style.setProperty('--fill', '0%');
      }
    }

    function renderControls(st) {
      st = st || game.getState();
      var mine = st.phase === 'betting' && st.seats[st.toAct].human;
      var between = st.phase === 'idle' || st.phase === 'done';
      dom.acts.hidden = between;
      dom.between.hidden = !between;
      dom.sizer.classList.toggle('off', between);
      var L = mine ? game.legal(0) : null;
      var hint = mine && ui.coach && ui.advice ? ui.advice.rec : '';
      if (L) {
        var key = st.handNo + ':' + st.street + ':' + (st.log ? st.log.length : 0);
        if (ui.raiseKey !== key) { ui.raiseKey = key; ui.raiseTo = L.minTo; }
        if (ui.raiseTo < L.minTo || ui.raiseTo > L.maxTo) ui.raiseTo = L.minTo;
        setText(dom.fold._v, 'Fold'); setText(dom.fold._a, '');
        dom.fold.disabled = L.toCall === 0;
        if (L.toCall > 0) {
          setText(dom.call._v, L.allInCall ? 'All-in' : 'Call');
          setText(dom.call._a, money(L.toCall));
        } else { setText(dom.call._v, 'Check'); setText(dom.call._a, ''); }
        dom.call.disabled = false;
        dom.raise.disabled = !L.canRaise;
        if (!L.canRaise) { setText(dom.raise._v, L.currentBet > 0 ? 'Raise' : 'Bet'); setText(dom.raise._a, ''); }
      } else {
        setText(dom.fold._v, 'Fold'); setText(dom.fold._a, '');
        setText(dom.call._v, 'Check'); setText(dom.call._a, '');
        setText(dom.raise._v, 'Bet'); setText(dom.raise._a, '');
        dom.fold.disabled = dom.call.disabled = dom.raise.disabled = true;
      }
      dom.fold.classList.toggle('hint', hint === 'fold');
      dom.call.classList.toggle('hint', hint === 'call' || hint === 'check');
      dom.raise.classList.toggle('hint', hint === 'raise' || hint === 'bet');
      renderSizer(L);
      renderCoach(st, mine);
      // between hands
      if (between) {
        var me = st.seats[0], add = game.rebuyAmount(), full = game.buyIn() / 100;
        dom.rebuyBtn.hidden = !(add > 0 && me.stack < full * 0.75);
        dom.rebuyBtn.textContent = 'Rebuy ' + money(add);
        if (game.isBroke()) dom.deal.textContent = 'New Game';
        else if (me.stack <= 0) dom.deal.textContent = 'Buy ' + money(add);
        else dom.deal.textContent = st.handNo ? 'Next Hand' : 'Deal';
        dom.rebuyBtn.hidden = dom.rebuyBtn.hidden || me.stack <= 0;
        dom.between.classList.toggle('two', !dom.rebuyBtn.hidden);
      }
    }

    // ===================================================================
    // Coach
    // ===================================================================
    function renderCoach(st, mine) {
      dom.coach.hidden = !ui.coach;
      if (!ui.coach) return;
      if (!mine) {
        ui.advice = null;
        setText(dom.coach1, 'Coach');
        setText(dom.coach2, st.phase === 'done' || st.phase === 'idle' ? 'Advice appears on your turn.' : 'Waiting for your turn…');
        dom.coach.className = 'holdem-coach idle';
        return;
      }
      var key = st.handNo + ':' + st.street + ':' + (st.log ? st.log.length : 0);
      if (ui.adviceKey !== key) {
        ui.adviceKey = key;
        // its own random numbers, so asking the coach never changes the cards or the bots
        ui.advice = game.advise(0, { rng: Math.random });
      }
      var a = ui.advice;
      if (!a) return;
      var bits = [a.made, Math.round(a.equity * 100) + '% vs ' + a.opponents];
      if (a.toCall > 0) bits.push('odds ' + Math.round(a.potOdds * 100) + '%');
      setText(dom.coach1, bits.join(' · '));
      setText(dom.coach2, a.rec.toUpperCase() + ': ' + a.why);
      dom.coach.className = 'holdem-coach rec-' + a.rec;
      // light the matching button
      dom.fold.classList.toggle('hint', a.rec === 'fold');
      dom.call.classList.toggle('hint', a.rec === 'call' || a.rec === 'check');
      dom.raise.classList.toggle('hint', a.rec === 'raise' || a.rec === 'bet');
    }

    // ===================================================================
    // Hand flow
    // ===================================================================
    function pace(kind) {
      if (kind === 'bot') return ui.fast ? 280 : 650 + Math.random() * 650;
      if (kind === 'street') return ui.fast ? 380 : 850;
      if (kind === 'runout') return ui.fast ? 700 : 1400;
      if (kind === 'auto') return ui.fast ? 1500 : 3200;
      return 500;
    }

    /** Carries the hand on: bots act, streets are dealt, the showdown is shown. */
    function loop() {
      stopTimers();
      if (!ctx.isVisible()) return;
      var st = game.getState();
      if (st.phase === 'betting') {
        if (st.seats[st.toAct].human) return;     // waiting on you
        later(pace('bot'), function () {
          var r = game.botAct();
          if (r.success) soundFor(r.type);
          render();
          loop();
        });
      } else if (st.phase === 'deal') {
        var runout = st.seats.filter(function (s) { return s.inHand && !s.folded && s.show; }).length > 1;
        later(pace(runout ? 'runout' : 'street'), function () {
          var r = game.step();
          var after = render();
          if (r.showdown || after.phase === 'done') handOver(after);
          loop();
        });
      } else if (st.phase === 'done') {
        handOver(st);
        if (ui.auto && !game.isBroke() && st.seats[0].stack > 0 && !menu.isOpen()) {
          later(pace('auto'), function () { if (!menu.isOpen()) onDeal(); else loop(); });
        }
      }
    }

    function soundFor(type) {
      if (type === 'call' || type === 'raise') shell.play('chip');
      else shell.play('tick');
    }

    /** Once per hand: sound, history, saving, out-of-chips prompts. */
    function handOver(st) {
      if (ui.logged === st.handNo) return;
      ui.logged = st.handNo;
      var me = st.seats[0];
      if (me.won > 0 && st.net > 0) shell.play(st.result && st.result.showdown ? 'win' : 'chip');
      else if (st.net < 0 && !me.folded) shell.play('lose');
      logHand(st);
      ctx.changed();
      if (game.isBroke()) {
        later(900, function () {
          shell.confirm('Out of credit', 'You have no chips and no credit left at the hold’em table. Start a new game with ' +
            money(shell.startBankroll) + '?', 'New Game', newGame);
        });
      } else if (me.stack <= 0) ctx.toast('Out of chips — buy back in to keep playing.', 'warn');
    }

    function logHand(st) {
      var me = st.seats[0];
      var out;
      if (!me.inHand) return;
      if (me.folded) out = 'Folded';
      else if (st.result && st.result.showdown && me.hand) out = me.hand;
      else out = me.won > 0 ? 'Everyone folded' : '';
      var det = [];
      if (st.board.length) det.push({ t: 'Board ' + st.board.map(cardText).join(' ') });
      if (st.result) st.result.pots.forEach(function (p, x) {
        var who = p.winners.map(function (w) { return st.seats[w].human ? 'You' : st.seats[w].name; }).join(' & ');
        var label = st.result.pots.length > 1 ? (x ? 'Side pot ' : 'Main pot ') : 'Pot ';
        det.push({ t: label + money(p.amount) + ' → ' + who + (p.hand ? ' (' + p.hand + ')' : ''), c: p.winners.indexOf(0) !== -1 ? 'w' : '' });
      });
      ui.history.unshift({ n: st.handNo, hole: me.hole.map(cardText).join(' '), out: out, net: st.net, det: det });
      if (ui.history.length > 40) ui.history.length = 40;
    }

    function onDeal() {
      stopTimers();
      if (game.isBroke()) {
        shell.confirm('Out of credit', 'Start a new game with ' + money(shell.startBankroll) + '?', 'New Game', newGame);
        return;
      }
      var st = game.getState();
      if (st.seats[0].stack <= 0) { onRebuy(); return; }
      var r = game.startHand(ui.rig || undefined);
      ui.rig = null;
      if (!r.success) { ctx.toast(r.message, 'warn'); render(); return; }
      ui.advice = null; ui.adviceKey = '';
      if (Object.keys(ui.seen).length > 400) ui.seen = {};
      shell.play('chip');
      render();
      loop();
    }

    function onRebuy() {
      var r = game.rebuy();
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      shell.play('chip');
      ctx.toast('Bought ' + money(r.amount) + ' in chips.', 'good');
      ctx.changed();
      render();
    }

    function human(a) {
      if (!game.isHumanTurn()) return;
      var r = game.act(0, a);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      soundFor(r.type);
      render();
      loop();
    }

    function newGame() {
      stopTimers();
      var n = game.seats.length, b = game.blindsIdx;
      game.reset({ seats: n, blinds: b });
      ui.history = [];
      ui.seen = {};
      ui.logged = 0;
      ui.advice = null;
      render();
      ctx.changed();
      ctx.toast('New game — ' + money(game.getCredit() + game.getState().seats[0].stack) + ' in credit and chips.', 'good');
    }

    // ===================================================================
    // Menu
    // ===================================================================
    var menu = ctx.menu({ title: 'Texas Hold’em', onNewGame: newGame });
    var mdom = {};

    function section(title) {
      var s = el('section', 'sheet-sec');
      s.appendChild(el('h3', '', title));
      menu.body.appendChild(s);
      return s;
    }
    function seg(parent, label, items, onPick) {
      var row = el('div', 'holdem-opt');
      row.appendChild(el('span', '', label));
      var g = el('div', 'holdem-seg');
      g.setAttribute('role', 'group');
      g.setAttribute('aria-label', label);
      items.forEach(function (it) {
        var b = btn('', it[1]);
        b.dataset.v = String(it[0]);
        b.addEventListener('click', function () { onPick(it[0]); });
        g.appendChild(b);
      });
      row.appendChild(g);
      parent.appendChild(row);
      return g;
    }
    function pressSeg(g, v, locked) {
      Array.prototype.forEach.call(g.children, function (b) {
        var on = b.dataset.v === String(v);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.disabled = !!locked && !on;
      });
    }

    function buildMenu() {
      var t = section('Table');
      mdom.seats = seg(t, 'Seats', [[2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6']], onSeats);
      mdom.blinds = seg(t, 'Blinds', HoldemGame.BLINDS.map(function (b, i) { return [i, money(b.sb) + '/' + money(b.bb)]; }), onBlinds);
      mdom.tableNote = el('p', 'muted small', '');
      t.appendChild(mdom.tableNote);

      var c = section('Your chips');
      mdom.chips = el('p', 'small', '');
      c.appendChild(mdom.chips);
      mdom.rebuy = btn('btn-sec holdem-wide', 'Rebuy');
      mdom.rebuy.addEventListener('click', function () { onRebuy(); renderMenu(); });
      c.appendChild(mdom.rebuy);

      var o = section('Options');
      mdom.coach = seg(o, 'Coach', [[0, 'Off'], [1, 'On']], function (v) { ui.coach = !!v; setPref(STORE.coach, ui.coach); ui.adviceKey = ''; renderMenu(); renderControls(); });
      mdom.fast = seg(o, 'Fast play', [[0, 'Off'], [1, 'On']], function (v) { ui.fast = !!v; setPref(STORE.fast, ui.fast); renderMenu(); });
      mdom.auto = seg(o, 'Auto-deal', [[0, 'Off'], [1, 'On']], function (v) { ui.auto = !!v; setPref(STORE.auto, ui.auto); renderMenu(); });
      o.appendChild(el('p', 'muted small', 'The coach shows, on your turn, your hand so far, your equity against the players still in (a quick simulation against random hands), the pot odds and a suggested play.'));

      var s = section('Session');
      mdom.stats = el('p', 'small', '');
      s.appendChild(mdom.stats);

      var h = section('Hand history');
      mdom.log = el('ul', 'roll-list');
      h.appendChild(mdom.log);

      var p = section('At the table');
      mdom.players = el('ul', 'roll-list holdem-players');
      p.appendChild(mdom.players);

      var r = section('Rules');
      [
        'No-limit Texas hold’em, a cash game against computer players. You buy in for 100 big blinds from your credit and can top up between hands.',
        'The button moves one seat each hand; the two players to its left post the small and big blind. Heads-up, the button posts the small blind and acts first before the flop.',
        'A bet or raise is at least the big blind, and a raise is at least the size of the last bet or raise. An all-in for less than a full raise does not reopen the betting for players who have already acted.',
        'Your best five cards from your two and the five on the board win. Tied hands split the pot; an odd chip goes to the first winner left of the button. Players all in for less play for side pots.',
        'There is no house edge: the house takes no rake, so your result is the skill of your play against the bots plus the luck of the cards.',
      ].forEach(function (x) { r.appendChild(el('p', 'small', x)); });
      var tbl = el('table', 'pay-table');
      [
        ['Royal flush', 'A K Q J 10, one suit'], ['Straight flush', 'Five in a row, one suit'], ['Four of a kind', 'Four cards of one rank'],
        ['Full house', 'Three of a kind and a pair'], ['Flush', 'Five of one suit'], ['Straight', 'Five in a row (A-2-3-4-5 is the lowest)'],
        ['Three of a kind', 'Three cards of one rank'], ['Two pair', 'Two different pairs'], ['Pair', 'Two cards of one rank'], ['High card', 'None of the above'],
      ].forEach(function (row) {
        var tr = el('tr');
        tr.appendChild(el('th', '', row[0]));
        tr.appendChild(el('td', '', row[1]));
        tbl.appendChild(tr);
      });
      r.appendChild(tbl);
      r.appendChild(el('p', 'muted small', 'Odds worth knowing: a pocket pair flops a set about 1 time in 8.5; a flush draw on the flop gets there by the river about 35% of the time, an open-ended straight draw about 31%. Call when your equity is more than the pot odds: the call divided by the pot after you call.'));

      menu.onOpen = renderMenu;
    }

    function renderMenu() {
      var st = game.getState(), locked = game.inHand();
      pressSeg(mdom.seats, st.seatsCount, locked);
      pressSeg(mdom.blinds, st.blindsIdx, locked);
      setText(mdom.tableNote, locked ? 'Finish the hand to change the table.' : 'Changing the blinds cashes out your stack and buys in again for 100 big blinds.');
      setText(mdom.chips, 'Stack ' + money(st.seats[0].stack) + ' · Credit ' + money(st.credit) + ' · Buy-in ' + money(game.buyIn() / 100));
      var add = game.rebuyAmount();
      mdom.rebuy.disabled = locked || add <= 0;
      mdom.rebuy.textContent = add > 0 ? 'Top up ' + money(add) : locked ? 'Rebuy between hands' : 'Stack is full';
      pressSeg(mdom.coach, ui.coach ? 1 : 0);
      pressSeg(mdom.fast, ui.fast ? 1 : 0);
      pressSeg(mdom.auto, ui.auto ? 1 : 0);
      var s = st.stats;
      setText(mdom.stats, 'Hands ' + s.hands + ' · Won ' + s.won + ' · Biggest pot ' + money(s.biggest) + ' · Net ' + signed(s.net));
      // history
      var list = mdom.log;
      list.textContent = '';
      if (!ui.history.length) list.appendChild(el('li', 'empty', 'No hands yet this session.'));
      ui.history.forEach(function (hh) {
        var li = el('li');
        var top = el('div', 'rl-top');
        top.appendChild(el('span', 'rl-n', '#' + hh.n));
        top.appendChild(el('span', 'rl-out', hh.hole + (hh.out ? ' · ' + hh.out : '')));
        top.appendChild(el('span', 'rl-net' + (hh.net > 0 ? ' pos' : hh.net < 0 ? ' neg' : ''), hh.net ? signed(hh.net) : '—'));
        li.appendChild(top);
        var det = el('div', 'rl-det');
        hh.det.forEach(function (d, i) {
          det.appendChild(el('span', d.c || '', d.t));
          if (i < hh.det.length - 1) det.appendChild(document.createElement('br'));
        });
        li.appendChild(det);
        list.appendChild(li);
      });
      // players
      mdom.players.textContent = '';
      st.seats.forEach(function (p) {
        if (p.human) return;
        var li = el('li');
        var top = el('div', 'rl-top');
        top.appendChild(el('span', 'rl-n', p.glyph));
        top.appendChild(el('span', 'rl-out', p.name + ' — ' + p.personaLabel.toLowerCase()));
        top.appendChild(el('span', 'rl-net', money(p.stack)));
        li.appendChild(top);
        mdom.players.appendChild(li);
      });
    }

    function onSeats(n) {
      var r = game.setSeats(n);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      if (r.changed) { ui.seen = {}; render(); ctx.changed(); ctx.toast(n === 2 ? 'Heads-up: you against one player.' : n + ' seats at the table.', 'good'); }
      renderMenu();
    }
    function onBlinds(i) {
      var r = game.setBlinds(i);
      if (!r.success) { ctx.toast(r.message, 'warn'); return; }
      if (r.changed) {
        var b = game.blinds();
        render();
        ctx.changed();
        ctx.toast('Blinds ' + money(b.sb) + '/' + money(b.bb) + ' — bought in for ' + money(game.getState().seats[0].stack) + '.', 'good');
      }
      renderMenu();
    }

    // ===================================================================
    // Boot
    // ===================================================================
    build();
    buildMenu();
    render();

    if (shell.debug) {
      window.__holdem = {
        game: game, render: render, loop: loop, ui: ui,
        /** rig the next hand: { holes: { 0: ['As','Ad'] }, board: [...] } */
        rig: function (r) { ui.rig = r; },
        deal: onDeal,
        setRng: function (fn) { game.rng = fn; },
        act: human,
      };
    }

    return {
      show: function () {
        ui.wide = null;
        render();
        loop();
      },
      hide: function () {
        stopTimers();
        menu.close();
      },
      snapshot: function () { return game.snapshot(); },
      apply: function (snap) {
        if (game.inHand()) return;
        stopTimers();
        if (game.restore(snap)) { ui.seen = {}; ui.logged = 0; }
        if (ctx.isVisible()) { render(); loop(); }
      },
      canApply: function () { return !game.inHand(); },
    };
  });
})();
