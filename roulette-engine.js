/* =====================================================================
 * Roulette engine: no DOM, no timers.
 *
 * Wheels: European single zero (default, 37 pockets) or American double
 * zero (38 pockets, 0 and 00). The wheel is a table rule: it can only be
 * changed while no bets are on the layout.
 *
 * Numbers are integers 0..36; the American double zero is 37 (label "00").
 *
 * Bets are named by a key:
 *   inside   '<type>:<numbers>'  numbers in layout order (0, 00, 1..36) joined by '-'
 *            straight:17  split:17-20  street:16-17-18  corner:16-17-19-20
 *            line:16-17-18-19-20-21  basket:0-00-1-2-3 (American five-number)
 *            Bets with the zeros: split 0-1 / 0-2 / 0-3 (European);
 *            0-1 / 0-2 / 00-2 / 00-3 / 0-00 (American); trios (street, 11:1)
 *            0-1-2 / 0-2-3 (European), 0-1-2 / 0-00-2 / 00-2-3 (American);
 *            first four 0-1-2-3 (corner, 8:1, European only).
 *   outside  red black odd even low high dozen1 dozen2 dozen3 col1 col2 col3
 *            (col1 is 1, 4, 7 ... 34; the zeros lose every outside bet)
 *
 * Flow: placeBet / undo / clearBets / rebet / double -> spin() settles at
 * once and returns the result; the UI animates it afterwards.
 *
 * Money is held in whole cents; the public API speaks dollars.
 * ===================================================================== */
(function (root) {
  'use strict';

  var DZ = 37; // the double zero
  var RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
  var IS_RED = {};
  RED.forEach(function (n) { IS_RED[n] = true; });

  // the pockets in order round the real wheels, clockwise from the zero
  var WHEELS = {
    european: [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16,
      33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26],
    american: [0, 28, 9, 26, 30, 11, 7, 20, 32, 17, 5, 22, 34, 15, 3, 24, 36, 13, 1, DZ, 27, 10,
      25, 29, 12, 8, 19, 31, 18, 6, 21, 33, 16, 4, 23, 35, 14, 2],
  };

  /** What each bet type pays, to 1. */
  var PAYS = {
    straight: 35, split: 17, street: 11, corner: 8, line: 5, basket: 6,
    dozen: 2, column: 2, red: 1, black: 1, odd: 1, even: 1, low: 1, high: 1,
  };
  var NAMES = {
    straight: 'Straight up', split: 'Split', street: 'Street', corner: 'Corner', line: 'Six line',
    basket: 'Five number', dozen: 'Dozen', column: 'Column', red: 'Red', black: 'Black',
    odd: 'Odd', even: 'Even', low: '1 to 18', high: '19 to 36',
  };
  /** Most a single spot may hold, in dollars (the table maximum per bet). */
  var MAX = {
    straight: 1000, split: 2000, street: 3000, corner: 4000, line: 6000, basket: 5000,
    dozen: 10000, column: 10000, red: 10000, black: 10000, odd: 10000, even: 10000, low: 10000, high: 10000,
  };
  var MIN_BET = 5;
  var HISTORY = 100;
  var OUTSIDE = ['red', 'black', 'odd', 'even', 'low', 'high', 'dozen1', 'dozen2', 'dozen3', 'col1', 'col2', 'col3'];

  function toCents(dollars) { return Math.round(dollars * 100); }
  function toDollars(cents) { return cents / 100; }

  function label(n) { return n === DZ ? '00' : String(n); }
  function parseNum(s) {
    if (s === '00') return DZ;
    if (!/^(0|[1-9]\d?)$/.test(s)) return null;
    var n = parseInt(s, 10);
    return n <= 36 ? n : null;
  }
  function colorOf(n) { return n === 0 || n === DZ ? 'green' : IS_RED[n] ? 'red' : 'black'; }
  /** Sort order on the layout: 0, 00, then 1..36. */
  function order(n) { return n === DZ ? 0.5 : n; }
  function sortNums(a) { return a.slice().sort(function (x, y) { return order(x) - order(y); }); }
  function keyOf(type, nums) { return type + ':' + sortNums(nums).map(label).join('-'); }
  function same(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function range(a, b) { var r = []; for (var i = a; i <= b; i++) r.push(i); return r; }

  // ---------------------------------------------------------------
  // Every inside bet the layout allows, per wheel
  // ---------------------------------------------------------------
  function buildInside(american) {
    var list = [];
    function add(type, nums) { list.push({ key: keyOf(type, nums), type: type, numbers: sortNums(nums) }); }
    var n;
    add('straight', [0]);
    if (american) add('straight', [DZ]);
    for (n = 1; n <= 36; n++) add('straight', [n]);
    // splits: across a street, and between neighbouring streets
    for (n = 1; n <= 36; n++) {
      if (n % 3 !== 0) add('split', [n, n + 1]);
      if (n <= 33) add('split', [n, n + 3]);
    }
    if (american) {
      add('split', [0, DZ]); add('split', [0, 1]); add('split', [0, 2]); add('split', [DZ, 2]); add('split', [DZ, 3]);
    } else {
      add('split', [0, 1]); add('split', [0, 2]); add('split', [0, 3]);
    }
    for (n = 1; n <= 34; n += 3) add('street', [n, n + 1, n + 2]);
    if (american) { add('street', [0, 1, 2]); add('street', [0, DZ, 2]); add('street', [DZ, 2, 3]); }
    else { add('street', [0, 1, 2]); add('street', [0, 2, 3]); }
    for (n = 1; n <= 32; n++) if (n % 3 !== 0) add('corner', [n, n + 1, n + 3, n + 4]);
    if (!american) add('corner', [0, 1, 2, 3]); // first four
    for (n = 1; n <= 31; n += 3) add('line', range(n, n + 5));
    if (american) add('basket', [0, DZ, 1, 2, 3]);
    return list;
  }
  var INSIDE = { european: buildInside(false), american: buildInside(true) };
  var INSIDE_BY_KEY = { european: {}, american: {} };
  Object.keys(INSIDE).forEach(function (w) {
    INSIDE[w].forEach(function (b) { INSIDE_BY_KEY[w][b.key] = b; });
  });

  function outsideNumbers(key) {
    var r = [], n;
    for (n = 1; n <= 36; n++) {
      var ok = false;
      if (key === 'red') ok = !!IS_RED[n];
      else if (key === 'black') ok = !IS_RED[n];
      else if (key === 'odd') ok = n % 2 === 1;
      else if (key === 'even') ok = n % 2 === 0;
      else if (key === 'low') ok = n <= 18;
      else if (key === 'high') ok = n >= 19;
      else if (key.indexOf('dozen') === 0) ok = Math.ceil(n / 12) === +key.charAt(5);
      else if (key.indexOf('col') === 0) ok = ((n - 1) % 3) + 1 === +key.charAt(3);
      if (ok) r.push(n);
    }
    return r;
  }

  /**
   * The bet a key names on the given wheel, or null when the layout has no
   * such bet (a split of numbers that are not neighbours, 00 on a
   * single-zero wheel, a malformed key ...).
   */
  function describe(key, wheel) {
    if (typeof key !== 'string') return null;
    var w = wheel === 'american' ? 'american' : 'european';
    var type, nums;
    if (OUTSIDE.indexOf(key) !== -1) {
      type = key.indexOf('dozen') === 0 ? 'dozen' : key.indexOf('col') === 0 ? 'column' : key;
      nums = outsideNumbers(key);
    } else {
      var m = /^([a-z]+):([0-9-]+)$/.exec(key);
      if (!m) return null;
      var b = INSIDE_BY_KEY[w][key];
      if (!b) {
        // the same numbers written in another order are the same bet
        var parts = m[2].split('-').map(parseNum);
        if (parts.some(function (p) { return p === null; })) return null;
        b = INSIDE_BY_KEY[w][keyOf(m[1], parts)];
        if (!b) return null;
      }
      type = b.type;
      nums = b.numbers;
      key = b.key;
    }
    var pockets = w === 'american' ? 38 : 37;
    var pays = PAYS[type];
    return {
      key: key,
      type: type,
      name: NAMES[type],
      numbers: nums.slice(),
      pays: pays,
      inside: OUTSIDE.indexOf(key) === -1,
      max: MAX[type],
      // what the house keeps on average per dollar bet
      edge: 1 - nums.length * (pays + 1) / pockets,
    };
  }

  function wins(key, n, wheel) {
    var d = describe(key, wheel);
    return !!d && d.numbers.indexOf(n) !== -1;
  }

  // ---------------------------------------------------------------
  // The table
  // ---------------------------------------------------------------
  function RouletteGame(initialBalance, options) {
    options = options || {};
    if (typeof initialBalance !== 'number' || !(initialBalance >= 0)) {
      throw new Error('Initial balance must be a non-negative number.');
    }
    this.rules = { minBet: options.minBet || MIN_BET };
    this._rng = options.rng || Math.random;
    this._initial = toCents(initialBalance);
    this._wheel = options.wheel === 'american' ? 'american' : 'european';
    this._forced = null;
    this._fresh();
  }

  RouletteGame.prototype._fresh = function () {
    this._balance = this._initial;
    this._bets = {};       // key -> cents
    this._order = [];      // keys in the order they were first placed (drawing order)
    this._actions = [];    // undo stack: each a list of { key, cents } changes
    this._last = null;     // bets of the last spin, for Rebet: key -> cents
    this._history = [];    // newest first
    this._spins = 0;
    this._lastResult = null;
  };

  RouletteGame.prototype.setRng = function (fn) { this._rng = typeof fn === 'function' ? fn : Math.random; };
  /** The next spin lands on n (debugging and the browser hook). */
  RouletteGame.prototype.force = function (n) {
    if (n === '00') n = DZ;
    if (n === null || n === undefined) { this._forced = null; return true; }
    if (WHEELS[this._wheel].indexOf(n) === -1) return false;
    this._forced = n;
    return true;
  };

  RouletteGame.prototype.getWheel = function () { return this._wheel; };
  RouletteGame.prototype.getPockets = function () { return WHEELS[this._wheel].slice(); };
  RouletteGame.prototype.setWheel = function (wheel) {
    if (wheel !== 'european' && wheel !== 'american') return { success: false, message: 'Unknown wheel.' };
    if (wheel === this._wheel) return { success: true };
    if (this._order.length) return { success: false, message: 'Take your bets down before changing the wheel.' };
    this._wheel = wheel;
    this._actions = [];
    this._forced = null;
    // the last bets and the history belong to the other wheel
    this._last = null;
    this._history = [];
    this._lastResult = null;
    return { success: true };
  };

  RouletteGame.prototype.describe = function (key) { return describe(key, this._wheel); };
  RouletteGame.prototype.insideBets = function () {
    return INSIDE[this._wheel].map(function (b) { return b.key; });
  };
  /** The inside bets that cover number n (for the press-and-hold picker). */
  RouletteGame.prototype.betsCovering = function (n) {
    if (n === '00') n = DZ;
    return INSIDE[this._wheel].filter(function (b) { return b.numbers.indexOf(n) !== -1; })
      .map(function (b) { return b.key; });
  };

  RouletteGame.prototype._apply = function (changes) {
    var self = this;
    changes.forEach(function (c) {
      var now = (self._bets[c.key] || 0) + c.cents;
      if (now > 0) {
        if (!self._bets[c.key]) self._order.push(c.key);
        self._bets[c.key] = now;
      } else {
        delete self._bets[c.key];
        var i = self._order.indexOf(c.key);
        if (i !== -1) self._order.splice(i, 1);
      }
      self._balance -= c.cents;
    });
  };

  /** Checks a set of changes against the credit and the table limits. */
  RouletteGame.prototype._check = function (changes) {
    var cost = 0, after = {}, self = this, i;
    for (i = 0; i < changes.length; i++) {
      var c = changes[i];
      var d = describe(c.key, this._wheel);
      if (!d) return 'That bet is not on this layout.';
      if (!(c.cents % 1 === 0)) return 'Bets are in whole cents.';
      cost += c.cents;
      after[c.key] = (after[c.key] !== undefined ? after[c.key] : (self._bets[c.key] || 0)) + c.cents;
      if (after[c.key] < 0) return 'Nothing to take back.';
      if (after[c.key] > 0 && after[c.key] < toCents(this.rules.minBet)) return 'The table minimum is $' + this.rules.minBet + ' a bet.';
      if (after[c.key] > toCents(d.max)) return d.name + ' bets are limited to $' + d.max.toLocaleString('en-US') + ' a spot.';
    }
    if (cost > this._balance) return 'Not enough credit.';
    return null;
  };

  /** Adds dollars to the spot named by key. */
  RouletteGame.prototype.placeBet = function (key, amount) {
    var d = describe(key, this._wheel);
    if (!d) return { success: false, message: 'That bet is not on this layout.' };
    if (typeof amount !== 'number' || !(amount > 0) || !isFinite(amount)) return { success: false, message: 'Bet must be positive.' };
    var changes = [{ key: d.key, cents: toCents(amount) }];
    var err = this._check(changes);
    if (err) return { success: false, message: err };
    this._apply(changes);
    this._actions.push(changes);
    return { success: true, key: d.key, amount: toDollars(this._bets[d.key]) };
  };

  /** Takes a whole spot down. */
  RouletteGame.prototype.removeBet = function (key) {
    var d = describe(key, this._wheel);
    if (!d || !this._bets[d.key]) return { success: false, message: 'No bet there.' };
    var changes = [{ key: d.key, cents: -this._bets[d.key] }];
    this._apply(changes);
    this._actions.push(changes);
    return { success: true, refunded: toDollars(-changes[0].cents) };
  };

  RouletteGame.prototype.undo = function () {
    var a = this._actions.pop();
    if (!a) return { success: false, message: 'Nothing to undo.' };
    var back = a.map(function (c) { return { key: c.key, cents: -c.cents }; });
    // undoing a clear puts chips back: it needs the credit (always there unless a sync changed it)
    if (this._check(back)) { this._actions = []; return { success: false, message: 'Cannot undo that.' }; }
    this._apply(back);
    return { success: true };
  };

  RouletteGame.prototype.clearBets = function () {
    if (!this._order.length) return { success: false, message: 'No bets to clear.' };
    var self = this;
    var changes = this._order.map(function (k) { return { key: k, cents: -self._bets[k] }; });
    var total = -changes.reduce(function (s, c) { return s + c.cents; }, 0);
    this._apply(changes);
    this._actions.push(changes);
    return { success: true, refunded: toDollars(total) };
  };

  /** Puts the bets of the last spin back on the layout (on top of anything already there). */
  RouletteGame.prototype.rebet = function () {
    if (!this._last) return { success: false, message: 'No bets to repeat yet.' };
    var self = this;
    var changes = Object.keys(this._last).map(function (k) { return { key: k, cents: self._last[k] }; });
    var err = this._check(changes);
    if (err) return { success: false, message: err };
    this._apply(changes);
    this._actions.push(changes);
    return { success: true, total: toDollars(changes.reduce(function (s, c) { return s + c.cents; }, 0)) };
  };

  /** Doubles every bet on the layout: all of them or none. */
  RouletteGame.prototype.double = function () {
    if (!this._order.length) return { success: false, message: 'No bets to double.' };
    var self = this;
    var changes = this._order.map(function (k) { return { key: k, cents: self._bets[k] }; });
    var err = this._check(changes);
    if (err) return { success: false, message: err };
    this._apply(changes);
    this._actions.push(changes);
    return { success: true };
  };

  RouletteGame.prototype.canUndo = function () { return this._actions.length > 0; };
  RouletteGame.prototype.hasLastBets = function () { return !!this._last; };
  RouletteGame.prototype.getBalance = function () { return toDollars(this._balance); };
  RouletteGame.prototype.getBet = function (key) {
    var d = describe(key, this._wheel);
    return d ? toDollars(this._bets[d.key] || 0) : 0;
  };
  RouletteGame.prototype.getBets = function () {
    var self = this;
    return this._order.map(function (k) { return { key: k, amount: toDollars(self._bets[k]) }; });
  };
  RouletteGame.prototype.getTotalBet = function () {
    var s = 0, k;
    for (k in this._bets) s += this._bets[k];
    return toDollars(s);
  };
  RouletteGame.prototype.getLastBetsTotal = function () {
    if (!this._last) return 0;
    var s = 0, k;
    for (k in this._last) s += this._last[k];
    return toDollars(s);
  };
  RouletteGame.prototype.getHistory = function () { return this._history.slice(); };
  RouletteGame.prototype.getLastResult = function () { return this._lastResult; };
  RouletteGame.prototype.getSpins = function () { return this._spins; };

  /**
   * Spins and settles. Winning bets are paid at the posted odds and come back
   * with their stake; losing bets are taken. The layout is then empty (Rebet
   * puts the same bets back).
   */
  RouletteGame.prototype.spin = function () {
    if (!this._order.length) return { success: false, message: 'Place a bet first.' };
    var pockets = WHEELS[this._wheel];
    var n, index;
    if (this._forced !== null) {
      n = this._forced;
      this._forced = null;
      index = pockets.indexOf(n);
    } else {
      var r = Number(this._rng());
      if (!(r >= 0) || !(r < 1)) r = 0;
      index = Math.floor(r * pockets.length);
      n = pockets[index];
    }
    var self = this, back = 0, staked = 0;
    var lines = this._order.map(function (k) {
      var d = describe(k, self._wheel);
      var amt = self._bets[k];
      var won = d.numbers.indexOf(n) !== -1;
      var ret = won ? amt * (d.pays + 1) : 0;
      staked += amt;
      back += ret;
      return { key: k, name: d.name, amount: toDollars(amt), won: won, returned: toDollars(ret), net: toDollars(ret - amt) };
    });
    this._balance += back;
    this._last = {};
    this._order.forEach(function (k) { self._last[k] = self._bets[k]; });
    this._bets = {};
    this._order = [];
    this._actions = [];
    this._history.unshift(n);
    if (this._history.length > HISTORY) this._history.length = HISTORY;
    this._spins++;
    var result = {
      success: true,
      number: n,
      label: label(n),
      color: colorOf(n),
      pocket: index,
      bets: lines,
      totalBet: toDollars(staked),
      returned: toDollars(back),
      net: toDollars(back - staked),
      balance: toDollars(this._balance),
    };
    this._lastResult = { number: n, net: result.net, totalBet: result.totalBet };
    return result;
  };

  /**
   * Hot and cold numbers from the history: how often each number came up
   * and how many spins ago it was last seen (null: not in the history).
   */
  RouletteGame.prototype.hotCold = function (count) {
    count = count || 5;
    var h = this._history, pockets = WHEELS[this._wheel];
    var rows = pockets.map(function (n) {
      var seen = h.indexOf(n);
      return { number: n, label: label(n), color: colorOf(n), hits: h.filter(function (x) { return x === n; }).length, ago: seen === -1 ? null : seen };
    });
    var hot = rows.filter(function (r) { return r.hits > 0; }).sort(function (a, b) { return b.hits - a.hits || a.ago - b.ago || order(a.number) - order(b.number); }).slice(0, count);
    var cold = rows.slice().sort(function (a, b) {
      var aa = a.ago === null ? Infinity : a.ago, bb = b.ago === null ? Infinity : b.ago;
      return a.hits - b.hits || bb - aa || order(a.number) - order(b.number);
    }).slice(0, count);
    var tally = { red: 0, black: 0, green: 0, odd: 0, even: 0, low: 0, high: 0 };
    h.forEach(function (n) {
      tally[colorOf(n)]++;
      if (n >= 1 && n <= 36) { tally[n % 2 ? 'odd' : 'even']++; tally[n <= 18 ? 'low' : 'high']++; }
    });
    return { spins: h.length, hot: hot, cold: cold, tally: tally };
  };

  RouletteGame.prototype.reset = function () {
    this._fresh();
    this._forced = null;
  };

  // ---------------------------------------------------------------
  // Saving
  // ---------------------------------------------------------------
  RouletteGame.prototype.snapshot = function () {
    var self = this;
    var bets = {};
    this._order.forEach(function (k) { bets[k] = self._bets[k]; });
    return {
      v: 1,
      wheel: this._wheel,
      balance: this._balance,
      initial: this._initial,
      bets: bets,                                    // in placing order
      last: this._last ? JSON.parse(JSON.stringify(this._last)) : null,
      history: this._history.slice(),
      spins: this._spins,
      lastResult: this._lastResult ? { number: this._lastResult.number, net: toCents(this._lastResult.net), totalBet: toCents(this._lastResult.totalBet) } : null,
    };
  };

  function isCents(x) { return typeof x === 'number' && isFinite(x) && x % 1 === 0; }
  function plainObject(o) { return !!o && typeof o === 'object' && !Array.isArray(o); }

  /** Resume from snapshot(). Everything is checked first; a bad snapshot changes nothing and returns false. */
  RouletteGame.prototype.restore = function (s) {
    if (!plainObject(s) || s.v !== 1) return false;
    if (s.wheel !== 'european' && s.wheel !== 'american') return false;
    if (!isCents(s.balance) || s.balance < 0) return false;
    if (s.initial !== undefined && (!isCents(s.initial) || s.initial < 0)) return false;
    var pockets = WHEELS[s.wheel];
    function goodBets(b) {
      if (!plainObject(b)) return false;
      var keys = Object.keys(b);
      if (keys.length > 200) return false;
      return keys.every(function (k) {
        var d = describe(k, s.wheel);
        return d && d.key === k && isCents(b[k]) && b[k] > 0 && b[k] <= toCents(d.max);
      });
    }
    if (!goodBets(s.bets)) return false;
    if (s.last !== null && s.last !== undefined && (!goodBets(s.last) || !Object.keys(s.last).length)) return false;
    if (!Array.isArray(s.history) || s.history.length > HISTORY) return false;
    if (!s.history.every(function (n) { return pockets.indexOf(n) !== -1; })) return false;
    if (!isCents(s.spins) || s.spins < s.history.length) return false;
    var lr = s.lastResult;
    if (lr !== null && lr !== undefined) {
      if (!plainObject(lr) || pockets.indexOf(lr.number) === -1 || !isCents(lr.net) || !isCents(lr.totalBet) || lr.totalBet < 0) return false;
    }

    this._wheel = s.wheel;
    this._balance = s.balance;
    if (s.initial !== undefined) this._initial = s.initial;
    this._bets = {};
    this._order = Object.keys(s.bets);
    var self = this;
    this._order.forEach(function (k) { self._bets[k] = s.bets[k]; });
    this._last = s.last ? JSON.parse(JSON.stringify(s.last)) : null;
    this._history = s.history.slice();
    this._spins = s.spins;
    this._lastResult = lr ? { number: lr.number, net: toDollars(lr.net), totalBet: toDollars(lr.totalBet) } : null;
    this._actions = [];
    this._forced = null;
    return true;
  };

  /** House edge per bet type on a wheel (the odds table in the menu). */
  function edges(wheel) {
    var pockets = wheel === 'american' ? 38 : 37;
    var sizes = { straight: 1, split: 2, street: 3, corner: 4, line: 6, basket: 5, dozen: 12, column: 12, red: 18 };
    var out = {};
    Object.keys(sizes).forEach(function (t) { out[t] = 1 - sizes[t] * (PAYS[t] + 1) / pockets; });
    return out;
  }

  RouletteGame.DOUBLE_ZERO = DZ;
  RouletteGame.WHEELS = { european: WHEELS.european.slice(), american: WHEELS.american.slice() };
  RouletteGame.RED = RED.slice();
  RouletteGame.PAYS = PAYS;
  RouletteGame.NAMES = NAMES;
  RouletteGame.MAX = MAX;
  RouletteGame.OUTSIDE = OUTSIDE.slice();
  RouletteGame.label = label;
  RouletteGame.colorOf = colorOf;
  RouletteGame.keyOf = keyOf;
  RouletteGame.describe = describe;
  RouletteGame.wins = wins;
  RouletteGame.edges = edges;

  root.RouletteGame = RouletteGame;
  if (typeof module !== 'undefined' && module.exports) module.exports = RouletteGame;
})(typeof self !== 'undefined' ? self : this);
