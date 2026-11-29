/* =====================================================================
 * Blackjack engine — classic shoe game, no DOM.
 *
 * Rules: 1, 2, 4, 6 or 8 decks (6 by default), blackjack pays 3 to 2, dealer stands on all 17s and
 * peeks for blackjack, double on any two cards (also after a split), split
 * any pair of equal value up to 4 hands per seat, split aces get one card
 * each and cannot be re-split, late surrender, insurance pays 2 to 1 (even
 * money on a blackjack).
 *
 * Round flow:
 *   betting -> deal() -> insurance (dealer shows an ace) -> insurance(...)
 *           -> peek   -> peek()
 *           -> player -> hit / stand / double / split / surrender
 *           -> dealer -> dealerStep() until it returns { type: 'settle' }
 *           -> done   (bets may be placed again; the old cards stay on the
 *                      table until the next bet or deal)
 *
 * Money is held in whole cents; the public API speaks dollars.
 * ===================================================================== */
(function (root) {
  'use strict';

  var RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  var SUITS = ['S', 'H', 'D', 'C'];

  function cardValue(rank) {
    if (rank === 'A') return 11;
    if (rank === 'K' || rank === 'Q' || rank === 'J') return 10;
    return parseInt(rank, 10);
  }

  /** Best total of a set of cards; soft means an ace is still counted as 11. */
  function score(cards) {
    var total = 0, aces = 0, i;
    for (i = 0; i < cards.length; i++) {
      total += cardValue(cards[i].r);
      if (cards[i].r === 'A') aces++;
    }
    while (total > 21 && aces > 0) { total -= 10; aces--; }
    return { total: total, soft: aces > 0, bust: total > 21 };
  }

  var DECK_CHOICES = [1, 2, 4, 6, 8];
  /** How far into the cards the cut card sits: hand-held games are cut much shallower than a shoe. */
  function penetrationFor(decks) { return decks <= 1 ? 0.5 : decks === 2 ? 0.65 : 0.75; }

  function toCents(dollars) { return Math.round(dollars * 100); }
  function toDollars(cents) { return cents / 100; }

  function BlackjackGame(initialBalance, options) {
    options = options || {};
    if (typeof initialBalance !== 'number' || !(initialBalance >= 0)) {
      throw new Error('Initial balance must be a non-negative number.');
    }
    this.rules = {
      decks: options.decks || 6,
      seats: options.seats || 3,
      maxHands: options.maxHands || 4,     // per seat, after splits
      minBet: options.minBet || 5,
      penetration: options.penetration || penetrationFor(options.decks || 6),
    };
    this._random = options.randomFn || Math.random;
    this._initial = toCents(initialBalance);
    this._cardId = 0;
    this._shoe = [];
    this._cut = 0;
    this._stacked = 0; // cards put on top of the shoe by stack(); a shuffle must not throw them away
    this._newShoe();
    this._fresh();
  }

  BlackjackGame.prototype._fresh = function () {
    this._balance = this._initial;
    this._phase = 'betting';
    this._bets = [];
    for (var i = 0; i < this.rules.seats; i++) this._bets.push(0);
    this._betLog = [];        // for undo
    this._lastBets = null;
    this._hands = [];
    this._dealer = { cards: [], hidden: false };
    this._active = -1;
    this._roundNet = 0;
    this._rounds = 0;
  };

  // ------------------------------------------------------------------
  // Shoe
  // ------------------------------------------------------------------
  BlackjackGame.prototype._newShoe = function (midHand) {
    var cards = [], d, s, r, i, j, t;
    for (d = 0; d < this.rules.decks; d++) {
      for (s = 0; s < SUITS.length; s++) {
        for (r = 0; r < RANKS.length; r++) cards.push({ r: RANKS[r], s: SUITS[s] });
      }
    }
    var full = cards.length;
    if (midHand) {
      // the cards ran out during a hand (possible with one deck and many
      // splits): shuffle only what is not already on the table
      var out = {};
      var note = function (c) { out[c.r + c.s] = (out[c.r + c.s] || 0) + 1; };
      this._hands.forEach(function (h) { h.cards.forEach(note); });
      this._dealer.cards.forEach(note);
      cards = cards.filter(function (c) {
        if (out[c.r + c.s]) { out[c.r + c.s]--; return false; }
        return true;
      });
    }
    for (i = cards.length - 1; i > 0; i--) {
      j = Math.floor(this._random() * (i + 1));
      t = cards[i]; cards[i] = cards[j]; cards[j] = t;
    }
    // keep any stacked test cards on top
    var top = this._stacked ? this._shoe.slice(this._shoe.length - this._stacked) : [];
    this._shoe = cards.concat(top);
    // the cut card: once this few cards are left, the next round gets a new shoe
    this._cut = Math.round(full * (1 - this.rules.penetration));
  };

  BlackjackGame.prototype._draw = function () {
    if (!this._shoe.length) this._newShoe(true); // never deal from nothing
    var c = this._shoe.pop();
    if (this._stacked > 0) this._stacked--;
    return { r: c.r, s: c.s, id: ++this._cardId };
  };

  /** Change the number of decks. Only between hands; the new cards are shuffled at once. */
  BlackjackGame.prototype.setDecks = function (n) {
    if (DECK_CHOICES.indexOf(n) === -1) return { success: false, message: 'Choose 1, 2, 4, 6 or 8 decks.' };
    if (!this._canBet()) return { success: false, message: 'Finish the hand before changing decks.' };
    if (n === this.rules.decks) return { success: true, decks: n, changed: false };
    this._clearTable();
    this.rules.decks = n;
    this.rules.penetration = penetrationFor(n);
    this._stacked = 0;
    this._newShoe();
    return { success: true, decks: n, changed: true };
  };

  /**
   * Test hook: put cards on top of the shoe, first listed is dealt first.
   * Each entry is a rank ('A', '10', 'K') or rank+suit ('AS', '10H').
   */
  BlackjackGame.prototype.stack = function (list) {
    for (var i = list.length - 1; i >= 0; i--) {
      var m = /^(10|[2-9AJQK])([SHDC])?$/.exec(String(list[i]).toUpperCase());
      if (!m) throw new Error('Bad card: ' + list[i]);
      this._shoe.push({ r: m[1], s: m[2] || SUITS[i % 4] });
      this._stacked++;
    }
    return this;
  };

  // ------------------------------------------------------------------
  // Betting
  // ------------------------------------------------------------------
  BlackjackGame.prototype._canBet = function () { return this._phase === 'betting' || this._phase === 'done'; };

  /** A finished round's cards stay up until the player starts the next one. */
  BlackjackGame.prototype._clearTable = function () {
    if (this._phase !== 'done') return;
    this._hands = [];
    this._dealer = { cards: [], hidden: false };
    this._active = -1;
    this._phase = 'betting';
  };

  BlackjackGame.prototype.placeBet = function (seat, amount) {
    if (!this._canBet()) return { success: false, message: 'Wait for the hand to finish.' };
    if (!(seat >= 0 && seat < this.rules.seats) || seat !== Math.floor(seat)) return { success: false, message: 'No such seat.' };
    if (typeof amount !== 'number' || amount <= 0 || amount !== Math.floor(amount)) {
      return { success: false, message: 'Bets are whole dollars.' };
    }
    var c = toCents(amount);
    if (this._bets[seat] + c < toCents(this.rules.minBet)) {
      return { success: false, message: 'Minimum bet is $' + this.rules.minBet + '.' };
    }
    if (c > this._balance) return { success: false, message: 'Not enough credit.' };
    this._clearTable();
    this._balance -= c;
    this._bets[seat] += c;
    this._betLog.push({ seat: seat, cents: c });
    return { success: true, seat: seat, amount: amount };
  };

  BlackjackGame.prototype.undoLastBet = function () {
    if (!this._canBet() || !this._betLog.length) return { success: false, message: 'Nothing to undo.' };
    var b = this._betLog.pop();
    this._bets[b.seat] -= b.cents;
    this._balance += b.cents;
    return { success: true, seat: b.seat, refund: toDollars(b.cents) };
  };

  BlackjackGame.prototype.removeBet = function (seat) {
    if (!this._canBet() || !this._bets[seat]) return { success: false, message: 'No bet there.' };
    var c = this._bets[seat];
    this._bets[seat] = 0;
    this._balance += c;
    this._betLog = this._betLog.filter(function (b) { return b.seat !== seat; });
    return { success: true, refund: toDollars(c) };
  };

  BlackjackGame.prototype.clearBets = function () {
    if (!this._canBet()) return { success: false, refund: 0, message: 'Wait for the hand to finish.' };
    var refund = 0;
    for (var i = 0; i < this._bets.length; i++) { refund += this._bets[i]; this._bets[i] = 0; }
    this._balance += refund;
    this._betLog = [];
    return { success: refund > 0, refund: toDollars(refund) };
  };

  /** Put the previous round's bets back (on top of nothing: only when the table is empty). */
  BlackjackGame.prototype.repeatBets = function () {
    if (!this._canBet()) return { success: false, message: 'Wait for the hand to finish.' };
    if (!this._lastBets) return { success: false, message: 'No previous bets to repeat.' };
    if (this.getTotalBet() > 0) return { success: false, message: 'Clear the table before repeating.' };
    var total = 0, i;
    for (i = 0; i < this._lastBets.length; i++) total += this._lastBets[i];
    if (total > this._balance) return { success: false, message: 'Not enough credit to repeat those bets.' };
    this._clearTable();
    for (i = 0; i < this._lastBets.length; i++) {
      if (!this._lastBets[i]) continue;
      this._bets[i] = this._lastBets[i];
      this._balance -= this._lastBets[i];
      this._betLog.push({ seat: i, cents: this._lastBets[i] });
    }
    return { success: true, total: toDollars(total) };
  };

  // ------------------------------------------------------------------
  // The deal
  // ------------------------------------------------------------------
  BlackjackGame.prototype.deal = function () {
    if (!this._canBet()) return { success: false, message: 'A hand is already in play.' };
    var seats = [], i;
    for (i = 0; i < this._bets.length; i++) if (this._bets[i] > 0) seats.push(i);
    if (!seats.length) return { success: false, message: 'Place a bet first.' };

    this._clearTable();
    var shuffled = false;
    if (this._shoe.length - this._stacked <= this._cut && !this._stacked) { this._newShoe(); shuffled = true; }

    this._lastBets = this._bets.slice();
    this._hands = seats.map(function (s) {
      return {
        seat: s, cards: [], bet: this._bets[s], insurance: 0, insuranceResult: null,
        doubled: false, fromSplit: false, splitAces: false, done: false,
        blackjack: false, result: null, payout: 0,
      };
    }, this);
    this._wagered = 0;
    this._returned = 0;
    for (i = 0; i < seats.length; i++) { this._wagered += this._bets[seats[i]]; this._bets[seats[i]] = 0; }
    this._betLog = [];
    this._roundNet = 0;
    this._rounds++;

    this._dealer = { cards: [], hidden: true };
    for (var pass = 0; pass < 2; pass++) {
      for (i = 0; i < this._hands.length; i++) this._hands[i].cards.push(this._draw());
      this._dealer.cards.push(this._draw());
    }
    for (i = 0; i < this._hands.length; i++) {
      this._hands[i].blackjack = score(this._hands[i].cards).total === 21;
    }
    this._active = -1;
    this._phase = this._dealer.cards[0].r === 'A' ? 'insurance' : 'peek';
    return { success: true, shuffled: shuffled, phase: this._phase };
  };

  /**
   * Answer the insurance offer. `choice` is true (every hand), false (none),
   * or an array with one boolean per hand. A blackjack that takes it is paid
   * even money at once. Hands that cannot afford the half bet are skipped.
   */
  BlackjackGame.prototype.insurance = function (choice) {
    if (this._phase !== 'insurance') return { success: false, message: 'Insurance is not on offer.' };
    var taken = 0, skipped = 0;
    for (var i = 0; i < this._hands.length; i++) {
      var h = this._hands[i];
      var want = Array.isArray(choice) ? !!choice[i] : !!choice;
      if (!want) continue;
      if (h.blackjack) {
        // even money: paid 1 to 1 now, whatever the dealer has
        h.result = 'even'; h.done = true;
        this._pay(h, h.bet * 2);
        taken++;
        continue;
      }
      var cost = Math.round(h.bet / 2);
      if (cost > this._balance) { skipped++; continue; }
      this._balance -= cost;
      this._wagered += cost;
      h.insurance = cost;
      taken++;
    }
    this._phase = 'peek';
    return { success: true, taken: taken, skipped: skipped };
  };

  /** The dealer checks the hole card under an ace or a ten. */
  BlackjackGame.prototype.peek = function () {
    if (this._phase !== 'peek') return { success: false, message: 'Nothing to check.' };
    var up = this._dealer.cards[0];
    var dealerBJ = cardValue(up.r) >= 10 && score(this._dealer.cards).total === 21;
    var i, h;
    if (dealerBJ) {
      this._dealer.hidden = false;
      for (i = 0; i < this._hands.length; i++) {
        h = this._hands[i];
        if (h.insurance) { h.insuranceResult = 'win'; this._credit(h.insurance * 3); }
        if (h.result === 'even') continue;
        h.done = true;
        if (h.blackjack) { h.result = 'push'; this._pay(h, h.bet); }
        else h.result = 'lose';
      }
      this._finish();
      return { success: true, dealerBlackjack: true };
    }
    for (i = 0; i < this._hands.length; i++) {
      h = this._hands[i];
      if (h.insurance) h.insuranceResult = 'lose';
      if (h.blackjack && !h.done) {
        h.done = true; h.result = 'blackjack';
        this._pay(h, h.bet + Math.round(h.bet * 1.5));
      }
    }
    this._phase = 'player';
    this._active = -1;
    this._advance();
    return { success: true, dealerBlackjack: false };
  };

  // ------------------------------------------------------------------
  // Money helpers
  // ------------------------------------------------------------------
  BlackjackGame.prototype._credit = function (cents) { this._balance += cents; this._returned += cents; };
  BlackjackGame.prototype._pay = function (hand, cents) { hand.payout = cents; this._credit(cents); };

  // ------------------------------------------------------------------
  // Player decisions
  // ------------------------------------------------------------------
  BlackjackGame.prototype._hand = function () {
    return this._phase === 'player' && this._active >= 0 ? this._hands[this._active] : null;
  };

  BlackjackGame.prototype._seatHands = function (seat) {
    var n = 0;
    for (var i = 0; i < this._hands.length; i++) if (this._hands[i].seat === seat) n++;
    return n;
  };

  /** Move to the next hand that still needs a decision, or hand over to the dealer. */
  BlackjackGame.prototype._advance = function () {
    for (var i = Math.max(this._active, 0); i < this._hands.length; i++) {
      var h = this._hands[i];
      if (h.done) continue;
      if (h.cards.length === 1) h.cards.push(this._draw()); // second half of a split
      if (score(h.cards).total === 21) { h.done = true; continue; } // nothing left to decide
      this._active = i;
      return;
    }
    this._active = -1;
    this._phase = 'dealer';
  };

  /** What the active hand may do, and why not when it may not. */
  BlackjackGame.prototype.getOptions = function () {
    var h = this._hand();
    var no = { hit: false, stand: false, double: false, split: false, surrender: false, why: {} };
    if (!h) return no;
    var two = h.cards.length === 2;
    var o = { hit: true, stand: true, double: false, split: false, surrender: false, why: {} };
    if (!two) {
      o.why.double = 'Double is only on the first two cards.';
      o.why.split = 'Split is only on the first two cards.';
      o.why.surrender = 'Surrender is only on the first two cards.';
      return o;
    }
    var afford = this._balance >= h.bet;
    if (!afford) o.why.double = 'Not enough credit to double.';
    else o.double = true;

    var pair = cardValue(h.cards[0].r) === cardValue(h.cards[1].r);
    if (!pair) o.why.split = 'Split needs two cards of the same value.';
    else if (h.splitAces) o.why.split = 'Split aces cannot be split again.';
    else if (this._seatHands(h.seat) >= this.rules.maxHands) o.why.split = 'That seat already has ' + this.rules.maxHands + ' hands.';
    else if (!afford) o.why.split = 'Not enough credit to split.';
    else o.split = true;

    if (h.fromSplit) o.why.surrender = 'No surrender after a split.';
    else o.surrender = true;
    return o;
  };

  BlackjackGame.prototype._refuse = function (action) {
    if (!this._hand()) return { success: false, message: 'No hand to play.' };
    return { success: false, message: this.getOptions().why[action] || 'Not allowed now.' };
  };

  BlackjackGame.prototype.hit = function () {
    var h = this._hand();
    if (!h) return this._refuse('hit');
    var c = this._draw();
    h.cards.push(c);
    var s = score(h.cards);
    if (s.bust) { h.done = true; h.result = 'bust'; }
    else if (s.total === 21) h.done = true;
    if (h.done) this._advance();
    return { success: true, card: c, bust: s.bust, total: s.total };
  };

  BlackjackGame.prototype.stand = function () {
    var h = this._hand();
    if (!h) return this._refuse('stand');
    h.done = true;
    this._advance();
    return { success: true };
  };

  BlackjackGame.prototype.double = function () {
    var h = this._hand();
    if (!h || !this.getOptions().double) return this._refuse('double');
    this._balance -= h.bet;
    this._wagered += h.bet;
    h.bet *= 2;
    h.doubled = true;
    var c = this._draw();
    h.cards.push(c);
    h.done = true;
    var s = score(h.cards);
    if (s.bust) h.result = 'bust';
    this._advance();
    return { success: true, card: c, bust: s.bust, total: s.total };
  };

  BlackjackGame.prototype.split = function () {
    var h = this._hand();
    if (!h || !this.getOptions().split) return this._refuse('split');
    this._balance -= h.bet;
    this._wagered += h.bet;
    var aces = h.cards[0].r === 'A';
    var second = {
      seat: h.seat, cards: [h.cards[1]], bet: h.bet, insurance: 0, insuranceResult: null,
      doubled: false, fromSplit: true, splitAces: aces, done: false,
      blackjack: false, result: null, payout: 0,
    };
    h.cards = [h.cards[0]];
    h.fromSplit = true;
    h.splitAces = aces;
    h.blackjack = false;
    this._hands.splice(this._active + 1, 0, second);
    h.cards.push(this._draw());
    if (aces) {
      // one card on each ace, and that is all
      second.cards.push(this._draw());
      h.done = true; second.done = true;
    }
    this._advance();
    return { success: true, aces: aces };
  };

  BlackjackGame.prototype.surrender = function () {
    var h = this._hand();
    if (!h || !this.getOptions().surrender) return this._refuse('surrender');
    h.done = true;
    h.result = 'surrender';
    this._pay(h, Math.round(h.bet / 2));
    this._advance();
    return { success: true, refund: toDollars(h.payout) };
  };

  // ------------------------------------------------------------------
  // Dealer
  // ------------------------------------------------------------------
  BlackjackGame.prototype._liveHands = function () {
    return this._hands.filter(function (h) { return h.result === null; });
  };

  /**
   * One dealer action: turn the hole card, draw one card, or settle.
   * Call until it returns { type: 'settle' }.
   */
  BlackjackGame.prototype.dealerStep = function () {
    if (this._phase !== 'dealer') return { success: false, message: 'It is not the dealer’s turn.' };
    if (this._dealer.hidden) {
      this._dealer.hidden = false;
      return { success: true, type: 'reveal' };
    }
    var live = this._liveHands();
    var s = score(this._dealer.cards);
    if (live.length && s.total < 17) { // stands on every 17, soft included
      var c = this._draw();
      this._dealer.cards.push(c);
      return { success: true, type: 'draw', card: c };
    }
    for (var i = 0; i < live.length; i++) {
      var h = live[i], p = score(h.cards).total;
      if (s.bust || p > s.total) { h.result = 'win'; this._pay(h, h.bet * 2); }
      else if (p === s.total) { h.result = 'push'; this._pay(h, h.bet); }
      else h.result = 'lose';
    }
    this._finish();
    return { success: true, type: 'settle', net: toDollars(this._roundNet) };
  };

  /** Run the dealer to the end (tests, or skipping the animation). */
  BlackjackGame.prototype.playDealer = function () {
    var r = { success: false };
    while (this._phase === 'dealer') r = this.dealerStep();
    return r;
  };

  BlackjackGame.prototype._finish = function () {
    this._roundNet = this._returned - this._wagered;
    this._active = -1;
    this._phase = 'done';
  };

  // ------------------------------------------------------------------
  // Reading the table
  // ------------------------------------------------------------------
  BlackjackGame.prototype.getBalance = function () { return toDollars(this._balance); };
  BlackjackGame.prototype.getPhase = function () { return this._phase; };
  BlackjackGame.prototype.inRound = function () { return !this._canBet(); };
  BlackjackGame.prototype.getTotalBet = function () {
    var t = 0;
    for (var i = 0; i < this._bets.length; i++) t += this._bets[i];
    return toDollars(t);
  };
  /** Everything riding right now: bets waiting for the deal, or wagers in play. */
  BlackjackGame.prototype.getTotalAtRisk = function () {
    if (this._canBet()) return this.getTotalBet();
    var t = 0;
    this._hands.forEach(function (h) { if (h.result === null) t += h.bet; if (h.insuranceResult === null) t += h.insurance; });
    return toDollars(t);
  };
  BlackjackGame.prototype.hasLastBets = function () { return !!this._lastBets; };

  BlackjackGame.prototype.getState = function () {
    var d = this._dealer;
    var shown = d.hidden ? d.cards.slice(0, 1) : d.cards;
    var ds = score(shown);
    return {
      phase: this._phase,
      balance: toDollars(this._balance),
      bets: this._bets.map(toDollars),
      lastBets: this._lastBets ? this._lastBets.map(toDollars) : null,
      active: this._active,
      hands: this._hands.map(function (h, i) {
        var s = score(h.cards);
        return {
          index: i, seat: h.seat, cards: h.cards.slice(), bet: toDollars(h.bet),
          insurance: toDollars(h.insurance), insuranceResult: h.insuranceResult,
          total: s.total, soft: s.soft, bust: s.bust, blackjack: h.blackjack,
          doubled: h.doubled, fromSplit: h.fromSplit, splitAces: h.splitAces,
          done: h.done, result: h.result, payout: toDollars(h.payout),
        };
      }),
      dealer: {
        cards: d.cards.map(function (c, i) { return d.hidden && i === 1 ? { id: c.id, hidden: true } : c; }),
        hidden: d.hidden, total: ds.total, soft: ds.soft, bust: ds.bust,
        blackjack: !d.hidden && d.cards.length === 2 && ds.total === 21,
      },
      roundNet: toDollars(this._roundNet),
      rounds: this._rounds,
      shoe: this._shoe.length,
      shoeSize: this.rules.decks * 52,
    };
  };

  BlackjackGame.prototype.reset = function () {
    this._stacked = 0;
    this._newShoe();
    this._fresh();
  };

  root.BlackjackGame = BlackjackGame;
  root.BlackjackScore = score;
  root.BlackjackDecks = DECK_CHOICES;
})(typeof self !== 'undefined' ? self : this);
