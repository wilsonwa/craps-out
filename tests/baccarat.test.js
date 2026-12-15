/* Baccarat (punto banco) engine tests. Run from the worktree root:  node tests/baccarat.test.js */
'use strict';

var assert = require('node:assert');
var path = require('node:path');

global.self = global;
require(path.join(__dirname, '..', 'baccarat-engine.js'));

var BaccaratGame = global.BaccaratGame;
var BaccaratRules = global.BaccaratRules;
var BaccaratRoads = global.BaccaratRoads;

var passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS  ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL  ' + name);
    console.log('      ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n      ') : err));
  }
}

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------

/** Seeded RNG (mulberry32): the same seed gives the same numbers. */
function mulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A game with burn off (exact shoe) and a fixed seed unless told otherwise. */
function newGame(balance, opts) {
  var o = { burn: false, rng: mulberry32(1) };
  Object.keys(opts || {}).forEach(function (k) { o[k] = opts[k]; });
  return new BaccaratGame(balance, o);
}

/** Cards in dealing order: P1, B1, P2, B2, then whatever is listed in rest. */
function order(p, b, rest) {
  return [p[0], b[0], p[1], b[1]].concat(rest || []);
}

/** Place bets, stack cards (optional), deal, settle. Fails the test if a step is refused. */
function coup(g, bets, cards) {
  Object.keys(bets).forEach(function (spot) {
    var r = g.placeBet(spot, bets[spot]);
    assert.ok(r.success, 'placeBet ' + spot + ': ' + r.message);
  });
  if (cards) g.stack(cards);
  var d = g.deal();
  assert.ok(d.success, 'deal: ' + d.message);
  var s = g.settle();
  assert.ok(s.success, 'settle: ' + s.message);
  return { deal: d, steps: d.steps, outcome: s };
}

function sideCount(steps, who) {
  return steps.filter(function (s) { return s.who === who; }).length;
}

/** Dollars from the API, compared in whole cents. */
function assertCents(dollars, cents, msg) {
  assert.strictEqual(Math.round(dollars * 100), cents, (msg || 'amount') + ': got $' + dollars);
}

/** A history entry for the roads (only the winner matters to bigRoad apart from the flags). */
function H(w) { return { w: w, p: 0, b: 0, pp: false, bp: false, n: false }; }
function seq(s) { return s.split('').map(function (w) { return H(w); }); }
function positions(cells) { return cells.map(function (c) { return [c.col, c.row, c.w]; }); }
function roundTrip(x) { return JSON.parse(JSON.stringify(x)); }

/** Two-card hands by total, written out by hand (no naturals). */
var PAIR = [
  ['K', 'Q'],  // 0
  ['A', 'K'],  // 1
  ['A', 'A'],  // 2
  ['2', 'A'],  // 3
  ['2', '2'],  // 4
  ['2', '3'],  // 5
  ['2', '4'],  // 6
  ['3', '4'],  // 7
];

/** A card whose baccarat value is v (index = value). */
var VALUE_CARD = ['J', 'A', '2', '3', '4', '5', '6', '7', '8', '9'];

/**
 * The Banker tableau, by hand. Row = Banker total, column = value of Player's
 * third card (0-9). D = Banker draws, S = Banker stands.
 */
var DRAW_TABLE = [
  'DDDDDDDDDD', // 0
  'DDDDDDDDDD', // 1
  'DDDDDDDDDD', // 2
  'DDDDDDDDSD', // 3: stands on an 8
  'SSDDDDDDSS', // 4: draws on 2-7
  'SSSSDDDDSS', // 5: draws on 4-7
  'SSSSSSDDSS', // 6: draws on 6-7
  'SSSSSSSSSS', // 7: stands
];

// ------------------------------------------------------------------
// 1. Card values and totals
// ------------------------------------------------------------------
test('card values: A = 1, 2-9 face value, 10/J/Q/K = 0', function () {
  var want = { A: 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 0, J: 0, Q: 0, K: 0 };
  Object.keys(want).forEach(function (r) {
    assert.strictEqual(BaccaratRules.cardValue(r), want[r], 'rank ' + r);
  });
});

test('hand totals are the sum mod 10', function () {
  var t = BaccaratRules.handTotal;
  assert.strictEqual(t(['K', '5']), 5);
  assert.strictEqual(t(['9', '9']), 8);       // 18
  assert.strictEqual(t(['7', '8', '9']), 4);  // 24
  assert.strictEqual(t(['A', 'A']), 2);
  assert.strictEqual(t(['T', '5']), 5);       // T is a ten
  assert.strictEqual(t(['K', 'Q']), 0);
  assert.strictEqual(t(['9', '9', '9']), 7);  // 27
  assert.strictEqual(t(['5', '5']), 0);       // 10
});

test('burn value: a card burns its value, ten and pictures burn 10', function () {
  assert.strictEqual(BaccaratRules.burnValue('A'), 1);
  assert.strictEqual(BaccaratRules.burnValue('7'), 7);
  assert.strictEqual(BaccaratRules.burnValue('9'), 9);
  ['10', 'J', 'Q', 'K'].forEach(function (r) {
    assert.strictEqual(BaccaratRules.burnValue(r), 10, 'rank ' + r);
  });
});

// ------------------------------------------------------------------
// 2. Naturals
// ------------------------------------------------------------------
test('natural 8 for Player: nobody draws, even when Banker has 0-5', function () {
  for (var t = 0; t <= 5; t++) {
    var g = newGame(1000);
    var r = coup(g, { player: 5 }, order(['3', '5'], PAIR[t], ['4', '4', '4', '4']));
    var label = 'banker ' + t;
    assert.strictEqual(r.steps.length, 4, label);
    assert.strictEqual(r.outcome.player.total, 8, label);
    assert.strictEqual(r.outcome.player.natural, true, label);
    assert.strictEqual(r.outcome.banker.total, t, label);
    assert.strictEqual(r.outcome.winner, 'player', label);
    // 416 + 8 stacked - 4 dealt: the four extra fours were left alone
    assert.strictEqual(g.getShoe().remaining, 416 + 4, label + ': extra cards were dealt');
  }
});

test('natural 9 for Banker: nobody draws, even when Player has 0-5', function () {
  for (var t = 0; t <= 5; t++) {
    var g = newGame(1000);
    var r = coup(g, { banker: 5 }, order(PAIR[t], ['4', '5'], ['4', '4', '4', '4']));
    var label = 'player ' + t;
    assert.strictEqual(r.steps.length, 4, label);
    assert.strictEqual(r.outcome.banker.total, 9, label);
    assert.strictEqual(r.outcome.banker.natural, true, label);
    assert.strictEqual(r.outcome.player.total, t, label);
    assert.strictEqual(r.outcome.winner, 'banker', label);
    assert.strictEqual(g.getShoe().remaining, 416 + 4, label + ': extra cards were dealt');
  }
});

test('natural 9 beats natural 8 on either side', function () {
  var a = coup(newGame(1000), { player: 5 }, order(['3', '5'], ['4', '5']));
  assert.strictEqual(a.steps.length, 4);
  assert.strictEqual(a.outcome.winner, 'banker', 'banker 9 over player 8');

  var b = coup(newGame(1000), { player: 5 }, order(['4', '5'], ['3', '5']));
  assert.strictEqual(b.steps.length, 4);
  assert.strictEqual(b.outcome.winner, 'player', 'player 9 over banker 8');
});

test('natural 8 against natural 8 is a tie', function () {
  var r = coup(newGame(1000), { player: 5 }, order(['3', '5'], ['4', '4']));
  assert.strictEqual(r.steps.length, 4);
  assert.strictEqual(r.outcome.winner, 'tie');
  assert.strictEqual(r.outcome.player.natural, true);
  assert.strictEqual(r.outcome.banker.natural, true);
});

// ------------------------------------------------------------------
// 3. Player rule
// ------------------------------------------------------------------
test('Player draws on 0-5 and stands on 6 and 7', function () {
  for (var t = 0; t <= 7; t++) {
    var g = newGame(1000);
    // Banker is 7 here, so Banker stands whatever Player does
    var r = coup(g, { player: 5 }, order(PAIR[t], ['5', '2'], ['9', '9']));
    var label = 'player ' + t;
    assert.strictEqual(sideCount(r.steps, 'player'), t <= 5 ? 3 : 2, label);
    assert.strictEqual(sideCount(r.steps, 'banker'), 2, label + ': Banker 7 stands');
    if (t <= 5) assert.strictEqual(r.steps[4].value, 9, label + ': third card');
  }
  for (var v = 0; v <= 9; v++) {
    assert.strictEqual(BaccaratRules.playerDraws(v), v <= 5, 'playerDraws(' + v + ')');
  }
});

// ------------------------------------------------------------------
// 4. Banker tableau
// ------------------------------------------------------------------
test('bankerDraws matches the tableau for Banker 0-7 against Player third card 0-9', function () {
  for (var t = 0; t <= 7; t++) {
    for (var v = 0; v <= 9; v++) {
      assert.strictEqual(BaccaratRules.bankerDraws(t, v), DRAW_TABLE[t].charAt(v) === 'D',
        'banker ' + t + ' vs third card ' + v);
    }
  }
});

test('bankerDraws when Player stood: Banker draws on 0-5, stands on 6-7', function () {
  for (var t = 0; t <= 7; t++) {
    assert.strictEqual(BaccaratRules.bankerDraws(t, null), t <= 5, 'banker ' + t + ' with Player stood');
  }
});

/** One coup: Player on 0 draws a third card of value v; Banker on total t. */
function tableauCoup(t, v) {
  var g = newGame(1000);
  var r = coup(g, { player: 5 }, order(['K', 'Q'], PAIR[t], [VALUE_CARD[v], '9']));
  var draws = DRAW_TABLE[t].charAt(v) === 'D';
  var label = 'banker ' + t + ' vs player third card ' + v;
  assert.strictEqual(sideCount(r.steps, 'player'), 3, label);
  assert.strictEqual(r.steps[4].value, v, label + ': player third card');
  assert.strictEqual(sideCount(r.steps, 'banker'), draws ? 3 : 2, label);
  assert.strictEqual(r.outcome.banker.cards, draws ? 3 : 2, label + ': outcome cards');
  if (draws) assert.strictEqual(r.steps[5].value, 9, label + ': banker third card');
}

test('banker tableau through deal(): Banker 3-6 against every Player third card 0-9', function () {
  for (var t = 3; t <= 6; t++) {
    for (var v = 0; v <= 9; v++) tableauCoup(t, v);
  }
});

test('banker tableau through deal(): Banker 0-2 and 7 against every Player third card 0-9', function () {
  [0, 1, 2, 7].forEach(function (t) {
    for (var v = 0; v <= 9; v++) tableauCoup(t, v);
  });
});

test('banker tableau through deal() when Player stood on 6 or 7', function () {
  [6, 7].forEach(function (pt) {
    for (var t = 0; t <= 7; t++) {
      var g = newGame(1000);
      var r = coup(g, { player: 5 }, order(PAIR[pt], PAIR[t], ['9', '9']));
      var label = 'player ' + pt + ' banker ' + t;
      assert.strictEqual(sideCount(r.steps, 'player'), 2, label);
      assert.strictEqual(sideCount(r.steps, 'banker'), t <= 5 ? 3 : 2, label);
      if (t <= 5) assert.strictEqual(r.steps[4].value, 9, label + ': banker third card');
    }
  });
});

// ------------------------------------------------------------------
// 5. Payouts
// ------------------------------------------------------------------
test('Player bet wins 1:1', function () {
  var g = newGame(1000);
  var r = coup(g, { player: 10 }, order(['3', '4'], ['2', '4'])); // Player 7 stands, Banker 6 stands
  assert.strictEqual(r.outcome.winner, 'player');
  assert.strictEqual(r.outcome.lines.player.result, 'win');
  assertCents(r.outcome.lines.player.net, 1000, 'net');
  assertCents(g.getBalance(), 101000, 'balance 1000 - 10 + 20');
});

test('Banker bet wins 0.95: $100 pays +$95 with $5 commission', function () {
  var g = newGame(1000);
  var r = coup(g, { banker: 100 }, order(['2', '3'], ['4', '5'])); // Banker natural 9
  assert.strictEqual(r.outcome.winner, 'banker');
  assert.strictEqual(r.outcome.lines.banker.result, 'win');
  assertCents(r.outcome.lines.banker.commission, 500, 'commission');
  assertCents(r.outcome.lines.banker.net, 9500, 'net');
  assertCents(g.getBalance(), 109500, 'balance 1000 - 100 + 195');
});

test('Banker bet $25 pays +$23.75 with $1.25 commission', function () {
  var g = newGame(1000);
  var r = coup(g, { banker: 25 }, order(['2', '3'], ['4', '5']));
  assertCents(r.outcome.lines.banker.commission, 125, 'commission');
  assertCents(r.outcome.lines.banker.net, 2375, 'net');
  assertCents(g.getBalance(), 102375, 'balance 1000 - 25 + 48.75');
});

test('Banker bet $5 pays +$4.75 with $0.25 commission', function () {
  var g = newGame(1000);
  var r = coup(g, { banker: 5 }, order(['2', '3'], ['4', '5']));
  assertCents(r.outcome.lines.banker.commission, 25, 'commission');
  assertCents(r.outcome.lines.banker.net, 475, 'net');
  assertCents(g.getBalance(), 100475, 'balance 1000 - 5 + 9.75');
});

test('commission rounds half up to the cent; odd-cent Banker bets', function () {
  // 5% of $5.10 is 25.5 cents: rounds up to 26
  assertCents(BaccaratRules.commission(5.10), 26, 'commission on 5.10');
  assertCents(BaccaratRules.commission(5.02), 25, 'commission on 5.02 (25.1 cents)');
  assertCents(BaccaratRules.commission(0.10), 1, 'commission on 0.10 (0.5 cents)');
  assertCents(BaccaratRules.commission(0.30), 2, 'commission on 0.30 (1.5 cents)');
  assertCents(BaccaratRules.commission(25), 125, 'commission on 25');

  var g = newGame(1000);
  var r = coup(g, { banker: 5.10 }, order(['2', '3'], ['4', '5']));
  assertCents(r.outcome.lines.banker.commission, 26, 'commission');
  assertCents(r.outcome.lines.banker.net, 484, 'net');
  assertCents(g.getBalance(), 100484, 'balance 1000 - 5.10 + 9.94');
});

test('small Banker bet with minBet $0.01: $0.30 pays +$0.28 with $0.02 commission', function () {
  var g = newGame(1000, { minBet: 0.01 });
  var r = coup(g, { banker: 0.30 }, order(['2', '3'], ['4', '5']));
  assertCents(r.outcome.lines.banker.commission, 2, 'commission');
  assertCents(r.outcome.lines.banker.net, 28, 'net');
  assertCents(g.getBalance(), 100028, 'balance 1000 - 0.30 + 0.58');
});

test('Tie bet pays 8:1 ($5 wins $40)', function () {
  var g = newGame(1000);
  var r = coup(g, { tie: 5 }, order(['3', '5'], ['4', '4'])); // 8 v 8
  assert.strictEqual(r.outcome.winner, 'tie');
  assert.strictEqual(r.outcome.lines.tie.result, 'win');
  assertCents(r.outcome.lines.tie.net, 4000, 'net');
  assertCents(g.getBalance(), 104000, 'balance 1000 - 5 + 45');
});

test('Player and Banker bets push on a tie: stake comes back', function () {
  var g = newGame(1000);
  var r = coup(g, { player: 10, banker: 10 }, order(['3', '5'], ['4', '4']));
  assert.strictEqual(r.outcome.winner, 'tie');
  assert.strictEqual(r.outcome.lines.player.result, 'push');
  assert.strictEqual(r.outcome.lines.banker.result, 'push');
  assertCents(r.outcome.lines.player.net, 0, 'player net');
  assertCents(r.outcome.lines.banker.net, 0, 'banker net');
  assertCents(g.getBalance(), 100000, 'balance back to 1000');
});

test('Player Pair pays 11:1 on K-K, not on K-Q', function () {
  // K-K: a pair. Player draws a 9 (0 + 9 = 9); Banker 2-3 = 5 stands on a 9.
  var g = newGame(1000);
  var r = coup(g, { ppair: 5 }, ['K', '2', 'K', '3', '9']);
  assert.strictEqual(r.outcome.player.pair, true);
  assert.strictEqual(r.outcome.lines.ppair.result, 'win');
  assertCents(r.outcome.lines.ppair.net, 5500, 'net');
  assertCents(g.getBalance(), 105500, 'balance 1000 - 5 + 60');

  // K-Q: not a pair
  var g2 = newGame(1000);
  var r2 = coup(g2, { ppair: 5 }, ['K', '2', 'Q', '3', '9']);
  assert.strictEqual(r2.outcome.player.pair, false);
  assert.strictEqual(r2.outcome.lines.ppair.result, 'lose');
  assertCents(g2.getBalance(), 99500, 'balance 1000 - 5');
});

test('Player Pair: 5-5 with different suits is a pair', function () {
  // list index 0 gets suit S, index 2 gets suit D
  var g = newGame(1000);
  var r = coup(g, { ppair: 5 }, ['5', '2', '5', '3', '9']);
  assert.strictEqual(r.steps[0].r, '5');
  assert.strictEqual(r.steps[2].r, '5');
  assert.notStrictEqual(r.steps[0].s, r.steps[2].s, 'the two fives are different suits');
  assert.strictEqual(r.outcome.player.pair, true);
  assert.strictEqual(r.outcome.lines.ppair.result, 'win');
  assertCents(g.getBalance(), 105500, 'balance');
});

test('a third card does not make a pair', function () {
  // Player 2 + 9 = 1 draws a 2 (third card): 2-9-2 is not a pair; Banker 5-2 = 7 stands on it
  var g = newGame(1000);
  var r = coup(g, { ppair: 5 }, order(['2', '9'], ['5', '2'], ['2']));
  assert.strictEqual(r.steps.length, 5);
  assert.strictEqual(r.outcome.player.total, 3);
  assert.strictEqual(r.outcome.banker.total, 7);
  assert.strictEqual(r.outcome.player.pair, false);
  assert.strictEqual(r.outcome.banker.pair, false);
  assert.strictEqual(r.outcome.lines.ppair.result, 'lose');
  assertCents(g.getBalance(), 99500, 'balance 1000 - 5');
});

test('Banker Pair pays 11:1 on 3-3', function () {
  var g = newGame(1000);
  var r = coup(g, { bpair: 5 }, order(['3', '4'], ['3', '3'])); // Player 7 stands, Banker 6 stands
  assert.strictEqual(r.outcome.banker.pair, true);
  assert.strictEqual(r.outcome.winner, 'player');
  assert.strictEqual(r.outcome.lines.bpair.result, 'win');
  assertCents(g.getBalance(), 105500, 'balance 1000 - 5 + 60');
});

test('several bets in one coup: stakes and returns summed, losers lose their stake', function () {
  var g = newGame(1000);
  // Player 7 stands, Banker 6 stands: Player wins
  var r = coup(g, { player: 10, banker: 20, tie: 5, ppair: 5 }, order(['3', '4'], ['2', '4']));
  assertCents(r.outcome.staked, 4000, 'staked');
  assertCents(r.outcome.returned, 2000, 'returned');
  assertCents(r.outcome.net, -2000, 'net');
  assertCents(r.outcome.commission, 0, 'commission');
  assertCents(r.outcome.lines.player.net, 1000, 'player net');
  assertCents(r.outcome.lines.banker.net, -2000, 'banker net');
  assertCents(r.outcome.lines.tie.net, -500, 'tie net');
  assertCents(r.outcome.lines.ppair.net, -500, 'ppair net');
  assertCents(g.getBalance(), 98000, 'balance 1000 - 40 + 20');
});

test('several winning bets in one coup are summed', function () {
  var g = newGame(1000);
  // Player natural 8 (4-4 is a pair), Banker 7: Player wins
  var r = coup(g, { player: 10, ppair: 5, bpair: 5, tie: 5 }, order(['4', '4'], ['5', '2']));
  assert.strictEqual(r.outcome.winner, 'player');
  assertCents(r.outcome.staked, 2500, 'staked');
  assertCents(r.outcome.returned, 8000, 'returned: 20 + 60');
  assertCents(r.outcome.net, 5500, 'net');
  assertCents(r.outcome.lines.ppair.net, 5500, 'ppair net');
  assertCents(r.outcome.lines.bpair.net, -500, 'bpair net');
  assertCents(g.getBalance(), 105500, 'balance 1000 - 25 + 80');
});

test('resolve() helper agrees with the rules (Banker bet loses to Player 7 over Banker 4)', function () {
  var o = BaccaratRules.resolve({ banker: 100 }, ['3', '4'], ['2', '2']);
  assert.strictEqual(o.winner, 'player');
  assert.strictEqual(o.lines.banker.result, 'lose');
  assertCents(o.net, -10000, 'net');
  assertCents(o.commission, 0, 'commission');
});

// ------------------------------------------------------------------
// 6. Betting rules
// ------------------------------------------------------------------
test('minimum bet is $5 per spot (cumulative); cents only', function () {
  var g = newGame(1000);
  assert.strictEqual(g.placeBet('player', 4).success, false);
  assert.strictEqual(g.placeBet('banker', 4.99).success, false);
  assert.strictEqual(g.placeBet('player', 5).success, true);
  assert.strictEqual(g.placeBet('player', 1).success, true, 'total 6 is fine');
  assert.strictEqual(g.getBets().player, 6);
  assert.strictEqual(g.placeBet('tie', 5.555).success, false, 'half cents refused');
});

test('table limits: $25,000 on Player/Banker, $5,000 on side bets; custom maxBet', function () {
  var g = newGame(100000);
  assert.strictEqual(g.placeBet('tie', 5000).success, true);
  var r = g.placeBet('tie', 5);
  assert.strictEqual(r.success, false);
  assert.match(r.message, /limit/i);
  assert.strictEqual(g.getBets().tie, 5000);

  assert.strictEqual(g.placeBet('player', 25000).success, true);
  assert.strictEqual(g.placeBet('player', 5).success, false);
  assert.strictEqual(g.placeBet('banker', 25001).success, false, 'over the Banker limit');

  var g2 = newGame(1000, { maxBet: { player: 50 } });
  assert.strictEqual(g2.placeBet('player', 50).success, true);
  assert.strictEqual(g2.placeBet('player', 5).success, false, 'custom limit');
});

test('credit: a bet cannot exceed the credit, and the balance never goes negative', function () {
  var g = newGame(12);
  var r1 = g.placeBet('player', 15);
  assert.strictEqual(r1.success, false);
  assert.match(r1.message, /credit/i);
  assert.strictEqual(g.placeBet('player', 10).success, true);
  var r2 = g.placeBet('banker', 5);
  assert.strictEqual(r2.success, false);
  assert.match(r2.message, /credit/i);
  assertCents(g.getBalance(), 200, 'balance');
  assert.ok(g.getBalance() >= 0);
});

test('undoLastBet refunds the most recent bet, one at a time', function () {
  var g = newGame(1000);
  g.placeBet('player', 10);
  g.placeBet('banker', 20);
  var u = g.undoLastBet();
  assert.strictEqual(u.success, true);
  assert.strictEqual(u.spot, 'banker');
  assert.strictEqual(g.getBets().banker, 0);
  assertCents(g.getBalance(), 99000, 'after first undo');
  var u2 = g.undoLastBet();
  assert.strictEqual(u2.spot, 'player');
  assertCents(g.getBalance(), 100000, 'after second undo');
  assert.strictEqual(g.undoLastBet().success, false, 'nothing left to undo');
});

test('clearBets refunds every spot at once', function () {
  var g = newGame(1000);
  g.placeBet('player', 10);
  g.placeBet('tie', 5);
  var c = g.clearBets();
  assert.strictEqual(c.success, true);
  assert.strictEqual(c.refund, 15);
  assertCents(g.getBalance(), 100000, 'balance');
  assert.strictEqual(g.getTotalBet(), 0);
  assert.strictEqual(g.clearBets().success, false, 'nothing to clear');
});

test('rebet places the last coup again', function () {
  var g = newGame(1000);
  assert.strictEqual(g.rebet().success, false, 'no previous coup');
  coup(g, { player: 10, banker: 20 }, order(['3', '4'], ['2', '4'])); // Player wins: 30 staked, 20 back
  assertCents(g.getBalance(), 99000, 'after the coup');
  var r = g.rebet();
  assert.strictEqual(r.success, true);
  assert.strictEqual(g.getBets().player, 10);
  assert.strictEqual(g.getBets().banker, 20);
  assertCents(g.getBalance(), 96000, 'after rebet');
  assert.deepStrictEqual(g.getLastBets(), { player: 10, banker: 20, tie: 0, ppair: 0, bpair: 0 });
  assert.strictEqual(g.getPhase(), 'betting');
});

test('rebet fails when the last coup is not affordable', function () {
  var g = newGame(30);
  coup(g, { player: 10, banker: 20 }, order(['3', '4'], ['2', '4'])); // wins 20 back: 20 left
  assertCents(g.getBalance(), 2000, 'balance after the coup');
  var r = g.rebet();
  assert.strictEqual(r.success, false);
  assert.match(r.message, /credit/i);
  assertCents(g.getBalance(), 2000, 'balance unchanged');
  assert.strictEqual(g.getPhase(), 'done');
});

test('rebet fails while there are bets on the layout', function () {
  var g = newGame(1000);
  coup(g, { player: 10 }, order(['3', '4'], ['2', '4']));
  assert.strictEqual(g.placeBet('tie', 5).success, true);
  var r = g.rebet();
  assert.strictEqual(r.success, false);
  assert.match(r.message, /clear/i);
});

test('no betting, dealing, undo, clear or rebet while the coup is on the table', function () {
  var g = newGame(1000);
  g.placeBet('player', 10);
  g.stack(order(['3', '4'], ['2', '4']));
  assert.strictEqual(g.deal().success, true);
  assert.strictEqual(g.getPhase(), 'reveal');
  assert.strictEqual(g.placeBet('banker', 5).success, false);
  assert.strictEqual(g.deal().success, false);
  assert.strictEqual(g.undoLastBet().success, false);
  assert.strictEqual(g.clearBets().success, false);
  assert.strictEqual(g.rebet().success, false);
  assert.strictEqual(g.getPhase(), 'reveal');
  assert.strictEqual(g.settle().success, true);
  assert.strictEqual(g.getPhase(), 'done');
});

test('deal() with no bets is refused', function () {
  var g = newGame(1000);
  var d = g.deal();
  assert.strictEqual(d.success, false);
  assert.match(d.message, /bet/i);
  assert.strictEqual(g.getPhase(), 'betting');
});

test('a new bet after a finished coup clears the table and returns to betting', function () {
  var g = newGame(1000);
  coup(g, { player: 10 }, order(['3', '4'], ['2', '4']));
  assert.strictEqual(g.getPhase(), 'done');
  assert.notStrictEqual(g.getState().round, null, 'cards still up');
  assert.strictEqual(g.placeBet('banker', 5).success, true);
  assert.strictEqual(g.getPhase(), 'betting');
  assert.strictEqual(g.getState().round, null, 'cards cleared');
  assert.strictEqual(g.getBets().player, 0);
  assert.strictEqual(g.getBets().banker, 5);
});

// ------------------------------------------------------------------
// 7. Shoe
// ------------------------------------------------------------------
test('an 8-deck shoe is 416 cards, 32 of each rank', function () {
  var g = newGame(1000);
  var s = g.getShoe();
  assert.strictEqual(s.size, 416);
  assert.strictEqual(s.remaining, 416);
  assert.strictEqual(s.burned, 0);
  assert.strictEqual(s.burnCard, null);
  var c = g.shoeCounts();
  assert.strictEqual(Object.keys(c).length, 13);
  Object.keys(c).forEach(function (r) { assert.strictEqual(c[r], 32, 'rank ' + r); });
});

test('burn: the first card is turned and 1 + its burn value is discarded', function () {
  var tenBurns = 0;
  for (var seed = 1; seed <= 40; seed++) {
    var g = new BaccaratGame(1000, { rng: mulberry32(seed) });
    var s = g.getShoe();
    assert.strictEqual(s.remaining + s.burned, 416, 'seed ' + seed);
    var rank = s.burnCard.slice(0, -1);
    var v = rank === 'A' ? 1 : (rank === '10' || rank === 'J' || rank === 'Q' || rank === 'K') ? 10 : Number(rank);
    if (v === 10) tenBurns++;
    assert.strictEqual(s.burned, 1 + v, 'seed ' + seed + ' burn card ' + s.burnCard);
  }
  assert.ok(tenBurns > 0, 'at least one seed burns a ten or picture');
});

test('dealing reduces the shoe by the cards dealt', function () {
  var g = newGame(1000);
  var r1 = coup(g, { player: 5 }, null);
  assert.strictEqual(g.getShoe().remaining, 416 - r1.steps.length);
  var r2 = coup(g, { banker: 5 }, null);
  assert.strictEqual(g.getShoe().remaining, 416 - r1.steps.length - r2.steps.length);
});

test('a new shoe is shuffled at deal() when fewer than 16 cards remain', function () {
  var g = newGame(100000, { decks: 1, cut: 16 });
  var shoeNo = g.getShoe().shoeNo;
  var shuffledAt = -1;
  for (var i = 0; i < 40 && shuffledAt < 0; i++) {
    var before = g.getShoe().remaining;
    var r = coup(g, { player: 5 }, null);
    if (r.deal.shuffled) {
      shuffledAt = i;
      assert.ok(before < 16, 'shuffled with ' + before + ' cards left');
      assert.strictEqual(g.getShoe().shoeNo, shoeNo + 1, 'shoe number went up');
      assert.strictEqual(g.getHistory().length, 1, 'scoreboard starts again');
      assert.strictEqual(g.getShoe().remaining, 52 - r.steps.length, 'fresh 52-card shoe, less the coup');
    } else {
      assert.ok(before >= 16, 'no shuffle with ' + before + ' cards left');
    }
  }
  assert.ok(shuffledAt > 0, 'the one-deck shoe was reshuffled');
});

test('stacked cards stay on top when the shoe is reshuffled at deal()', function () {
  var g = newGame(100000, { decks: 1, cut: 52 });
  coup(g, { player: 5 }, null); // 52 cards at the deal: no shuffle yet
  var left = g.getShoe().remaining; // 48 or fewer
  g.placeBet('player', 5);
  g.stack(['9', '8']); // left + 2 < 52, so the next deal reshuffles
  var d = g.deal();
  assert.strictEqual(d.shuffled, true);
  assert.strictEqual(d.steps[0].r, '9', 'first stacked card');
  assert.strictEqual(d.steps[1].r, '8', 'second stacked card');
  assert.strictEqual(g.getShoe().remaining, 54 - d.steps.length);
  assert.strictEqual(g.getShoe().shoeNo, 2);
  assert.ok(left < 52);
});

test('the same seed gives the same shoe, a different seed a different one', function () {
  function run(seed) {
    var g = new BaccaratGame(100000, { rng: mulberry32(seed) });
    var out = [];
    for (var i = 0; i < 10; i++) {
      var r = coup(g, { player: 5 }, null);
      out.push(r.steps.map(function (s) { return s.card; }).join(','));
    }
    return out.join('|');
  }
  assert.strictEqual(run(2024), run(2024));
  assert.notStrictEqual(run(2024), run(2025));
});

// ------------------------------------------------------------------
// 8. History and roads
// ------------------------------------------------------------------
test('history: each settled coup adds an entry with winner, totals and flags', function () {
  var g = newGame(1000);
  coup(g, { player: 10 }, order(['3', '4'], ['2', '4']));  // Player 7 v Banker 6
  coup(g, { player: 10 }, order(['4', '4'], ['5', '2']));  // Player natural 8 with a pair, Banker 7
  coup(g, { player: 10 }, order(['3', '5'], ['4', '4']));  // natural 8 v natural 8
  assert.deepStrictEqual(g.getHistory(), [
    { w: 'P', p: 7, b: 6, pp: false, bp: false, n: false },
    { w: 'P', p: 8, b: 7, pp: true, bp: false, n: true },
    { w: 'T', p: 8, b: 8, pp: false, bp: true, n: true }, // Banker 4-4 is a pair
  ]);
});

test('big road: a streak runs down a column, a change of winner starts the next column', function () {
  var r = BaccaratRoads.bigRoad(seq('PPPBB'));
  assert.deepStrictEqual(positions(r.cells), [[0, 0, 'P'], [0, 1, 'P'], [0, 2, 'P'], [1, 0, 'B'], [1, 1, 'B']]);
  assert.strictEqual(r.cols, 2);

  var alt = BaccaratRoads.bigRoad(seq('PBPB'));
  assert.deepStrictEqual(positions(alt.cells), [[0, 0, 'P'], [1, 0, 'B'], [2, 0, 'P'], [3, 0, 'B']]);
  assert.strictEqual(alt.cols, 4);
});

test('big road: ties are counted on the previous cell, a leading tie on the first cell', function () {
  var r = BaccaratRoads.bigRoad(seq('PTTPB'));
  assert.deepStrictEqual(positions(r.cells), [[0, 0, 'P'], [0, 1, 'P'], [1, 0, 'B']]);
  assert.strictEqual(r.cells[0].ties, 2, 'two ties after the first P');
  assert.strictEqual(r.cells[1].ties, 0);

  var lead = BaccaratRoads.bigRoad(seq('TTPB'));
  assert.strictEqual(lead.cells[0].ties, 2, 'leading ties on the first cell');
  assert.deepStrictEqual(positions(lead.cells), [[0, 0, 'P'], [1, 0, 'B']]);
});

test('big road: a streak of 8 turns right along row 5 (dragon tail)', function () {
  var r = BaccaratRoads.bigRoad(seq('PPPPPPPP'));
  assert.deepStrictEqual(positions(r.cells), [
    [0, 0, 'P'], [0, 1, 'P'], [0, 2, 'P'], [0, 3, 'P'], [0, 4, 'P'], [0, 5, 'P'],
    [1, 5, 'P'], [2, 5, 'P'],
  ]);
  assert.strictEqual(r.cols, 3);
});

test('big road: after a dragon tail the next streak starts beside the tail\'s first column and turns early above the tail', function () {
  // Eight Players: column 0 rows 0-5, then the tail along row 5 in columns 1 and 2.
  // Standard road: the Banker streak starts at column 1, row 0 (free), and a long
  // Banker streak is blocked by the tail at (1,5), so it turns right at row 4.
  var r = BaccaratRoads.bigRoad(seq('PPPPPPPP' + 'BBBBBBB'));
  var pos = r.cells.map(function (c) { return [c.col, c.row, c.w]; });
  assert.deepStrictEqual(pos.slice(6, 8), [[1, 5, 'P'], [2, 5, 'P']]);
  assert.deepStrictEqual(pos.slice(8), [[1, 0, 'B'], [1, 1, 'B'], [1, 2, 'B'], [1, 3, 'B'], [1, 4, 'B'], [2, 4, 'B'], [3, 4, 'B']]);
  // the next change starts at column 2, row 0
  var r2 = BaccaratRoads.bigRoad(seq('PPPPPPPP' + 'BBBBBBB' + 'P'));
  var last = r2.cells[r2.cells.length - 1];
  assert.deepStrictEqual([last.col, last.row, last.w], [2, 0, 'P']);
});

test('bead plate: columns of six top to bottom, ties included', function () {
  var plate = BaccaratRoads.beadPlate(seq('PBTPBPBT'));
  assert.strictEqual(plate.length, 8);
  assert.deepStrictEqual([plate[2].col, plate[2].row, plate[2].w], [0, 2, 'T']);
  assert.deepStrictEqual([plate[6].col, plate[6].row, plate[6].w], [1, 0, 'B']);
  assert.deepStrictEqual([plate[7].col, plate[7].row, plate[7].w], [1, 1, 'T']);
  var long = BaccaratRoads.beadPlate(seq('P'.repeat(13)));
  assert.deepStrictEqual([long[12].col, long[12].row], [2, 0]);
});

// ------------------------------------------------------------------
// 9. Snapshot and restore
// ------------------------------------------------------------------
test('snapshot round trip: same state and identical next cards', function () {
  var g1 = new BaccaratGame(1000, { rng: mulberry32(5) });
  coup(g1, { player: 10 }, null);
  coup(g1, { banker: 5 }, null);
  coup(g1, { tie: 5, player: 5 }, null);
  var g2 = new BaccaratGame(1000, { rng: mulberry32(77) });
  assert.strictEqual(g2.restore(roundTrip(g1.snapshot())), true);
  assert.strictEqual(JSON.stringify(g2.snapshot()), JSON.stringify(g1.snapshot()));
  for (var i = 0; i < 10; i++) {
    var a = coup(g1, { banker: 5 }, null);
    var b = coup(g2, { banker: 5 }, null);
    assert.deepStrictEqual(a.steps.map(function (s) { return s.card; }), b.steps.map(function (s) { return s.card; }));
  }
  assert.strictEqual(JSON.stringify(g2.snapshot()), JSON.stringify(g1.snapshot()));
});

test('snapshot taken mid-coup (reveal) restores and settles the same way', function () {
  var g1 = newGame(1000);
  g1.placeBet('player', 10);
  g1.placeBet('ppair', 5);
  g1.stack(order(['K', 'K'], ['2', '3'], ['9'])); // Player pair, draws 9 to 9; Banker 5 stands
  g1.deal();
  assert.strictEqual(g1.getPhase(), 'reveal');

  var g2 = new BaccaratGame(1000, { rng: mulberry32(3) });
  assert.strictEqual(g2.restore(roundTrip(g1.snapshot())), true);
  assert.strictEqual(g2.getPhase(), 'reveal');
  assert.strictEqual(g2.getBalance(), g1.getBalance());
  assert.deepStrictEqual(g2.getState(), g1.getState());

  var s1 = g1.settle();
  var s2 = g2.settle();
  assert.deepStrictEqual(s2, s1);
  assertCents(g2.getBalance(), 106500, 'balance 1000 - 15 + 80');
  assert.strictEqual(g2.getBalance(), g1.getBalance());
});

test('snapshot taken after a settled coup (done) restores with the cards on the table', function () {
  var g1 = newGame(1000);
  coup(g1, { player: 10 }, order(['3', '4'], ['2', '4']));
  var g2 = newGame(1000);
  assert.strictEqual(g2.restore(roundTrip(g1.snapshot())), true);
  assert.strictEqual(g2.getPhase(), 'done');
  assert.deepStrictEqual(g2.getState(), g1.getState());
  assert.strictEqual(g2.getState().round.settled, true);
});

test('snapshot JSON stays under 8000 bytes', function () {
  var g = new BaccaratGame(1000000, { rng: mulberry32(9) });
  for (var i = 0; i < 100; i++) coup(g, { player: 5 }, null);
  var len = JSON.stringify(g.snapshot()).length;
  assert.ok(len < 8000, 'snapshot is ' + len + ' bytes');
});

test('restore() rejects bad snapshots and leaves the game unchanged', function () {
  // A valid mid-coup snapshot (Player 7 stands, Banker 6 stands), then tampered copies
  var src = newGame(1000);
  src.placeBet('player', 10);
  src.stack(order(['3', '4'], ['2', '4']));
  src.deal();
  var good = roundTrip(src.snapshot());
  assert.strictEqual(newGame(1000).restore(roundTrip(good)), true, 'the base snapshot is valid');

  var target = newGame(1000);
  var before = JSON.stringify(target.snapshot());
  var bad = [
    ['wrong version', function (s) { s.v = 2; }],
    ['negative balance', function (s) { s.balance = -5; }],
    ['bad card code in the shoe', function (s) { s.shoe = 'ZZ' + s.shoe.slice(2); }],
    ['unknown phase', function (s) { s.phase = 'dealing'; }],
    ['Player 6 with three cards', function (s) { s.round.p = '2S4D9S'; }],
    ['betting phase with a coup on the table', function (s) { s.phase = 'betting'; }],
    ['bets placed during reveal', function (s) { s.bets.player = 500; }],
    ['history junk', function (s) { s.history = ['XYZ']; }],
    ['different deck count', function (s) { s.decks = 6; }],
    ['stakes with nothing staked', function (s) { s.round.stakes = { player: 0, banker: 0, tie: 0, ppair: 0, bpair: 0 }; }],
    ['fractional balance', function (s) { s.balance = 1.5; }],
    ['bet on an unknown spot', function (s) { s.betLog = [['dragon', 500]]; }],
  ];
  bad.forEach(function (c) {
    var s = roundTrip(good);
    c[1](s);
    assert.strictEqual(target.restore(s), false, c[0]);
    assert.strictEqual(JSON.stringify(target.snapshot()), before, c[0] + ' changed the game');
  });
  assert.strictEqual(target.restore(null), false, 'null');
  assert.strictEqual(target.restore('nope'), false, 'a string');
  assert.strictEqual(JSON.stringify(target.snapshot()), before, 'non-objects changed the game');
});

// ------------------------------------------------------------------
// 10. Monte Carlo sanity
// ------------------------------------------------------------------
test('Monte Carlo: 200,000 coups of a $5 Player bet match the house odds', function () {
  var g = new BaccaratGame(1000000000, { rng: mulberry32(20260615) });
  var N = 200000;
  var count = { player: 0, banker: 0, tie: 0 };
  for (var i = 0; i < N; i++) {
    assert.ok(g.placeBet('player', 5).success);
    var d = g.deal();
    assert.ok(d.success);
    assert.ok(g.settle().success);
    count[d.outcome.winner]++;
  }
  var pct = function (k) { return 100 * count[k] / N; };
  var p = pct('player'), b = pct('banker'), t = pct('tie');
  assert.ok(Math.abs(p - 44.6) <= 0.6, 'Player wins ' + p.toFixed(2) + '%');
  assert.ok(Math.abs(b - 45.9) <= 0.6, 'Banker wins ' + b.toFixed(2) + '%');
  assert.ok(Math.abs(t - 9.5) <= 0.4, 'Ties ' + t.toFixed(2) + '%');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed, ' + (passed + failed) + ' total');
process.exit(failed ? 1 : 0);
