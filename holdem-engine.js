/* =====================================================================
 * Texas Hold'em engine: no-limit cash game, 2 to 6 seats, no DOM.
 *
 *   HoldemEval   the 7-card evaluator, hand names, Monte Carlo equity
 *   HoldemBot    the computer players' brain (personalities, preflop
 *                tiers, postflop equity + pot odds, sizing, bluffs)
 *   HoldemGame   the table: seats, button, blinds, betting rounds,
 *                side pots, showdown, snapshot / restore
 *
 * Cards are integers 0..51: rank = c >> 2 (0 = deuce .. 12 = ace),
 * suit = c & 3 (c d h s). As text they read 'As', 'Td', '7c'.
 *
 * Hand flow (phase):
 *   idle | done --startHand()--> betting --act()/botAct()--> ... -->
 *   deal (a betting round is over: step() deals the next street, or
 *   runs the showdown after the river) --> betting | deal | done
 *   A fold that leaves one player ends the hand at once (done).
 *
 * Money is held in whole cents; the public API speaks dollars. Bets are
 * whole dollars, so the "odd chip" of a split pot is one dollar.
 * ===================================================================== */
(function (root) {
  'use strict';

  var RANK_CH = '23456789TJQKA';
  var SUIT_CH = 'cdhs';
  var CAT = 0x100000;
  var CATS = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];
  var ONE = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
  var MANY = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

  function toCents(d) { return Math.round(d * 100); }
  function toDollars(c) { return c / 100; }
  var now = (typeof performance !== 'undefined' && performance && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  // ===================================================================
  // Cards
  // ===================================================================
  function parseCard(s) {
    if (typeof s === 'number') {
      if (s >= 0 && s < 52 && s === Math.floor(s)) return s;
      throw new Error('Bad card: ' + s);
    }
    var t = String(s);
    if (t.length === 3 && t.slice(0, 2) === '10') t = 'T' + t.charAt(2);
    var r = RANK_CH.indexOf(t.charAt(0).toUpperCase());
    var u = SUIT_CH.indexOf(t.charAt(1).toLowerCase());
    if (t.length !== 2 || r < 0 || u < 0) throw new Error('Bad card: ' + s);
    return r * 4 + u;
  }
  function cardStr(c) { return RANK_CH.charAt(c >> 2) + SUIT_CH.charAt(c & 3); }

  // ===================================================================
  // Evaluator
  // ===================================================================
  // STRAIGHT[mask] = rank of the top card of the best straight in a 13-bit
  // rank mask, or -1. The wheel (A-2-3-4-5) counts as five-high (3).
  var STRAIGHT = new Int8Array(8192);
  (function () {
    for (var m = 0; m < 8192; m++) {
      var h = -1;
      for (var top = 12; top >= 4; top--) {
        var need = 31 << (top - 4);
        if ((m & need) === need) { h = top; break; }
      }
      if (h < 0 && (m & 0x100F) === 0x100F) h = 3;
      STRAIGHT[m] = h;
    }
  })();

  // scratch space, reused by every call (single-threaded)
  var cnt = new Int8Array(13), sMask = new Int32Array(4), sCnt = new Int8Array(4);

  /** Packs the top k ranks of a mask into 4-bit slots starting at bit `shift`. */
  function pack(mask, k, shift) {
    var v = 0;
    for (var r = 12; r >= 0 && k > 0; r--) {
      if (mask & (1 << r)) { v += r << shift; shift -= 4; k--; }
    }
    return v;
  }

  /**
   * Score of the best 5-card hand in cards[0..n) (1 to 7 cards). Higher is
   * better; equal scores tie. category = score >> 20 (0 high card .. 8 SF).
   */
  function score(cards, n) {
    if (n === undefined) n = cards.length;
    var i, r;
    for (i = 0; i < 13; i++) cnt[i] = 0;
    sMask[0] = sMask[1] = sMask[2] = sMask[3] = 0;
    sCnt[0] = sCnt[1] = sCnt[2] = sCnt[3] = 0;
    var all = 0;
    for (i = 0; i < n; i++) {
      var c = cards[i];
      r = c >> 2;
      var s = c & 3;
      cnt[r]++;
      sMask[s] |= 1 << r;
      sCnt[s]++;
      all |= 1 << r;
    }
    var fs = -1;
    for (i = 0; i < 4; i++) if (sCnt[i] >= 5) fs = i;
    if (fs >= 0) {
      var fm = sMask[fs];
      var sf = STRAIGHT[fm];
      if (sf >= 0) return 8 * CAT + (sf << 16);
    }
    var quad = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1;
    for (r = 12; r >= 0; r--) {
      var k = cnt[r];
      if (k === 4) quad = r;
      else if (k === 3) { if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
      else if (k === 2) { if (p1 < 0) p1 = r; else if (p2 < 0) p2 = r; }
    }
    if (quad >= 0) return 7 * CAT + (quad << 16) + pack(all & ~(1 << quad), 1, 12);
    if (t1 >= 0 && (t2 >= 0 || p1 >= 0)) return 6 * CAT + (t1 << 16) + ((t2 > p1 ? t2 : p1) << 12);
    if (fs >= 0) return 5 * CAT + pack(sMask[fs], 5, 16);
    var st = STRAIGHT[all];
    if (st >= 0) return 4 * CAT + (st << 16);
    if (t1 >= 0) return 3 * CAT + (t1 << 16) + pack(all & ~(1 << t1), 2, 12);
    if (p2 >= 0) return 2 * CAT + (p1 << 16) + (p2 << 12) + pack(all & ~(1 << p1) & ~(1 << p2), 1, 8);
    if (p1 >= 0) return 1 * CAT + (p1 << 16) + pack(all & ~(1 << p1), 3, 12);
    return pack(all, 5, 16);
  }

  function category(sc) { return sc >> 20; }

  /** "Full house, Kings full of Sevens" and the like. */
  function describe(sc) {
    var cat = sc >> 20, a = (sc >> 16) & 15, b = (sc >> 12) & 15;
    switch (cat) {
      case 8: return a === 12 ? 'Royal flush' : 'Straight flush, ' + ONE[a] + ' high';
      case 7: return 'Four of a kind, ' + MANY[a];
      case 6: return 'Full house, ' + MANY[a] + ' full of ' + MANY[b];
      case 5: return 'Flush, ' + ONE[a] + ' high';
      case 4: return 'Straight, ' + ONE[a] + ' high';
      case 3: return 'Three of a kind, ' + MANY[a];
      case 2: return 'Two pair, ' + MANY[a] + ' and ' + MANY[b];
      case 1: return 'Pair of ' + MANY[a];
      default: return ONE[a] + ' high';
    }
  }

  /** The five cards that make the best hand (for highlighting); any of them if fewer than five. */
  function best5(cards) {
    cards = cards.map(parseCard);
    if (cards.length <= 5) return cards.slice();
    var want = score(cards), n = cards.length, pick = [0, 0, 0, 0, 0];
    var a, b, c, d, e;
    for (a = 0; a < n; a++) for (b = a + 1; b < n; b++) for (c = b + 1; c < n; c++)
      for (d = c + 1; d < n; d++) for (e = d + 1; e < n; e++) {
        pick[0] = cards[a]; pick[1] = cards[b]; pick[2] = cards[c]; pick[3] = cards[d]; pick[4] = cards[e];
        if (score(pick, 5) === want) return pick.slice();
      }
    return cards.slice(0, 5);
  }

  /**
   * Monte Carlo equity of `hole` against `opp` random hands, with the board
   * so far. opts: { rng, samples (300), timeMs (30, 0 = no limit) }.
   * Returns { eq, win, tie, n }: eq counts a split as a share of the pot.
   */
  function equity(hole, board, opp, opts) {
    opts = opts || {};
    var rng = opts.rng || Math.random;
    var samples = opts.samples || 300;
    var timeMs = opts.timeMs === undefined ? 30 : opts.timeMs;
    hole = hole.map(parseCard);
    board = (board || []).map(parseCard);
    opp = Math.max(1, Math.min(9, opp | 0));
    var used = {}, i;
    hole.concat(board).forEach(function (c) { used[c] = 1; });
    var deck = [];
    for (i = 0; i < 52; i++) if (!used[i]) deck.push(i);
    var needB = 5 - board.length, draw = needB + opp * 2, D = deck.length;
    var mine = new Array(7), theirs = new Array(7);
    mine[0] = hole[0]; mine[1] = hole[1];
    for (i = 0; i < board.length; i++) { mine[2 + i] = board[i]; theirs[2 + i] = board[i]; }
    var t0 = timeMs > 0 ? now() : 0, n = 0, eq = 0, wins = 0, ties = 0;
    for (n = 0; n < samples; n++) {
      if (timeMs > 0 && n >= 24 && (n & 15) === 0 && now() - t0 > timeMs) break;
      // partial Fisher-Yates: the first `draw` cards of the deck become the sample
      for (i = 0; i < draw; i++) {
        var j = i + Math.floor(rng() * (D - i));
        var tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
      }
      for (i = 0; i < needB; i++) { mine[2 + board.length + i] = deck[i]; theirs[2 + board.length + i] = deck[i]; }
      var me = score(mine, 7), best = -1, tied = 0;
      for (var o = 0; o < opp; o++) {
        theirs[0] = deck[needB + o * 2];
        theirs[1] = deck[needB + o * 2 + 1];
        var s = score(theirs, 7);
        if (s > best) { best = s; tied = 0; }
        if (s === me) tied++;
      }
      if (me > best) { eq += 1; wins++; }
      else if (me === best) { eq += 1 / (tied + 1); ties++; }
    }
    if (!n) return { eq: 0, win: 0, tie: 0, n: 0 };
    return { eq: eq / n, win: wins / n, tie: ties / n, n: n };
  }

  /** Chen formula: a quick preflop strength score, about -1 (72o) to 20 (AA). */
  function chen(hole) {
    var a = parseCard(hole[0]), b = parseCard(hole[1]);
    var r1 = Math.max(a >> 2, b >> 2), r2 = Math.min(a >> 2, b >> 2);
    var PTS = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7, 8, 10];
    var s = PTS[r1];
    if (r1 === r2) return Math.max(5, s * 2);
    if ((a & 3) === (b & 3)) s += 2;
    var gap = r1 - r2 - 1;
    s -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
    if (gap <= 1 && r1 < 10) s += 1;
    return Math.ceil(s);
  }

  /** "Ace-King suited", "Pair of Eights" (two hole cards). */
  function holeName(hole) {
    var a = parseCard(hole[0]), b = parseCard(hole[1]);
    var r1 = Math.max(a >> 2, b >> 2), r2 = Math.min(a >> 2, b >> 2);
    if (r1 === r2) return 'Pair of ' + MANY[r1];
    return ONE[r1] + '-' + ONE[r2] + ((a & 3) === (b & 3) ? ' suited' : ' offsuit');
  }

  var HoldemEval = {
    score: function (cards) { return score(cards.map(parseCard)); },
    describe: describe,
    category: category,
    categoryName: function (sc) { return CATS[sc >> 20]; },
    name: function (cards) { return describe(score(cards.map(parseCard))); },
    best5: function (cards) { return best5(cards).map(cardStr); },
    equity: equity,
    chen: chen,
    holeName: holeName,
    parse: parseCard,
    str: cardStr,
    CATS: CATS,
  };

  // ===================================================================
  // Bots
  // ===================================================================
  // open / call / threeBet: Chen scores needed to open, to call a raise, to re-raise
  // aggr: how often a good hand bets or raises; bluff: how often air bets
  // slow: how often a monster checks or just calls; sticky: >1 calls lighter than the price says
  var PERSONAS = {
    rock:    { label: 'Tight-passive',    open: 9.5, call: 9,   threeBet: 12, aggr: 0.3,  bluff: 0.02, slow: 0.3,  sticky: 0.9 },
    tag:     { label: 'Tight-aggressive', open: 8,   call: 8,   threeBet: 10, aggr: 0.75, bluff: 0.08, slow: 0.1,  sticky: 1.0 },
    lag:     { label: 'Loose-aggressive', open: 6,   call: 6.5, threeBet: 9,  aggr: 0.85, bluff: 0.2,  slow: 0.05, sticky: 1.05 },
    station: { label: 'Calling station',  open: 6,   call: 4,   threeBet: 13, aggr: 0.2,  bluff: 0.03, slow: 0.35, sticky: 1.45 },
    fox:     { label: 'Tricky',           open: 7,   call: 7,   threeBet: 10, aggr: 0.55, bluff: 0.14, slow: 0.4,  sticky: 1.05 },
  };
  var PERSONA_ORDER = ['tag', 'station', 'lag', 'rock', 'fox'];
  var ROSTER = [
    { name: 'Ava', glyph: '🦊' },     // fox
    { name: 'Boris', glyph: '🐻' },   // bear
    { name: 'Chen', glyph: '🦉' },    // owl
    { name: 'Dolores', glyph: '🐢' }, // turtle
    { name: 'Eddie', glyph: '🦈' },   // shark
    { name: 'Fatima', glyph: '🐯' },  // tiger
    { name: 'Gus', glyph: '🐸' },     // frog
    { name: 'Hana', glyph: '🐙' },    // octopus
    { name: 'Ivan', glyph: '🐺' },    // wolf
    { name: 'Jade', glyph: '🦁' },    // lion
  ];

  /** Per-opponent strength: equity vs k random hands, normalised as if heads-up. */
  function perOpp(eq, k) { return k <= 1 ? eq : Math.pow(Math.max(eq, 1e-6), 1 / k); }

  /**
   * The bot's choice for seat i. Always legal: { type, to } with `to` in
   * cents for bet/raise. Uses game.rng, so a seeded RNG makes it exact.
   */
  function botDecide(g, i) {
    var p = g.seats[i], L = g._legal(i), per = PERSONAS[p.persona] || PERSONAS.tag, rng = g.rng;
    var h = g.hand, bb = h.bb, N = g.seats.length;
    var opp = 0;
    g.seats.forEach(function (q, j) { if (j !== i && !q.folded) opp++; });
    var pot = g._potTotal();
    var choice;
    // bets come in round amounts: whole small blinds
    function nice(x) { return Math.max(h.sb, Math.round(x / h.sb) * h.sb); }

    function sized(frac) {
      // raise/bet to: the current bet plus a share of the pot after calling
      var to = h.currentBet + nice(frac * (pot + L.toCall));
      return to;
    }
    function raise(to) { return { type: 'raise', to: to }; }
    var call = L.toCall > 0 ? { type: 'call' } : { type: 'check' };
    var fold = L.toCall > 0 ? { type: 'fold' } : { type: 'check' };

    if (h.street === 0) {
      var c = chen(p.hole);
      var d = (i - h.button + N) % N;           // 0 button, 1 small blind, 2 big blind...
      var late = d === 0 || (N > 3 && d === N - 1);
      var early = N >= 5 && (d === 3 || (N === 6 && d === 4));
      var open = per.open + (late ? -1.5 : 0) + (early ? 1 : 0) - (N <= 3 ? 1.5 : 0) - (N === 2 ? 1 : 0);
      var level = h.currentBet / bb;             // 1 = nobody has raised
      var stackBB = (p.stack + p.bet) / bb;
      var premium = c >= 16 || (c >= 12 && level < 12);
      if (stackBB <= 15 && L.toCall > 0) {
        // short: push or fold
        if (c >= open - (level <= 1 ? 1 : -1)) choice = raise(L.maxTo);
        else choice = fold;
      } else if (L.toCall === 0) {
        // the big blind's option (or a limped pot)
        if (c >= open + 2 && rng() < per.aggr + 0.2) choice = raise(h.currentBet + nice(((3 + (opp - 1))) * bb));
        else choice = call;
      } else if (level <= 1) {
        // unopened (only limpers)
        var limpers = 0;
        g.seats.forEach(function (q, j) { if (j !== i && !q.folded && q.bet >= bb && j !== h.bbSeat) limpers++; });
        var opens = nice(((2.5 + limpers + rng() * 0.5)) * bb);
        if (c >= open) choice = raise(opens);
        else if (late && rng() < per.bluff) choice = raise(opens);
        else if (c >= open - 2 && (per.sticky > 1.2 || L.toCall <= bb / 2 || rng() < 0.15)) choice = call;
        else choice = fold;
      } else {
        // facing a raise
        var need3 = per.threeBet + (level > 8 ? 2 : 0) + (level > 20 ? 2 : 0);
        var needC = per.call + (level > 4 ? 1.5 : 0) + (level > 10 ? 1.5 : 0) + (level > 25 ? 2 : 0);
        var cheap = L.toCall <= 0.06 * (p.stack + p.bet) && L.toCall <= 3 * bb;
        if (premium || c >= need3) {
          var three = nice(h.currentBet * (2.8 + rng() * 0.6));
          choice = (three >= 0.45 * L.maxTo || level > 20) ? raise(L.maxTo) : raise(three);
          if (!premium && level > 20) choice = c >= need3 + 1 ? call : fold;
        } else if (c >= needC || (cheap && c >= needC - 2.5)) {
          choice = call;
        } else if (late && level <= 4 && rng() < per.bluff * 0.5) {
          choice = raise(nice(h.currentBet * 3));
        } else choice = fold;
      }
    } else {
      // postflop: equity against random hands, judged per opponent and against the price
      var res = equity(p.hole, h.board, opp, { rng: rng, samples: g.botSamples, timeMs: g.botTimeMs });
      var eq = res.eq, s1 = perOpp(eq, opp);
      var potOdds = L.toCall > 0 ? L.toCall / (pot + L.toCall) : 0;
      var r = rng();
      var sizes = [1 / 3, 1 / 2, 2 / 3, 1];
      if (L.toCall === 0) {
        if (s1 >= 0.85) {
          if (r < per.slow) choice = call;     // slow-play: check
          else choice = raise(sized(sizes[2 + (rng() < 0.5 ? 1 : 0)]));
        } else if (s1 >= 0.68) {
          choice = r < per.aggr + 0.15 ? raise(sized(sizes[1 + (rng() < 0.5 ? 1 : 0)])) : call;
        } else if (s1 >= 0.55) {
          choice = r < per.aggr * 0.5 ? raise(sized(sizes[rng() < 0.5 ? 0 : 1])) : call;
        } else {
          var bl = per.bluff * (opp === 1 ? 1.6 : opp === 2 ? 0.8 : 0.3);
          choice = r < bl ? raise(sized(sizes[1 + (rng() < 0.5 ? 1 : 0)])) : call;
        }
      } else {
        // a big bet against a random range overstates our chances: ask a little more
        var over = Math.min(0.12, 0.05 * L.toCall / Math.max(pot - L.toCall, bb));
        var needEq = potOdds / per.sticky + over;
        if (s1 >= 0.85) {
          choice = r < per.slow * 0.6 ? call : raise(sized(rng() < 0.5 ? 2 / 3 : 1));
        } else if (s1 >= 0.72 && r < per.aggr * 0.45) {
          choice = raise(sized(2 / 3));
        } else if (eq >= needEq) {
          choice = call;
        } else if (opp === 1 && h.street < 3 && r < per.bluff * 0.35) {
          choice = raise(sized(2 / 3));
        } else choice = fold;
      }
    }
    return legalize(g, i, choice);
  }

  /** Clamp a wish to the rules: never more than the stack, never a raise that is not allowed. */
  function legalize(g, i, a) {
    var L = g._legal(i);
    if (a.type === 'raise' || a.type === 'bet') {
      if (!L.canRaise) return L.toCall > 0 ? { type: 'call' } : { type: 'check' };
      var to = Math.max(L.minTo, Math.min(L.maxTo, a.to | 0));
      to = Math.round(to / 100) * 100;
      if (to < L.minTo) to = L.minTo;
      if (to > L.maxTo) to = L.maxTo;
      // most of the stack in? then all of it
      if (to < L.maxTo && to - g.seats[i].bet >= 0.7 * g.seats[i].stack) to = L.maxTo;
      return { type: 'raise', to: to };
    }
    if (a.type === 'call') return L.toCall > 0 ? { type: 'call' } : { type: 'check' };
    if (a.type === 'fold') return L.toCall > 0 ? { type: 'fold' } : { type: 'check' };
    return L.toCall > 0 ? { type: 'call' } : { type: 'check' };
  }

  // ===================================================================
  // The table
  // ===================================================================
  var BLINDS = [{ sb: 10, bb: 20 }, { sb: 50, bb: 100 }, { sb: 250, bb: 500 }];
  var DEFAULT_BLINDS = 1;
  var BUYIN_BB = 100;
  var BOT_REBUY_BB = 25;     // a bot below this many big blinds tops back up to the buy-in
  var BOT_CAP_BB = 400;      // ... and one above this many racks down to 200 big blinds
  var MIN_SEATS = 2, MAX_SEATS = 6;
  var STREETS = ['preflop', 'flop', 'turn', 'river'];

  function HoldemGame(opts) {
    opts = opts || {};
    this.rng = opts.rng || Math.random;
    this.botSamples = opts.botSamples || 500;
    this.botTimeMs = opts.botTimeMs === undefined ? 30 : opts.botTimeMs;
    this.allBots = !!opts.allBots;
    var bank = opts.bankroll === undefined ? 50000 : opts.bankroll;
    if (typeof bank !== 'number' || !(bank >= 0)) throw new Error('Bankroll must be a non-negative number.');
    this.startBankroll = toCents(bank);
    this.reset({ seats: opts.seats, blinds: opts.blinds });
  }

  HoldemGame.BLINDS = BLINDS;
  HoldemGame.PERSONAS = PERSONAS;
  HoldemGame.ROSTER = ROSTER;
  HoldemGame.BUYIN_BB = BUYIN_BB;

  var P = HoldemGame.prototype;

  /** A brand-new table: credit back to the start, fresh bots, you bought in for 100 big blinds. */
  P.reset = function (opts) {
    opts = opts || {};
    var n = opts.seats === undefined ? 6 : opts.seats;
    if (!(n >= MIN_SEATS && n <= MAX_SEATS)) n = 6;
    var b = opts.blinds === undefined ? DEFAULT_BLINDS : opts.blinds;
    if (!BLINDS[b]) b = DEFAULT_BLINDS;
    this.blindsIdx = b;
    this.credit = this.startBankroll;
    this.seats = [];
    this.button = n - 1;          // the first hand moves it to seat 0
    this.handNo = 0;
    this.phase = 'idle';
    this.hand = null;
    this.startSnap = null;
    this.stats = { hands: 0, won: 0, biggest: 0, net: 0 };
    this.seats.push(this._newSeat({ name: 'You', glyph: '★', persona: this.allBots ? 'tag' : 'you', human: !this.allBots }, 0));
    var buy = Math.min(this.buyIn(), this.credit);
    buy -= buy % 100;
    this.credit -= buy;
    this.seats[0].stack = buy;
    for (var i = 1; i < n; i++) this._addBot();
  };

  P._newSeat = function (o, stack) {
    return {
      name: o.name, glyph: o.glyph, persona: o.persona, human: !!o.human,
      stack: stack, hole: [], bet: 0, total: 0, folded: false, allIn: false,
      acted: false, seen: 0, last: '', won: 0, show: false, start: stack, score: 0,
    };
  };

  P._addBot = function () {
    var taken = {}, k;
    this.seats.forEach(function (s) { taken[s.name] = 1; });
    var free = ROSTER.filter(function (r) { return !taken[r.name]; });
    var pick = free[Math.floor(this.rng() * free.length)] || ROSTER[0];
    // personalities rotate so neighbours play differently
    var used = {};
    this.seats.forEach(function (s) { used[s.persona] = (used[s.persona] || 0) + 1; });
    var persona = PERSONA_ORDER[0], least = 1e9;
    for (k = 0; k < PERSONA_ORDER.length; k++) {
      var c = used[PERSONA_ORDER[k]] || 0;
      if (c < least) { least = c; persona = PERSONA_ORDER[k]; }
    }
    this.seats.push(this._newSeat({ name: pick.name, glyph: pick.glyph, persona: persona }, this.buyIn()));
  };

  P.blinds = function () { var b = BLINDS[this.blindsIdx]; return { sb: b.sb, bb: b.bb }; };
  /** The buy-in in cents: 100 big blinds. */
  P.buyIn = function () { return BLINDS[this.blindsIdx].bb * 100 * BUYIN_BB; };
  P.inHand = function () { return this.phase === 'betting' || this.phase === 'deal'; };
  P.getPhase = function () { return this.phase; };
  P.getCredit = function () { return toDollars(this.credit); };
  P.isHumanTurn = function () { return this.phase === 'betting' && this.hand.toAct === 0 && this.seats[0].human; };
  P.isBotTurn = function () { return this.phase === 'betting' && !this.seats[this.hand.toAct].human; };

  // ----- between hands ------------------------------------------------
  P.setSeats = function (n) {
    if (this.inHand()) return { success: false, message: 'Finish the hand first.' };
    if (!(n >= MIN_SEATS && n <= MAX_SEATS) || n !== Math.floor(n)) return { success: false, message: 'Choose 2 to 6 seats.' };
    if (n === this.seats.length) return { success: true, changed: false };
    while (this.seats.length > n) this.seats.pop();
    while (this.seats.length < n) this._addBot();
    this.button = this.button % n;
    this.phase = 'idle';
    this.hand = null;
    return { success: true, changed: true };
  };

  /** New stakes: you cash out and buy in again for 100 big blinds; the bots restack. */
  P.setBlinds = function (idx) {
    if (this.inHand()) return { success: false, message: 'Finish the hand first.' };
    if (!BLINDS[idx]) return { success: false, message: 'Unknown blinds.' };
    if (idx === this.blindsIdx) return { success: true, changed: false };
    this.blindsIdx = idx;
    var me = this.seats[0];
    this.credit += me.stack;
    var buy = Math.min(this.buyIn(), this.credit);
    buy -= buy % 100;
    this.credit -= buy;
    me.stack = buy;
    for (var i = 1; i < this.seats.length; i++) this.seats[i].stack = this.buyIn();
    this.phase = 'idle';
    this.hand = null;
    return { success: true, changed: true };
  };

  /** How much a rebuy would add now (dollars): up to 100 big blinds, from the credit. */
  P.rebuyAmount = function () {
    if (this.inHand()) return 0;
    var add = Math.min(this.buyIn() - this.seats[0].stack, this.credit);
    add -= add % 100;
    return add > 0 ? toDollars(add) : 0;
  };
  P.rebuy = function () {
    if (this.inHand()) return { success: false, message: 'Finish the hand first.' };
    var add = toCents(this.rebuyAmount());
    if (add <= 0) return { success: false, message: this.credit < 100 ? 'No credit left to buy chips.' : 'Your stack is already full.' };
    this.credit -= add;
    this.seats[0].stack += add;
    return { success: true, amount: toDollars(add) };
  };
  /** Out of chips and out of credit: only a new game helps. */
  P.isBroke = function () { return !this.inHand() && this.seats[0].stack === 0 && this.credit < 100; };

  // ----- a hand ---------------------------------------------------------
  /**
   * Shuffles, moves the button, posts the blinds and deals. rig (tests and
   * the debug hook): { holes: { seat: ['As','Kd'] }, board: ['2c', ...] }.
   */
  P.startHand = function (rig) {
    if (this.inHand()) return { success: false, message: 'A hand is in progress.' };
    var me = this.seats[0];
    if (!this.allBots && me.stack <= 0) return { success: false, needRebuy: true, message: this.credit >= 100 ? 'Buy chips to play.' : 'Out of credit.' };
    this.startSnap = this._snap();
    var N = this.seats.length, bl = BLINDS[this.blindsIdx], i;
    var sb = bl.sb * 100, bb = bl.bb * 100;
    // bots top up so the table never empties
    for (i = 0; i < N; i++) {
      var s = this.seats[i];
      if (s.human) continue;
      if (s.stack < BOT_REBUY_BB * bb) s.stack = this.buyIn();
      // a bot that has won a mountain racks most of it, so stacks stay in a playable range
      else if (s.stack > BOT_CAP_BB * bb) s.stack = this.buyIn() * 2;
    }
    this.handNo++;
    this.button = (this.button + 1) % N;
    for (i = 0; i < N; i++) {
      var q = this.seats[i];
      q.hole = []; q.bet = 0; q.total = 0; q.folded = false; q.allIn = false;
      q.acted = false; q.seen = 0; q.last = ''; q.won = 0; q.show = false; q.start = q.stack; q.score = 0;
    }
    // the deck: rigged cards first, then a shuffle of the rest
    var deck = [], usedC = {}, holes = {}, board = [];
    if (rig) {
      if (rig.holes) Object.keys(rig.holes).forEach(function (k) {
        holes[k] = rig.holes[k].map(parseCard);
        holes[k].forEach(function (c) { usedC[c] = 1; });
      });
      if (rig.board) { board = rig.board.map(parseCard); board.forEach(function (c) { usedC[c] = 1; }); }
    }
    for (i = 0; i < 52; i++) if (!usedC[i]) deck.push(i);
    for (i = deck.length - 1; i > 0; i--) {
      var j = Math.floor(this.rng() * (i + 1));
      var t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    var heads = N === 2;
    var sbSeat = heads ? this.button : (this.button + 1) % N;
    var bbSeat = heads ? (this.button + 1) % N : (this.button + 2) % N;
    var h = this.hand = {
      no: this.handNo, button: this.button, sbSeat: sbSeat, bbSeat: bbSeat, sb: sb, bb: bb,
      street: 0, board: [], deck: deck, rigBoard: board, currentBet: 0, minInc: bb, toAct: -1,
      log: [], result: null, showdown: false,
    };
    // deal: one card at a time, starting left of the button
    for (var round = 0; round < 2; round++) {
      for (var k = 1; k <= N; k++) {
        var seat = (this.button + k) % N;
        var c = holes[seat] && holes[seat][round] !== undefined ? holes[seat][round] : deck.pop();
        this.seats[seat].hole.push(c);
      }
    }
    this._post(sbSeat, sb, 'Small blind');
    this._post(bbSeat, bb, 'Big blind');
    h.currentBet = bb;           // a short big blind still has to be called in full
    h.minInc = bb;
    this.phase = 'betting';
    var first = heads ? sbSeat : (bbSeat + 1) % N;
    this._nextFrom((first - 1 + N) % N);
    return { success: true };
  };

  P._post = function (i, amt, what) {
    var s = this.seats[i], pay = Math.min(amt, s.stack);
    s.stack -= pay; s.bet += pay; s.total += pay;
    if (s.stack === 0) s.allIn = true;
    s.last = what === 'Small blind' ? 'SB' : 'BB';
    this.hand.log.push({ st: 0, seat: i, text: what + ' ' + money(pay) + (s.allIn ? ' (all-in)' : '') });
  };

  function money(c) {
    var d = c / 100, whole = c % 100 === 0;
    return '$' + (whole ? Math.round(d).toLocaleString('en-US') : d.toFixed(2));
  }

  P._canActCount = function (except) {
    var n = 0;
    for (var j = 0; j < this.seats.length; j++) {
      var s = this.seats[j];
      if (j !== except && !s.folded && !s.allIn) n++;
    }
    return n;
  };
  P._liveCount = function () {
    var n = 0;
    this.seats.forEach(function (s) { if (!s.folded) n++; });
    return n;
  };
  P._needs = function (j) {
    var s = this.seats[j];
    if (s.folded || s.allIn) return false;
    if (s.bet < this.hand.currentBet) return true;
    return !s.acted && this._canActCount(j) > 0;
  };
  /** Moves the turn to the next player after seat `from` who must act, or closes the round. */
  P._nextFrom = function (from) {
    var N = this.seats.length;
    for (var k = 1; k <= N; k++) {
      var j = (from + k) % N;
      if (this._needs(j)) { this.hand.toAct = j; this.phase = 'betting'; return; }
    }
    this._endRound();
  };

  P._endRound = function () {
    var h = this.hand;
    this._refundUncalled();
    h.toAct = -1;
    this.phase = 'deal';
    // nobody can bet any more: everyone's cards go face up for the run-out
    if (this._liveCount() > 1 && this._canActCount(-1) <= 1) {
      this.seats.forEach(function (s) { if (!s.folded) s.show = true; });
    }
  };

  P._refundUncalled = function () {
    var max = -1, who = -1, second = 0;
    this.seats.forEach(function (s, j) {
      if (s.bet > max) { second = Math.max(second, max); max = s.bet; who = j; }
      else if (s.bet > second) second = s.bet;
    });
    if (who >= 0 && max > second) {
      var back = max - second, s = this.seats[who];
      s.bet -= back; s.total -= back; s.stack += back;
      if (s.stack > 0) s.allIn = false;
      this.hand.log.push({ st: this.hand.street, seat: who, text: 'Uncalled ' + money(back) + ' returned' });
      this.hand.refund = { seat: who, amount: back };
    }
  };

  P._potTotal = function () {
    var t = 0;
    this.seats.forEach(function (s) { t += s.total; });
    return t;
  };

  /** What seat i may do now, in cents. */
  P._legal = function (i) {
    var h = this.hand, s = this.seats[i];
    var toCall = Math.max(0, Math.min(h.currentBet - s.bet, s.stack));
    var maxTo = s.bet + s.stack;
    var reopened = !s.acted || h.currentBet - s.seen >= h.minInc;
    var canRaise = s.stack > (h.currentBet - s.bet) && reopened && this._canActCount(i) > 0;
    var minTo = h.currentBet === 0 ? Math.min(h.bb, maxTo) : Math.min(h.currentBet + h.minInc, maxTo);
    return { toCall: toCall, canCheck: toCall === 0, canRaise: canRaise, minTo: minTo, maxTo: maxTo, currentBet: h.currentBet };
  };

  /** Legal actions for seat i, in dollars. */
  P.legal = function (i) {
    if (i === undefined) i = this.hand ? this.hand.toAct : 0;
    if (this.phase !== 'betting' || !this.hand || i !== this.hand.toAct) return null;
    var L = this._legal(i), pot = this._potTotal(), h = this.hand;
    var self = this;
    function potTo(frac) {
      var to = h.currentBet + Math.round(frac * (pot + L.toCall) / 100) * 100;
      return toDollars(Math.max(L.minTo, Math.min(L.maxTo, to)));
    }
    return {
      toCall: toDollars(L.toCall), canCheck: L.canCheck, canRaise: L.canRaise,
      minTo: toDollars(L.minTo), maxTo: toDollars(L.maxTo), currentBet: toDollars(h.currentBet),
      myBet: toDollars(this.seats[i].bet), stack: toDollars(this.seats[i].stack), pot: toDollars(pot),
      allInCall: L.toCall > 0 && L.toCall >= self.seats[i].stack,
      half: potTo(0.5), threeQ: potTo(0.75), full: potTo(1),
    };
  };

  /**
   * Seat i acts. action: { type: 'fold'|'check'|'call'|'bet'|'raise'|'allin', to: dollars }
   * ('to' is the total of this street's bet after the raise).
   */
  P.act = function (i, action) {
    if (this.phase !== 'betting') return { success: false, message: 'No betting now.' };
    if (i !== this.hand.toAct) return { success: false, message: 'Not your turn.' };
    action = action || {};
    var a = { type: action.type };
    if (action.to !== undefined) a.to = toCents(Math.round(action.to));
    return this._act(i, a);
  };

  P._act = function (i, a) {
    var h = this.hand, s = this.seats[i], L = this._legal(i), text;
    var type = a.type;
    if (type === 'allin') {
      if (L.canRaise && L.maxTo > h.currentBet) { type = 'raise'; a.to = L.maxTo; }
      else type = L.toCall > 0 ? 'call' : 'check';
    }
    if (type === 'bet') type = 'raise';
    if (type === 'fold') {
      s.folded = true;
      s.last = 'Fold';
      text = 'folds';
    } else if (type === 'check') {
      if (L.toCall > 0) return { success: false, message: 'You cannot check: ' + money(L.toCall) + ' to call.' };
      s.last = 'Check';
      text = 'checks';
    } else if (type === 'call') {
      if (L.toCall === 0) return { success: false, message: 'Nothing to call.' };
      s.stack -= L.toCall; s.bet += L.toCall; s.total += L.toCall;
      if (s.stack === 0) s.allIn = true;
      s.last = s.allIn ? 'All-in' : 'Call';
      text = 'calls ' + money(L.toCall) + (s.allIn ? ' (all-in)' : '');
    } else if (type === 'raise') {
      if (!L.canRaise) return { success: false, message: 'Raising is not allowed here.' };
      var to = a.to;
      if (typeof to !== 'number' || !isFinite(to)) return { success: false, message: 'How much?' };
      if (to > L.maxTo) return { success: false, message: 'That is more than the stack.' };
      if (to < L.minTo) return { success: false, message: 'The minimum is ' + money(L.minTo) + '.' };
      if (to <= h.currentBet) return { success: false, message: 'A raise must be more than the bet.' };
      var pay = to - s.bet, wasBet = h.currentBet === 0;
      var inc = to - h.currentBet;
      s.stack -= pay; s.bet = to; s.total += pay;
      if (s.stack === 0) s.allIn = true;
      if (inc >= h.minInc) h.minInc = inc;    // a full raise reopens the betting; a short all-in does not
      h.currentBet = to;
      s.last = s.allIn ? 'All-in' : wasBet ? 'Bet' : 'Raise';
      text = (wasBet ? 'bets ' : 'raises to ') + money(to) + (s.allIn ? ' (all-in)' : '');
    } else {
      return { success: false, message: 'Unknown action.' };
    }
    s.acted = true;
    s.seen = h.currentBet;
    h.log.push({ st: h.street, seat: i, text: text });
    var out = { success: true, seat: i, type: type, label: s.last, text: s.name + ' ' + text };
    if (this._liveCount() === 1) { this._foldWin(); return out; }
    this._nextFrom(i);
    return out;
  };

  /** The computer player whose turn it is acts. Returns the act() result plus the choice. */
  P.botAct = function () {
    if (this.phase !== 'betting') return { success: false, message: 'No betting now.' };
    var i = this.hand.toAct;
    if (this.seats[i].human) return { success: false, message: 'It is your turn.' };
    var choice = botDecide(this, i);
    var r = this._act(i, choice);
    if (!r.success) {
      // never stall the table: fall back to the safe move
      var L = this._legal(i);
      r = this._act(i, { type: L.toCall > 0 ? 'fold' : 'check' });
    }
    return r;
  };

  /** Deals the next street once a betting round is over, or runs the showdown after the river. */
  P.step = function () {
    if (this.phase !== 'deal') return { success: false, message: 'Nothing to deal.' };
    var h = this.hand;
    if (h.street >= 3) { this._showdown(); return { success: true, showdown: true }; }
    h.street++;
    var n = h.street === 1 ? 3 : 1;
    for (var k = 0; k < n; k++) {
      var idx = h.board.length;
      h.board.push(h.rigBoard[idx] !== undefined ? h.rigBoard[idx] : h.deck.pop());
    }
    h.currentBet = 0;
    h.minInc = h.bb;
    h.refund = null;
    this.seats.forEach(function (s) { s.bet = 0; s.acted = false; s.seen = 0; if (!s.folded && !s.allIn) s.last = ''; });
    h.log.push({ st: h.street, seat: -1, text: STREETS[h.street].charAt(0).toUpperCase() + STREETS[h.street].slice(1) + ': ' + h.board.map(cardStr).join(' ') });
    this._nextFrom(h.button);
    return { success: true, street: STREETS[h.street], dealt: n };
  };

  P._foldWin = function () {
    var h = this.hand;
    this._refundUncalled();
    var w = -1;
    this.seats.forEach(function (s, j) { if (!s.folded) w = j; });
    var pot = this._potTotal(), ws = this.seats[w];
    ws.stack += pot;
    ws.won = pot;
    h.result = { showdown: false, pots: [{ amount: pot, winners: [w], hand: '' }] };
    h.log.push({ st: h.street, seat: w, text: 'wins ' + money(pot) });
    this._finish();
  };

  /** Main pot and side pots from what each player put in. */
  P._pots = function () {
    var seats = this.seats, levels = [];
    seats.forEach(function (s) { if (!s.folded && s.total > 0 && levels.indexOf(s.total) === -1) levels.push(s.total); });
    levels.sort(function (a, b) { return a - b; });
    var pots = [], prev = 0;
    levels.forEach(function (L) {
      var amt = 0, elig = [];
      seats.forEach(function (s, j) {
        amt += Math.max(0, Math.min(s.total, L) - prev);
        if (!s.folded && s.total >= L) elig.push(j);
      });
      if (amt > 0) pots.push({ amount: amt, eligible: elig });
      prev = L;
    });
    // chips above every live player's total (should not happen once uncalled bets are returned)
    var extra = 0;
    seats.forEach(function (s) { extra += Math.max(0, s.total - prev); });
    if (extra > 0 && pots.length) pots[pots.length - 1].amount += extra;
    return pots;
  };

  /** The pots as they stand (dollars), for the table display. */
  P.pots = function () {
    if (!this.hand) return [];
    return this._pots().map(function (p) { return { amount: toDollars(p.amount), eligible: p.eligible.slice() }; });
  };

  P._showdown = function () {
    var h = this.hand, seats = this.seats, N = seats.length, self = this;
    var cards = new Array(7);
    for (var k = 0; k < 5; k++) cards[2 + k] = h.board[k];
    seats.forEach(function (s) {
      if (s.folded) return;
      cards[0] = s.hole[0]; cards[1] = s.hole[1];
      s.score = score(cards, 7);
      s.show = true;
    });
    var pots = this._pots(), out = [];
    pots.forEach(function (p) {
      var best = -1, win = [];
      p.eligible.forEach(function (j) {
        if (seats[j].score > best) { best = seats[j].score; win = [j]; }
        else if (seats[j].score === best) win.push(j);
      });
      // odd chip: whole dollars split evenly, the leftover dollars go one each from the left of the button
      win.sort(function (a, b) { return ((a - h.button - 1 + N) % N) - ((b - h.button - 1 + N) % N); });
      var units = Math.floor(p.amount / 100), cents = p.amount % 100;
      var each = Math.floor(units / win.length), odd = units - each * win.length;
      win.forEach(function (j, x) {
        var got = (each + (x < odd ? 1 : 0)) * 100 + (x === 0 ? cents : 0);
        seats[j].stack += got;
        seats[j].won += got;
      });
      out.push({ amount: p.amount, winners: win.slice(), hand: describe(best), eligible: p.eligible.slice() });
    });
    h.showdown = true;
    h.result = { showdown: true, pots: out };
    out.forEach(function (p, x) {
      var who = p.winners.map(function (j) { return seats[j].name; }).join(' and ');
      h.log.push({ st: 4, seat: p.winners[0], text: (pots.length > 1 ? (x === 0 ? 'Main pot ' : 'Side pot ') : 'Pot ') + money(p.amount) + ': ' + who + ' (' + p.hand + ')' });
    });
    void self;
    this._finish();
  };

  P._finish = function () {
    var h = this.hand;
    h.toAct = -1;
    this.phase = 'done';
    this.seats.forEach(function (s) { s.allIn = false; });
    var me = this.seats[0];
    var net = me.stack - me.start;
    this.stats.hands++;
    this.stats.net += net;
    if (me.won > 0) {
      this.stats.won++;
      if (me.won > this.stats.biggest) this.stats.biggest = me.won;
    }
    h.net = net;
  };

  // ----- reading the table --------------------------------------------
  P.getState = function () {
    var h = this.hand, self = this;
    var st = {
      phase: this.phase,
      handNo: this.handNo,
      seatsCount: this.seats.length,
      blinds: this.blinds(),
      blindsIdx: this.blindsIdx,
      credit: toDollars(this.credit),
      button: h ? h.button : this.button,
      sbSeat: h ? h.sbSeat : -1,
      bbSeat: h ? h.bbSeat : -1,
      street: h ? (this.phase === 'done' && h.showdown ? 'showdown' : STREETS[h.street]) : 'none',
      board: h ? h.board.map(cardStr) : [],
      pot: h ? toDollars(this._potTotal()) : 0,
      collected: 0,
      currentBet: h ? toDollars(h.currentBet) : 0,
      toAct: h ? h.toAct : -1,
      result: null,
      net: h && this.phase === 'done' ? toDollars(h.net) : 0,
      stats: { hands: this.stats.hands, won: this.stats.won, biggest: toDollars(this.stats.biggest), net: toDollars(this.stats.net) },
      seats: this.seats.map(function (s) {
        return {
          name: s.name, glyph: s.glyph, persona: s.persona, personaLabel: PERSONAS[s.persona] ? PERSONAS[s.persona].label : '',
          human: s.human, stack: toDollars(s.stack), bet: toDollars(s.bet), total: toDollars(s.total),
          folded: s.folded, allIn: s.allIn || (self.inHand() && s.stack === 0 && !s.folded && s.total > 0),
          hole: s.hole.map(cardStr), show: s.show, last: s.last, won: toDollars(s.won),
          hand: s.score && s.show ? describe(s.score) : '',
          inHand: !!h && s.hole.length === 2,
        };
      }),
    };
    if (h) {
      var bets = 0;
      this.seats.forEach(function (s) { bets += s.bet; });
      st.collected = toDollars(this._potTotal() - bets);
      if (h.result) {
        st.result = {
          showdown: h.result.showdown,
          pots: h.result.pots.map(function (p) { return { amount: toDollars(p.amount), winners: p.winners.slice(), hand: p.hand }; }),
        };
      }
      st.log = h.log.map(function (e) { return { street: e.st, seat: e.seat, text: e.seat >= 0 && e.text.indexOf(':') === -1 ? self.seats[e.seat].name + ' ' + e.text : e.text }; });
    }
    return st;
  };

  /** The coach's read for seat i: hand so far, equity, pot odds and a recommendation. */
  P.advise = function (i, opts) {
    opts = opts || {};
    if (i === undefined) i = 0;
    if (this.phase !== 'betting' || this.hand.toAct !== i) return null;
    var h = this.hand, s = this.seats[i], L = this._legal(i);
    var opp = 0;
    this.seats.forEach(function (q, j) { if (j !== i && !q.folded) opp++; });
    var cards = s.hole.concat(h.board);
    var made = h.street === 0 ? holeName(s.hole) : describe(score(cards));
    var res = equity(s.hole, h.board, opp, { rng: opts.rng || this.rng, samples: opts.samples || 600, timeMs: opts.timeMs === undefined ? 35 : opts.timeMs });
    var eq = res.eq, s1 = perOpp(eq, opp);
    var pot = this._potTotal();
    var potOdds = L.toCall > 0 ? L.toCall / (pot + L.toCall) : 0;
    var pct = function (x) { return Math.round(x * 100) + '%'; };
    var rec, why;
    if (h.street === 0) {
      var c = chen(s.hole), N = this.seats.length, d = (i - h.button + N) % N;
      var late = d === 0 || (N > 3 && d === N - 1) || N <= 3;
      var level = h.currentBet / h.bb;
      if (c >= 12) { rec = 'raise'; why = 'A premium hand: raise to build the pot.'; }
      else if (L.toCall === 0) {
        if (c >= 9) { rec = 'raise'; why = 'A strong hand: raise rather than check.'; }
        else { rec = 'check'; why = 'A free look at the flop: check.'; }
      } else if (level <= 1) {
        if (c >= (late ? 7 : 8)) { rec = 'raise'; why = (late ? 'Good enough to open from late position' : 'Strong enough to open') + ': raise.'; }
        else if (L.toCall <= h.bb / 2 && c >= 5) { rec = 'call'; why = 'Only half a blind more: complete and see a flop.'; }
        else { rec = 'fold'; why = 'Too weak to play from ' + (late ? 'here' : 'early position') + ': fold.'; }
      } else {
        if (c >= 10 && level <= 12) { rec = level <= 4 ? 'raise' : 'call'; why = rec === 'raise' ? 'Strong against a raise: re-raise.' : 'Strong enough to call this raise.'; }
        else if (eq >= potOdds + 0.04 && c >= 7) { rec = 'call'; why = 'Equity ' + pct(eq) + ' beats the ' + pct(potOdds) + ' the price asks: call.'; }
        else { rec = 'fold'; why = 'Facing a raise with a weak hand: fold.'; }
      }
    } else if (L.toCall === 0) {
      if (s1 >= 0.68) { rec = 'bet'; why = pct(eq) + ' equity vs ' + opp + ' is well ahead: bet for value.'; }
      else { rec = 'check'; why = pct(eq) + ' equity vs ' + opp + ' is not enough to bet for value: check.'; }
    } else if (s1 >= 0.8 && L.canRaise) {
      rec = 'raise'; why = pct(eq) + ' equity is far ahead of the ' + pct(potOdds) + ' you need: raise.';
    } else if (eq >= potOdds) {
      rec = 'call'; why = pct(eq) + ' equity beats the ' + pct(potOdds) + ' pot odds: calling pays.';
    } else {
      rec = 'fold'; why = pct(eq) + ' equity is below the ' + pct(potOdds) + ' you need to call: fold.';
    }
    if (rec === 'raise' && !L.canRaise) { rec = L.toCall > 0 ? 'call' : 'check'; }
    if (rec === 'bet' && h.currentBet > 0) rec = 'raise';
    return { made: made, equity: eq, opponents: opp, potOdds: potOdds, toCall: toDollars(L.toCall), rec: rec, why: why, samples: res.n };
  };

  // ----- saving -----------------------------------------------------------
  P._snap = function () {
    return {
      v: 1,
      credit: this.credit,
      blinds: this.blindsIdx,
      button: this.button,
      hand: this.handNo,
      seats: this.seats.map(function (s, j) { return [s.name, s.glyph, s.persona, s.stack, j === 0 ? 1 : 0]; }),
      stats: [this.stats.hands, this.stats.won, this.stats.biggest, this.stats.net],
    };
  };

  /** Plain JSON of the table as of the start of the current hand (or now, between hands). */
  P.snapshot = function () {
    if (this.inHand() && this.startSnap) return JSON.parse(JSON.stringify(this.startSnap));
    return this._snap();
  };

  /** Restores a snapshot (a fresh hand is next). Returns false, changing nothing, if it does not validate. */
  P.restore = function (snap) {
    function isInt(x) { return typeof x === 'number' && isFinite(x) && x === Math.floor(x); }
    if (!snap || typeof snap !== 'object' || snap.v !== 1) return false;
    if (!isInt(snap.credit) || snap.credit < 0) return false;
    if (!BLINDS[snap.blinds] || !isInt(snap.blinds)) return false;
    if (!Array.isArray(snap.seats) || snap.seats.length < MIN_SEATS || snap.seats.length > MAX_SEATS) return false;
    if (!isInt(snap.button) || snap.button < 0 || snap.button >= snap.seats.length) return false;
    if (!isInt(snap.hand) || snap.hand < 0) return false;
    if (!Array.isArray(snap.stats) || snap.stats.length !== 4 || !snap.stats.every(isInt)) return false;
    var names = {}, ok = true;
    snap.seats.forEach(function (r, j) {
      if (!Array.isArray(r) || r.length !== 5) { ok = false; return; }
      if (typeof r[0] !== 'string' || !r[0] || r[0].length > 24 || names[r[0]]) ok = false;
      names[r[0]] = 1;
      if (typeof r[1] !== 'string' || r[1].length > 8) ok = false;
      if (!isInt(r[3]) || r[3] < 0) ok = false;
      if ((r[4] === 1) !== (j === 0)) ok = false;
      if (j > 0 && !PERSONAS[r[2]]) ok = false;
    });
    if (!ok) return false;
    var self = this;
    this.credit = snap.credit;
    this.blindsIdx = snap.blinds;
    this.button = snap.button;
    this.handNo = snap.hand;
    this.seats = snap.seats.map(function (r) {
      return self._newSeat({ name: r[0], glyph: r[1], persona: r[2], human: r[4] === 1 && !self.allBots }, r[3]);
    });
    this.stats = { hands: snap.stats[0], won: snap.stats[1], biggest: snap.stats[2], net: snap.stats[3] };
    this.phase = 'idle';
    this.hand = null;
    this.startSnap = null;
    return true;
  };

  /** Every chip at the table plus your credit (cents): a fixed sum during a hand. */
  P._chips = function () {
    var t = this.credit, live = this.inHand();
    this.seats.forEach(function (s) { t += s.stack + (live ? s.total : 0); });
    return t;
  };

  var HoldemBot = { decide: function (g, i) { var a = botDecide(g, i); return a.to !== undefined ? { type: a.type, to: toDollars(a.to) } : a; }, personas: PERSONAS, roster: ROSTER, chen: chen };

  root.HoldemGame = HoldemGame;
  root.HoldemEval = HoldemEval;
  root.HoldemBot = HoldemBot;
  if (typeof module !== 'undefined' && module.exports) module.exports = { HoldemGame: HoldemGame, HoldemEval: HoldemEval, HoldemBot: HoldemBot };
})(typeof self !== 'undefined' ? self : this);
