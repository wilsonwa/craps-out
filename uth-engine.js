/* =====================================================================
 * Ultimate Texas Hold'em engine (the casino table game played against the
 * dealer, not poker against other players). No DOM, no timers.
 *
 * Rules (Wizard of Odds, wizardofodds.com/games/ultimate-texas-hold-em/):
 *   Ante and Blind, always equal, both required; Trips is optional.
 *   One 52-card deck, shuffled for every hand. The player and the dealer
 *   get two cards each; five community cards follow (flop 3, then 2).
 *   Pre-flop: check, or a Play bet of 4x or 3x the Ante.
 *   Flop:     if you checked, a Play bet of 2x the Ante, or check.
 *   River:    if you checked twice, a Play bet of 1x the Ante, or fold
 *             (fold loses Ante and Blind). Only one Play bet a hand.
 *   Showdown: best five of seven. The dealer qualifies with a pair or better.
 *     Play   1:1 if you beat the dealer, loses if you lose, pushes on a tie.
 *     Ante   pushes if the dealer does not qualify; otherwise 1:1 / lose / push.
 *     Blind  a win pays on a straight or better (table below), a win with
 *            less pushes; a loss loses it; a tie pushes.
 *     Trips  pays on your own final hand whatever the dealer has, fold or not.
 *
 * Deal order (what stack() puts on top): your two cards, the dealer's two,
 * the flop (3), then turn and river: P P D D F F F T R. All nine cards are
 * taken at deal(); the table shows them street by street.
 *
 * Cards are integers 0..51: rank = c >> 2 (0 = deuce .. 12 = ace),
 * suit = c & 3 (S H D C). As text: 'AS', 'TD', '10H', '7c'.
 * Money is held in whole cents; the public API speaks dollars.
 * ===================================================================== */
(function (root) {
  'use strict';

  var RANK_CH = '23456789TJQKA';
  var SUIT_CH = 'SHDC';
  var CAT = 0x100000;
  var CATS = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];
  var ONE = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
  var MANY = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

  function toCents(d) { return Math.round(d * 100); }
  function toDollars(c) { return c / 100; }

  // ===================================================================
  // Cards
  // ===================================================================
  function parseCard(s) {
    if (typeof s === 'number') {
      if (s >= 0 && s < 52 && s === Math.floor(s)) return s;
      throw new Error('Bad card: ' + s);
    }
    var t = String(s).toUpperCase();
    if (t.length === 3 && t.slice(0, 2) === '10') t = 'T' + t.charAt(2);
    var r = RANK_CH.indexOf(t.charAt(0)), u = SUIT_CH.indexOf(t.charAt(1));
    if (t.length !== 2 || r < 0 || u < 0) throw new Error('Bad card: ' + s);
    return r * 4 + u;
  }
  function cardStr(c) { return RANK_CH.charAt(c >> 2) + SUIT_CH.charAt(c & 3); }
  function pack(list) { return list.map(cardStr).join(''); }
  function unpack(s) {
    if (typeof s !== 'string' || s.length % 2) return null;
    var out = [];
    for (var i = 0; i < s.length; i += 2) {
      var r = RANK_CH.indexOf(s.charAt(i)), u = SUIT_CH.indexOf(s.charAt(i + 1));
      if (r < 0 || u < 0) return null;
      out.push(r * 4 + u);
    }
    return out;
  }

  // ===================================================================
  // Evaluator: score of the best five of up to seven cards. Higher wins,
  // equal scores tie; category = score >> 20 (0 high card .. 8 straight flush).
  // ===================================================================
  // STRAIGHT[mask]: top rank of the best straight in a 13-bit rank mask, or -1 (wheel = 3, five-high)
  var STRAIGHT = new Int8Array(8192);
  (function () {
    for (var m = 0; m < 8192; m++) {
      var h = -1;
      for (var top = 12; top >= 4 && h < 0; top--) {
        var need = 31 << (top - 4);
        if ((m & need) === need) h = top;
      }
      if (h < 0 && (m & 0x100F) === 0x100F) h = 3;
      STRAIGHT[m] = h;
    }
  })();

  /** The top k ranks of a mask, as 4-bit fields from bit `shift` down. */
  function kick(mask, k, shift) {
    var v = 0;
    for (var r = 12; r >= 0 && k > 0; r--) {
      if (mask & (1 << r)) { v += r << shift; shift -= 4; k--; }
    }
    return v;
  }

  function score(cards) {
    var cnt = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], sm = [0, 0, 0, 0], sc = [0, 0, 0, 0];
    var all = 0, i, r;
    for (i = 0; i < cards.length; i++) {
      var c = cards[i];
      r = c >> 2;
      cnt[r]++;
      sm[c & 3] |= 1 << r;
      sc[c & 3]++;
      all |= 1 << r;
    }
    var fs = -1;
    for (i = 0; i < 4; i++) if (sc[i] >= 5) fs = i;
    if (fs >= 0 && STRAIGHT[sm[fs]] >= 0) return 8 * CAT + (STRAIGHT[sm[fs]] << 16);
    var quad = -1, t1 = -1, t2 = -1, p1 = -1, p2 = -1;
    for (r = 12; r >= 0; r--) {
      if (cnt[r] === 4) quad = r;
      else if (cnt[r] === 3) { if (t1 < 0) t1 = r; else if (t2 < 0) t2 = r; }
      else if (cnt[r] === 2) { if (p1 < 0) p1 = r; else if (p2 < 0) p2 = r; }
    }
    if (quad >= 0) return 7 * CAT + (quad << 16) + kick(all & ~(1 << quad), 1, 12);
    if (t1 >= 0 && (t2 >= 0 || p1 >= 0)) return 6 * CAT + (t1 << 16) + (Math.max(t2, p1) << 12);
    if (fs >= 0) return 5 * CAT + kick(sm[fs], 5, 16);
    if (STRAIGHT[all] >= 0) return 4 * CAT + (STRAIGHT[all] << 16);
    if (t1 >= 0) return 3 * CAT + (t1 << 16) + kick(all & ~(1 << t1), 2, 12);
    if (p2 >= 0) return 2 * CAT + (p1 << 16) + (p2 << 12) + kick(all & ~(1 << p1) & ~(1 << p2), 1, 8);
    if (p1 >= 0) return 1 * CAT + (p1 << 16) + kick(all & ~(1 << p1), 3, 12);
    return kick(all, 5, 16);
  }

  /** Hand class used by the pay tables: 0..8 as CATS, and 9 for a royal flush. */
  function payClass(sc) {
    var cat = sc >> 20;
    if (cat === 8 && ((sc >> 16) & 15) === 12) return 9;
    return cat;
  }

  function describe(sc) {
    var cat = sc >> 20, a = (sc >> 16) & 15, b = (sc >> 12) & 15;
    switch (cat) {
      case 8: return a === 12 ? 'Royal flush' : 'Straight flush, ' + ONE[a] + ' high';
      case 7: return 'Four ' + MANY[a];
      case 6: return MANY[a] + ' full of ' + MANY[b];
      case 5: return 'Flush, ' + ONE[a] + ' high';
      case 4: return 'Straight, ' + ONE[a] + ' high';
      case 3: return 'Three ' + MANY[a];
      case 2: return MANY[a] + ' and ' + MANY[b];
      case 1: return 'Pair of ' + MANY[a];
      default: return ONE[a] + ' high';
    }
  }
  function shortName(sc) {
    var k = payClass(sc);
    return k === 9 ? 'Royal flush' : CATS[k];
  }

  /** The five cards that make the best hand (for highlighting). */
  function best5(cards) {
    if (cards.length <= 5) return cards.slice();
    var want = score(cards), n = cards.length, a, b, c, d, e;
    for (a = 0; a < n; a++) for (b = a + 1; b < n; b++) for (c = b + 1; c < n; c++)
      for (d = c + 1; d < n; d++) for (e = d + 1; e < n; e++) {
        var p = [cards[a], cards[b], cards[c], cards[d], cards[e]];
        if (score(p) === want) return p;
      }
    return cards.slice(0, 5);
  }

  // ===================================================================
  // Pay tables (to 1). Blind: Wizard of Odds' standard table.
  // Trips: Wizard of Odds' pay table 3 (FH 8, flush 7, straight 4, quads 30).
  // ===================================================================
  // index = payClass: 4 straight, 5 flush, 6 full house, 7 quads, 8 straight flush, 9 royal
  var BLIND_PAY = { 4: [1, 1], 5: [3, 2], 6: [3, 1], 7: [10, 1], 8: [50, 1], 9: [500, 1] };
  var TRIPS_PAY = { 3: 3, 4: 4, 5: 7, 6: 8, 7: 30, 8: 40, 9: 50 };
  var PAY_NAMES = { 3: 'Three of a kind', 4: 'Straight', 5: 'Flush', 6: 'Full house', 7: 'Four of a kind', 8: 'Straight flush', 9: 'Royal flush' };
  var HOUSE_EDGE = { game: 2.185, wizard: 2.43, trips: 3.4979 };

  /** Winnings (not counting the stake) on a stake in cents at `num` to `den`, cents rounded down. */
  function payOn(stake, num, den) { return Math.floor(stake * num / den); }

  /**
   * Settle a hand. stakes in cents { ante, blind, trips, play }.
   * Returns { lines: { ante, blind, play, trips }, player/dealer scores, ... }.
   * Each line: { stake, result: 'win'|'push'|'lose', returned, net, pays }.
   */
  function resolve(stakes, player, dealer, board, folded) {
    var ps = score(player.concat(board)), ds = score(dealer.concat(board));
    var qualifies = (ds >> 20) >= 1;
    var cmp = folded ? -1 : ps > ds ? 1 : ps < ds ? -1 : 0;
    var lines = {}, staked = 0, returned = 0;
    function line(k, stake, res, back, pays) {
      if (!stake) return;
      lines[k] = { stake: stake, result: res, returned: back, net: back - stake, pays: pays || '' };
      staked += stake; returned += back;
    }
    var a = stakes.ante, b = stakes.blind, p = stakes.play, t = stakes.trips;
    if (folded) {
      line('ante', a, 'lose', 0);
      line('blind', b, 'lose', 0);
    } else {
      line('play', p, cmp > 0 ? 'win' : cmp < 0 ? 'lose' : 'push', cmp > 0 ? 2 * p : cmp < 0 ? 0 : p, cmp > 0 ? '1 to 1' : '');
      if (!qualifies) line('ante', a, 'push', a, 'dealer does not qualify');
      else line('ante', a, cmp > 0 ? 'win' : cmp < 0 ? 'lose' : 'push', cmp > 0 ? 2 * a : cmp < 0 ? 0 : a, cmp > 0 ? '1 to 1' : '');
      if (cmp > 0) {
        var bp = BLIND_PAY[payClass(ps)];
        if (bp) line('blind', b, 'win', b + payOn(b, bp[0], bp[1]), bp[0] + ' to ' + bp[1]);
        else line('blind', b, 'push', b, 'less than a straight');
      } else line('blind', b, cmp < 0 ? 'lose' : 'push', cmp < 0 ? 0 : b);
    }
    var tp = TRIPS_PAY[payClass(ps)];
    if (tp) line('trips', t, 'win', t + t * tp, tp + ' to 1');
    else line('trips', t, 'lose', 0);
    return {
      folded: !!folded,
      winner: folded ? 'dealer' : cmp > 0 ? 'player' : cmp < 0 ? 'dealer' : 'tie',
      qualifies: qualifies,
      player: { score: ps, name: describe(ps), short: shortName(ps), cat: payClass(ps), best: best5(player.concat(board)).map(cardStr) },
      dealer: { score: ds, name: describe(ds), short: shortName(ds), cat: payClass(ds), best: best5(dealer.concat(board)).map(cardStr) },
      lines: lines,
      staked: staked,
      returned: returned,
      net: returned - staked,
    };
  }

  // ===================================================================
  // Strategy: the Wizard of Odds' simple strategy (house edge 2.43% of the
  // Ante against 2.185% for perfect play). 3x is never the right raise.
  // ===================================================================
  var RN = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

  /** 'Pair of Eights', 'A-K suited'. */
  function holeName(hole) {
    var r1 = Math.max(hole[0] >> 2, hole[1] >> 2), r2 = Math.min(hole[0] >> 2, hole[1] >> 2);
    if (r1 === r2) return 'Pair of ' + MANY[r1];
    return RN[r1] + '-' + RN[r2] + ((hole[0] & 3) === (hole[1] & 3) ? ' suited' : ' offsuit');
  }

  /** Pre-flop: 4x or check. */
  function advisePre(hole) {
    var r1 = Math.max(hole[0] >> 2, hole[1] >> 2), r2 = Math.min(hole[0] >> 2, hole[1] >> 2);
    var suited = (hole[0] & 3) === (hole[1] & 3), su = suited ? ' suited' : ' offsuit';
    function yes(why) { return { raise: true, action: '4x', why: why }; }
    function no(why) { return { raise: false, action: 'check', why: why }; }
    if (r1 === r2) return r1 >= 1 ? yes('Any pair but deuces: raise 4x.') : no('Pocket deuces are the one pair to check.');
    if (r1 === 12) return yes('Any ace: raise 4x.');
    var need = { 11: suited ? 0 : 3, 10: suited ? 4 : 6, 9: suited ? 6 : 8 }[r1];
    var hand = RN[r1] + '-' + RN[r2] + su;
    if (need === undefined) return no('Below jack-high: check.');
    if (r2 >= need) return yes(hand + ' reaches ' + RN[r1] + '-' + RN[need] + su + ': raise 4x.');
    return no(hand + ' is below ' + RN[r1] + '-' + RN[need] + su + ': check.');
  }

  /** Flop: 2x or check. */
  function adviseFlop(hole, flop) {
    var all = hole.concat(flop), sc = score(all), cat = sc >> 20;
    function yes(why) { return { raise: true, action: '2x', why: why }; }
    if (cat >= 2 && cat > (score(flop) >> 20)) return yes(CATS[cat] + ' or better with your cards: raise 2x.');
    var pocket22 = (hole[0] >> 2) === 0 && (hole[1] >> 2) === 0;
    for (var i = 0; i < 2; i++) {
      var r = hole[i] >> 2, n = 0;
      all.forEach(function (c) { if ((c >> 2) === r) n++; });
      if (n >= 2 && !pocket22) return yes('A hidden pair (one of your cards is in it): raise 2x.');
    }
    for (var s = 0; s < 4; s++) {
      var k = 0;
      all.forEach(function (c) { if ((c & 3) === s) k++; });
      if (k === 4 && hole.some(function (c) { return (c & 3) === s && (c >> 2) >= 8; })) {
        return yes('Four to a flush with your own 10 or better in the suit: raise 2x.');
      }
    }
    if (pocket22) return { raise: false, action: 'check', why: 'Pocket deuces with no help: check.' };
    return { raise: false, action: 'check', why: 'No hidden pair, no two pair, no four-flush with a high card of yours: check.' };
  }

  /** How many unseen cards would give the dealer a hand that beats yours (ties not counted). */
  function dealerOuts(hole, board) {
    var used = {}, mine = score(hole.concat(board)), n = 0;
    hole.concat(board).forEach(function (c) { used[c] = 1; });
    for (var c = 0; c < 52; c++) {
      if (used[c]) continue;
      if (score(board.concat([c])) > mine) n++;
    }
    return n;
  }

  /** River: 1x or fold. */
  function adviseRiver(hole, board) {
    var all = hole.concat(board), sc = score(all), cat = sc >> 20;
    var hiddenPair = hole.some(function (h) {
      var n = 0;
      all.forEach(function (c) { if ((c >> 2) === (h >> 2)) n++; });
      return n >= 2;
    });
    if (hiddenPair) return { raise: true, action: '1x', why: 'A hidden pair or better: raise 1x.' };
    if (cat >= 4 && sc > score(board)) return { raise: true, action: '1x', why: CATS[cat] + ' with your cards: raise 1x.' };
    var outs = dealerOuts(hole, board);
    if (outs < 21) return { raise: true, action: '1x', outs: outs, why: 'Only ' + outs + ' dealer card' + (outs === 1 ? '' : 's') + ' beat you (fewer than 21): raise 1x.' };
    return { raise: false, action: 'fold', outs: outs, why: outs + ' dealer cards beat you (21 or more): fold.' };
  }

  // ===================================================================
  // The game
  // ===================================================================
  var SPOTS = ['ante', 'blind', 'trips'];
  var PHASES = ['betting', 'preflop', 'flop', 'river', 'done'];
  var MULT = { preflop: [4, 3], flop: [2], river: [1] };

  function emptyBets() { return { ante: 0, blind: 0, trips: 0 }; }
  function copyBets(b) { return { ante: b.ante, blind: b.blind, trips: b.trips }; }
  function sumBets(b) { return b.ante + b.blind + b.trips; }

  function UTHGame(initialBalance, options) {
    options = options || {};
    if (typeof initialBalance !== 'number' || !(initialBalance >= 0)) throw new Error('Initial balance must be a non-negative number.');
    this.rules = {
      minAnte: options.minAnte || 5,       // dollars
      maxAnte: options.maxAnte || 10000,
      maxTrips: options.maxTrips || 5000,
    };
    this._random = options.rng || Math.random;
    this._initial = toCents(initialBalance);
    this._stack = [];
    this._fresh();
  }

  UTHGame.prototype._fresh = function () {
    this._balance = this._initial;
    this._phase = 'betting';
    this._bets = emptyBets();
    this._betLog = [];
    this._lastBets = null;
    this._hand = null;
    this._rounds = 0;
    this._wagered = 0;
    this._returned = 0;
  };

  UTHGame.prototype.reset = function () { this._fresh(); this._stack = []; };
  UTHGame.prototype.setRng = function (fn) { if (typeof fn === 'function') this._random = fn; };

  /** Test hook: the next deal starts with these cards, in deal order P P D D F F F T R. */
  UTHGame.prototype.stack = function (list) {
    var cards = list.map(parseCard), seen = {};
    cards.forEach(function (c) {
      if (seen[c]) throw new Error('Card stacked twice: ' + cardStr(c));
      seen[c] = 1;
    });
    if (cards.length > 9) throw new Error('At most nine cards a hand.');
    this._stack = cards;
    return this;
  };

  UTHGame.prototype._shuffle = function () {
    var deck = [], i, j, t, top = this._stack, inTop = {};
    top.forEach(function (c) { inTop[c] = 1; });
    for (i = 0; i < 52; i++) if (!inTop[i]) deck.push(i);
    for (i = deck.length - 1; i > 0; i--) {
      j = Math.floor(this._random() * (i + 1));
      t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    this._stack = [];
    return top.concat(deck);
  };

  // ------------------------------------------------------------------
  // Betting
  // ------------------------------------------------------------------
  UTHGame.prototype._canBet = function () { return this._phase === 'betting' || this._phase === 'done'; };
  UTHGame.prototype._clearTable = function () {
    if (this._phase !== 'done') return;
    this._hand = null;
    this._phase = 'betting';
  };

  function goodAmount(a) {
    return typeof a === 'number' && a > 0 && isFinite(a) && Math.abs(a * 100 - Math.round(a * 100)) < 1e-6;
  }

  /**
   * Add to a bet. 'ante' or 'blind' adds the amount to both (they are always
   * equal, so it costs twice the amount); 'trips' is on its own.
   */
  UTHGame.prototype.placeBet = function (spot, amount) {
    if (!this._canBet()) return { success: false, message: 'Finish the hand first.' };
    if (SPOTS.indexOf(spot) === -1) return { success: false, message: 'No such bet.' };
    if (!goodAmount(amount)) return { success: false, message: 'Bets are in dollars and cents.' };
    var c = toCents(amount), pair = spot !== 'trips';
    var cost = pair ? 2 * c : c;
    if (pair) {
      if (this._bets.ante + c > toCents(this.rules.maxAnte)) return { success: false, message: 'Table limit on the Ante is $' + this.rules.maxAnte.toLocaleString('en-US') + '.' };
      if (this._bets.ante + c < toCents(this.rules.minAnte)) return { success: false, message: 'Minimum Ante is $' + this.rules.minAnte + '.' };
    } else if (this._bets.trips + c > toCents(this.rules.maxTrips)) {
      return { success: false, message: 'Table limit on Trips is $' + this.rules.maxTrips.toLocaleString('en-US') + '.' };
    }
    if (cost > this._balance) {
      return { success: false, message: pair ? 'Not enough credit: Ante and Blind together cost ' + '$' + toDollars(cost).toLocaleString('en-US') + '.' : 'Not enough credit.' };
    }
    this._clearTable();
    this._balance -= cost;
    if (pair) { this._bets.ante += c; this._bets.blind += c; this._betLog.push({ spot: 'ante', cents: c }); }
    else { this._bets.trips += c; this._betLog.push({ spot: 'trips', cents: c }); }
    return { success: true, cost: toDollars(cost), bets: this.getBets() };
  };

  /** Take the finished hand off the felt (the next bet would do the same). */
  UTHGame.prototype.clearTable = function () {
    if (this._phase !== 'done') return { success: false, message: 'No finished hand to clear.' };
    this._clearTable();
    return { success: true };
  };

  UTHGame.prototype.undoLastBet = function () {
    if (!this._canBet() || !this._betLog.length) return { success: false, message: 'Nothing to undo.' };
    var b = this._betLog.pop();
    if (b.spot === 'ante') { this._bets.ante -= b.cents; this._bets.blind -= b.cents; this._balance += 2 * b.cents; }
    else { this._bets.trips -= b.cents; this._balance += b.cents; }
    return { success: true };
  };

  UTHGame.prototype.clearBets = function () {
    if (!this._canBet()) return { success: false, message: 'Finish the hand first.' };
    var t = sumBets(this._bets);
    if (!t) return { success: false, message: 'No bets to clear.' };
    this._balance += t;
    this._bets = emptyBets();
    this._betLog = [];
    return { success: true, refund: toDollars(t) };
  };

  /** The last hand's Ante, Blind and Trips again (only on an empty layout). */
  UTHGame.prototype.rebet = function () {
    if (!this._canBet()) return { success: false, message: 'Finish the hand first.' };
    if (!this._lastBets) return { success: false, message: 'No previous bets.' };
    if (sumBets(this._bets)) return { success: false, message: 'Clear the layout first.' };
    var L = this._lastBets, need = sumBets(L);
    if (need > this._balance) return { success: false, message: 'Not enough credit to rebet.' };
    this._clearTable();
    this._balance -= need;
    this._bets = copyBets(L);
    this._betLog = [{ spot: 'ante', cents: L.ante }];
    if (L.trips) this._betLog.push({ spot: 'trips', cents: L.trips });
    return { success: true, amount: toDollars(need) };
  };

  // ------------------------------------------------------------------
  // The hand
  // ------------------------------------------------------------------
  UTHGame.prototype.deal = function () {
    if (!this._canBet()) return { success: false, message: 'The hand is already dealt.' };
    if (!this._bets.ante) return { success: false, message: this._bets.trips ? 'Trips needs an Ante and Blind too.' : 'Place your Ante first.' };
    this._clearTable();
    var d = this._shuffle();
    this._hand = {
      player: [d[0], d[1]],
      dealer: [d[2], d[3]],
      board: [d[4], d[5], d[6], d[7], d[8]],
      stakes: { ante: this._bets.ante, blind: this._bets.blind, trips: this._bets.trips, play: 0 },
      mult: 0,
      street: '',
      folded: false,
      checks: [],   // the streets checked, in order
    };
    this._lastBets = copyBets(this._bets);
    this._wagered += sumBets(this._bets);
    this._bets = emptyBets();
    this._betLog = [];
    this._phase = 'preflop';
    return { success: true, player: this._hand.player.map(cardStr), canPlay: this._balance >= this._hand.stakes.ante };
  };

  /** Check: pre-flop to the flop, flop to the river. On the river it is Play 1x or fold. */
  UTHGame.prototype.check = function () {
    var ph = this._phase;
    if (ph !== 'preflop' && ph !== 'flop') return { success: false, message: ph === 'river' ? 'On the river it is Play 1x or fold.' : 'No hand to check.' };
    this._hand.checks.push(ph);
    this._phase = ph === 'preflop' ? 'flop' : 'river';
    return { success: true, phase: this._phase, board: this.getBoard() };
  };

  /** A Play bet of `mult` times the Ante: 4 or 3 pre-flop, 2 on the flop, 1 on the river. Settles the hand. */
  UTHGame.prototype.play = function (mult) {
    var ph = this._phase, ok = MULT[ph];
    if (!ok) return { success: false, message: 'No hand to play.' };
    if (ok.indexOf(mult) === -1) return { success: false, message: 'On the ' + (ph === 'preflop' ? 'pre-flop you can play 4x or 3x' : ph === 'flop' ? 'flop you can play 2x' : 'river you can play 1x') + ' the Ante.' };
    var h = this._hand, cost = h.stakes.ante * mult;
    if (cost > this._balance) {
      return { success: false, short: true, message: 'Not enough credit for a ' + mult + 'x Play bet ($' + toDollars(cost).toLocaleString('en-US') + ').' +
        (ph === 'river' ? ' You can only fold.' : ' You can check.') };
    }
    this._balance -= cost;
    this._wagered += cost;
    h.stakes.play = cost;
    h.mult = mult;
    h.street = ph;
    return this._settle();
  };

  /** Fold on the river: Ante and Blind lose, Trips still pays on your hand. */
  UTHGame.prototype.fold = function () {
    if (this._phase !== 'river') return { success: false, message: this._phase === 'preflop' || this._phase === 'flop' ? 'You can fold only on the river.' : 'No hand to fold.' };
    this._hand.folded = true;
    this._hand.street = 'river';
    return this._settle();
  };

  UTHGame.prototype._settle = function () {
    var h = this._hand;
    var o = resolve(h.stakes, h.player, h.dealer, h.board, h.folded);
    this._balance += o.returned;
    this._returned += o.returned;
    this._rounds++;
    this._phase = 'done';
    var pub = this._publicOutcome(o);
    pub.success = true;
    return pub;
  };

  UTHGame.prototype._publicOutcome = function (o) {
    var lines = {};
    Object.keys(o.lines).forEach(function (k) {
      var l = o.lines[k];
      lines[k] = { stake: toDollars(l.stake), result: l.result, returned: toDollars(l.returned), net: toDollars(l.net), pays: l.pays };
    });
    var h = this._hand;
    return {
      folded: o.folded,
      winner: o.winner,
      qualifies: o.qualifies,
      player: o.player,
      dealer: o.dealer,
      lines: lines,
      staked: toDollars(o.staked),
      returned: toDollars(o.returned),
      net: toDollars(o.net),
      mult: h ? h.mult : 0,
      street: h ? h.street : '',
    };
  };

  /** Advice for the decision in front of you (the Wizard's simple strategy), or null. */
  UTHGame.prototype.advice = function () {
    var h = this._hand;
    if (!h) return null;
    if (this._phase === 'preflop') return advisePre(h.player);
    if (this._phase === 'flop') return adviseFlop(h.player, h.board.slice(0, 3));
    if (this._phase === 'river') return adviseRiver(h.player, h.board);
    return null;
  };

  // ------------------------------------------------------------------
  // Reading the table
  // ------------------------------------------------------------------
  UTHGame.prototype.getPhase = function () { return this._phase; };
  UTHGame.prototype.getBalance = function () { return toDollars(this._balance); };
  UTHGame.prototype.getBets = function () { var b = this._bets; return { ante: toDollars(b.ante), blind: toDollars(b.blind), trips: toDollars(b.trips) }; };
  UTHGame.prototype.getTotalBet = function () { return toDollars(sumBets(this._bets)); };
  UTHGame.prototype.inHand = function () { return this._phase === 'preflop' || this._phase === 'flop' || this._phase === 'river'; };
  UTHGame.prototype.getLastBets = function () {
    var b = this._lastBets;
    return b ? { ante: toDollars(b.ante), blind: toDollars(b.blind), trips: toDollars(b.trips) } : null;
  };
  /** The community cards face up now. */
  UTHGame.prototype.getBoard = function () {
    var h = this._hand, n = { preflop: 0, flop: 3, river: 5, done: 5 }[this._phase] || 0;
    return h ? h.board.slice(0, n).map(cardStr) : [];
  };

  UTHGame.prototype.getState = function () {
    var h = this._hand, st = {
      phase: this._phase,
      balance: toDollars(this._balance),
      bets: this.getBets(),
      totalBet: this.getTotalBet(),
      lastBets: this.getLastBets(),
      canUndo: this._canBet() && this._betLog.length > 0,
      rounds: this._rounds,
      wagered: toDollars(this._wagered),
      returned: toDollars(this._returned),
      hand: null,
    };
    if (h) {
      var done = this._phase === 'done';
      var known = h.player.concat(h.board.slice(0, { preflop: 0, flop: 3, river: 5, done: 5 }[this._phase]));
      st.hand = {
        player: h.player.map(cardStr),
        dealer: done ? h.dealer.map(cardStr) : null,
        board: this.getBoard(),
        stakes: { ante: toDollars(h.stakes.ante), blind: toDollars(h.stakes.blind), trips: toDollars(h.stakes.trips), play: toDollars(h.stakes.play) },
        mult: h.mult,
        street: h.street,
        folded: h.folded,
        checks: h.checks.slice(),
        now: known.length >= 5 ? describe(score(known)) : holeName(h.player),
        outcome: done ? this._publicOutcome(resolve(h.stakes, h.player, h.dealer, h.board, h.folded)) : null,
      };
    }
    return st;
  };

  // ------------------------------------------------------------------
  // Save / resume
  // ------------------------------------------------------------------
  var SNAPSHOT_VERSION = 1;
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isCount(v) { return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 9e15; }
  function betsOk(b) { return isObj(b) && SPOTS.every(function (k) { return isCount(b[k]); }) && b.ante === b.blind; }

  UTHGame.prototype.snapshot = function () {
    var h = this._hand;
    return {
      v: SNAPSHOT_VERSION,
      initial: this._initial,
      balance: this._balance,
      phase: this._phase,
      bets: copyBets(this._bets),
      betLog: this._betLog.map(function (b) { return [b.spot, b.cents]; }),
      lastBets: this._lastBets ? copyBets(this._lastBets) : null,
      hand: h ? {
        p: pack(h.player), d: pack(h.dealer), b: pack(h.board),
        stakes: { ante: h.stakes.ante, blind: h.stakes.blind, trips: h.stakes.trips, play: h.stakes.play },
        mult: h.mult, street: h.street, folded: h.folded, checks: h.checks.slice(),
      } : null,
      rounds: this._rounds,
      wagered: this._wagered,
      returned: this._returned,
    };
  };

  function validSnapshot(s) {
    if (!isObj(s) || s.v !== SNAPSHOT_VERSION) return false;
    if (!isCount(s.initial) || !isCount(s.balance) || PHASES.indexOf(s.phase) === -1) return false;
    if (!betsOk(s.bets)) return false;
    if (!Array.isArray(s.betLog) || s.betLog.length > 500 || !s.betLog.every(function (b) {
      return Array.isArray(b) && b.length === 2 && (b[0] === 'ante' || b[0] === 'trips') && isCount(b[1]) && b[1] > 0;
    })) return false;
    var logged = { ante: 0, trips: 0 };
    s.betLog.forEach(function (b) { logged[b[0]] += b[1]; });
    if (logged.ante > s.bets.ante || logged.trips > s.bets.trips) return false;
    if (s.lastBets !== null && !(betsOk(s.lastBets) && s.lastBets.ante > 0)) return false;
    if (!isCount(s.rounds) || !isCount(s.wagered) || !isCount(s.returned)) return false;
    var h = s.hand;
    if (s.phase === 'betting') return h === null;
    // a hand is on the table: nothing new is staked mid-hand
    if (s.phase !== 'done' && (sumBets(s.bets) || s.betLog.length)) return false;
    if (!isObj(h)) return false;
    var p = unpack(h.p), d = unpack(h.d), b = unpack(h.b);
    if (!p || !d || !b || p.length !== 2 || d.length !== 2 || b.length !== 5) return false;
    var seen = {};
    if (!p.concat(d, b).every(function (c) { if (seen[c]) return false; seen[c] = 1; return true; })) return false;
    var st = h.stakes;
    if (!isObj(st) || !isCount(st.ante) || st.ante <= 0 || st.blind !== st.ante || !isCount(st.trips) || !isCount(st.play)) return false;
    if (typeof h.folded !== 'boolean' || !Array.isArray(h.checks)) return false;
    var order = ['preflop', 'flop'];
    if (h.checks.length > 2 || !h.checks.every(function (c, i) { return c === order[i]; })) return false;
    var want = { preflop: 0, flop: 1, river: 2 }[s.phase];
    if (s.phase !== 'done') {
      // still deciding: no Play bet, no fold, checks match the street
      return st.play === 0 && h.mult === 0 && h.street === '' && !h.folded && h.checks.length === want;
    }
    if (h.folded) return st.play === 0 && h.mult === 0 && h.street === 'river' && h.checks.length === 2;
    var allowed = MULT[h.street];
    if (!allowed || allowed.indexOf(h.mult) === -1 || st.play !== st.ante * h.mult) return false;
    return h.checks.length === { preflop: 0, flop: 1, river: 2 }[h.street];
  }

  /** Resume from snapshot(). Validates first: anything invalid returns false and changes nothing. */
  UTHGame.prototype.restore = function (s) {
    var ok;
    try { ok = validSnapshot(s); } catch (e) { ok = false; }
    if (!ok) return false;
    this._initial = s.initial;
    this._balance = s.balance;
    this._phase = s.phase;
    this._bets = copyBets(s.bets);
    this._betLog = s.betLog.map(function (b) { return { spot: b[0], cents: b[1] }; });
    this._lastBets = s.lastBets ? copyBets(s.lastBets) : null;
    var h = s.hand;
    this._hand = h ? {
      player: unpack(h.p), dealer: unpack(h.d), board: unpack(h.b),
      stakes: { ante: h.stakes.ante, blind: h.stakes.blind, trips: h.stakes.trips, play: h.stakes.play },
      mult: h.mult, street: h.street, folded: h.folded, checks: h.checks.slice(),
    } : null;
    this._rounds = s.rounds;
    this._wagered = s.wagered;
    this._returned = s.returned;
    this._stack = [];
    return true;
  };

  UTHGame.SNAPSHOT_VERSION = SNAPSHOT_VERSION;

  function cards(list) { return list.map(parseCard); }
  var UTHRules = {
    score: function (list) { return score(cards(list)); },
    name: function (list) { return describe(score(cards(list))); },
    describe: describe,
    category: function (sc) { return sc >> 20; },
    payClass: payClass,
    best5: function (list) { return best5(cards(list)).map(cardStr); },
    resolve: function (stakesDollars, player, dealer, board, folded) {
      var st = { ante: 0, blind: 0, trips: 0, play: 0 };
      Object.keys(stakesDollars || {}).forEach(function (k) { if (k in st) st[k] = toCents(stakesDollars[k]); });
      return UTHGame.prototype._publicOutcome.call({ _hand: null }, resolve(st, cards(player), cards(dealer), cards(board), folded));
    },
    advisePre: function (hole) { return advisePre(cards(hole)); },
    adviseFlop: function (hole, flop) { return adviseFlop(cards(hole), cards(flop)); },
    adviseRiver: function (hole, board) { return adviseRiver(cards(hole), cards(board)); },
    dealerOuts: function (hole, board) { return dealerOuts(cards(hole), cards(board)); },
    parse: parseCard,
    str: cardStr,
    BLIND_PAY: BLIND_PAY,
    TRIPS_PAY: TRIPS_PAY,
    PAY_NAMES: PAY_NAMES,
    HOUSE_EDGE: HOUSE_EDGE,
    CATS: CATS,
  };

  root.UTHGame = UTHGame;
  root.UTHRules = UTHRules;
  if (typeof module !== 'undefined' && module.exports) module.exports = { UTHGame: UTHGame, UTHRules: UTHRules };
})(typeof self !== 'undefined' ? self : this);
