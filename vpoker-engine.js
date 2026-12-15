/* =====================================================================
 * Video poker engine: no DOM, no timers.
 *
 * One 52-card deck, shuffled for every hand. Five cards are dealt, the
 * player holds any of them, and one draw replaces the rest from the top of
 * the same deck (the "stub" of 47 cards, whose order is fixed at the deal,
 * so a saved hand resumes exactly).
 *
 * Variants
 *   job      Jacks or Better, 9/6 full pay   (99.54% with perfect play)
 *   deuces   Deuces Wild, full pay           (100.76% with perfect play)
 *
 * Round flow:  idle -> deal() -> hold (toggleHold / setHolds) -> draw() -> idle
 *
 * The hold coach: VideoPokerGame.Analyzer works out the exact expected
 * value of all 32 ways to hold the five cards against the 47-card stub
 * (2,598,960 final hands in all). It runs in small work units, so a page
 * can spread it over animation frames: analyzer.step(ms) does as many
 * units as fit in ms and returns true once everything is done.
 *
 * Money is held in whole cents; the public API speaks dollars. Pays are
 * in coins; a coin is worth coinValue dollars.
 * ===================================================================== */
(function (root) {
  'use strict';

  // ----- cards: an integer 0..51 = rank * 4 + suit -----
  // rank 0..12 = 2,3,4,5,6,7,8,9,10,J,Q,K,A    suit 0..3 = S,H,D,C
  var RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  var SUITS = ['S', 'H', 'D', 'C'];
  var RANK_NAMES = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'jack', 'queen', 'king', 'ace'];

  function cardOf(n) { return { r: RANKS[n >> 2], s: SUITS[n & 3] }; }
  /** 'As', 'TD', '10h', 'Qc', {r:'Q',s:'C'} or 0..51 -> 0..51, or -1 */
  function parseCard(c) {
    if (typeof c === 'number') return (c === (c | 0) && c >= 0 && c < 52) ? c : -1;
    var r, s;
    if (c && typeof c === 'object') { r = String(c.r); s = String(c.s); }
    else if (typeof c === 'string') { var t = c.trim(); r = t.slice(0, -1); s = t.slice(-1); }
    else return -1;
    r = r.toUpperCase(); s = s.toUpperCase();
    if (r === 'T') r = '10';
    var ri = RANKS.indexOf(r), si = SUITS.indexOf(s);
    return ri < 0 || si < 0 ? -1 : ri * 4 + si;
  }

  // ----- lookup tables over 13-bit rank masks -----
  var POP = new Uint8Array(8192);
  var STRAIGHT = new Uint8Array(8192); // exactly five ranks in a row (A-2-3-4-5 too)
  var FITS = new Uint8Array(8192);     // deuces wild: the naturals fit inside one five-rank window
  var ROYAL = 0x1F00;                  // 10 J Q K A
  (function () {
    var m, w, wins = [0x100F]; // A,2,3,4,5
    for (w = 0; w <= 8; w++) wins.push(0x1F << w);
    for (m = 0; m < 8192; m++) {
      POP[m] = (m & 1) + POP[m >> 1];
      for (w = 0; w < wins.length; w++) {
        if (m === wins[w]) STRAIGHT[m] = 1;
        if ((m & ~wins[w]) === 0) FITS[m] = 1;
      }
    }
  })();

  // ----- the variants -----
  // Pays are per coin; the royal pays royal5 per coin at five coins, royal per coin otherwise.
  var VARIANTS = {
    job: {
      id: 'job',
      name: 'Jacks or Better 9/6',
      short: 'Jacks or Better',
      ret: 99.54,
      // category index -> [name, pay per coin]; 0 is a loser
      cats: [
        ['Nothing', 0],
        ['Jacks or Better', 1],
        ['Two Pair', 2],
        ['Three of a Kind', 3],
        ['Straight', 4],
        ['Flush', 6],
        ['Full House', 9],
        ['Four of a Kind', 25],
        ['Straight Flush', 50],
        ['Royal Flush', 250],
      ],
      royalCat: 9,
      royal5: 800,
    },
    deuces: {
      id: 'deuces',
      name: 'Deuces Wild, full pay',
      short: 'Deuces Wild',
      ret: 100.76,
      cats: [
        ['Nothing', 0],
        ['Three of a Kind', 1],
        ['Straight', 2],
        ['Flush', 2],
        ['Full House', 3],
        ['Four of a Kind', 5],
        ['Straight Flush', 9],
        ['Five of a Kind', 15],
        ['Wild Royal Flush', 25],
        ['Four Deuces', 200],
        ['Natural Royal Flush', 250],
      ],
      royalCat: 10,
      royal5: 800,
    },
  };
  var VARIANT_IDS = ['job', 'deuces'];
  var COIN_VALUES = [100, 500, 2500, 10000, 50000]; // cents: $1, $5, $25, $100, $500
  var MAX_COINS = 5;
  var LINE_OPTIONS = [1, 3, 5, 10];   // hands played at once (Triple / Five / Ten Play)
  // Ultimate X: a winning hand earns a multiplier for the SAME line of the next deal. IGT's published
  // multipliers (wizardofodds.com/games/video-poker/tables/ultimate-x), by category, for 3, 5 and 10 hands.
  // Jacks or Better uses the 8/6 table (the multipliers do not change with the pay table); Deuces Wild uses
  // the 25/16/13/4/3/2 table, which has the same shape as this full-pay game. One hand uses the 3-hand column.
  var UX_MULT = {
    job: {
      3: [1, 2, 3, 4, 7, 11, 12, 2, 2, 2],
      5: [1, 2, 3, 4, 7, 11, 12, 3, 2, 2],
      10: [1, 2, 3, 4, 7, 11, 12, 3, 7, 7],
    },
    deuces: {
      3: [1, 2, 3, 5, 5, 7, 12, 2, 2, 2, 2],
      5: [1, 2, 3, 5, 5, 7, 12, 3, 2, 2, 2],
      10: [1, 2, 3, 5, 5, 7, 12, 3, 4, 4, 4],
    },
  };
  function uxMult(variant, lines, cat) { return UX_MULT[variant][lines >= 10 ? 10 : lines >= 5 ? 5 : 3][cat]; }
  var MAX_MULT = 12;

  /** Pay for a category in coins, for a bet of `coins` coins. */
  function payFor(variant, cat, coins) {
    var v = VARIANTS[variant];
    if (cat === v.royalCat && coins === MAX_COINS) return v.royal5 * coins;
    return v.cats[cat][1] * coins;
  }

  // ----- hand evaluators: five card integers -> category index -----
  function evalJob(a, b, c, d, e) {
    var ra = a >> 2, rb = b >> 2, rc = c >> 2, rd = d >> 2, re = e >> 2;
    var mask = (1 << ra) | (1 << rb) | (1 << rc) | (1 << rd) | (1 << re);
    var n = POP[mask];
    if (n === 5) {
      var sa = a & 3;
      var flush = (b & 3) === sa && (c & 3) === sa && (d & 3) === sa && (e & 3) === sa;
      if (STRAIGHT[mask]) return flush ? (mask === ROYAL ? 9 : 8) : 4;
      return flush ? 5 : 0;
    }
    if (n === 4) {
      // one pair: is it jacks or better? more high cards than high ranks means the pair is high
      var hi = (ra >= 9) + (rb >= 9) + (rc >= 9) + (rd >= 9) + (re >= 9);
      return hi > POP[mask >> 9] ? 1 : 0;
    }
    var p = (ra === rb) + (ra === rc) + (ra === rd) + (ra === re) + (rb === rc) +
      (rb === rd) + (rb === re) + (rc === rd) + (rc === re) + (rd === re);
    // pairs of equal cards: two pair 2, trips 3, full house 4, quads 6
    return p === 2 ? 2 : p === 3 ? 3 : p === 4 ? 6 : 7;
  }

  function evalDeuces(a, b, c, d, e) {
    // w: deuces; mask/k: the natural ranks; suit 4 = mixed suits among the naturals
    var w = 0, mask = 0, k = 0, suit = -1, r, p = 0, s;
    r = a >> 2; if (r === 0) w++; else { mask |= 1 << r; k++; suit = a & 3; }
    r = b >> 2; if (r === 0) w++; else { if (mask & (1 << r)) p++; mask |= 1 << r; k++; s = b & 3; suit = suit < 0 ? s : suit === s ? s : 4; }
    r = c >> 2; if (r === 0) w++; else { p += cntBits(mask, r, a, b, -1, -1); mask |= 1 << r; k++; s = c & 3; suit = suit < 0 ? s : suit === s ? s : 4; }
    r = d >> 2; if (r === 0) w++; else { p += cntBits(mask, r, a, b, c, -1); mask |= 1 << r; k++; s = d & 3; suit = suit < 0 ? s : suit === s ? s : 4; }
    r = e >> 2; if (r === 0) w++; else { p += cntBits(mask, r, a, b, c, d); mask |= 1 << r; k++; s = e & 3; suit = suit < 0 ? s : suit === s ? s : 4; }
    if (w === 4) return 9;
    var flush = suit !== 4;
    if (p === 0) {
      // no two naturals share a rank
      if (w === 0) {
        if (STRAIGHT[mask]) return flush ? (mask === ROYAL ? 10 : 6) : 2;
        return flush ? 3 : 0;
      }
      if (flush && (mask & ~ROYAL) === 0) return 8;
      if (flush && FITS[mask]) return 6;
      if (w === 3) return 5;
      if (flush) return 3;
      if (FITS[mask]) return 2;
      return w === 2 ? 1 : 0;
    }
    // p = pairs of equal naturals: one pair 1, two pair 2, trips 3, full house 4, quads 6
    var big = p <= 2 ? 2 : p <= 4 ? 3 : 4;
    if (big + w >= 5) return 7;
    if (big + w >= 4) return 5;
    if (p === 4 || (w === 1 && p === 2)) return 4;
    if (big + w >= 3) return 1;
    return 0;
  }
  /** How many of the earlier cards (x1..x4, -1 = none) have rank r; a deuce never matches (r > 0). */
  function cntBits(mask, r, x1, x2, x3, x4) {
    if (!(mask & (1 << r))) return 0;
    return ((x1 >> 2) === r) + ((x2 >> 2) === r) + (x3 >= 0 && (x3 >> 2) === r) + (x4 >= 0 && (x4 >> 2) === r);
  }

  var EVAL = { job: evalJob, deuces: evalDeuces };

  /** Evaluate five cards (any form parseCard takes). Returns { cat, name }. */
  function evaluate(cards, variant) {
    variant = VARIANTS[variant] ? variant : 'job';
    var n = cards.map(parseCard);
    if (n.length !== 5 || n.some(function (c) { return c < 0; })) throw new Error('Need five valid cards.');
    var cat = EVAL[variant](n[0], n[1], n[2], n[3], n[4]);
    return { cat: cat, name: VARIANTS[variant].cats[cat][0] };
  }

  // ===================================================================
  // The hold analyzer
  // ===================================================================
  /**
   * new Analyzer(cards, variant)   cards: five cards; the stub is the other 47.
   *   step(ms)   work for about ms milliseconds; true when finished
   *   run()      finish synchronously
   *   done       true once finished
   *   counts     Float64Array(32 * 16): final-hand counts per hold mask and category
   *   ev(mask, coins)   expected coins returned for that hold at a bet of `coins`
   *   best(coins)       { mask, ev } the best hold (ties go to the one holding fewer cards... first found)
   *   ranked(coins)     all 32 { mask, ev }, best first
   * A hold mask has bit i set when card i is held.
   */
  function Analyzer(cards, variant) {
    this.variant = VARIANTS[variant] ? variant : 'job';
    this.cards = cards.map(parseCard);
    if (this.cards.length !== 5 || this.cards.some(function (c) { return c < 0; })) throw new Error('Need five valid cards.');
    var used = {}, i;
    this.cards.forEach(function (c) { used[c] = 1; });
    this.stub = [];
    for (i = 0; i < 52; i++) if (!used[i]) this.stub.push(i);
    if (this.stub.length !== 47) throw new Error('The five cards must be different.');
    this.counts = new Float64Array(32 * 16);
    this.totals = new Float64Array(32);
    // work units: [mask, first draw index or -1, second draw index or -1]
    var units = [];
    for (var m = 0; m < 32; m++) {
      var k = 5 - POP[m];
      if (k <= 3) units.push([m, -1, -1]);
      else if (k === 4) { for (i = 0; i < 47; i++) units.push([m, i, -1]); }
      else { for (i = 0; i < 47; i++) for (var j = i + 1; j < 47; j++) units.push([m, i, j]); }
    }
    this.units = units;
    this.next = 0;
    this.done = false;
  }

  Analyzer.prototype._unit = function (u) {
    var mask = u[0], f = EVAL[this.variant], S = this.stub, N = 47;
    var held = [], i, a, b, c, d, e;
    for (i = 0; i < 5; i++) if (mask & (1 << i)) held.push(this.cards[i]);
    var cnt = this.counts, base = mask * 16, n = 0;
    var h0 = held[0], h1 = held[1], h2 = held[2], h3 = held[3], h4 = held[4];
    switch (5 - held.length) {
      case 0:
        cnt[base + f(h0, h1, h2, h3, h4)]++; n = 1;
        break;
      case 1:
        for (a = 0; a < N; a++) { cnt[base + f(h0, h1, h2, h3, S[a])]++; n++; }
        break;
      case 2:
        for (a = 0; a < N; a++) for (b = a + 1; b < N; b++) { cnt[base + f(h0, h1, h2, S[a], S[b])]++; n++; }
        break;
      case 3:
        for (a = 0; a < N; a++) for (b = a + 1; b < N; b++) {
          var sa = S[a], sb = S[b];
          for (c = b + 1; c < N; c++) { cnt[base + f(h0, h1, sa, sb, S[c])]++; n++; }
        }
        break;
      case 4:
        a = u[1];
        var x = S[a];
        for (b = a + 1; b < N; b++) for (c = b + 1; c < N; c++) {
          var y = S[b], z = S[c];
          for (d = c + 1; d < N; d++) { cnt[base + f(h0, x, y, z, S[d])]++; n++; }
        }
        break;
      default: // 5
        a = u[1]; b = u[2];
        var p = S[a], q = S[b];
        for (c = b + 1; c < N; c++) for (d = c + 1; d < N; d++) {
          var r = S[c], s = S[d];
          for (e = d + 1; e < N; e++) { cnt[base + f(p, q, r, s, S[e])]++; n++; }
        }
    }
    this.totals[mask] += n;
  };

  Analyzer.prototype.step = function (ms) {
    if (this.done) return true;
    var now = (typeof performance !== 'undefined' && performance.now) ? function () { return performance.now(); } : Date.now;
    var t0 = now(), budget = ms > 0 ? ms : 8;
    while (this.next < this.units.length) {
      this._unit(this.units[this.next++]);
      if (now() - t0 >= budget) break;
    }
    if (this.next >= this.units.length) this.done = true;
    return this.done;
  };
  Analyzer.prototype.run = function () {
    while (this.next < this.units.length) this._unit(this.units[this.next++]);
    this.done = true;
    return this;
  };
  Analyzer.prototype.progress = function () { return this.units.length ? this.next / this.units.length : 1; };
  /** Expected coins back for a hold at a bet of `coins` (the total bet, not per coin). */
  Analyzer.prototype.ev = function (mask, coins) {
    coins = coins || MAX_COINS;
    var v = VARIANTS[this.variant], sum = 0, base = mask * 16, tot = this.totals[mask];
    if (!tot) return NaN;
    for (var c = 1; c < v.cats.length; c++) {
      if (this.counts[base + c]) sum += this.counts[base + c] * payFor(this.variant, c, coins);
    }
    return sum / tot;
  };
  /** Chance of each category for a hold: array indexed by category. */
  Analyzer.prototype.odds = function (mask) {
    var v = VARIANTS[this.variant], out = [], tot = this.totals[mask];
    for (var c = 0; c < v.cats.length; c++) out.push(tot ? this.counts[mask * 16 + c] / tot : 0);
    return out;
  };
  Analyzer.prototype.ranked = function (coins) {
    var list = [];
    for (var m = 0; m < 32; m++) list.push({ mask: m, ev: this.ev(m, coins) });
    // best first; equal values keep fewer held cards first, then the lower mask, so it is stable
    list.sort(function (x, y) {
      if (Math.abs(x.ev - y.ev) > 1e-9) return y.ev - x.ev;
      return POP[x.mask] - POP[y.mask] || x.mask - y.mask;
    });
    return list;
  };
  Analyzer.prototype.best = function (coins) { return this.ranked(coins)[0]; };

  /** Synchronous: exact EV of one hold (handy for tests). */
  function holdEV(cards, mask, variant, coins) {
    var an = new Analyzer(cards, variant);
    an.units = an.units.filter(function (u) { return u[0] === mask; });
    an.run();
    return an.ev(mask, coins);
  }

  function popcount5(m) { return POP[m & 31]; }

  // ===================================================================
  // The game
  // ===================================================================
  function toCents(d) { return Math.round(d * 100); }
  function toDollars(c) { return c / 100; }

  function VideoPokerGame(initialBalance, options) {
    options = options || {};
    if (typeof initialBalance !== 'number' || !(initialBalance >= 0)) throw new Error('Initial balance must be a non-negative number.');
    this._random = options.rng || options.randomFn || Math.random;
    this._initial = toCents(initialBalance);
    this._stack = [];
    this._variant = VARIANTS[options.variant] ? options.variant : 'job';
    this._coinValue = COIN_VALUES.indexOf(toCents(options.coinValue || 0)) >= 0 ? toCents(options.coinValue) : 500;
    this._coins = options.coins >= 1 && options.coins <= MAX_COINS ? options.coins | 0 : MAX_COINS;
    this._lines = LINE_OPTIONS.indexOf(options.lines) >= 0 ? options.lines : 1;
    this._ux = !!options.ultimate;
    this._fresh();
  }

  VideoPokerGame.prototype._fresh = function () {
    this._balance = this._initial;
    this._phase = 'idle';
    this._cards = [];     // five ints (the last hand's cards stay on show while idle)
    this._held = [false, false, false, false, false];
    this._stub = [];      // 47 ints, the draw order; empty when idle
    this._bet = 0;        // coins bet on the hand in play
    this._betCents = 0;
    this._last = null;    // { cat, pay (coins), win (cents), coins, variant }; line 1's hand, win = all lines
    this._rows = null;    // after a draw: one { cards, cat, pay, mult, win, next } per line
    this._mults = this._ones(this._lines);   // Ultimate X: the multiplier each line plays with next
    this._stats = { hands: 0, coinsIn: 0, coinsOut: 0, inCents: 0, outCents: 0, coached: 0, mistakes: 0, cost: 0 };
  };

  VideoPokerGame.prototype._ones = function (n) { var a = []; while (n-- > 0) a.push(1); return a; };
  VideoPokerGame.prototype._unit = function () { return this._coins * this._coinValue * (this._ux ? 2 : 1); };
  VideoPokerGame.prototype._cost = function () { return this._unit() * this._lines; };

  VideoPokerGame.prototype.reset = function () { this._stack = []; this._fresh(); };
  VideoPokerGame.prototype.setRandom = function (fn) { if (typeof fn === 'function') this._random = fn; };

  /** Cards to put on top of the next deck: the first five are dealt, the rest are drawn in order. */
  VideoPokerGame.prototype.stack = function (list) {
    var out = [], seen = {};
    (list || []).forEach(function (c) {
      var n = parseCard(c);
      if (n < 0) throw new Error('Bad card: ' + JSON.stringify(c));
      if (seen[n]) throw new Error('Card stacked twice: ' + JSON.stringify(c));
      seen[n] = 1;
      out.push(n);
    });
    this._stack = out;
  };

  VideoPokerGame.prototype._shuffle = function () {
    var d = [], i, j, t;
    for (i = 0; i < 52; i++) d.push(i);
    for (i = 51; i > 0; i--) {
      j = Math.floor(this._random() * (i + 1));
      if (j > i) j = i;
      t = d[i]; d[i] = d[j]; d[j] = t;
    }
    if (this._stack.length) {
      var top = this._stack, on = {};
      top.forEach(function (c) { on[c] = 1; });
      d = top.concat(d.filter(function (c) { return !on[c]; }));
      this._stack = [];
    }
    return d;
  };

  // ----- settings (between hands only) -----
  VideoPokerGame.prototype.setVariant = function (v) {
    if (!VARIANTS[v]) return { success: false, message: 'Unknown game.' };
    if (this._phase !== 'idle') return { success: false, message: 'Finish the hand first.' };
    if (v !== this._variant) { this._variant = v; this._last = null; this._rows = null; this._cards = []; this._mults = this._ones(this._lines); }
    return { success: true };
  };
  VideoPokerGame.prototype.setCoinValue = function (dollars) {
    var c = toCents(dollars);
    if (COIN_VALUES.indexOf(c) < 0) return { success: false, message: 'Coins are $1, $5, $25, $100 or $500.' };
    if (this._phase !== 'idle') return { success: false, message: 'Finish the hand first.' };
    if (c !== this._coinValue) this._mults = this._ones(this._lines);   // a new denomination starts over
    this._coinValue = c;
    return { success: true };
  };
  VideoPokerGame.prototype.setCoins = function (n) {
    n = n | 0;
    if (n < 1 || n > MAX_COINS) return { success: false, message: 'Bet 1 to 5 coins.' };
    if (this._phase !== 'idle') return { success: false, message: 'Finish the hand first.' };
    this._coins = n;
    return { success: true };
  };
  /** Hands played at once: 1, 3, 5 or 10. */
  VideoPokerGame.prototype.setLines = function (n) {
    if (LINE_OPTIONS.indexOf(n) < 0) return { success: false, message: 'Play 1, 3, 5 or 10 hands.' };
    if (this._phase !== 'idle') return { success: false, message: 'Finish the hand first.' };
    if (n !== this._lines) { this._lines = n; this._last = null; this._rows = null; this._cards = []; this._mults = this._ones(n); }
    return { success: true };
  };
  /** Ultimate X on or off: doubles the bet, and winning hands earn multipliers for the next hand. */
  VideoPokerGame.prototype.setUltimate = function (on) {
    if (this._phase !== 'idle') return { success: false, message: 'Finish the hand first.' };
    on = !!on;
    this._ux = on;   // earned multipliers stay and still pay once, even with it off; they just are not renewed
    return { success: true };
  };
  /** Bet One: one more coin, back to one after five. */
  VideoPokerGame.prototype.betOne = function () {
    return this.setCoins(this._coins >= MAX_COINS ? 1 : this._coins + 1);
  };

  // ----- play -----
  VideoPokerGame.prototype.canDeal = function () {
    return this._phase === 'idle' && this._cost() <= this._balance;
  };
  VideoPokerGame.prototype.deal = function () {
    if (this._phase !== 'idle') return { success: false, message: 'A hand is in play.' };
    var cost = this._cost();
    if (cost > this._balance) return { success: false, message: 'Not enough credit for this bet.' };
    var deck = this._shuffle();
    this._balance -= cost;
    this._bet = this._coins;
    this._betCents = cost;
    this._cards = deck.slice(0, 5);
    this._stub = deck.slice(5);
    this._held = [false, false, false, false, false];
    this._last = null;
    this._rows = null;
    this._phase = 'hold';
    this._stats.hands++;
    this._stats.coinsIn += cost / this._coinValue;
    this._stats.inCents += cost;
    return { success: true, cards: this.getCards() };
  };
  VideoPokerGame.prototype.toggleHold = function (i) {
    if (this._phase !== 'hold' || !(i >= 0 && i < 5)) return false;
    this._held[i] = !this._held[i];
    return this._held[i];
  };
  /** Holds from an array of five booleans or a 5-bit mask. */
  VideoPokerGame.prototype.setHolds = function (h) {
    if (this._phase !== 'hold') return false;
    if (typeof h === 'number') { var m = h; h = [0, 1, 2, 3, 4].map(function (i) { return !!(m & (1 << i)); }); }
    if (!h || h.length !== 5) return false;
    this._held = h.map(function (x) { return !!x; });
    return true;
  };
  VideoPokerGame.prototype.holdMask = function () {
    var m = 0;
    this._held.forEach(function (x, i) { if (x) m |= 1 << i; });
    return m;
  };
  VideoPokerGame.prototype.draw = function () {
    if (this._phase !== 'hold') return { success: false, message: 'Deal first.' };
    var k = 0, i, l, replaced = [];
    for (i = 0; i < 5; i++) if (!this._held[i]) replaced.push(i);
    var rows = [], totalWin = 0, totalPay = 0, ux = this._ux, variant = this._variant;
    for (l = 0; l < this._lines; l++) {
      // every line draws from its own shuffle of the 47 cards left; line 1 uses the saved stub
      var stub = this._stub;
      if (l > 0) {
        stub = this._stub.slice();
        for (i = stub.length - 1; i > 0; i--) {
          var j = Math.floor(this._random() * (i + 1));
          if (j > i) j = i;
          var t = stub[i]; stub[i] = stub[j]; stub[j] = t;
        }
      }
      var c = this._cards.slice();
      k = 0;
      for (i = 0; i < 5; i++) if (!this._held[i]) c[i] = stub[k++];
      var cat = EVAL[variant](c[0], c[1], c[2], c[3], c[4]);
      var pay = payFor(variant, cat, this._bet);
      var mult = this._mults[l];
      var win = pay * mult * this._coinValue;
      rows.push({ cards: c, cat: cat, pay: pay, mult: mult, win: win, next: ux && pay > 0 ? uxMult(variant, this._lines, cat) : 1 });
      totalWin += win;
      totalPay += pay * mult;
    }
    this._mults = rows.map(function (r) { return r.next; });
    this._cards = rows[0].cards.slice();
    this._rows = rows;
    this._balance += totalWin;
    this._stats.coinsOut += totalPay;
    this._stats.outCents += totalWin;
    this._last = { cat: rows[0].cat, pay: rows[0].pay, win: totalWin, coins: this._bet, variant: variant };
    this._phase = 'idle';
    this._stub = [];
    this._bet = 0;
    this._betCents = 0;
    var res = this.getResult();
    res.success = true;
    res.replaced = replaced;
    return res;
  };

  /** The coach's tally: one coached decision, a mistake costing `cost` coins or not. */
  VideoPokerGame.prototype.recordCoach = function (mistake, cost) {
    this._stats.coached++;
    if (mistake) { this._stats.mistakes++; this._stats.cost += Math.max(0, +cost || 0); }
  };
  VideoPokerGame.prototype.resetStats = function () {
    this._stats = { hands: 0, coinsIn: 0, coinsOut: 0, inCents: 0, outCents: 0, coached: 0, mistakes: 0, cost: 0 };
  };

  // ----- reading -----
  VideoPokerGame.prototype.getBalance = function () { return toDollars(this._balance); };
  VideoPokerGame.prototype.getPhase = function () { return this._phase; };
  VideoPokerGame.prototype.getVariant = function () { return this._variant; };
  VideoPokerGame.prototype.getCoinValue = function () { return toDollars(this._coinValue); };
  VideoPokerGame.prototype.getCoins = function () { return this._phase === 'hold' ? this._bet : this._coins; };
  VideoPokerGame.prototype.getBet = function () { return toDollars(this._phase === 'hold' ? this._betCents : this._cost()); };
  VideoPokerGame.prototype.getLines = function () { return this._lines; };
  VideoPokerGame.prototype.getUltimate = function () { return this._ux; };
  VideoPokerGame.prototype.getMults = function () { return this._mults.slice(); };
  VideoPokerGame.prototype.getCards = function () { return this._cards.map(cardOf); };
  VideoPokerGame.prototype.getCardCodes = function () { return this._cards.slice(); };
  VideoPokerGame.prototype.getHeld = function () { return this._held.slice(); };
  VideoPokerGame.prototype.getStubCodes = function () { return this._stub.slice(); };
  VideoPokerGame.prototype.getResult = function () {
    var l = this._last;
    if (!l) return null;
    var rows = this._rows ? this._rows.map(function (r) {
      return { cards: r.cards.map(cardOf), cat: r.cat, name: VARIANTS[l.variant].cats[r.cat][0], pay: r.pay, mult: r.mult, payTotal: r.pay * r.mult, win: toDollars(r.win), next: r.next };
    }) : null;
    return {
      cat: l.cat, name: VARIANTS[l.variant].cats[l.cat][0], pay: l.pay, coins: l.coins,
      win: toDollars(l.win), variant: l.variant, cards: this.getCards(),
      payTotal: rows ? rows.reduce(function (n, r) { return n + r.payTotal; }, 0) : l.pay,
      rows: rows,
    };
  };
  VideoPokerGame.prototype.getStats = function () {
    var s = this._stats;
    return {
      hands: s.hands, coinsIn: s.coinsIn, coinsOut: s.coinsOut,
      moneyIn: toDollars(s.inCents), moneyOut: toDollars(s.outCents),
      // a hand still waiting for its draw has nothing back yet, so leave its coins out
      returnPct: (function (g) {
        var inC = s.coinsIn - (g._phase === 'hold' ? g._bet : 0);
        return inC > 0 ? s.coinsOut / inC * 100 : null;
      })(this),
      coached: s.coached, mistakes: s.mistakes, cost: s.cost,
    };
  };
  VideoPokerGame.prototype.getState = function () {
    return {
      phase: this._phase,
      variant: this._variant,
      coinValue: this.getCoinValue(),
      coins: this.getCoins(),
      bet: this.getBet(),
      lines: this._lines,
      ultimate: this._ux,
      mults: this.getMults(),
      balance: this.getBalance(),
      cards: this.getCards(),
      held: this.getHeld(),
      result: this.getResult(),
      stats: this.getStats(),
    };
  };
  /** The analyzer for the hand in play (null when no hand is in play). */
  VideoPokerGame.prototype.analyzer = function () {
    return this._phase === 'hold' ? new Analyzer(this._cards, this._variant) : null;
  };

  // ----- saving -----
  VideoPokerGame.prototype.snapshot = function () {
    var s = this._stats;
    var snap = {
      v: 1,
      variant: this._variant,
      coinValue: this._coinValue,
      coins: this._coins,
      balance: this._balance,
      initial: this._initial,
      phase: this._phase,
      cards: this._cards.slice(),
      held: this._held.map(function (x) { return x ? 1 : 0; }),
      stub: this._stub.slice(),
      bet: this._bet,
      betCents: this._betCents,
      lines: this._lines,
      ux: this._ux,
      mults: this._mults.slice(),
      rows: this._rows ? this._rows.map(function (r) { return { cards: r.cards.slice(), cat: r.cat, pay: r.pay, mult: r.mult, win: r.win, next: r.next }; }) : null,
      last: this._last ? { cat: this._last.cat, pay: this._last.pay, win: this._last.win, coins: this._last.coins, variant: this._last.variant } : null,
      stats: { hands: s.hands, coinsIn: s.coinsIn, coinsOut: s.coinsOut, inCents: s.inCents, outCents: s.outCents, coached: s.coached, mistakes: s.mistakes, cost: Math.round(s.cost * 1e4) / 1e4 },
    };
    return snap;
  };

  function isInt(x, lo, hi) { return typeof x === 'number' && x === Math.floor(x) && x >= lo && (hi === undefined || x <= hi); }

  /** Resume from snapshot(). Checks everything first; returns false (and changes nothing) on a bad one. */
  VideoPokerGame.prototype.restore = function (s) {
    if (!s || typeof s !== 'object' || s.v !== 1) return false;
    if (!VARIANTS[s.variant]) return false;
    if (COIN_VALUES.indexOf(s.coinValue) < 0) return false;
    if (!isInt(s.coins, 1, MAX_COINS)) return false;
    var lines = s.lines === undefined ? 1 : s.lines, ux = s.ux === undefined ? false : s.ux;
    if (LINE_OPTIONS.indexOf(lines) < 0 || typeof ux !== 'boolean') return false;
    var mults = s.mults === undefined ? null : s.mults;
    if (mults !== null && (!Array.isArray(mults) || mults.length !== lines || !mults.every(function (m) { return isInt(m, 1, MAX_MULT); }))) return false;
    var rows = s.rows === undefined ? null : s.rows;
    if (!isInt(s.balance, 0) || !isInt(s.initial, 0)) return false;
    if (s.phase !== 'idle' && s.phase !== 'hold') return false;
    if (!Array.isArray(s.cards) || !Array.isArray(s.held) || !Array.isArray(s.stub)) return false;
    if (s.held.length !== 5 || !s.held.every(function (h) { return h === 0 || h === 1; })) return false;
    var all = s.cards.concat(s.stub), seen = {};
    for (var i = 0; i < all.length; i++) {
      if (!isInt(all[i], 0, 51) || seen[all[i]]) return false;
      seen[all[i]] = 1;
    }
    if (s.phase === 'hold') {
      if (s.cards.length !== 5 || s.stub.length !== 47) return false;
      if (!isInt(s.bet, 1, MAX_COINS) || s.betCents !== s.bet * s.coinValue * lines * (ux ? 2 : 1)) return false;
      if (s.last !== null) return false;
    } else {
      if (s.stub.length !== 0) return false;
      if (s.cards.length !== 0 && s.cards.length !== 5) return false;
      if (s.held.some(function (h) { return h; }) && s.cards.length === 0) return false;
    }
    var l = s.last;
    if (l !== null) {
      if (!l || typeof l !== 'object' || !VARIANTS[l.variant]) return false;
      if (!isInt(l.cat, 0, VARIANTS[l.variant].cats.length - 1) || !isInt(l.coins, 1, MAX_COINS)) return false;
      if (l.pay !== payFor(l.variant, l.cat, l.coins) || !isInt(l.win, 0)) return false;
      if (s.cards.length !== 5) return false;
    }
    if (rows !== null) {
      if (l === null || !Array.isArray(rows) || rows.length !== lines) return false;
      var sum = 0;
      for (var q = 0; q < rows.length; q++) {
        var rw = rows[q];
        if (!rw || !Array.isArray(rw.cards) || rw.cards.length !== 5) return false;
        var seen2 = {};
        for (var z = 0; z < 5; z++) { if (!isInt(rw.cards[z], 0, 51) || seen2[rw.cards[z]]) return false; seen2[rw.cards[z]] = 1; }
        if (!isInt(rw.cat, 0, VARIANTS[l.variant].cats.length - 1) || rw.pay !== payFor(l.variant, rw.cat, l.coins)) return false;
        if (!isInt(rw.mult, 1, MAX_MULT) || !isInt(rw.next, 1, MAX_MULT)) return false;
        if (rw.win !== rw.pay * rw.mult * s.coinValue) return false;
        sum += rw.win;
      }
      if (sum !== l.win || rows[0].cards.join() !== s.cards.join()) return false;
    } else if (lines > 1 && l !== null) return false;
    var st = s.stats;
    if (!st || typeof st !== 'object') return false;
    var keys = ['hands', 'coinsIn', 'coinsOut', 'inCents', 'outCents', 'coached', 'mistakes'];
    if (!keys.every(function (k) { return isInt(st[k], 0); })) return false;
    if (st.mistakes > st.coached) return false;
    if (typeof st.cost !== 'number' || !(st.cost >= 0) || !isFinite(st.cost)) return false;

    this._variant = s.variant;
    this._coinValue = s.coinValue;
    this._coins = s.coins;
    this._lines = lines;
    this._ux = ux;
    this._mults = mults ? mults.slice() : this._ones(lines);
    this._rows = rows ? rows.map(function (r) { return { cards: r.cards.slice(), cat: r.cat, pay: r.pay, mult: r.mult, win: r.win, next: r.next }; }) : null;
    this._balance = s.balance;
    this._initial = s.initial;
    this._phase = s.phase;
    this._cards = s.cards.slice();
    this._held = s.held.map(function (h) { return h === 1; });
    this._stub = s.stub.slice();
    this._bet = s.phase === 'hold' ? s.bet : 0;
    this._betCents = s.phase === 'hold' ? s.betCents : 0;
    this._last = l ? { cat: l.cat, pay: l.pay, win: l.win, coins: l.coins, variant: l.variant } : null;
    this._stats = { hands: st.hands, coinsIn: st.coinsIn, coinsOut: st.coinsOut, inCents: st.inCents, outCents: st.outCents, coached: st.coached, mistakes: st.mistakes, cost: st.cost };
    this._stack = [];
    return true;
  };

  // ----- statics -----
  VideoPokerGame.VARIANTS = VARIANTS;
  VideoPokerGame.VARIANT_IDS = VARIANT_IDS;
  VideoPokerGame.COIN_VALUES = COIN_VALUES.map(toDollars);
  VideoPokerGame.MAX_COINS = MAX_COINS;
  VideoPokerGame.LINE_OPTIONS = LINE_OPTIONS;
  VideoPokerGame.UX_MULT = UX_MULT;
  VideoPokerGame.uxMult = uxMult;
  VideoPokerGame.RANKS = RANKS;
  VideoPokerGame.SUITS = SUITS;
  VideoPokerGame.RANK_NAMES = RANK_NAMES;
  VideoPokerGame.evaluate = evaluate;
  VideoPokerGame.payFor = payFor;
  VideoPokerGame.parseCard = parseCard;
  VideoPokerGame.cardOf = cardOf;
  VideoPokerGame.Analyzer = Analyzer;
  VideoPokerGame.holdEV = holdEV;
  VideoPokerGame.popcount = popcount5;

  root.VideoPokerGame = VideoPokerGame;
  if (typeof module !== 'undefined' && module.exports) module.exports = VideoPokerGame;
})(typeof self !== 'undefined' ? self : this);
