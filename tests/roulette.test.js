/* Roulette rules tests. Run from the worktree folder:  node tests/roulette.test.js */
'use strict';

var assert = require('node:assert');
var path = require('node:path');

global.self = global;
require(path.join(__dirname, '..', 'roulette-engine.js'));

var RouletteGame = global.RouletteGame;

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
// helpers
// ------------------------------------------------------------------
function viaJSON(x) { return JSON.parse(JSON.stringify(x)); }

/** Seeded generator (mulberry32): the same seed gives the same sequence. */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A game with the given bets placed, forced to land on n, and spun. */
function play(wheel, balance, bets, n) {
  var g = new RouletteGame(balance, { wheel: wheel || 'european' });
  bets.forEach(function (b) {
    assert.ok(g.placeBet(b[0], b[1]).success, 'placeBet ' + b[0]);
  });
  assert.ok(g.force(n), 'force ' + n);
  var r = g.spin();
  assert.strictEqual(r.success, true);
  return { g: g, r: r };
}

function near(a, b, msg) {
  assert.ok(Math.abs(a - b) < 1e-9, (msg || '') + ' got ' + a + ' want ' + b);
}

function uniq(list) {
  var s = {};
  list.forEach(function (k) { s[k] = true; });
  return Object.keys(s).length;
}

// ------------------------------------------------------------------
// 1. Payouts
// ------------------------------------------------------------------
// key, number that wins, number that loses, pays to 1
var INSIDE_PAYS = [
  ['straight:17', 17, 5, 35],
  ['split:17-18', 18, 19, 17],
  ['split:17-20', 20, 21, 17],
  ['street:16-17-18', 16, 19, 11],
  ['corner:16-17-19-20', 19, 21, 8],
  ['line:16-17-18-19-20-21', 21, 22, 5]
];

// key, number that wins, number that loses, pays to 1
var OUTSIDE_PAYS = [
  ['red', 1, 2, 1],
  ['black', 2, 1, 1],
  ['odd', 3, 4, 1],
  ['even', 4, 3, 1],
  ['low', 1, 19, 1],
  ['high', 19, 18, 1],
  ['dozen1', 12, 13, 2],
  ['dozen2', 13, 12, 2],
  ['dozen3', 36, 1, 2],
  ['col1', 34, 35, 2],
  ['col2', 2, 1, 2],
  ['col3', 3, 1, 2]
];

test('payouts: every inside bet pays its odds on a $10 win and takes $10 on a loss', function () {
  INSIDE_PAYS.forEach(function (row) {
    var ret = 10 * (row[3] + 1);
    var w = play('european', 1000, [[row[0], 10]], row[1]);
    var b = w.r.bets[0];
    assert.strictEqual(b.key, row[0]);
    assert.strictEqual(b.won, true, row[0] + ' should win on ' + row[1]);
    assert.strictEqual(b.returned, ret, row[0] + ' returned');
    assert.strictEqual(b.net, ret - 10, row[0] + ' net');
    assert.strictEqual(w.r.returned, ret);
    assert.strictEqual(w.r.net, ret - 10);
    assert.strictEqual(w.r.balance, 1000 - 10 + ret);
    assert.strictEqual(w.g.getBalance(), w.r.balance);

    var l = play('european', 1000, [[row[0], 10]], row[2]);
    assert.strictEqual(l.r.bets[0].won, false, row[0] + ' should lose on ' + row[2]);
    assert.strictEqual(l.r.bets[0].returned, 0);
    assert.strictEqual(l.r.bets[0].net, -10);
    assert.strictEqual(l.r.balance, 990);
  });
});

test('payouts: every outside bet pays its odds on a $10 win and takes $10 on a loss', function () {
  OUTSIDE_PAYS.forEach(function (row) {
    var ret = 10 * (row[3] + 1);
    var w = play('european', 1000, [[row[0], 10]], row[1]);
    assert.strictEqual(w.r.bets[0].key, row[0]);
    assert.strictEqual(w.r.bets[0].won, true, row[0] + ' should win on ' + row[1]);
    assert.strictEqual(w.r.bets[0].returned, ret, row[0] + ' returned');
    assert.strictEqual(w.r.bets[0].net, ret - 10, row[0] + ' net');
    assert.strictEqual(w.r.balance, 1000 - 10 + ret);

    var l = play('european', 1000, [[row[0], 10]], row[2]);
    assert.strictEqual(l.r.bets[0].won, false, row[0] + ' should lose on ' + row[2]);
    assert.strictEqual(l.r.bets[0].returned, 0);
    assert.strictEqual(l.r.bets[0].net, -10);
    assert.strictEqual(l.r.balance, 990);
  });
});

test('payouts: the example from the brief, $10 straight 17 wins 360 back', function () {
  var w = play('european', 1000, [['straight:17', 10]], 17);
  assert.strictEqual(w.r.bets[0].returned, 360);
  assert.strictEqual(w.r.net, 350);
  assert.strictEqual(w.r.balance, 1350);
  assert.strictEqual(w.g.getBalance(), 1350);
});

test('payouts: split 20 on a forced 20 pays 180 and the key is normalised', function () {
  var w = play('european', 1000, [['split:20-17', 10]], 20);
  assert.strictEqual(w.r.bets[0].key, 'split:17-20');
  assert.strictEqual(w.r.bets[0].returned, 180);
});

test('payouts: a forced pocket reports its index on the wheel', function () {
  var w = play('european', 1000, [['red', 10]], 17);
  assert.strictEqual(w.r.number, 17);
  assert.strictEqual(w.r.pocket, 8);
  assert.strictEqual(w.r.color, 'black');
});

test('payouts: American basket 0-00-1-2-3 pays 6 to 1 and loses on 4', function () {
  var w = play('american', 1000, [['basket:0-00-1-2-3', 10]], 2);
  assert.strictEqual(w.r.bets[0].returned, 70);
  assert.strictEqual(w.r.bets[0].net, 60);
  assert.strictEqual(w.r.balance, 1060);
  assert.strictEqual(play('american', 1000, [['basket:0-00-1-2-3', 10]], 0).r.bets[0].returned, 70);
  assert.strictEqual(play('american', 1000, [['basket:0-00-1-2-3', 10]], '00').r.bets[0].returned, 70);
  var l = play('american', 1000, [['basket:0-00-1-2-3', 10]], 4);
  assert.strictEqual(l.r.bets[0].won, false);
  assert.strictEqual(l.r.balance, 990);
});

test('payouts: American straight 00 pays 35 to 1; split 0-00 and street 0-00-2 win on 00', function () {
  var a = play('american', 1000, [['straight:00', 10]], '00');
  assert.strictEqual(a.r.bets[0].key, 'straight:00');
  assert.strictEqual(a.r.bets[0].returned, 360);
  assert.strictEqual(a.r.balance, 1350);
  assert.strictEqual(a.r.number, 37);
  assert.strictEqual(a.r.label, '00');
  assert.strictEqual(a.r.color, 'green');

  var b = play('american', 1000, [['split:0-00', 10]], '00');
  assert.strictEqual(b.r.bets[0].key, 'split:0-00');
  assert.strictEqual(b.r.bets[0].returned, 180);

  var c = play('american', 1000, [['street:0-00-2', 10]], '00');
  assert.strictEqual(c.r.bets[0].returned, 120);
  var d = play('american', 1000, [['street:0-00-2', 10]], 2);
  assert.strictEqual(d.r.bets[0].returned, 120);
  var e = play('american', 1000, [['split:0-00', 10]], 5);
  assert.strictEqual(e.r.bets[0].won, false);
});

test('payouts: zero loses every outside bet (and 00 does on American)', function () {
  [['european', 0], ['american', 0], ['american', '00']].forEach(function (c) {
    var g = new RouletteGame(1000, { wheel: c[0] });
    OUTSIDE_PAYS.forEach(function (row) { assert.ok(g.placeBet(row[0], 10).success); });
    assert.ok(g.force(c[1]));
    var r = g.spin();
    r.bets.forEach(function (b) {
      assert.strictEqual(b.won, false, b.key + ' on ' + c[0] + ' ' + c[1]);
      assert.strictEqual(b.returned, 0);
    });
    assert.strictEqual(r.totalBet, 120);
    assert.strictEqual(r.returned, 0);
    assert.strictEqual(r.net, -120);
    assert.strictEqual(r.balance, 880);
  });
});

// ------------------------------------------------------------------
// 2. Several bets in one spin
// ------------------------------------------------------------------
test('several bets in one spin: totalBet, returned, net and balance', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('straight:17', 10);
  g.placeBet('red', 20);
  g.placeBet('black', 20);
  g.placeBet('dozen1', 30);
  g.placeBet('split:17-18', 5);
  assert.strictEqual(g.getBalance(), 915);
  assert.strictEqual(g.getTotalBet(), 85);
  assert.ok(g.force(17));
  var r = g.spin();
  assert.strictEqual(r.totalBet, 85);
  assert.strictEqual(r.returned, 490);       // 360 + 40 + 90
  assert.strictEqual(r.net, 405);
  assert.strictEqual(r.balance, 1405);
  assert.strictEqual(g.getBalance(), 1405);
  assert.deepStrictEqual(r.bets.map(function (b) { return b.won; }), [true, false, true, false, true]);
  assert.deepStrictEqual(r.bets.map(function (b) { return b.returned; }), [360, 0, 40, 0, 90]);
  assert.strictEqual(g.getTotalBet(), 0);
  assert.strictEqual(g.getBets().length, 0);
  assert.strictEqual(g.getLastBetsTotal(), 85);
});

// ------------------------------------------------------------------
// 3. Validation
// ------------------------------------------------------------------
test('validation: invalid splits, corners, streets, lines and malformed keys are rejected', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  var bad = [
    'split:3-4', 'split:1-5', 'split:17-19',
    'corner:3-4-6-7', 'corner:1-2-3-4',
    'street:2-3-4',
    'line:3-4-5-6-7-8',
    'straight:37', 'straight:00', 'foo', '', 'split:17',
    'basket:0-00-1-2-3'
  ];
  bad.forEach(function (k) {
    assert.strictEqual(g.placeBet(k, 10).success, false, k + ' should be rejected');
    assert.strictEqual(g.getBalance(), 1000, 'balance moved on ' + k);
  });
  assert.deepStrictEqual(g.getBets(), []);
});

test('validation: first four 0-1-2-3 is accepted on European and rejected on American', function () {
  var eu = new RouletteGame(1000, { wheel: 'european' });
  var r = eu.placeBet('corner:0-1-2-3', 10);
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.key, 'corner:0-1-2-3');
  assert.ok(eu.force(3));
  var s = eu.spin();
  assert.strictEqual(s.bets[0].returned, 90, 'first four pays 8 to 1');

  var am = new RouletteGame(1000, { wheel: 'american' });
  assert.strictEqual(am.placeBet('corner:0-1-2-3', 10).success, false);
  assert.strictEqual(am.getBalance(), 1000);
});

test('validation: basket is rejected on European; American keys are rejected on European', function () {
  var eu = new RouletteGame(1000, { wheel: 'european' });
  assert.strictEqual(eu.placeBet('basket:0-00-1-2-3', 10).success, false);
  assert.strictEqual(eu.placeBet('split:0-00', 10).success, false);
  assert.strictEqual(eu.placeBet('street:0-00-2', 10).success, false);
  assert.strictEqual(eu.getBalance(), 1000);
});

test('validation: number order in a key does not matter', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  var r = g.placeBet('split:20-17', 10);
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.key, 'split:17-20');
  assert.strictEqual(g.getBet('split:17-20'), 10);
  assert.strictEqual(g.getBet('split:20-17'), 10);
  assert.strictEqual(g.getBets()[0].key, 'split:17-20');
  assert.strictEqual(g.describe('split:20-17').key, 'split:17-20');
  assert.strictEqual(g.describe('split:17-19'), null);
});

// ------------------------------------------------------------------
// 4. Counts
// ------------------------------------------------------------------
test('counts: 145 inside bets on European, 149 on American, 12 cover a number', function () {
  var eu = new RouletteGame(100, { wheel: 'european' });
  var am = new RouletteGame(100, { wheel: 'american' });
  assert.strictEqual(eu.insideBets().length, 145);
  assert.strictEqual(am.insideBets().length, 149);
  assert.strictEqual(uniq(eu.insideBets()), 145, 'European keys are unique');
  assert.strictEqual(uniq(am.insideBets()), 149, 'American keys are unique');
  assert.ok(eu.insideBets().every(function (k) { return eu.describe(k) !== null; }));
  assert.ok(am.insideBets().every(function (k) { return am.describe(k) !== null; }));
  assert.strictEqual(eu.betsCovering(17).length, 12);
  assert.strictEqual(am.betsCovering(17).length, 12);
  assert.strictEqual(eu.betsCovering(0).length, 7, 'straight, 3 splits, 2 trios, first four');
  assert.strictEqual(am.betsCovering(0).length, 7, 'straight, 3 splits, 2 trios, basket');
  assert.strictEqual(am.betsCovering('00').length, 7, 'straight, 3 splits, 2 trios, basket');
});

// ------------------------------------------------------------------
// 5. Wheels and colours
// ------------------------------------------------------------------
test('wheels: European has 37 unique pockets 0..36, American 38 with 37 for 00', function () {
  var eu = RouletteGame.WHEELS.european, am = RouletteGame.WHEELS.american;
  assert.strictEqual(eu.length, 37);
  assert.strictEqual(uniq(eu), 37);
  for (var n = 0; n <= 36; n++) assert.ok(eu.indexOf(n) !== -1, 'European missing ' + n);
  assert.strictEqual(am.length, 38);
  assert.strictEqual(uniq(am), 38);
  for (var m = 0; m <= 36; m++) assert.ok(am.indexOf(m) !== -1, 'American missing ' + m);
  assert.ok(am.indexOf(37) !== -1, 'American missing 00');
  assert.strictEqual(eu.indexOf(37), -1, 'European has no 00');
});

test('colours and labels: 18 reds, zeros are green, 37 is labelled 00', function () {
  assert.strictEqual(RouletteGame.RED.length, 18);
  assert.strictEqual(uniq(RouletteGame.RED), 18);
  RouletteGame.RED.forEach(function (n) {
    assert.strictEqual(RouletteGame.colorOf(n), 'red');
  });
  assert.strictEqual(RouletteGame.colorOf(0), 'green');
  assert.strictEqual(RouletteGame.colorOf(37), 'green');
  assert.strictEqual(RouletteGame.colorOf(2), 'black');
  assert.strictEqual(RouletteGame.colorOf(1), 'red');
  assert.strictEqual(RouletteGame.label(37), '00');
  assert.strictEqual(RouletteGame.label(0), '0');
  assert.strictEqual(RouletteGame.label(17), '17');
  assert.strictEqual(RouletteGame.DOUBLE_ZERO, 37);
});

// ------------------------------------------------------------------
// 6. American specifics and setWheel
// ------------------------------------------------------------------
test('setWheel: refused with bets down, allowed after clearBets, clears history and last bets', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('red', 10);
  assert.strictEqual(g.setWheel('american').success, false);
  assert.strictEqual(g.getWheel(), 'european');
  assert.strictEqual(g.clearBets().success, true);
  assert.strictEqual(g.setWheel('american').success, true);
  assert.strictEqual(g.getWheel(), 'american');
  assert.strictEqual(g.getBalance(), 1000);

  g.placeBet('red', 10);
  assert.ok(g.force(2));
  g.spin();                               // history [2], last bets red $10
  assert.deepStrictEqual(g.getHistory(), [2]);
  assert.strictEqual(g.hasLastBets(), true);
  assert.strictEqual(g.setWheel('european').success, true);
  assert.deepStrictEqual(g.getHistory(), []);
  assert.strictEqual(g.hasLastBets(), false);
  assert.strictEqual(g.getLastBetsTotal(), 0);
});

// ------------------------------------------------------------------
// 7. House edge
// ------------------------------------------------------------------
test('house edge: straight 1/37 European, 2/38 American, American basket 3/38', function () {
  near(RouletteGame.edges('european').straight, 1 / 37, 'european straight');
  near(RouletteGame.edges('american').straight, 2 / 38, 'american straight');
  near(RouletteGame.edges('american').basket, 3 / 38, 'american basket');
  near(RouletteGame.edges('european').red, 1 / 37, 'european red');
  near(RouletteGame.edges('american').red, 2 / 38, 'american red');
});

// ------------------------------------------------------------------
// 8. Balance, limits and refunds
// ------------------------------------------------------------------
test('limits: a bet larger than the balance is refused', function () {
  var g = new RouletteGame(20, { wheel: 'european' });
  assert.strictEqual(g.placeBet('red', 25).success, false);
  assert.strictEqual(g.getBalance(), 20);
  assert.strictEqual(g.placeBet('red', 20).success, true);
  assert.strictEqual(g.getBalance(), 0);
  assert.strictEqual(g.placeBet('black', 5).success, false);
});

test('limits: under $5 is refused, $5 is accepted', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  assert.strictEqual(g.placeBet('red', 4).success, false);
  assert.strictEqual(g.placeBet('red', 4.99).success, false);
  assert.strictEqual(g.placeBet('red', 0).success, false);
  assert.strictEqual(g.placeBet('red', -5).success, false);
  assert.strictEqual(g.getBalance(), 1000);
  assert.strictEqual(g.placeBet('red', 5).success, true);
  assert.strictEqual(g.getBalance(), 995);
});

test('limits: over the straight maximum of $1000 is refused, also by stacking chips', function () {
  var g = new RouletteGame(5000, { wheel: 'european' });
  assert.strictEqual(g.placeBet('straight:17', 1001).success, false, 'single bet over the max');
  assert.strictEqual(g.placeBet('straight:17', 600).success, true);
  assert.strictEqual(g.placeBet('straight:17', 500).success, false, 'stacked past the max');
  assert.strictEqual(g.getBet('straight:17'), 600);
  assert.strictEqual(g.getBalance(), 4400);
  assert.strictEqual(g.placeBet('straight:17', 400).success, true);
  assert.strictEqual(g.getBet('straight:17'), 1000);
  assert.strictEqual(g.placeBet('straight:17', 1).success, false);
  assert.strictEqual(g.getBalance(), 4000);
});

test('stacking chips on one spot adds up', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('red', 5);
  g.placeBet('red', 7.5);
  assert.strictEqual(g.getBet('red'), 12.5);
  assert.strictEqual(g.getBalance(), 987.5);
  assert.strictEqual(g.getBets().length, 1);
  assert.strictEqual(g.getBets()[0].amount, 12.5);
});

test('undo: refunds exactly the last action, then the one before', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('red', 10);
  g.placeBet('black', 20);
  assert.strictEqual(g.getBalance(), 970);
  assert.strictEqual(g.undo().success, true);
  assert.strictEqual(g.getBalance(), 990);
  assert.strictEqual(g.getBet('black'), 0);
  assert.strictEqual(g.getBet('red'), 10);
  assert.strictEqual(g.undo().success, true);
  assert.strictEqual(g.getBalance(), 1000);
  assert.strictEqual(g.getBet('red'), 0);
  assert.strictEqual(g.canUndo(), false);
  assert.strictEqual(g.undo().success, false);
});

test('clearBets: refunds everything, and undo puts it all back', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('red', 10);
  g.placeBet('black', 20);
  var c = g.clearBets();
  assert.strictEqual(c.success, true);
  assert.strictEqual(c.refunded, 30);
  assert.strictEqual(g.getBalance(), 1000);
  assert.deepStrictEqual(g.getBets(), []);
  assert.strictEqual(g.clearBets().success, false, 'nothing left to clear');
  assert.strictEqual(g.undo().success, true);
  assert.strictEqual(g.getBalance(), 970);
  assert.strictEqual(g.getBet('red'), 10);
  assert.strictEqual(g.getBet('black'), 20);
});

test('removeBet: refunds one spot and leaves the rest', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('red', 10);
  g.placeBet('black', 20);
  var r = g.removeBet('red');
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.refunded, 10);
  assert.strictEqual(g.getBalance(), 980);
  assert.strictEqual(g.getBet('red'), 0);
  assert.strictEqual(g.getBet('black'), 20);
  assert.strictEqual(g.removeBet('red').success, false);
});

test('double: every spot doubles, or nothing does when the credit is short', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('red', 10);
  g.placeBet('black', 20);
  assert.strictEqual(g.double().success, true);
  assert.strictEqual(g.getBet('red'), 20);
  assert.strictEqual(g.getBet('black'), 40);
  assert.strictEqual(g.getBalance(), 940);
  assert.strictEqual(g.getTotalBet(), 60);

  var h = new RouletteGame(35, { wheel: 'european' });
  h.placeBet('red', 10);
  h.placeBet('black', 20);                 // 5 left, the double needs 30
  assert.strictEqual(h.double().success, false);
  assert.strictEqual(h.getBet('red'), 10);
  assert.strictEqual(h.getBet('black'), 20);
  assert.strictEqual(h.getBalance(), 5);
});

test('rebet: repeats the last spin bets, refused when credit is short', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  g.placeBet('red', 10);
  g.placeBet('black', 20);
  assert.ok(g.force(2));
  g.spin();                                // black wins 40 back: balance 1010
  assert.strictEqual(g.getBalance(), 1010);
  assert.strictEqual(g.getLastBetsTotal(), 30);
  assert.strictEqual(g.rebet().success, true);
  assert.strictEqual(g.getBet('red'), 10);
  assert.strictEqual(g.getBet('black'), 20);
  assert.strictEqual(g.getBalance(), 980);
  assert.strictEqual(g.getTotalBet(), 30);

  var h = new RouletteGame(35, { wheel: 'european' });
  h.placeBet('red', 10);
  h.placeBet('black', 20);                 // 5 left
  assert.ok(h.force(0));
  h.spin();                                // everything lost: still 5 left
  assert.strictEqual(h.getBalance(), 5);
  assert.strictEqual(h.rebet().success, false, 'needs 30, has 5');
  assert.strictEqual(h.getBalance(), 5);
  assert.strictEqual(h.getTotalBet(), 0);

  assert.strictEqual(new RouletteGame(100).rebet().success, false, 'no last bets yet');
});

test('spin: refused with no bets down, and nothing changes', function () {
  var g = new RouletteGame(100, { wheel: 'european' });
  var r = g.spin();
  assert.strictEqual(r.success, false);
  assert.strictEqual(g.getBalance(), 100);
  assert.deepStrictEqual(g.getHistory(), []);
  assert.strictEqual(g.getSpins(), 0);
});

test('balance: never negative, and a negative starting bankroll is an error', function () {
  var g = new RouletteGame(20, { wheel: 'european' });
  assert.strictEqual(g.placeBet('red', 20).success, true);
  assert.strictEqual(g.getBalance(), 0);
  assert.strictEqual(g.placeBet('black', 5).success, false);
  assert.strictEqual(g.placeBet('red', 5).success, false);
  assert.strictEqual(g.getBalance(), 0);
  assert.ok(g.force(0));
  g.spin();
  assert.strictEqual(g.getBalance(), 0);
  assert.ok(g.getBalance() >= 0);
  assert.throws(function () { new RouletteGame(-1); });
});

// ------------------------------------------------------------------
// 9. Snapshot / restore
// ------------------------------------------------------------------
test('snapshot: JSON round trip restores balance, bets, order, last bets, history and wheel', function () {
  var g = new RouletteGame(1000, { wheel: 'american', rng: mulberry32(5) });
  g.placeBet('straight:17', 10);
  assert.ok(g.force(17));
  g.spin();                                // straight pays: balance 1350, last = straight:17 $10
  g.placeBet('red', 5);
  g.placeBet('split:0-00', 20);
  g.placeBet('straight:17', 5);

  var snap = g.snapshot();
  assert.deepStrictEqual(viaJSON(snap), snap, 'snapshot is JSON-safe');

  var h = new RouletteGame(1, { wheel: 'european' });
  assert.strictEqual(h.restore(viaJSON(snap)), true);
  assert.strictEqual(h.getWheel(), 'american');
  assert.strictEqual(h.getBalance(), 1320);
  assert.deepStrictEqual(h.getBets(), [
    { key: 'red', amount: 5 },
    { key: 'split:0-00', amount: 20 },
    { key: 'straight:17', amount: 5 }
  ]);
  assert.strictEqual(h.getLastBetsTotal(), 10);
  assert.deepStrictEqual(h.getHistory(), [17]);
  assert.strictEqual(h.getSpins(), 1);
  assert.strictEqual(h.getLastResult().number, 17);
  // rebet stacks the last bets on top of what is already down
  assert.strictEqual(h.rebet().success, true);
  assert.strictEqual(h.getBet('straight:17'), 15);
  assert.strictEqual(h.getBalance(), 1310);
});

test('snapshot: a restored game spins identically to the original', function () {
  var a = new RouletteGame(1000, { rng: mulberry32(42) });
  a.placeBet('red', 10);
  a.placeBet('dozen2', 5);
  var b = new RouletteGame(1, { rng: mulberry32(42) });
  assert.strictEqual(b.restore(viaJSON(a.snapshot())), true);
  assert.strictEqual(b.getBalance(), 985);
  for (var i = 0; i < 20; i++) {
    var ra = a.spin(), rb = b.spin();
    assert.strictEqual(rb.number, ra.number, 'spin ' + i);
    assert.strictEqual(rb.balance, ra.balance, 'balance after spin ' + i);
    assert.strictEqual(a.rebet().success, true);
    assert.strictEqual(b.rebet().success, true);
  }
});

test('restore: bad snapshots are refused and leave the game unchanged', function () {
  var src = new RouletteGame(1000, { wheel: 'european' });
  src.placeBet('red', 10);
  src.force(12);
  src.spin();                              // red wins
  src.placeBet('split:17-18', 5);
  src.placeBet('dozen1', 20);
  var good = src.snapshot();

  var g = new RouletteGame(500, { wheel: 'european' });
  g.placeBet('black', 25);
  var before = JSON.stringify(g.snapshot());

  var bad = [
    null, 'x', [],
    function (s) { s.v = 2; },
    function (s) { s.balance = -100; },
    function (s) { s.balance = 10.5; },
    function (s) { s.bets.foo = 500; },
    function (s) { s.bets['straight:00'] = 500; },          // 00 on a single-zero wheel
    function (s) { s.bets.dozen1 = 0; },
    function (s) { s.bets = []; },
    function (s) { s.history = [37]; },                     // 00 in a European history
    function (s) {
      var h = [];
      for (var i = 0; i < 101; i++) h.push(0);
      s.history = h;
      s.spins = 101;
    }
  ];
  bad.forEach(function (m, i) {
    var s;
    if (typeof m === 'function') { s = viaJSON(good); m(s); } else s = m;
    assert.strictEqual(g.restore(s), false, 'bad snapshot #' + i + ' was accepted');
    assert.strictEqual(JSON.stringify(g.snapshot()), before, 'bad snapshot #' + i + ' changed the game');
  });
  assert.strictEqual(g.restore(viaJSON(good)), true);
  assert.strictEqual(g.getBalance(), src.getBalance());
});

// ------------------------------------------------------------------
// 10. Deterministic spins
// ------------------------------------------------------------------
test('deterministic: two games with the same seed give the same 50 spins', function () {
  var a = new RouletteGame(100000, { rng: mulberry32(2024) });
  var b = new RouletteGame(100000, { rng: mulberry32(2024) });
  var na = [], nb = [];
  for (var i = 0; i < 50; i++) {
    a.placeBet('red', 5);
    b.placeBet('red', 5);
    na.push(a.spin().number);
    nb.push(b.spin().number);
  }
  assert.deepStrictEqual(na, nb);
  na.forEach(function (n) {
    assert.ok(RouletteGame.WHEELS.european.indexOf(n) !== -1);
  });
});

test('rng 0 lands on pocket 0 (number 0), on both wheels', function () {
  [ 'european', 'american' ].forEach(function (wheel) {
    var g = new RouletteGame(1000, { wheel: wheel, rng: function () { return 0; } });
    g.placeBet('red', 10);
    var r = g.spin();
    assert.strictEqual(r.pocket, 0);
    assert.strictEqual(r.number, 0);
    assert.strictEqual(r.label, '0');
    assert.strictEqual(r.color, 'green');
    assert.strictEqual(r.bets[0].won, false);
    assert.strictEqual(r.balance, 990);
  });
});

test('rng 0.999999 lands on the last pocket: 26 European, 2 American', function () {
  var eu = new RouletteGame(1000, { wheel: 'european', rng: function () { return 0.999999; } });
  eu.placeBet('red', 10);
  var re = eu.spin();
  assert.strictEqual(re.pocket, 36);
  assert.strictEqual(re.number, 26);

  var am = new RouletteGame(1000, { wheel: 'american', rng: function () { return 0.999999; } });
  am.placeBet('red', 10);
  var ra = am.spin();
  assert.strictEqual(ra.pocket, 37);
  assert.strictEqual(ra.number, 2);
});

test('history: newest first, capped at 100 spins', function () {
  var g = new RouletteGame(10000, { wheel: 'european' });
  for (var i = 0; i < 105; i++) {
    g.placeBet('red', 5);
    assert.ok(g.force(i % 37));
    g.spin();
  }
  var h = g.getHistory();
  assert.strictEqual(h.length, 100);
  assert.strictEqual(h[0], 104 % 37, 'newest first');
  assert.strictEqual(h[99], 5, 'oldest kept is spin 5');
  assert.strictEqual(g.getSpins(), 105);
});

// ------------------------------------------------------------------
// 11. Hot and cold
// ------------------------------------------------------------------
test('hotCold: hot order and hit counts after a forced sequence', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  [17, 17, 5, 0, 17, 5, 32].forEach(function (n) {
    g.placeBet('red', 5);
    assert.ok(g.force(n));
    g.spin();
  });
  var hc = g.hotCold();
  assert.strictEqual(hc.spins, 7);
  assert.deepStrictEqual(hc.hot.map(function (r) { return r.number; }), [17, 5, 32, 0]);
  assert.deepStrictEqual(hc.hot.map(function (r) { return r.hits; }), [3, 2, 1, 1]);
  assert.deepStrictEqual(hc.hot.map(function (r) { return r.ago; }), [2, 1, 0, 3]);
  assert.strictEqual(hc.hot[0].color, 'black');
  assert.strictEqual(g.hotCold(2).hot.length, 2);
});

test('hotCold: cold lists never-seen numbers first, and the tally counts colours', function () {
  var g = new RouletteGame(1000, { wheel: 'european' });
  [17, 17, 5, 0, 17, 5, 32].forEach(function (n) {
    g.placeBet('red', 5);
    assert.ok(g.force(n));
    g.spin();
  });
  var hc = g.hotCold();
  assert.deepStrictEqual(hc.cold.map(function (r) { return r.number; }), [1, 2, 3, 4, 6]);
  hc.cold.forEach(function (r) {
    assert.strictEqual(r.hits, 0);
    assert.strictEqual(r.ago, null);
  });
  assert.deepStrictEqual(hc.tally, { red: 3, black: 3, green: 1, odd: 5, even: 1, low: 5, high: 1 });
});

// ------------------------------------------------------------------
// ------------------------------------------------------------------
// Bets with the zeros, and amounts with cents
// ------------------------------------------------------------------
test('zero bets: splits, trios and first four pay their odds on 0 (European)', function () {
  [['split:0-1', 17], ['split:0-2', 17], ['split:0-3', 17], ['street:0-1-2', 11], ['street:0-2-3', 11], ['corner:0-1-2-3', 8]].forEach(function (row) {
    var w = play('european', 1000, [[row[0], 20]], 0);
    assert.strictEqual(w.r.returned, 20 * (row[1] + 1), row[0] + ' on 0');
    assert.strictEqual(w.r.balance, 1000 - 20 + 20 * (row[1] + 1));
    var l = play('european', 1000, [[row[0], 20]], 36);
    assert.strictEqual(l.r.returned, 0, row[0] + ' on 36');
  });
  // the trio 0-2-3 also wins on 2 and on 3, not on 1
  assert.strictEqual(play('european', 1000, [['street:0-2-3', 20]], 3).r.returned, 240);
  assert.strictEqual(play('european', 1000, [['street:0-2-3', 20]], 1).r.returned, 0);
});

test('zero bets: American 0-2, 00-3 and the three trios', function () {
  assert.strictEqual(play('american', 1000, [['split:0-2', 10]], 2).r.returned, 180);
  assert.strictEqual(play('american', 1000, [['split:00-3', 10]], 37).r.returned, 180);
  assert.strictEqual(play('american', 1000, [['split:00-3', 10]], 0).r.returned, 0);
  assert.strictEqual(play('american', 1000, [['street:0-1-2', 10]], 1).r.returned, 120);
  assert.strictEqual(play('american', 1000, [['street:0-00-2', 10]], 0).r.returned, 120);
  assert.strictEqual(play('american', 1000, [['street:00-2-3', 10]], 3).r.returned, 120);
  assert.strictEqual(play('american', 1000, [['street:00-2-3', 10]], 1).r.returned, 0);
  // these do not exist on a double-zero layout
  var g = new RouletteGame(1000, { wheel: 'american' });
  assert.strictEqual(g.placeBet('split:0-3', 10).success, false);
  assert.strictEqual(g.placeBet('street:0-2-3', 10).success, false);
  assert.strictEqual(g.getBalance(), 1000);
});

test('cents: $12.50 straight up pays $437.50 and keeps the balance exact', function () {
  var w = play('european', 100.25, [['straight:5', 12.5], ['red', 7.75]], 5);
  assert.strictEqual(w.r.bets[0].returned, 450);
  assert.strictEqual(w.r.bets[0].net, 437.5);
  assert.strictEqual(w.r.bets[1].returned, 15.5);
  assert.strictEqual(w.r.totalBet, 20.25);
  assert.strictEqual(w.r.net, 445.25);
  assert.strictEqual(w.g.getBalance(), 545.5);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
