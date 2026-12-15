/* =====================================================================
 * Baccarat engine (punto banco), no DOM, no timers.
 *
 * Rules: an 8-deck shoe with a cut card 16 cards from the end (the round
 * after the cut card shows is dealt from a fresh shoe); on every new shoe the
 * first card is turned and that many cards are burned (10 and pictures burn
 * 10). Card values: A = 1, 2-9 face, 10/J/Q/K = 0; totals are mod 10.
 *
 *   Player and Banker get two cards each (P, B, P, B).
 *   A natural (8 or 9 on either side) ends the coup: nobody draws.
 *   Player draws on 0-5 and stands on 6-7.
 *   If Player stood, Banker draws on 0-5 and stands on 6-7.
 *   If Player drew, Banker follows the tableau on Player's third card:
 *     Banker 0-2 draws; 3 draws unless it was an 8; 4 draws on 2-7;
 *     5 draws on 4-7; 6 draws on 6-7; 7 stands.
 *
 * Bets: Player 1:1, Banker 1:1 less 5% commission (rounded half up to the
 * cent), Tie 8:1 (Player and Banker bets push on a tie), Player Pair and
 * Banker Pair 11:1 (the first two cards of that hand are the same rank).
 *
 * Round flow:
 *   betting -> deal()   the whole coup is decided at once and returned as
 *                       ordered card events ("steps") for the table to show
 *           -> reveal   -> settle() pays the bets
 *           -> done     (the cards stay up; a new bet clears them)
 *
 * Money is held in whole cents; the public API speaks dollars.
 * ===================================================================== */
(function (root) {
  'use strict';

  var RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  var SUITS = ['S', 'H', 'D', 'C'];
  var SPOTS = ['player', 'banker', 'tie', 'ppair', 'bpair'];
  var CARD_RE = /^(10|T|[2-9AJQK])([SHDC])?$/;

  /** Baccarat value of a rank: A = 1, 2-9 face value, ten and pictures 0. */
  function cardValue(rank) {
    if (rank === 'A') return 1;
    if (rank === '10' || rank === 'J' || rank === 'Q' || rank === 'K') return 0;
    return parseInt(rank, 10);
  }
  /** How many cards a turned burn card sends to the discard rack (ten and pictures count 10). */
  function burnValue(rank) {
    var v = cardValue(rank);
    return v === 0 ? 10 : v;
  }
  function handTotal(cards) {
    var t = 0;
    for (var i = 0; i < cards.length; i++) t += cardValue(cards[i].r);
    return t % 10;
  }
  /** Player's rule on two cards (no natural on the table). */
  function playerDraws(total) { return total <= 5; }
  /**
   * Banker's rule (no natural on the table). `p3` is the value (0-9) of
   * Player's third card, or null when Player stood.
   */
  function bankerDraws(total, p3) {
    if (p3 === null || p3 === undefined) return total <= 5;
    if (total <= 2) return true;
    if (total === 3) return p3 !== 8;
    if (total === 4) return p3 >= 2 && p3 <= 7;
    if (total === 5) return p3 >= 4 && p3 <= 7;
    if (total === 6) return p3 === 6 || p3 === 7;
    return false;
  }

  function code(c) { return c.r + c.s; }
  /** Two characters a card, ten written T: the compact form used in saves. */
  function packCards(list) {
    var s = '';
    for (var i = 0; i < list.length; i++) s += (list[i].r === '10' ? 'T' : list[i].r) + list[i].s;
    return s;
  }
  function unpackCards(s) {
    var out = [];
    for (var i = 0; i < s.length; i += 2) {
      var r = s.charAt(i), su = s.charAt(i + 1);
      if (r === 'T') r = '10';
      if (RANKS.indexOf(r) === -1 || SUITS.indexOf(su) === -1) return null;
      out.push({ r: r, s: su });
    }
    return out;
  }
  function parseCard(x, i) {
    var m = CARD_RE.exec(String(x).toUpperCase());
    if (!m) throw new Error('Bad card: ' + x);
    return { r: m[1] === 'T' ? '10' : m[1], s: m[2] || SUITS[i % 4] };
  }

  function toCents(d) { return Math.round(d * 100); }
  function toDollars(c) { return c / 100; }
  /** 5% of a Banker bet in cents, rounded half up. */
  function commissionOf(cents) { return Math.floor((cents * 5 + 50) / 100); }

  function emptyBets() { return { player: 0, banker: 0, tie: 0, ppair: 0, bpair: 0 }; }
  function copyBets(b) { return { player: b.player, banker: b.banker, tie: b.tie, ppair: b.ppair, bpair: b.bpair }; }
  function sumBets(b) { return b.player + b.banker + b.tie + b.ppair + b.bpair; }

  /**
   * Who won and what every bet returns, from the cards and the stakes (cents).
   * returned = what goes back to the credit (stake included); net = returned - stake.
   */
  function resolve(stakes, pCards, bCards) {
    var pt = handTotal(pCards), bt = handTotal(bCards);
    var winner = pt > bt ? 'player' : bt > pt ? 'banker' : 'tie';
    var pPair = pCards.length >= 2 && pCards[0].r === pCards[1].r;
    var bPair = bCards.length >= 2 && bCards[0].r === bCards[1].r;
    var lines = {}, returned = 0, staked = 0, commission = 0;
    SPOTS.forEach(function (k) {
      var s = stakes[k] || 0;
      if (!s) return;
      var res, back = 0, com = 0;
      if (k === 'player' || k === 'banker') {
        if (winner === 'tie') { res = 'push'; back = s; }
        else if (winner === k) {
          res = 'win';
          if (k === 'banker') { com = commissionOf(s); back = s + s - com; }
          else back = s + s;
        } else res = 'lose';
      } else if (k === 'tie') {
        if (winner === 'tie') { res = 'win'; back = s * 9; } else res = 'lose';
      } else {
        var hit = k === 'ppair' ? pPair : bPair;
        if (hit) { res = 'win'; back = s * 12; } else res = 'lose';
      }
      lines[k] = { stake: s, result: res, returned: back, net: back - s, commission: com };
      returned += back; staked += s; commission += com;
    });
    return {
      winner: winner,
      player: { total: pt, natural: pCards.length === 2 && pt >= 8, pair: pPair, cards: pCards.length },
      banker: { total: bt, natural: bCards.length === 2 && bt >= 8, pair: bPair, cards: bCards.length },
      lines: lines,
      staked: staked,
      returned: returned,
      net: returned - staked,
      commission: commission,
    };
  }

  /** One finished coup on the scoreboard, as a short string: winner, totals, flags. e.g. "B47pn" */
  function historyCode(o) {
    return (o.winner === 'player' ? 'P' : o.winner === 'banker' ? 'B' : 'T') +
      o.player.total + o.banker.total +
      (o.player.pair ? 'p' : '') + (o.banker.pair ? 'b' : '') +
      (o.player.natural || o.banker.natural ? 'n' : '');
  }
  var HIST_RE = /^[PBT][0-9][0-9]p?b?n?$/;
  function parseHistory(h) {
    return {
      w: h.charAt(0),
      p: +h.charAt(1),
      b: +h.charAt(2),
      pp: h.indexOf('p', 3) !== -1,
      bp: h.indexOf('b', 3) !== -1,
      n: h.indexOf('n', 3) !== -1,
    };
  }

  // ------------------------------------------------------------------
  // The game
  // ------------------------------------------------------------------
  var DEFAULT_MAX = { player: 25000, banker: 25000, tie: 5000, ppair: 5000, bpair: 5000 };

  function BaccaratGame(initialBalance, options) {
    options = options || {};
    if (typeof initialBalance !== 'number' || !(initialBalance >= 0)) {
      throw new Error('Initial balance must be a non-negative number.');
    }
    var max = {};
    SPOTS.forEach(function (k) { max[k] = (options.maxBet && options.maxBet[k]) || DEFAULT_MAX[k]; });
    this.rules = {
      decks: options.decks || 8,
      cut: options.cut != null ? options.cut : 16,   // reshuffle when fewer than this many cards remain
      burn: options.burn !== false,
      minBet: options.minBet || 5,                     // per spot, in dollars
      maxBet: max,                                     // per spot, in dollars
    };
    this._random = options.rng || options.randomFn || Math.random;
    this._initial = toCents(initialBalance);
    this._shoe = [];
    this._stacked = 0;
    this._shoeNo = 0;
    this._burned = 0;
    this._burnCard = null;
    this._fresh();
    this._newShoe();
  }

  BaccaratGame.prototype._fresh = function () {
    this._balance = this._initial;
    this._phase = 'betting';
    this._bets = emptyBets();
    this._betLog = [];
    this._lastBets = null;
    this._round = null;
    this._history = [];
    this._rounds = 0;
    this._wagered = 0;
    this._returned = 0;
  };

  /** Start a new game: credit back to the start, empty scoreboard, fresh shoe. */
  BaccaratGame.prototype.reset = function () {
    this._fresh();
    this._stacked = 0;
    this._newShoe();
  };

  /** Swap the random source used for shuffling (tests, the debug hook). */
  BaccaratGame.prototype.setRng = function (fn) {
    if (typeof fn === 'function') this._random = fn;
  };

  // ------------------------------------------------------------------
  // Shoe
  // ------------------------------------------------------------------
  BaccaratGame.prototype._newShoe = function () {
    var cards = [], d, s, r, i, j, t;
    for (d = 0; d < this.rules.decks; d++) {
      for (s = 0; s < SUITS.length; s++) {
        for (r = 0; r < RANKS.length; r++) cards.push({ r: RANKS[r], s: SUITS[s] });
      }
    }
    for (i = cards.length - 1; i > 0; i--) {
      j = Math.floor(this._random() * (i + 1));
      t = cards[i]; cards[i] = cards[j]; cards[j] = t;
    }
    // the shoe deals from the end of the array
    this._burnCard = null;
    this._burned = 0;
    if (this.rules.burn) {
      var first = cards.pop();
      var n = Math.min(burnValue(first.r), cards.length);
      for (i = 0; i < n; i++) cards.pop();
      this._burnCard = first;
      this._burned = n + 1;
    }
    // stacked test cards stay on top through a shuffle
    var top = this._stacked ? this._shoe.slice(this._shoe.length - this._stacked) : [];
    this._shoe = cards.concat(top);
    this._shoeNo++;
    this._history = [];
  };

  BaccaratGame.prototype._draw = function () {
    if (!this._shoe.length) {
      // cannot happen with the cut card in place; never deal from nothing
      var keep = this._history;
      this._newShoe();
      this._history = keep;
    }
    var c = this._shoe.pop();
    if (this._stacked > 0) this._stacked--;
    return { r: c.r, s: c.s };
  };

  /**
   * Test hook: put cards on top of the shoe, first listed is dealt first.
   * Entries are a rank ('A', '10', 'T', 'K') or rank+suit ('AS', '10H', 'TH').
   */
  BaccaratGame.prototype.stack = function (list) {
    for (var i = list.length - 1; i >= 0; i--) {
      this._shoe.push(parseCard(list[i], i));
      this._stacked++;
    }
    return this;
  };

  /** Shuffle a fresh shoe now (between rounds only). */
  BaccaratGame.prototype.shuffle = function () {
    if (this._phase === 'reveal') return { success: false, message: 'Finish the coup first.' };
    this._stacked = 0;
    this._newShoe();
    return { success: true, burned: this._burned, burnCard: this._burnCard ? code(this._burnCard) : null };
  };

  BaccaratGame.prototype.getShoe = function () {
    return {
      remaining: this._shoe.length,
      size: this.rules.decks * 52,
      cut: this.rules.cut,
      burned: this._burned,
      burnCard: this._burnCard ? code(this._burnCard) : null,
      shoeNo: this._shoeNo,
      cutReached: this._shoe.length < this.rules.cut,
    };
  };

  /** How many of each rank are left in the shoe, e.g. { A: 32, '10': 32, ... } (tests). */
  BaccaratGame.prototype.shoeCounts = function () {
    var out = {};
    RANKS.forEach(function (r) { out[r] = 0; });
    this._shoe.forEach(function (c) { out[c.r]++; });
    return out;
  };

  // ------------------------------------------------------------------
  // Betting
  // ------------------------------------------------------------------
  BaccaratGame.prototype._canBet = function () { return this._phase === 'betting' || this._phase === 'done'; };

  /** A finished coup stays on the table until the next bet or deal. */
  BaccaratGame.prototype._clearTable = function () {
    if (this._phase !== 'done') return;
    this._round = null;
    this._phase = 'betting';
  };

  BaccaratGame.prototype.placeBet = function (spot, amount) {
    if (!this._canBet()) return { success: false, message: 'Wait for the coup to finish.' };
    if (SPOTS.indexOf(spot) === -1) return { success: false, message: 'No such bet.' };
    if (typeof amount !== 'number' || !(amount > 0) || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
      return { success: false, message: 'Bets are in dollars and cents.' };
    }
    var c = toCents(amount);
    var now = this._bets[spot] + c;
    if (now < toCents(this.rules.minBet)) return { success: false, message: 'Minimum bet is $' + this.rules.minBet + '.' };
    if (now > toCents(this.rules.maxBet[spot])) {
      return { success: false, message: 'Table limit on this bet is $' + this.rules.maxBet[spot].toLocaleString('en-US') + '.' };
    }
    if (c > this._balance) return { success: false, message: 'Not enough credit.' };
    this._clearTable();
    this._balance -= c;
    this._bets[spot] = now;
    this._betLog.push({ spot: spot, cents: c });
    return { success: true, spot: spot, amount: amount, total: toDollars(now) };
  };

  BaccaratGame.prototype.undoLastBet = function () {
    if (!this._canBet() || !this._betLog.length) return { success: false, message: 'Nothing to undo.' };
    var b = this._betLog.pop();
    this._bets[b.spot] -= b.cents;
    this._balance += b.cents;
    return { success: true, spot: b.spot, refund: toDollars(b.cents) };
  };

  BaccaratGame.prototype.clearBets = function () {
    if (!this._canBet()) return { success: false, message: 'Wait for the coup to finish.' };
    var t = sumBets(this._bets);
    if (!t) return { success: false, message: 'No bets to clear.' };
    this._balance += t;
    this._bets = emptyBets();
    this._betLog = [];
    return { success: true, refund: toDollars(t) };
  };

  /** Place the last coup's bets again (on top of nothing: only when the layout is empty). */
  BaccaratGame.prototype.rebet = function () {
    if (!this._canBet()) return { success: false, message: 'Wait for the coup to finish.' };
    if (!this._lastBets) return { success: false, message: 'No previous bets.' };
    if (sumBets(this._bets)) return { success: false, message: 'Clear the layout first.' };
    var need = sumBets(this._lastBets);
    if (need > this._balance) return { success: false, message: 'Not enough credit to rebet.' };
    var self = this;
    this._clearTable();
    SPOTS.forEach(function (k) {
      var c = self._lastBets[k];
      if (!c) return;
      self._balance -= c;
      self._bets[k] = c;
      self._betLog.push({ spot: k, cents: c });
    });
    return { success: true, amount: toDollars(need) };
  };

  // ------------------------------------------------------------------
  // The coup
  // ------------------------------------------------------------------
  /**
   * Deal a whole coup. Returns { success, steps, outcome, shuffled, burn }.
   * steps: the cards in the order they are dealt and turned:
   *   { who: 'player'|'banker', card: 'KH', r, s, value, index (0-2), total (that hand after this card) }
   * The bets are paid by settle().
   */
  BaccaratGame.prototype.deal = function () {
    if (!this._canBet()) return { success: false, message: 'The coup is already dealt.' };
    if (!sumBets(this._bets)) return { success: false, message: 'Place a bet first.' };
    this._clearTable();
    var shuffled = false;
    if (this._shoe.length < this.rules.cut) {
      this._newShoe();
      shuffled = true;
    }
    var p = [], b = [], steps = [];
    var self = this;
    function give(who, hand) {
      var c = self._draw();
      hand.push(c);
      steps.push({ who: who, card: code(c), r: c.r, s: c.s, value: cardValue(c.r), index: hand.length - 1, total: handTotal(hand) });
      return c;
    }
    give('player', p); give('banker', b); give('player', p); give('banker', b);
    var pt = handTotal(p), bt = handTotal(b);
    if (pt < 8 && bt < 8) {
      var p3 = null;
      if (playerDraws(pt)) p3 = cardValue(give('player', p).r);
      if (bankerDraws(bt, p3)) give('banker', b);
    }
    var stakes = copyBets(this._bets);
    this._round = { player: p, banker: b, stakes: stakes };
    this._lastBets = copyBets(stakes);
    this._bets = emptyBets();
    this._betLog = [];
    this._phase = 'reveal';
    return {
      success: true,
      steps: steps,
      outcome: this._publicOutcome(resolve(stakes, p, b)),
      shuffled: shuffled,
      burn: shuffled && this._burnCard ? { card: code(this._burnCard), count: this._burned } : null,
    };
  };

  /** The steps of the coup on the table (to redraw a restored round). */
  BaccaratGame.prototype.steps = function () {
    var r = this._round;
    if (!r) return [];
    var order = [['player', 0], ['banker', 0], ['player', 1], ['banker', 1], ['player', 2], ['banker', 2]];
    var out = [];
    order.forEach(function (o) {
      var hand = r[o[0]], c = hand[o[1]];
      if (!c) return;
      out.push({ who: o[0], card: code(c), r: c.r, s: c.s, value: cardValue(c.r), index: o[1], total: handTotal(hand.slice(0, o[1] + 1)) });
    });
    return out;
  };

  /** Pay the coup dealt by deal(). */
  BaccaratGame.prototype.settle = function () {
    if (this._phase !== 'reveal' || !this._round) return { success: false, message: 'Nothing to settle.' };
    var r = this._round;
    var o = resolve(r.stakes, r.player, r.banker);
    this._balance += o.returned;
    this._wagered += o.staked;
    this._returned += o.returned;
    this._rounds++;
    this._history.push(historyCode(o));
    if (this._history.length > 160) this._history.splice(0, this._history.length - 160);
    this._phase = 'done';
    var pub = this._publicOutcome(o);
    pub.success = true;
    return pub;
  };

  BaccaratGame.prototype._publicOutcome = function (o) {
    var lines = {};
    Object.keys(o.lines).forEach(function (k) {
      var l = o.lines[k];
      lines[k] = { stake: toDollars(l.stake), result: l.result, returned: toDollars(l.returned), net: toDollars(l.net), commission: toDollars(l.commission) };
    });
    return {
      winner: o.winner,
      player: o.player,
      banker: o.banker,
      lines: lines,
      staked: toDollars(o.staked),
      returned: toDollars(o.returned),
      net: toDollars(o.net),
      commission: toDollars(o.commission),
    };
  };

  // ------------------------------------------------------------------
  // Reading the table
  // ------------------------------------------------------------------
  BaccaratGame.prototype.getPhase = function () { return this._phase; };
  BaccaratGame.prototype.getBalance = function () { return toDollars(this._balance); };
  BaccaratGame.prototype.getTotalBet = function () { return toDollars(sumBets(this._bets)); };
  BaccaratGame.prototype.inRound = function () { return this._phase === 'reveal'; };
  BaccaratGame.prototype.getBets = function () {
    var b = this._bets, out = {};
    SPOTS.forEach(function (k) { out[k] = toDollars(b[k]); });
    return out;
  };
  BaccaratGame.prototype.getLastBets = function () {
    if (!this._lastBets) return null;
    var b = this._lastBets, out = {};
    SPOTS.forEach(function (k) { out[k] = toDollars(b[k]); });
    return out;
  };
  /** The scoreboard of this shoe, oldest first: [{ w: 'P'|'B'|'T', p, b, pp, bp, n }]. */
  BaccaratGame.prototype.getHistory = function () { return this._history.map(parseHistory); };

  BaccaratGame.prototype.getState = function () {
    var r = this._round;
    var st = {
      phase: this._phase,
      balance: toDollars(this._balance),
      bets: this.getBets(),
      totalBet: this.getTotalBet(),
      lastBets: this.getLastBets(),
      canUndo: this._canBet() && this._betLog.length > 0,
      round: null,
      history: this.getHistory(),
      shoe: this.getShoe(),
      rounds: this._rounds,
      wagered: toDollars(this._wagered),
      returned: toDollars(this._returned),
    };
    if (r) {
      st.round = {
        player: r.player.map(code),
        banker: r.banker.map(code),
        stakes: (function () { var o = {}; SPOTS.forEach(function (k) { o[k] = toDollars(r.stakes[k]); }); return o; })(),
        outcome: this._publicOutcome(resolve(r.stakes, r.player, r.banker)),
        settled: this._phase === 'done',
      };
    }
    return st;
  };

  // ------------------------------------------------------------------
  // Save / resume
  // ------------------------------------------------------------------
  var SNAPSHOT_VERSION = 1;
  var PHASES = ['betting', 'reveal', 'done'];

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isCount(v) { return typeof v === 'number' && Number.isInteger(v) && v >= 0; }
  function betsOk(b) { return isObj(b) && SPOTS.every(function (k) { return isCount(b[k]); }); }
  function cardsStr(s) { return typeof s === 'string' && s.length % 2 === 0 && unpackCards(s) !== null; }

  /**
   * Everything needed to carry on exactly where the game is: plain JSON.
   * Money in cents; the shoe and the coup on the table as two-character card
   * codes (T for ten), the shoe listed bottom first.
   */
  BaccaratGame.prototype.snapshot = function () {
    var r = this._round;
    return {
      v: SNAPSHOT_VERSION,
      decks: this.rules.decks,
      initial: this._initial,
      balance: this._balance,
      phase: this._phase,
      bets: copyBets(this._bets),
      betLog: this._betLog.map(function (b) { return [b.spot, b.cents]; }),
      lastBets: this._lastBets ? copyBets(this._lastBets) : null,
      round: r ? { p: packCards(r.player), b: packCards(r.banker), stakes: copyBets(r.stakes) } : null,
      history: this._history.slice(),
      rounds: this._rounds,
      wagered: this._wagered,
      returned: this._returned,
      shoe: packCards(this._shoe),
      stacked: this._stacked,
      shoeNo: this._shoeNo,
      burned: this._burned,
      burnCard: this._burnCard ? packCards([this._burnCard]) : '',
    };
  };

  function validSnapshot(snap, decks) {
    if (!isObj(snap) || snap.v !== SNAPSHOT_VERSION || snap.decks !== decks) return false;
    if (!isCount(snap.initial) || !isCount(snap.balance)) return false;
    if (PHASES.indexOf(snap.phase) === -1) return false;
    if (!betsOk(snap.bets)) return false;
    if (!Array.isArray(snap.betLog) || !snap.betLog.every(function (b) {
      return Array.isArray(b) && b.length === 2 && SPOTS.indexOf(b[0]) !== -1 && isCount(b[1]) && b[1] > 0;
    })) return false;
    if (snap.lastBets !== null && !betsOk(snap.lastBets)) return false;
    if (!Array.isArray(snap.history) || snap.history.length > 160 ||
        !snap.history.every(function (h) { return typeof h === 'string' && HIST_RE.test(h); })) return false;
    if (!isCount(snap.rounds) || !isCount(snap.wagered) || !isCount(snap.returned)) return false;
    if (!cardsStr(snap.shoe) || snap.shoe.length / 2 > decks * 52 + (snap.stacked || 0)) return false;
    if (!isCount(snap.stacked) || snap.stacked > snap.shoe.length / 2) return false;
    if (!isCount(snap.shoeNo) || !isCount(snap.burned)) return false;
    if (snap.burnCard !== '' && !(cardsStr(snap.burnCard) && snap.burnCard.length === 2)) return false;
    var r = snap.round;
    if (snap.phase === 'betting') {
      if (r !== null) return false;
    } else {
      if (!isObj(r) || !cardsStr(r.p) || !cardsStr(r.b) || !betsOk(r.stakes)) return false;
      var np = r.p.length / 2, nb = r.b.length / 2;
      if (np < 2 || np > 3 || nb < 2 || nb > 3) return false;
      if (!sumBets(r.stakes)) return false;
      // the cards must be a coup the rules could have dealt
      if (!legalCoup(unpackCards(r.p), unpackCards(r.b))) return false;
    }
    if (snap.phase === 'reveal' && (sumBets(snap.bets) || snap.betLog.length)) return false;
    var logged = emptyBets();
    snap.betLog.forEach(function (b) { logged[b[0]] += b[1]; });
    if (!SPOTS.every(function (k) { return logged[k] <= snap.bets[k]; })) return false;
    return true;
  }

  /** Would the tableau have dealt exactly these hands? */
  function legalCoup(p, b) {
    var pt = handTotal(p.slice(0, 2)), bt = handTotal(b.slice(0, 2));
    if (pt >= 8 || bt >= 8) return p.length === 2 && b.length === 2;
    var pDraw = playerDraws(pt);
    if ((p.length === 3) !== pDraw) return false;
    var bDraw = bankerDraws(bt, pDraw ? cardValue(p[2].r) : null);
    return (b.length === 3) === bDraw;
  }

  /** Resume from snapshot(). Validates first: anything invalid returns false and changes nothing. */
  BaccaratGame.prototype.restore = function (snap) {
    var ok;
    try { ok = validSnapshot(snap, this.rules.decks); } catch (e) { ok = false; }
    if (!ok) return false;
    this._initial = snap.initial;
    this._balance = snap.balance;
    this._phase = snap.phase;
    this._bets = copyBets(snap.bets);
    this._betLog = snap.betLog.map(function (b) { return { spot: b[0], cents: b[1] }; });
    this._lastBets = snap.lastBets ? copyBets(snap.lastBets) : null;
    this._round = snap.round ? { player: unpackCards(snap.round.p), banker: unpackCards(snap.round.b), stakes: copyBets(snap.round.stakes) } : null;
    this._history = snap.history.slice();
    this._rounds = snap.rounds;
    this._wagered = snap.wagered;
    this._returned = snap.returned;
    this._shoe = unpackCards(snap.shoe);
    this._stacked = snap.stacked;
    this._shoeNo = snap.shoeNo;
    this._burned = snap.burned;
    this._burnCard = snap.burnCard ? unpackCards(snap.burnCard)[0] : null;
    return true;
  };

  BaccaratGame.SNAPSHOT_VERSION = SNAPSHOT_VERSION;
  BaccaratGame.SPOTS = SPOTS;

  // ==================================================================
  // Scoreboard roads (pure: history in, cells out)
  // ==================================================================
  /**
   * Bead plate: one cell per coup, ties included, filled down columns of `rows`.
   * Returns [{ col, row, w, p, b, pp, bp, n }].
   */
  function beadPlate(history, rows) {
    rows = rows || 6;
    return history.map(function (h, i) {
      return { col: Math.floor(i / rows), row: i % rows, w: h.w, p: h.p, b: h.b, pp: h.pp, bp: h.bp, n: h.n };
    });
  }

  /**
   * Big road: Banker and Player wins only. A column is a streak; a change of
   * winner starts a new column. A tie is marked on the cell before it (a tie
   * before any decision is marked on the first cell). A streak longer than
   * the board is tall (or blocked by an older tail) turns right along its
   * last row: the "dragon tail".
   * Returns { cells: [{ col, row, w, ties, pp, bp, n, streak }], cols }.
   */
  function bigRoad(history, rows) {
    rows = rows || 6;
    var cells = [], taken = {}, last = null, leadTies = 0;
    var streakCol = -1, streak = -1, col = 0, row = 0, turned = false;
    function key(c, r) { return c + ':' + r; }
    history.forEach(function (h) {
      if (h.w === 'T') {
        if (last) last.ties++;
        else leadTies++;
        // a pair on a tie coup is still worth a dot
        if (last) { last.pp = last.pp || h.pp; last.bp = last.bp || h.bp; }
        return;
      }
      if (!last || last.w !== h.w) {
        streak++;
        streakCol++;
        while (taken[key(streakCol, 0)]) streakCol++;
        col = streakCol; row = 0; turned = false;
      } else if (!turned && row + 1 < rows && !taken[key(col, row + 1)]) {
        row++;
      } else {
        turned = true;
        col++;
      }
      var c = { col: col, row: row, w: h.w, ties: 0, pp: h.pp, bp: h.bp, n: h.n, streak: streak };
      if (!last && leadTies) { c.ties = leadTies; leadTies = 0; }
      taken[key(col, row)] = true;
      cells.push(c);
      last = c;
    });
    var cols = 0;
    cells.forEach(function (c) { if (c.col + 1 > cols) cols = c.col + 1; });
    return { cells: cells, cols: cols, leadTies: leadTies };
  }

  /** House edge of each bet (8 decks, these pays), as a percentage. */
  var HOUSE_EDGE = { banker: 1.06, player: 1.24, tie: 14.36, ppair: 10.36, bpair: 10.36 };

  root.BaccaratGame = BaccaratGame;
  root.BaccaratRules = {
    cardValue: cardValue,
    burnValue: burnValue,
    handTotal: function (list) { return handTotal(list.map(function (x, i) { return typeof x === 'string' ? parseCard(x, i) : x; })); },
    playerDraws: playerDraws,
    bankerDraws: bankerDraws,
    commission: function (dollars) { return toDollars(commissionOf(toCents(dollars))); },
    resolve: function (stakesDollars, pList, bList) {
      var st = emptyBets();
      Object.keys(stakesDollars || {}).forEach(function (k) { if (SPOTS.indexOf(k) !== -1) st[k] = toCents(stakesDollars[k]); });
      var g = BaccaratGame.prototype._publicOutcome;
      return g(resolve(st, pList.map(parseCard), bList.map(parseCard)));
    },
    spots: SPOTS,
    houseEdge: HOUSE_EDGE,
  };
  root.BaccaratRoads = { beadPlate: beadPlate, bigRoad: bigRoad, parse: parseHistory };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { BaccaratGame: BaccaratGame, BaccaratRules: root.BaccaratRules, BaccaratRoads: root.BaccaratRoads };
  }
})(typeof self !== 'undefined' ? self : this);
