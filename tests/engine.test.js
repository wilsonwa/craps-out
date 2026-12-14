/* Engine rules tests. Run from the repo root:  node tests/engine.test.js */
'use strict';

var assert = require('node:assert');
var path = require('node:path');

global.self = global;
require(path.join(__dirname, '..', 'craps-engine.js'));

var CrapsGame = global.CrapsGame;
var K = global.CrapsConstants;

// ------------------------------------------------------------------
// Harness
// ------------------------------------------------------------------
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

// Default (non-hard where possible) dice for each sum.
var EASY = { 2: [1, 1], 3: [1, 2], 4: [1, 3], 5: [1, 4], 6: [2, 4], 7: [3, 4], 8: [3, 5], 9: [4, 5], 10: [4, 6], 11: [5, 6], 12: [6, 6] };

/** Game with scripted dice: g.r(sum) rolls that sum (easy way), g.rd(a, b) rolls exact faces. */
function mk(balance, opts) {
  var queue = [];
  opts = opts || {};
  var o = {};
  Object.keys(opts).forEach(function (k) { o[k] = opts[k]; });
  o.randomFn = function () {
    if (!queue.length) throw new Error('scripted dice queue is empty');
    return (queue.shift() - 0.5) / 6;
  };
  var g = new CrapsGame(balance === undefined ? 1000 : balance, o);
  g.rd = function (a, b) { queue.push(a, b); return g.roll(); };
  g.r = function (sum) { var d = EASY[sum]; return g.rd(d[0], d[1]); };
  g.ok = function (type, amt, o2) {
    var res = g.placeBet(type, amt, o2);
    assert.ok(res.success, 'placeBet(' + type + ', ' + amt + ') failed: ' + res.message);
    return res;
  };
  g.no = function (type, amt, o2) {
    var res = g.placeBet(type, amt, o2);
    assert.ok(!res.success, 'placeBet(' + type + ', ' + amt + ') should have been rejected');
    return res;
  };
  return g;
}
function bal(g, expected) { assert.strictEqual(g.getBalance(), expected); }
function on(g, type) { return (g.getBets()[type] || []); }
function total(g, type) { return on(g, type).reduce(function (s, b) { return s + b.amount; }, 0); }
/** Establish a point with no bets riding on it (come-out roll of n). */
function point(g, n) { g.r(n); assert.strictEqual(g.getPoint(), n); }
function winOf(res, type) { return res.resolved.wins.filter(function (w) { return w.betType === type; })[0]; }
function lossOf(res, type) { return res.resolved.losses.filter(function (w) { return w.betType === type; })[0]; }
function pushOf(res, type) { return res.resolved.pushes.filter(function (w) { return w.betType === type; })[0]; }

// ------------------------------------------------------------------
// Basics
// ------------------------------------------------------------------
test('amounts must be whole dollars >= 1 and <= balance', function () {
  var g = mk(100);
  g.no('pass', 0); g.no('pass', 2.5); g.no('pass', -5); g.no('pass', NaN); g.no('pass', 101); g.no('pass', '10');
  g.no('bogus', 5);
  g.ok('pass', 100); bal(g, 0);
});

test('roll result shape: phase/point are after the roll, net/totalWon/totalLost', function () {
  var g = mk(100);
  g.ok('pass', 10); g.ok('field', 5);
  var res = g.r(6);
  assert.strictEqual(res.phase, 'point'); assert.strictEqual(res.point, 6);
  assert.strictEqual(res.outcome, K.Outcome.POINT_SET);
  assert.deepStrictEqual(res.dice, { die1: 2, die2: 4, sum: 6 });
  assert.strictEqual(res.net, -5); assert.strictEqual(res.totalLost, 5); assert.strictEqual(res.totalWon, 0);
  assert.ok(Array.isArray(res.returned));
});

// ------------------------------------------------------------------
// Pass / Don't pass
// ------------------------------------------------------------------
test('pass: come-out 7 and 11 win 1:1 and the bet rides', function () {
  var g = mk(100);
  g.ok('pass', 10);
  var res = g.r(7);
  var w = winOf(res, 'pass');
  assert.deepStrictEqual(w, { betType: 'pass', amount: 10, profit: 10, commission: 0, payout: 10, stays: true });
  bal(g, 100); assert.strictEqual(total(g, 'pass'), 10);
  g.r(11); bal(g, 110); assert.strictEqual(total(g, 'pass'), 10);
});

test('pass: come-out 2/3/12 lose', function () {
  [2, 3, 12].forEach(function (n) {
    var g = mk(100); g.ok('pass', 10); var res = g.r(n);
    assert.ok(lossOf(res, 'pass')); bal(g, 90); assert.strictEqual(total(g, 'pass'), 0);
  });
});

test('pass: point made wins 1:1 and rides; seven-out loses', function () {
  var g = mk(100);
  g.ok('pass', 10); g.r(8); g.r(5);
  bal(g, 90); assert.strictEqual(total(g, 'pass'), 10);
  var res = g.r(8);
  assert.strictEqual(res.outcome, K.Outcome.POINT_HIT);
  assert.strictEqual(winOf(res, 'pass').payout, 10); bal(g, 100); assert.strictEqual(total(g, 'pass'), 10);
  g.r(4); g.r(7); bal(g, 100); assert.strictEqual(total(g, 'pass'), 0);
});

test('pass: only on come-out; removable on come-out, locked on point', function () {
  var g = mk(100);
  g.ok('pass', 10);
  assert.strictEqual(g.canRemove('pass'), true);
  g.r(6);
  g.no('pass', 5);
  assert.strictEqual(g.canPlace('pass').valid, false);
  assert.strictEqual(g.canRemove('pass'), false);
  var rm = g.removeBet('pass');
  assert.strictEqual(rm.success, false); bal(g, 90);
  g.r(6); // point made, pass rides into come-out
  assert.strictEqual(g.canRemove('pass'), true);
  rm = g.removeBet('pass'); assert.strictEqual(rm.success, true); assert.strictEqual(rm.refund, 10); bal(g, 110);
});

test("dont-pass: come-out 2/3 win and ride, 12 pushes (stays, no money), 7/11 lose", function () {
  var g = mk(100);
  g.ok('dont-pass', 10);
  g.r(2); bal(g, 100); assert.strictEqual(total(g, 'dont-pass'), 10);
  g.r(3); bal(g, 110);
  var res = g.r(12);
  var p = pushOf(res, 'dont-pass');
  assert.deepStrictEqual(p, { betType: 'dont-pass', amount: 10, returned: false });
  bal(g, 110); assert.strictEqual(total(g, 'dont-pass'), 10); assert.strictEqual(res.net, 0);
  g.r(11); bal(g, 110); assert.strictEqual(total(g, 'dont-pass'), 0);
  g.ok('dont-pass', 10); g.r(7); bal(g, 100);
});

test("dont-pass: point phase 7 wins and rides; point loses; removable any time", function () {
  var g = mk(100);
  g.ok('dont-pass', 10); g.r(4);
  assert.strictEqual(g.canRemove('dont-pass'), true);
  var res = g.r(7);
  assert.strictEqual(winOf(res, 'dont-pass').stays, true);
  bal(g, 100); assert.strictEqual(total(g, 'dont-pass'), 10);
  g.r(9); g.r(9); bal(g, 100); assert.strictEqual(total(g, 'dont-pass'), 0);
  g.ok('dont-pass', 10); g.r(5);
  g.no('dont-pass', 10);
  var rm = g.removeBet('dont-pass'); assert.strictEqual(rm.success, true); bal(g, 100);
});

// ------------------------------------------------------------------
// Come / Don't come
// ------------------------------------------------------------------
test('come: only in point phase; flat 7/11 wins and comes down; 2/3/12 lose', function () {
  var g = mk(100);
  g.no('come', 5);
  assert.strictEqual(g.canPlace('come').valid, false);
  point(g, 6);
  g.ok('come', 10); var res = g.r(11);
  assert.deepStrictEqual(winOf(res, 'come'), { betType: 'come', amount: 10, profit: 10, commission: 0, payout: 20, stays: false });
  bal(g, 110); assert.strictEqual(total(g, 'come'), 0);
  g.ok('come', 10); g.r(3); bal(g, 100);
  g.ok('come', 10); g.r(12); bal(g, 90);
  g.ok('come', 10); g.r(7); bal(g, 100); // seven-out: flat come wins
});

test('come: travels to the number, wins 1:1 on it and comes down, 7 loses; locked on a number', function () {
  var g = mk(100);
  point(g, 6);
  g.ok('come', 10);
  assert.strictEqual(g.canRemove('come'), true);
  g.r(5);
  assert.deepStrictEqual(on(g, 'come'), [{ amount: 10, point: 5, working: true }]);
  assert.strictEqual(g.canRemove('come'), false);
  assert.strictEqual(g.removeBet('come').success, false);
  var res = g.r(5);
  var w = winOf(res, 'come'); assert.strictEqual(w.point, 5); assert.strictEqual(w.payout, 20);
  bal(g, 110); assert.strictEqual(total(g, 'come'), 0);
  g.ok('come', 10); g.r(9); res = g.r(7);
  assert.strictEqual(lossOf(res, 'come').point, 9); bal(g, 100);
});

test('come: a come bet on a number keeps working on the come-out roll', function () {
  var g = mk(100);
  point(g, 6); g.ok('come', 10); g.r(5); g.r(6); // point made -> come-out, come still on 5
  assert.strictEqual(g.getPhase(), 'come-out');
  g.r(5); bal(g, 110);
  g = mk(100); point(g, 6); g.ok('come', 10); g.r(5); g.r(6);
  g.r(7); bal(g, 90);
});

test("dont-come: flat 7/11 lose, 2/3 win and come down, 12 push stays", function () {
  var g = mk(100);
  point(g, 8);
  g.ok('dont-come', 10); g.r(11); bal(g, 90);
  g.ok('dont-come', 10); var res = g.r(3);
  assert.strictEqual(winOf(res, 'dont-come').payout, 20); bal(g, 100); assert.strictEqual(total(g, 'dont-come'), 0);
  g.ok('dont-come', 10); res = g.r(12);
  assert.deepStrictEqual(pushOf(res, 'dont-come'), { betType: 'dont-come', amount: 10, returned: false });
  bal(g, 90); assert.deepStrictEqual(on(g, 'dont-come'), [{ amount: 10, point: null, working: true }]);
});

test("dont-come: travels, 7 wins and comes down, the number loses; removable any time", function () {
  var g = mk(100);
  point(g, 8);
  g.ok('dont-come', 10); g.r(4);
  assert.strictEqual(on(g, 'dont-come')[0].point, 4);
  assert.strictEqual(g.canRemove('dont-come', 4), true);
  var res = g.r(7);
  assert.strictEqual(winOf(res, 'dont-come').point, 4); bal(g, 110); assert.strictEqual(total(g, 'dont-come'), 0);
  point(g, 8); g.ok('dont-come', 10); g.r(4); g.r(4); bal(g, 100);
  g.ok('dont-come', 10); g.r(9);
  var rm = g.removeBet('dont-come', { point: 9 }); assert.strictEqual(rm.refund, 10); bal(g, 100);
});

// ------------------------------------------------------------------
// Odds
// ------------------------------------------------------------------
test('pass-odds: needs pass + point; true odds; paid and comes down; flat rides', function () {
  var g = mk(1000);
  g.no('pass-odds', 10);
  g.ok('pass', 10); g.no('pass-odds', 10);
  point(g, 4);
  g.ok('pass-odds', 20);
  var res = g.r(4);
  var w = winOf(res, 'pass-odds');
  assert.strictEqual(w.profit, 40); assert.strictEqual(w.payout, 60); assert.strictEqual(w.stays, false);
  bal(g, 1000 - 10 - 20 + 10 + 60);
  assert.strictEqual(total(g, 'pass-odds'), 0); assert.strictEqual(total(g, 'pass'), 10);
});

test('pass-odds: 3:2 on 5/9, 6:5 on 6/8, lose on 7, removable', function () {
  var g = mk(1000); g.ok('pass', 10); point(g, 9); g.ok('pass-odds', 20); g.r(9); bal(g, 1000 - 30 + 10 + 50);
  g = mk(1000); g.ok('pass', 10); point(g, 8); g.ok('pass-odds', 20); g.r(8); bal(g, 1000 - 30 + 10 + 44);
  g = mk(1000); g.ok('pass', 10); point(g, 6); g.ok('pass-odds', 20); g.r(7); bal(g, 970);
  g = mk(1000); g.ok('pass', 10); point(g, 6); g.ok('pass-odds', 20);
  assert.strictEqual(g.canRemove('pass-odds'), true);
  assert.strictEqual(g.removeBet('pass-odds').refund, 20); bal(g, 990);
});

test('cents: $25 pass-odds on 5 pays $37.50', function () {
  var g = mk(1000); g.ok('pass', 25); point(g, 5); g.ok('pass-odds', 25);
  var res = g.r(5);
  assert.strictEqual(winOf(res, 'pass-odds').profit, 37.5);
  bal(g, 1000 - 50 + 25 + 62.5);
});

test('odds limit: default 2x, custom multiple, getOddsInfo', function () {
  var g = mk(1000);
  g.ok('pass', 10); point(g, 6);
  assert.deepStrictEqual(g.getOddsInfo('pass-odds'), { flat: 10, current: 0, max: 20, remaining: 20, ratio: [6, 5] });
  var r = g.no('pass-odds', 21);
  assert.ok(/limit/i.test(r.message));
  g.ok('pass-odds', 15); g.no('pass-odds', 6); g.ok('pass-odds', 5);
  assert.deepStrictEqual(g.getOddsInfo('pass-odds'), { flat: 10, current: 20, max: 20, remaining: 0, ratio: [6, 5] });
  assert.strictEqual(g.canPlace('pass-odds').valid, false);
  var g2 = mk(1000, { maxOddsMultiple: 5 }); g2.ok('pass', 10); point(g2, 6); g2.ok('pass-odds', 50); g2.no('pass-odds', 1);
  assert.strictEqual(mk(1000).getOddsInfo('pass-odds'), null);
});

test('odds limit: come-odds per come point; dont odds limited by amount won', function () {
  var g = mk(1000);
  point(g, 8);
  g.ok('come', 10); g.r(4); g.ok('come', 5); g.r(9);
  g.no('come-odds', 10); // two come points, no point given
  assert.strictEqual(g.canPlace('come-odds').valid, true);
  assert.deepStrictEqual(g.getOddsInfo('come-odds', 4), { flat: 10, current: 0, max: 20, remaining: 20, ratio: [2, 1] });
  g.no('come-odds', 21, { point: 4 }); g.ok('come-odds', 20, { point: 4 });
  g.no('come-odds', 11, { point: 9 }); g.ok('come-odds', 10, { point: 9 });
  g.no('come-odds', 5, { point: 6 });
  // dont-pass odds: flat 10 on point 4 -> may win 20 -> lay up to 40
  var d = mk(1000); d.ok('dont-pass', 10); point(d, 4);
  d.no('dont-pass-odds', 41); d.ok('dont-pass-odds', 40);
  var d2 = mk(1000); d2.ok('dont-pass', 10); point(d2, 6); // 5:6 -> lay up to 24 to win 20
  d2.no('dont-pass-odds', 25); d2.ok('dont-pass-odds', 24);
  var d3 = mk(1000); point(d3, 6); d3.ok('dont-come', 10); d3.r(9); // 2:3 -> lay up to 30
  d3.no('dont-come-odds', 31, { point: 9 }); d3.ok('dont-come-odds', 30, { point: 9 });
});

test('come-odds: point phase win comes down, 7 loses', function () {
  var g = mk(1000); point(g, 8); g.ok('come', 10); g.r(5); g.ok('come-odds', 20);
  var res = g.r(5);
  var w = winOf(res, 'come-odds'); assert.strictEqual(w.point, 5); assert.strictEqual(w.profit, 30); assert.strictEqual(w.payout, 50);
  bal(g, 1000 - 30 + 20 + 50); assert.strictEqual(total(g, 'come-odds'), 0);
  g = mk(1000); point(g, 8); g.ok('come', 10); g.r(5); g.ok('come-odds', 20); g.r(7); bal(g, 970);
});

test('come-odds: off on come-out, returned on a come-out 7', function () {
  var g = mk(1000); point(g, 8); g.ok('come', 10); g.r(5); g.ok('come-odds', 20); g.r(8);
  assert.strictEqual(g.getPhase(), 'come-out');
  assert.strictEqual(g.isWorking('come-odds', 5), false);
  var res = g.r(7);
  assert.ok(lossOf(res, 'come'));
  assert.deepStrictEqual(pushOf(res, 'come-odds'), { betType: 'come-odds', amount: 20, point: 5, returned: true });
  bal(g, 1000 - 10); assert.strictEqual(res.net, -10);
});

test('come-odds: off on come-out, returned when the come number hits on come-out', function () {
  var g = mk(1000); point(g, 8); g.ok('come', 10); g.r(5); g.ok('come-odds', 20); g.r(8);
  var res = g.r(5); // come-out roll of 5: sets point 5, come bet on 5 wins
  assert.strictEqual(winOf(res, 'come').payout, 20);
  assert.strictEqual(pushOf(res, 'come-odds').returned, true);
  assert.ok(!winOf(res, 'come-odds'));
  bal(g, 1010); assert.strictEqual(total(g, 'come-odds'), 0);
  // Other come-out numbers: odds stay
  g = mk(1000); point(g, 8); g.ok('come', 10); g.r(5); g.ok('come-odds', 20); g.r(8); g.r(9);
  assert.strictEqual(total(g, 'come-odds'), 20);
});

test("dont odds: lay pays 1:2 / 2:3 / 5:6 on 7 and comes down, number loses, always working", function () {
  var g = mk(1000); g.ok('dont-pass', 10); point(g, 4); g.ok('dont-pass-odds', 40);
  var res = g.r(7);
  assert.strictEqual(winOf(res, 'dont-pass-odds').profit, 20); assert.strictEqual(winOf(res, 'dont-pass-odds').payout, 60);
  bal(g, 1000 - 50 + 10 + 60); assert.strictEqual(total(g, 'dont-pass-odds'), 0);
  g = mk(1000); g.ok('dont-pass', 10); point(g, 6); g.ok('dont-pass-odds', 24); g.r(6); bal(g, 966);
  // dont-come odds work on the come-out roll
  g = mk(1000); point(g, 8); g.ok('dont-come', 10); g.r(9); g.ok('dont-come-odds', 30); g.r(8);
  assert.strictEqual(g.getPhase(), 'come-out');
  res = g.r(7);
  assert.strictEqual(winOf(res, 'dont-come-odds').profit, 20);
  bal(g, 1000 + 10 + 20);
});

test("removing a dont flat takes its odds down too", function () {
  var g = mk(1000); g.ok('dont-pass', 10); point(g, 4); g.ok('dont-pass-odds', 40);
  var rm = g.removeBet('dont-pass'); assert.strictEqual(rm.refund, 50); bal(g, 1000);
  assert.strictEqual(total(g, 'dont-pass-odds'), 0);
});

// ------------------------------------------------------------------
// Place
// ------------------------------------------------------------------
test('place: placeable either phase; off on come-out; pays 9:5 / 7:5 / 7:6', function () {
  var g = mk(1000);
  g.ok('place-6', 12);
  assert.strictEqual(g.isWorking('place-6'), false);
  var res = g.r(6); // come-out 6 -> point 6: place-6 has no action (then returned)
  assert.strictEqual(res.resolved.wins.length + res.resolved.losses.length, 0);
  g = mk(1000); g.ok('place-6', 12);
  res = g.r(8); // come-out 8 -> point 8, place-6 no action, stays
  assert.strictEqual(res.resolved.wins.length + res.resolved.losses.length, 0);
  g = mk(1000); g.ok('place-6', 12); g.r(7); bal(g, 988); assert.strictEqual(total(g, 'place-6'), 12); // come-out 7: no action
  g = mk(1000); point(g, 8); g.ok('place-4', 5); res = g.r(4); assert.strictEqual(winOf(res, 'place-4').profit, 9);
  g = mk(1000); point(g, 8); g.ok('place-5', 5); res = g.r(5); assert.strictEqual(winOf(res, 'place-5').profit, 7);
  g = mk(1000); point(g, 8); g.ok('place-6', 6); res = g.r(6); assert.strictEqual(winOf(res, 'place-6').profit, 7);
  g = mk(1000); point(g, 8); g.ok('place-10', 5); g.r(7); bal(g, 995);
});

test('place: a win pays the winnings only and the bet stays up until a 7', function () {
  var g = mk(1000); point(g, 8); g.ok('place-6', 24); bal(g, 976);
  var res = g.r(6);
  assert.deepStrictEqual(winOf(res, 'place-6'), { betType: 'place-6', amount: 24, profit: 28, commission: 0, payout: 28, stays: true });
  bal(g, 1004); assert.strictEqual(total(g, 'place-6'), 24);
  res = g.r(6);
  assert.strictEqual(winOf(res, 'place-6').payout, 28);
  bal(g, 1032); assert.strictEqual(total(g, 'place-6'), 24);
  res = g.r(7);
  assert.strictEqual(lossOf(res, 'place-6').amount, 24);
  bal(g, 1032); assert.strictEqual(total(g, 'place-6'), 0);
});

test('cents: $25 place 6 pays $29.16', function () {
  var g = mk(1000); point(g, 8); g.ok('place-6', 25);
  var res = g.r(6);
  assert.strictEqual(winOf(res, 'place-6').profit, 29.16);
  bal(g, 1000 - 25 + 29.16); assert.strictEqual(total(g, 'place-6'), 25);
});

test('place/buy returned when the number becomes the point', function () {
  var g = mk(1000); g.ok('place-6', 12); g.ok('buy-6', 20); g.ok('place-8', 12);
  var res = g.r(6);
  assert.deepStrictEqual(res.returned, [{ betType: 'place-6', amount: 12 }, { betType: 'buy-6', amount: 20 }]);
  bal(g, 988); assert.strictEqual(total(g, 'place-6'), 0); assert.strictEqual(total(g, 'place-8'), 12);
  assert.strictEqual(res.net, 0);
});

// ------------------------------------------------------------------
// Buy / Lay
// ------------------------------------------------------------------
test('buy: no commission at placement; true odds less 5% of bet on a win; stays', function () {
  var g = mk(1000); point(g, 8); g.ok('buy-4', 20); bal(g, 980);
  var res = g.r(4);
  assert.deepStrictEqual(winOf(res, 'buy-4'), { betType: 'buy-4', amount: 20, profit: 39, commission: 1, payout: 39, stays: true });
  bal(g, 1019); assert.strictEqual(total(g, 'buy-4'), 20);
  g = mk(1000); point(g, 8); g.ok('buy-5', 25); res = g.r(5);
  assert.strictEqual(winOf(res, 'buy-5').profit, 36.25); assert.strictEqual(winOf(res, 'buy-5').commission, 1.25);
  bal(g, 1011.25);
});

test('buy: off on come-out; 7 loses; undo refunds exactly the bet', function () {
  var g = mk(1000); g.ok('buy-10', 20); g.r(4); // come-out: point 4, buy-10 no action
  assert.strictEqual(total(g, 'buy-10'), 20);
  g.r(7); bal(g, 980);
  g = mk(1000); g.ok('buy-6', 30); bal(g, 970);
  var u = g.undoLastBet(); assert.strictEqual(u.refund, 30); bal(g, 1000);
  g = mk(1000); g.ok('buy-6', 30); g.r(7); bal(g, 970); assert.strictEqual(total(g, 'buy-6'), 30);
});

test('lay: no commission at placement; 1:2 / 2:3 / 5:6 less 5% of the win; stays; number loses', function () {
  var g = mk(1000); point(g, 8); g.ok('lay-4', 40); bal(g, 960);
  var res = g.r(7);
  assert.deepStrictEqual(winOf(res, 'lay-4'), { betType: 'lay-4', amount: 40, profit: 19, commission: 1, payout: 19, stays: true });
  bal(g, 979); assert.strictEqual(total(g, 'lay-4'), 40);
  g = mk(1000); point(g, 8); g.ok('lay-9', 30); res = g.r(7);
  assert.strictEqual(winOf(res, 'lay-9').profit, 19); bal(g, 989);
  g = mk(1000); point(g, 8); g.ok('lay-6', 25); res = g.r(7); // win 20.83, vig 1.04
  assert.strictEqual(winOf(res, 'lay-6').profit, 19.79); assert.strictEqual(winOf(res, 'lay-6').commission, 1.04);
  bal(g, 994.79);
  g = mk(1000); point(g, 8); g.ok('lay-5', 30); g.r(5); bal(g, 970); assert.strictEqual(total(g, 'lay-5'), 0);
});

test('lay works on the come-out roll', function () {
  var g = mk(1000); g.ok('lay-10', 40);
  assert.strictEqual(g.isWorking('lay-10'), true);
  g.r(7); bal(g, 979);
  g.r(10); bal(g, 979); assert.strictEqual(total(g, 'lay-10'), 0);
});

// ------------------------------------------------------------------
// Big 6/8, Hardways
// ------------------------------------------------------------------
test('big 6/8: 1:1, stay, lose on 7, work on come-out', function () {
  var g = mk(1000); g.ok('big-6', 10); g.ok('big-8', 10);
  var res = g.r(6); // come-out
  assert.strictEqual(winOf(res, 'big-6').payout, 10); assert.strictEqual(winOf(res, 'big-6').stays, true);
  bal(g, 990); assert.strictEqual(total(g, 'big-6'), 10);
  g.r(7); bal(g, 990); assert.strictEqual(total(g, 'big-6'), 0); assert.strictEqual(total(g, 'big-8'), 0);
});

test('hardways: 7:1 / 9:1 on the hard way, stay; lose on easy way or 7; work on come-out', function () {
  var g = mk(1000); g.ok('hard-4', 5); g.ok('hard-8', 5);
  var res = g.rd(2, 2); // come-out hard 4
  assert.strictEqual(winOf(res, 'hard-4').profit, 35); assert.strictEqual(winOf(res, 'hard-4').stays, true);
  res = g.rd(4, 4);
  assert.strictEqual(winOf(res, 'hard-8').profit, 45);
  bal(g, 990 + 35 + 45);
  g.rd(1, 3); assert.strictEqual(total(g, 'hard-4'), 0);
  g.r(7); assert.strictEqual(total(g, 'hard-8'), 0);
  bal(g, 1070);
  g = mk(1000); g.ok('hard-6', 10); g.r(6); bal(g, 990); // easy 6 on come-out loses
});

// ------------------------------------------------------------------
// Working toggle
// ------------------------------------------------------------------
test('working toggle: off bets have no action; setWorking / setAllWorking', function () {
  var g = mk(1000); point(g, 8);
  g.ok('place-6', 12); g.ok('hard-10', 5); g.ok('lay-4', 40);
  var t = g.toggleWorking('place-6');
  assert.strictEqual(t.success, true); assert.strictEqual(t.working, false);
  assert.strictEqual(g.isWorking('place-6'), false);
  assert.strictEqual(on(g, 'place-6')[0].working, false);
  g.r(6); bal(g, 943); assert.strictEqual(total(g, 'place-6'), 12);
  g.ok('place-6', 6); assert.strictEqual(on(g, 'place-6')[1].working, false); // joins the off state
  assert.strictEqual(g.setWorking('place-6', true).working, true);
  assert.strictEqual(g.setAllWorking(false), 3);
  assert.strictEqual(g.setAllWorking(false), 0);
  var res = g.r(7); // seven-out: nothing toggled off is touched
  assert.strictEqual(res.resolved.wins.length + res.resolved.losses.length, 0);
  bal(g, 937); assert.strictEqual(g.getTotalAtRisk(), 18 + 5 + 40);
  assert.strictEqual(g.toggleWorking('pass').success, false);
  assert.strictEqual(g.toggleWorking('place-9').success, false);
  assert.strictEqual(g.setAllWorking(true), 3);
  assert.strictEqual(g.isWorking('place-6'), false); // on, but come-out
  assert.strictEqual(g.isWorking('lay-4'), true);
  res = g.r(7); assert.ok(winOf(res, 'lay-4')); assert.strictEqual(total(g, 'place-6'), 18);
});

// ------------------------------------------------------------------
// One-roll bets
// ------------------------------------------------------------------
test('field: 3/4/9/10/11 1:1, 2 pays 2:1, 12 pays 3:1, 5/6/7/8 lose; comes down', function () {
  [[3, 20], [4, 20], [9, 20], [10, 20], [11, 20], [2, 30], [12, 40], [5, 0], [6, 0], [7, 0], [8, 0]].forEach(function (c) {
    var g = mk(100); g.ok('field', 10); g.r(c[0]);
    bal(g, 90 + c[1]); assert.strictEqual(total(g, 'field'), 0);
  });
});

test('any-seven 4:1, any-craps 7:1, horn 30:1 / 15:1; all one-roll', function () {
  var g = mk(100); g.ok('any-seven', 5); g.r(7); bal(g, 120);
  g = mk(100); g.ok('any-seven', 5); g.r(6); bal(g, 95); assert.strictEqual(total(g, 'any-seven'), 0);
  [2, 3, 12].forEach(function (n) { var h = mk(100); h.ok('any-craps', 5); h.r(n); bal(h, 135); });
  g = mk(100); g.ok('any-craps', 5); g.r(11); bal(g, 95);
  [['horn-2', 2, 250], ['horn-12', 12, 250], ['horn-3', 3, 175], ['horn-11', 11, 175]].forEach(function (c) {
    var h = mk(100); h.ok(c[0], 5); h.r(c[1]); bal(h, c[2]);
    h = mk(100); h.ok(c[0], 5); h.r(7); bal(h, 95); assert.strictEqual(total(h, c[0]), 0);
  });
});

// ------------------------------------------------------------------
// Bonus bets
// ------------------------------------------------------------------
test('bonus: placement window is come-out with no roll since the last 7', function () {
  var g = mk(1000);
  assert.strictEqual(g.getGameState().rollsSinceSeven, 0);
  assert.strictEqual(g.canPlace('small').valid, true);
  g.r(11); // come-out 11: still come-out, but a roll has happened since the start
  assert.strictEqual(g.getGameState().rollsSinceSeven, 1);
  g.no('small', 5); assert.strictEqual(g.canPlace('all').valid, false);
  g.r(7);
  assert.strictEqual(g.getGameState().rollsSinceSeven, 0);
  g.ok('tall', 5);
  g.r(6); g.no('all', 5);
  g.r(6); assert.strictEqual(g.getPhase(), 'come-out'); g.no('all', 5); // point made: window stays shut
  g.r(4); g.r(7); g.ok('all', 5); // seven-out reopens it
});

test('bonus: need shrinks, win pays 30:1 / 150:1 and comes down', function () {
  var g = mk(1000); g.ok('small', 10);
  assert.deepStrictEqual(on(g, 'small')[0].need, [2, 3, 4, 5, 6]);
  g.r(2); g.r(3); g.r(4); g.r(9);
  assert.deepStrictEqual(on(g, 'small')[0].need, [5, 6]);
  g.r(5); var res = g.r(6);
  var w = winOf(res, 'small'); assert.strictEqual(w.profit, 300); assert.strictEqual(w.payout, 310);
  assert.strictEqual(total(g, 'small'), 0);
  bal(g, 1300);
  g = mk(1000); g.ok('all', 1);
  [2, 3, 4, 5, 6, 8, 9, 10, 11].forEach(function (n) { g.r(n); });
  res = g.r(12); assert.strictEqual(winOf(res, 'all').payout, 151); bal(g, 1150);
});

test('bonus: any 7 loses; not removable once rolled', function () {
  var g = mk(1000); g.ok('tall', 10); g.ok('small', 10);
  assert.strictEqual(g.canRemove('tall'), true);
  g.r(8);
  assert.strictEqual(g.canRemove('tall'), false); assert.strictEqual(g.removeBet('tall').success, false);
  g.r(7); bal(g, 980); assert.strictEqual(total(g, 'tall') + total(g, 'small'), 0);
});

// ------------------------------------------------------------------
// Undo / clear / repeat
// ------------------------------------------------------------------
test('undo: LIFO since the last roll only', function () {
  var g = mk(1000); g.ok('pass', 10); g.ok('field', 5); g.ok('place-6', 6);
  assert.strictEqual(g.undoLastBet().betType, 'place-6'); bal(g, 985);
  g.r(4);
  assert.strictEqual(g.undoLastBet().success, false);
  g.ok('pass-odds', 20); g.removeBet('pass-odds');
  assert.strictEqual(g.undoLastBet().success, false); // already taken down
  bal(g, 1000 - 10 + 5); // field won 1:1 on the 4
});

test('clearRemovableBets: keeps locked bets, refunds the rest', function () {
  var g = mk(1000);
  g.ok('pass', 10); g.ok('small', 5); point(g, 8);
  g.ok('come', 10); g.r(5); // come on 5 (locked)
  g.ok('come', 10); g.ok('place-6', 12); g.ok('pass-odds', 20); g.ok('come-odds', 10, { point: 5 }); g.ok('field', 5);
  var before = g.getBalance();
  var res = g.clearRemovableBets();
  assert.strictEqual(res.refund, 10 + 12 + 20 + 10 + 5);
  bal(g, before + 57);
  var bets = g.getBets();
  assert.deepStrictEqual(Object.keys(bets).sort(), ['come', 'pass', 'small']);
  assert.deepStrictEqual(bets.come, [{ amount: 10, point: 5, working: true }]);
});

test('removeBet with a point removes only that point', function () {
  var g = mk(1000); point(g, 8);
  g.ok('come', 10); g.r(5); g.ok('come', 10); g.r(9);
  g.ok('come-odds', 10, { point: 5 }); g.ok('come-odds', 10, { point: 9 });
  var r = g.removeBet('come-odds', { point: 9 }); assert.strictEqual(r.refund, 10);
  assert.deepStrictEqual(on(g, 'come-odds').map(function (b) { return b.point; }), [5]);
  r = g.removeBet('come-odds', { point: 6 }); assert.strictEqual(r.success, false);
});

test('repeatBets: top-up semantics, skips illegal, no pointed come bets or odds', function () {
  var g = mk(1000);
  g.ok('pass', 10); point(g, 8);
  g.ok('pass-odds', 20); g.ok('place-6', 12); g.ok('come', 10); g.ok('field', 5);
  g.r(6); // place-6 wins & stays up, come travels to 6, field loses
  var res = g.repeatBets();
  // pass and place-6 (still up) -> nothing; come flat 10 (pointed one ignored); field 5; odds never
  assert.strictEqual(res.placed, 2); assert.strictEqual(res.skipped, 0); assert.strictEqual(res.amount, 15);
  assert.strictEqual(total(g, 'place-6'), 12); assert.strictEqual(total(g, 'field'), 5);
  assert.strictEqual(total(g, 'pass-odds'), 20);
  assert.deepStrictEqual(on(g, 'come').map(function (b) { return b.point; }).sort(), [6, null].sort());
  // nothing short now
  var again = g.repeatBets(); assert.strictEqual(again.placed, 0); assert.strictEqual(again.success, false);
  // Seven-out then repeat on come-out: come is illegal -> skipped; pass and place-6 re-placed
  g.r(7);
  res = g.repeatBets();
  assert.strictEqual(total(g, 'pass'), 10); assert.strictEqual(total(g, 'place-6'), 12); assert.ok(res.skipped >= 1);
  assert.strictEqual(total(g, 'come'), 0);
});

test('repeatBets: skips what is unaffordable', function () {
  var g = mk(30); g.ok('field', 25); g.r(5); // lose -> balance 5
  var res = g.repeatBets(); assert.strictEqual(res.placed, 0); assert.strictEqual(res.skipped, 1); bal(g, 5);
});

test('put: removable/undoable before its first roll, locked after', function () {
  var g = mk(1000); point(g, 8);
  g.ok('put', 10);
  assert.strictEqual(g.canRemove('put'), true);
  assert.strictEqual(g.undoLastBet().refund, 10); bal(g, 1000);
  g.ok('put', 10);
  var rm = g.removeBet('put'); assert.strictEqual(rm.success, true); bal(g, 1000);
  g.ok('put', 10); g.r(5);
  assert.strictEqual(g.canRemove('put'), false);
  assert.strictEqual(g.removeBet('put').success, false);
  g.clearRemovableBets(); assert.strictEqual(total(g, 'put'), 10); bal(g, 990);
  var res = g.r(8); assert.strictEqual(winOf(res, 'put').payout, 20); bal(g, 1010);
});

test('history is capped at the most recent 200 rolls', function () {
  var g = mk(1000);
  for (var i = 0; i < 250; i++) g.r(i % 2 ? 3 : 2); // craps on come-out forever: phase never changes
  var h = g.getHistory();
  assert.strictEqual(h.length, 200);
  assert.strictEqual(g.getGameState().history.length, 200);
  assert.strictEqual(g.getGameState().totalRolls, 250);
  assert.strictEqual(h[199].sum, 3); assert.strictEqual(h[0].sum, 2); // oldest kept is roll #51 (index 50 -> sum 2)
  g.reset(); assert.strictEqual(g.getHistory().length, 0);
});

test('reset restores balance, phase and rollsSinceSeven', function () {
  var g = mk(500); g.ok('pass', 10); g.r(6);
  g.reset();
  bal(g, 500); assert.strictEqual(g.getPhase(), 'come-out'); assert.strictEqual(g.getGameState().rollsSinceSeven, 0);
  assert.deepStrictEqual(g.getBets(), {}); assert.strictEqual(g._initialBalance, 500);
});

// ------------------------------------------------------------------
// Fuzz invariant
// ------------------------------------------------------------------
test('fuzz: 20,000 random rolls keep balance + at-risk consistent with net', function () {
  var types = Object.keys(K.BetType).map(function (k) { return K.BetType[k]; });
  var rng = K.createSeededRandom(12345);
  var opts = [{}, { maxOddsMultiple: 3 }];
  var g = new CrapsGame(2000, opts[0]);
  for (var i = 0; i < 20000; i++) {
    if (i % 2500 === 0) g = new CrapsGame(2000, opts[(i / 2500) % 2]); // keeps history arrays small
    var tries = Math.floor(rng() * 4);
    for (var t = 0; t < tries; t++) {
      var type = types[Math.floor(rng() * types.length)];
      var amt = 1 + Math.floor(rng() * 25);
      var o;
      if (type === 'come-odds' || type === 'dont-come-odds') {
        var src = g.getBets()[type === 'come-odds' ? 'come' : 'dont-come'] || [];
        var pts = src.filter(function (b) { return b.point !== null; });
        if (pts.length) o = { point: pts[Math.floor(rng() * pts.length)].point };
      }
      g.placeBet(type, amt, o);
    }
    var r = rng();
    if (r < 0.03) g.undoLastBet();
    else if (r < 0.05) g.clearRemovableBets();
    else if (r < 0.08) g.repeatBets();
    else if (r < 0.10) g.setAllWorking(rng() < 0.5);
    var before = g.getBalance() + g.getTotalAtRisk();
    var res = g.roll(); // Math.random dice
    var after = g.getBalance() + g.getTotalAtRisk();
    var delta = Math.round((after - before) * 100) / 100 + 0; // normalise -0
    assert.ok(Number.isFinite(g.getBalance()), 'balance NaN at roll ' + i);
    assert.ok(g.getBalance() >= 0, 'negative balance at roll ' + i);
    assert.strictEqual(Math.round(g.getBalance() * 100) / 100, g.getBalance(), 'balance not in cents at roll ' + i);
    assert.strictEqual(delta, res.net, 'net mismatch at roll ' + i + ': delta ' + delta + ' vs net ' + res.net);
  }
});

// ------------------------------------------------------------------
// Snapshot / restore
// ------------------------------------------------------------------
/** A table mid-point with odds, place, hardways, a traveled come bet with odds, a fresh come bet and a bonus bet. */
function busyTable() {
  var g = mk(5000);
  g.ok('all', 5);         // bonus bets open on this come-out
  g.ok('pass', 25);
  g.r(6);                 // point 6 (the 6 counts for All)
  g.ok('pass-odds', 50);
  g.ok('place-8', 30);
  g.ok('place-5', 25);
  g.ok('hard-8', 5);
  g.ok('hard-4', 5);
  g.ok('come', 10);
  g.r(9);                 // come travels to 9
  g.ok('come-odds', 20, { point: 9 });
  g.ok('come', 15);       // fresh, still in the come box
  g.ok('dont-come', 10);
  g.ok('field', 5);
  g.setWorking('place-5', false);
  return g;
}
function viaJSON(x) { return JSON.parse(JSON.stringify(x)); }

test('snapshot: JSON-safe and complete mid-point', function () {
  var g = busyTable();
  var snap = g.snapshot();
  assert.deepStrictEqual(viaJSON(snap), snap);
  assert.strictEqual(snap.v, 1);
  assert.strictEqual(snap.state.phase, 'point');
  assert.strictEqual(snap.state.point, 6);
  var types = snap.bets.map(function (p) { return p[0]; });
  ['pass', 'pass-odds', 'place-8', 'place-5', 'hard-8', 'come', 'come-odds', 'dont-come', 'field', 'all'].forEach(function (t) {
    assert.ok(types.indexOf(t) !== -1, t + ' missing');
  });
  var all = snap.bets.filter(function (p) { return p[0] === 'all'; })[0][1][0];
  assert.ok(all.need.indexOf(6) === -1 && all.need.indexOf(9) === -1);
  var p5 = snap.bets.filter(function (p) { return p[0] === 'place-5'; })[0][1][0];
  assert.strictEqual(p5.working, false);
  assert.ok(snap.betLog.length >= 4);
});

test('snapshot round trip: same dice give identical results on the original and the restored game', function () {
  var a = busyTable();
  var b = mk(1);
  assert.strictEqual(b.restore(viaJSON(a.snapshot())), true);
  assert.deepStrictEqual(b.getBets(), a.getBets());
  assert.deepStrictEqual(b.getStats(), a.getStats());
  assert.strictEqual(b.getTotalAtRisk(), a.getTotalAtRisk());
  assert.strictEqual(b.isWorking('place-5'), a.isWorking('place-5'));
  assert.deepStrictEqual(b.getOddsInfo('come-odds', 9), a.getOddsInfo('come-odds', 9));
  // undo works the same (bet log carried over)
  assert.deepStrictEqual(b.undoLastBet(), a.undoLastBet());
  var seq = [[4, 4], [2, 2], [3, 5], [5, 4], [1, 1], [3, 3], [2, 5], [3, 4], [1, 5], [6, 6]];
  seq.forEach(function (d) {
    var ra = a.rd(d[0], d[1]), rb = b.rd(d[0], d[1]);
    assert.deepStrictEqual(rb, ra);
    assert.strictEqual(b.getBalance(), a.getBalance());
    assert.deepStrictEqual(b.getBets(), a.getBets());
    assert.strictEqual(b.getPhase(), a.getPhase());
  });
  assert.deepStrictEqual(b.repeatBets(), a.repeatBets());
  assert.deepStrictEqual(b.getBets(), a.getBets());
  assert.deepStrictEqual(b.getStats(), a.getStats());
});

test('snapshot round trip on the come-out keeps repeat bets and history', function () {
  var a = mk(1000);
  a.ok('pass', 10); a.ok('field', 5);
  a.r(8); a.r(8);                       // point made, back on the come-out
  var b = mk(1);
  assert.ok(b.restore(viaJSON(a.snapshot())));
  assert.strictEqual(b.getPhase(), 'come-out');
  assert.strictEqual(b.getHistory().length, 2);
  assert.deepStrictEqual(b.getHistory()[1].dice, a.getHistory()[1].dice);
  assert.deepStrictEqual(b.repeatBets(), a.repeatBets());
  assert.deepStrictEqual(b.getBets(), a.getBets());
});

test('snapshot keeps only the last 50 rolls', function () {
  var g = mk(100);
  for (var i = 0; i < 80; i++) g.r(i % 2 ? 9 : 5);
  var snap = g.snapshot();
  assert.strictEqual(snap.state.history.length, 50);
  assert.strictEqual(snap.state.totalRolls, 80);
  var b = mk(1);
  assert.ok(b.restore(snap));
  assert.strictEqual(b.getHistory().length, 50);
  assert.strictEqual(b.getGameState().totalRolls, 80);
});

test('restore emits no events', function () {
  var a = busyTable();
  var b = mk(1);
  var heard = [];
  ['bet-placed', 'dice-rolled', 'bet-won', 'bet-lost', 'phase-changed', 'game-reset', 'bet-removed', 'bets-cleared', 'bet-toggled']
    .forEach(function (ev) { b.on(ev, function () { heard.push(ev); }); });
  assert.ok(b.restore(a.snapshot()));
  assert.deepStrictEqual(heard, []);
});

test('restore rejects invalid snapshots and leaves the game untouched', function () {
  var good = busyTable().snapshot();
  var g = busyTable();
  g.r(4);
  var before = JSON.stringify(g.snapshot());
  var bad = [
    null, 42, 'x', [], {},
    function (s) { s.v = 2; },
    function (s) { delete s.v; },
    function (s) { s.initialBalance = -1; },
    function (s) { s.state.balance = NaN; },
    function (s) { s.state.balance = -5; },
    function (s) { s.state.balance = Infinity; },
    function (s) { s.state.balance = '100'; },
    function (s) { s.state.phase = 'warp'; },
    function (s) { s.state.point = 7; },
    function (s) { s.state.phase = 'come-out'; },           // point set on a come-out
    function (s) { s.state.totalRolls = 1.5; },
    function (s) { s.state.history = 'nope'; },
    function (s) { s.state.history[0].dice.die1 = 7; },
    function (s) { s.state.history[0].outcome = 'jackpot'; },
    function (s) { s.bets = {}; },
    function (s) { s.bets.push(['place-7', [{ amount: 5, point: null, working: true, fresh: false }]]); },
    function (s) { s.bets.push(['pass', [{ amount: 5, point: null, working: true, fresh: false }]]); }, // duplicate type
    function (s) { s.bets[0][1][0].amount = 0; },
    function (s) { s.bets[0][1][0].amount = -10; },
    function (s) { s.bets[0][1][0].working = 'yes'; },
    function (s) { s.bets[0][1] = []; },
    function (s) { s.bets.forEach(function (p) { if (p[0] === 'come-odds') p[1][0].point = null; }); },
    function (s) { s.bets.forEach(function (p) { if (p[0] === 'all') p[1][0].need = [7]; }); },
    function (s) { s.bets.forEach(function (p) { if (p[0] === 'all') delete p[1][0].need; }); },
    function (s) { s.bets.forEach(function (p) { if (p[0] === 'pass') p[1][0].point = 6; }); },
    function (s) { s.betLog = [{ betType: 'bogus', amount: 5, point: null }]; },
    function (s) { s.lastRoundBets = null; },
  ];
  bad.forEach(function (m, i) {
    var s;
    if (typeof m === 'function') { s = viaJSON(good); m(s); } else s = m;
    assert.strictEqual(g.restore(s), false, 'bad snapshot #' + i + ' was accepted');
    assert.strictEqual(JSON.stringify(g.snapshot()), before, 'bad snapshot #' + i + ' changed the game');
  });
  assert.strictEqual(g.restore(viaJSON(good)), true);
});

// ------------------------------------------------------------------
// Crapless
// ------------------------------------------------------------------
/** A crapless table with scripted dice (same helpers as mk). */
function mkCl(balance) { return mk(balance === undefined ? 1000 : balance, { crapless: true }); }

test('crapless: come-out 7 is a natural; pass wins 1:1 and rides', function () {
  var g = mkCl(100);
  assert.strictEqual(g.isCrapless(), true);
  g.ok('pass', 10);
  var res = g.r(7);
  assert.strictEqual(res.outcome, K.Outcome.NATURAL);
  assert.deepStrictEqual(winOf(res, 'pass'), { betType: 'pass', amount: 10, profit: 10, commission: 0, payout: 10, stays: true });
  bal(g, 100); assert.strictEqual(total(g, 'pass'), 10);
});

test('crapless: come-out 11 sets the point (no win); repeating it wins pass 1:1', function () {
  var g = mkCl(100);
  g.ok('pass', 10);
  var res = g.r(11);
  assert.strictEqual(res.outcome, K.Outcome.POINT_SET);
  assert.strictEqual(res.phase, 'point'); assert.strictEqual(res.point, 11);
  assert.strictEqual(winOf(res, 'pass'), undefined); assert.strictEqual(lossOf(res, 'pass'), undefined);
  bal(g, 90); assert.strictEqual(total(g, 'pass'), 10);
  res = g.r(11);
  assert.strictEqual(res.outcome, K.Outcome.POINT_HIT);
  assert.strictEqual(winOf(res, 'pass').payout, 10);
  assert.strictEqual(g.getPhase(), 'come-out'); bal(g, 100); assert.strictEqual(total(g, 'pass'), 10);
});

test('crapless: come-out 2, 3 and 12 set the point (no craps loss); repeating wins, a 7 seven-outs', function () {
  [2, 3, 12].forEach(function (n) {
    var g = mkCl(100); g.ok('pass', 10);
    var res = g.r(n);
    assert.strictEqual(res.outcome, K.Outcome.POINT_SET);
    assert.strictEqual(g.getPoint(), n);
    assert.strictEqual(lossOf(res, 'pass'), undefined); bal(g, 90);
    res = g.r(n);
    assert.strictEqual(res.outcome, K.Outcome.POINT_HIT);
    assert.strictEqual(winOf(res, 'pass').payout, 10); bal(g, 100);
    g.ok('pass', 10); g.r(n); // point again
    res = g.r(7);
    assert.strictEqual(res.outcome, K.Outcome.SEVEN_OUT);
    assert.ok(lossOf(res, 'pass'));
    assert.strictEqual(g.getPhase(), 'come-out'); assert.strictEqual(total(g, 'pass'), 0);
  });
});

test("crapless: don't pass: come-out 7 loses; 2/3/11/12 set the point, no push, and the bet stays", function () {
  var g = mkCl(100); g.ok('dont-pass', 10);
  var res = g.r(7);
  assert.strictEqual(res.outcome, K.Outcome.NATURAL);
  assert.ok(lossOf(res, 'dont-pass')); bal(g, 90); assert.strictEqual(total(g, 'dont-pass'), 0);
  [2, 3, 11, 12].forEach(function (n) {
    var h = mkCl(100); h.ok('dont-pass', 10);
    var r = h.r(n);
    assert.strictEqual(r.outcome, K.Outcome.POINT_SET); assert.strictEqual(h.getPoint(), n);
    assert.strictEqual(winOf(r, 'dont-pass'), undefined);
    assert.strictEqual(lossOf(r, 'dont-pass'), undefined);
    assert.strictEqual(pushOf(r, 'dont-pass'), undefined);
    assert.strictEqual(r.resolved.pushes.length, 0);
    bal(h, 90); assert.strictEqual(total(h, 'dont-pass'), 10);
    r = h.r(7); // seven-out: rides 1:1
    assert.deepStrictEqual(winOf(r, 'dont-pass'), { betType: 'dont-pass', amount: 10, profit: 10, commission: 0, payout: 10, stays: true });
    bal(h, 100); assert.strictEqual(total(h, 'dont-pass'), 10);
  });
  var p = mkCl(100); p.ok('dont-pass', 10); p.r(11);
  var rr = p.r(11); // point repeats: don't pass loses
  assert.ok(lossOf(rr, 'dont-pass')); bal(p, 90); assert.strictEqual(total(p, 'dont-pass'), 0);
});

test('crapless: flat come 7 wins and comes down; 11, 2, 3 and 12 travel instead', function () {
  var g = mkCl(100); point(g, 6);
  g.ok('come', 10);
  var res = g.r(7);
  assert.deepStrictEqual(winOf(res, 'come'), { betType: 'come', amount: 10, profit: 10, commission: 0, payout: 20, stays: false });
  bal(g, 110); assert.strictEqual(total(g, 'come'), 0);
  [11, 2, 3, 12].forEach(function (n) {
    var h = mkCl(100); point(h, 6); h.ok('come', 10);
    var r = h.r(n);
    assert.strictEqual(winOf(r, 'come'), undefined); assert.strictEqual(lossOf(r, 'come'), undefined);
    assert.deepStrictEqual(on(h, 'come'), [{ amount: 10, point: n, working: true }]);
    bal(h, 90);
  });
  var h2 = mkCl(100); point(h2, 6); h2.ok('come', 10); h2.r(11);
  var r2 = h2.r(11); // the traveled come bet wins 1:1 and comes down
  assert.deepStrictEqual(winOf(r2, 'come'), { betType: 'come', amount: 10, profit: 10, commission: 0, payout: 20, stays: false, point: 11 });
  bal(h2, 110); assert.strictEqual(total(h2, 'come'), 0);
  var h3 = mkCl(100); point(h3, 6); h3.ok('come', 10); h3.r(2);
  var r3 = h3.r(7);
  assert.strictEqual(lossOf(r3, 'come').point, 2); bal(h3, 90); assert.strictEqual(total(h3, 'come'), 0);
});

test("crapless: don't come: flat 7 loses; 2/3/11/12 travel (no push); 7 wins the traveled bet, its number loses it", function () {
  var g = mkCl(100); point(g, 6); g.ok('dont-come', 10);
  var res = g.r(7);
  assert.ok(lossOf(res, 'dont-come')); bal(g, 90); assert.strictEqual(total(g, 'dont-come'), 0);
  [2, 3, 11, 12].forEach(function (n) {
    var h = mkCl(100); point(h, 6); h.ok('dont-come', 10);
    var r = h.r(n);
    assert.strictEqual(winOf(r, 'dont-come'), undefined); assert.strictEqual(lossOf(r, 'dont-come'), undefined);
    assert.strictEqual(pushOf(r, 'dont-come'), undefined);
    assert.deepStrictEqual(on(h, 'dont-come'), [{ amount: 10, point: n, working: true }]);
    r = h.r(7);
    assert.deepStrictEqual(winOf(r, 'dont-come'), { betType: 'dont-come', amount: 10, profit: 10, commission: 0, payout: 20, stays: false, point: n });
    bal(h, 110); assert.strictEqual(total(h, 'dont-come'), 0);
  });
  var k = mkCl(100); point(k, 6); k.ok('dont-come', 10); k.r(12);
  var rk = k.r(12);
  assert.strictEqual(lossOf(rk, 'dont-come').point, 12); bal(k, 90); assert.strictEqual(total(k, 'dont-come'), 0);
});

test('crapless: pass odds pay 6:1 on 2/12, 3:2 on 5/9, 2:1 on 3/4/10/11, 6:5 on 6/8; cap is 2x the flat', function () {
  var table = [
    [2, 120, [6, 1]], [12, 120, [6, 1]], [3, 40, [2, 1]], [11, 40, [2, 1]], [4, 40, [2, 1]],
    [10, 40, [2, 1]], [5, 30, [3, 2]], [9, 30, [3, 2]], [6, 24, [6, 5]], [8, 24, [6, 5]],
  ];
  table.forEach(function (c) {
    var g = mkCl(1000); g.ok('pass', 10); point(g, c[0]);
    assert.deepStrictEqual(g.getOddsInfo('pass-odds'), { flat: 10, current: 0, max: 20, remaining: 20, ratio: c[2] });
    g.ok('pass-odds', 20); bal(g, 970);
    var res = g.r(c[0]);
    assert.strictEqual(winOf(res, 'pass-odds').profit, c[1], 'odds on ' + c[0]);
    assert.strictEqual(winOf(res, 'pass-odds').payout, 20 + c[1]);
    assert.strictEqual(winOf(res, 'pass').profit, 10);
    bal(g, 1000 + c[1]); assert.strictEqual(total(g, 'pass-odds'), 0);
  });
  var g = mkCl(1000); g.ok('pass', 10); point(g, 6);
  g.no('pass-odds', 21);
  assert.ok(/limit/i.test(g.placeBet('pass-odds', 21).message));
  g.ok('pass-odds', 20); g.no('pass-odds', 1); bal(g, 970);
});

test('crapless: dont-pass odds (lay) allow $120 on 2/12 and $40 on 3/11, each winning $20 on the 7', function () {
  var g = mkCl(1000); g.ok('dont-pass', 10); point(g, 2);
  assert.deepStrictEqual(g.getOddsInfo('dont-pass-odds'), { flat: 10, current: 0, max: 120, remaining: 120, ratio: [1, 6] });
  g.no('dont-pass-odds', 121); g.ok('dont-pass-odds', 120); bal(g, 870);
  var res = g.r(7);
  assert.strictEqual(winOf(res, 'dont-pass-odds').profit, 20);
  assert.strictEqual(winOf(res, 'dont-pass-odds').payout, 140);
  assert.strictEqual(winOf(res, 'dont-pass').profit, 10);
  bal(g, 1020); assert.strictEqual(total(g, 'dont-pass-odds'), 0);
  var h = mkCl(1000); h.ok('dont-pass', 10); point(h, 12);
  assert.strictEqual(h.getOddsInfo('dont-pass-odds').max, 120);
  var h2 = mkCl(1000); h2.ok('dont-pass', 10); point(h2, 3);
  assert.deepStrictEqual(h2.getOddsInfo('dont-pass-odds'), { flat: 10, current: 0, max: 40, remaining: 40, ratio: [1, 2] });
  h2.no('dont-pass-odds', 41); h2.ok('dont-pass-odds', 40); bal(h2, 950);
  res = h2.r(7);
  assert.strictEqual(winOf(res, 'dont-pass-odds').profit, 20); bal(h2, 1020);
  var h3 = mkCl(1000); h3.ok('dont-pass', 10); point(h3, 11);
  assert.strictEqual(h3.getOddsInfo('dont-pass-odds').max, 40);
});

test('crapless: come odds on a come bet traveled to 2 pay 6:1 when 2 repeats', function () {
  var g = mkCl(1000); point(g, 6); g.ok('come', 10); g.r(2);
  assert.deepStrictEqual(on(g, 'come'), [{ amount: 10, point: 2, working: true }]);
  assert.deepStrictEqual(g.getOddsInfo('come-odds', 2), { flat: 10, current: 0, max: 20, remaining: 20, ratio: [6, 1] });
  g.ok('come-odds', 10, { point: 2 }); bal(g, 980);
  var res = g.r(2);
  assert.strictEqual(winOf(res, 'come').payout, 20);
  assert.strictEqual(winOf(res, 'come-odds').profit, 60);
  assert.strictEqual(winOf(res, 'come-odds').payout, 70);
  bal(g, 1070); assert.strictEqual(total(g, 'come'), 0); assert.strictEqual(total(g, 'come-odds'), 0);
});

test('crapless: place 2/12 pay 11:2 ($10 -> $55) and 3/11 pay 11:4 ($10 -> $27.50, $5 -> $13.75); the bet stays up', function () {
  var g = mkCl(1000); point(g, 6);
  g.ok('place-2', 10); bal(g, 990);
  var res = g.r(2);
  assert.deepStrictEqual(winOf(res, 'place-2'), { betType: 'place-2', amount: 10, profit: 55, commission: 0, payout: 55, stays: true });
  bal(g, 1045); assert.strictEqual(total(g, 'place-2'), 10);
  g.ok('place-3', 10); res = g.r(3);
  assert.strictEqual(winOf(res, 'place-3').profit, 27.5);
  bal(g, 1062.5); assert.strictEqual(total(g, 'place-3'), 10);
  g.ok('place-11', 5); res = g.r(11);
  assert.strictEqual(winOf(res, 'place-11').profit, 13.75); bal(g, 1071.25);
  g.ok('place-12', 10); res = g.r(12);
  assert.strictEqual(winOf(res, 'place-12').profit, 55); bal(g, 1116.25); assert.strictEqual(total(g, 'place-12'), 10);
});

test('crapless: place bets are off on the come-out; a 7 in the point phase takes them', function () {
  var g = mkCl(1000); g.ok('place-2', 10);
  var res = g.r(7); // come-out natural: place-2 does nothing
  assert.strictEqual(winOf(res, 'place-2'), undefined); assert.strictEqual(lossOf(res, 'place-2'), undefined);
  bal(g, 990); assert.strictEqual(total(g, 'place-2'), 10);
  point(g, 5); bal(g, 990);
  res = g.r(7);
  assert.strictEqual(lossOf(res, 'place-2').amount, 10); bal(g, 990); assert.strictEqual(total(g, 'place-2'), 0);
});

test('crapless: place-12 and buy-2 are returned when their number becomes the point', function () {
  var g = mkCl(1000); g.ok('place-12', 10);
  var res = g.r(12);
  assert.deepStrictEqual(res.returned, [{ betType: 'place-12', amount: 10 }]);
  assert.strictEqual(res.phase, 'point'); assert.strictEqual(res.point, 12);
  bal(g, 1000); assert.strictEqual(total(g, 'place-12'), 0);
  var h = mkCl(1000); h.ok('buy-2', 20);
  var r2 = h.r(2);
  assert.deepStrictEqual(r2.returned, [{ betType: 'buy-2', amount: 20 }]);
  bal(h, 1000); assert.strictEqual(total(h, 'buy-2'), 0);
});

test('crapless: buy 2 pays 6:1 less 5% ($20 -> $119); buy 3 pays 2:1 less 5% ($20 -> $39); the bet stays up', function () {
  var g = mkCl(1000); g.ok('buy-2', 20); bal(g, 980);
  point(g, 6);
  var res = g.r(2);
  assert.deepStrictEqual(winOf(res, 'buy-2'), { betType: 'buy-2', amount: 20, profit: 119, commission: 1, payout: 119, stays: true });
  bal(g, 1099); assert.strictEqual(total(g, 'buy-2'), 20);
  var h = mkCl(1000); h.ok('buy-3', 20); point(h, 6);
  var r3 = h.r(3);
  assert.deepStrictEqual(winOf(r3, 'buy-3'), { betType: 'buy-3', amount: 20, profit: 39, commission: 1, payout: 39, stays: true });
  bal(h, 1019);
});

test('crapless: lay 12 ($60 -> $9.50 on the 7, vig $0.50); lay 3 ($40 -> $19); lay works on the come-out', function () {
  var g = mkCl(1000); point(g, 6); g.ok('lay-12', 60); bal(g, 940);
  var res = g.r(7);
  assert.deepStrictEqual(winOf(res, 'lay-12'), { betType: 'lay-12', amount: 60, profit: 9.5, commission: 0.5, payout: 9.5, stays: true });
  bal(g, 949.5); assert.strictEqual(total(g, 'lay-12'), 60);
  res = g.r(12); // come-out 12 sets the point: the lay loses
  assert.strictEqual(res.outcome, K.Outcome.POINT_SET);
  assert.strictEqual(lossOf(res, 'lay-12').amount, 60);
  bal(g, 949.5); assert.strictEqual(total(g, 'lay-12'), 0);
  var h = mkCl(1000); h.ok('lay-3', 40); bal(h, 960);
  res = h.r(7); // come-out natural
  assert.deepStrictEqual(winOf(res, 'lay-3'), { betType: 'lay-3', amount: 40, profit: 19, commission: 1, payout: 19, stays: true });
  bal(h, 979); assert.strictEqual(total(h, 'lay-3'), 40);
});

test('crapless: standard table rejects place/buy/lay on 2, 3, 11 and 12 with a crapless message', function () {
  var g = mk(100);
  ['place-2', 'place-3', 'place-11', 'place-12', 'buy-2', 'buy-3', 'buy-11', 'buy-12', 'lay-2', 'lay-3', 'lay-11', 'lay-12'].forEach(function (t) {
    g.no(t, 10);
    var c = g.canPlace(t);
    assert.strictEqual(c.valid, false, t);
    assert.ok(/crapless/i.test(c.message), t + ': ' + c.message);
  });
  bal(g, 100); assert.strictEqual(g.isCrapless(), false);
  g.ok('place-6', 6);
});

test('crapless: setCrapless only on a bare come-out; reset keeps the mode; point numbers follow the mode', function () {
  var g = mk(100);
  assert.deepStrictEqual(g.getPointNumbers(), [4, 5, 6, 8, 9, 10]);
  var r = g.setCrapless(true);
  assert.deepStrictEqual(r, { success: true, crapless: true, message: 'The table is now crapless.' });
  assert.strictEqual(g.isCrapless(), true);
  assert.deepStrictEqual(g.getPointNumbers(), [2, 3, 4, 5, 6, 8, 9, 10, 11, 12]);
  assert.strictEqual(g.setCrapless(true).success, true);
  g = mk(100); g.ok('field', 5);
  r = g.setCrapless(true);
  assert.strictEqual(r.success, false); assert.strictEqual(r.crapless, false);
  assert.strictEqual(g.isCrapless(), false); bal(g, 95);
  g = mk(100); point(g, 6);
  r = g.setCrapless(true);
  assert.strictEqual(r.success, false); assert.strictEqual(g.isCrapless(), false); assert.strictEqual(g.getPhase(), 'point');
  g = mkCl(100); g.ok('pass', 10); g.reset();
  assert.strictEqual(g.isCrapless(), true); assert.deepStrictEqual(g.getBets(), {}); assert.strictEqual(g.getPoint(), null);
  assert.strictEqual(g.setCrapless(false).success, true); assert.strictEqual(g.isCrapless(), false);
});

test('crapless: field, any-craps and horn pay as in standard', function () {
  var g = mkCl(100); g.ok('field', 10); g.r(2); bal(g, 120);
  var h = mkCl(100); h.ok('any-craps', 10); h.r(12); bal(h, 170);
  var k = mkCl(100); k.ok('horn-11', 1); k.r(11); bal(k, 115);
});

test('crapless: snapshot carries the mode; restoring into a standard game makes it crapless', function () {
  var g = mkCl(1000); g.ok('pass', 10); g.r(2);
  var snap = viaJSON(g.snapshot());
  assert.strictEqual(snap.crapless, true);
  var h = mk(1000);
  assert.strictEqual(h.isCrapless(), false);
  assert.strictEqual(h.restore(snap), true);
  assert.strictEqual(h.isCrapless(), true); assert.strictEqual(h.getPoint(), 2);
  assert.deepStrictEqual(h.getBets(), g.getBets());
});

test('crapless: a snapshot without the crapless key restores as standard; a non-boolean flag is rejected', function () {
  var std = mk(1000); std.ok('pass', 10); std.r(6);
  var old = viaJSON(std.snapshot()); delete old.crapless;
  var h = mkCl(1000);
  assert.strictEqual(h.restore(old), true);
  assert.strictEqual(h.isCrapless(), false);
  var bad = viaJSON(std.snapshot()); bad.crapless = 'yes';
  var before = JSON.stringify(h.snapshot());
  assert.strictEqual(h.restore(bad), false);
  assert.strictEqual(JSON.stringify(h.snapshot()), before);
});

test('crapless: cross-mode snapshots are rejected and leave the game untouched; the matching flag is accepted', function () {
  var target = mk(777); target.ok('field', 7);
  var before = JSON.stringify(target.snapshot());
  var std = mk(1000).snapshot(); // standard, come-out, nothing on the table
  var a = viaJSON(std); a.bets.push(['place-2', [{ amount: 5, point: null, working: true, fresh: false }]]);
  var b = viaJSON(std); b.state.phase = 'point'; b.state.point = 11;
  var c = viaJSON(std); c.bets.push(['come', [{ amount: 10, point: 2, working: true, fresh: false }]]);
  var d = viaJSON(std); d.lastRoundBets = [{ betType: 'place-3', amount: 5, point: null }];
  [a, b, c, d].forEach(function (s, i) {
    assert.strictEqual(target.restore(s), false, 'cross-mode snapshot ' + i + ' was accepted');
    assert.strictEqual(JSON.stringify(target.snapshot()), before, 'cross-mode snapshot ' + i + ' changed the game');
  });
  var cl1 = mkCl(1000); point(cl1, 6); cl1.ok('come', 10); cl1.r(2);
  var cs = viaJSON(cl1.snapshot());
  var csStd = viaJSON(cs); csStd.crapless = false;
  assert.strictEqual(target.restore(csStd), false);
  assert.strictEqual(JSON.stringify(target.snapshot()), before);
  var b2 = viaJSON(b); b2.crapless = true;
  assert.strictEqual(target.restore(b2), true);
  assert.strictEqual(target.isCrapless(), true); assert.strictEqual(target.getPoint(), 11);
  var c2 = viaJSON(c); c2.crapless = true;
  var fresh = mkCl(1); assert.strictEqual(fresh.restore(c2), true);
  assert.deepStrictEqual(on(fresh, 'come'), [{ amount: 10, point: 2, working: true }]);
  assert.strictEqual(target.restore(cs), true);
  assert.deepStrictEqual(on(target, 'come'), [{ amount: 10, point: 2, working: true }]);
});

test('crapless: scripted 25-roll session; snapshot mid-betting, JSON round trip, restored game replays identically', function () {
  // Each step: bets placed, then (optionally) undo / repeat, then one roll.
  var STEPS = [
    { bets: [['pass', 10], ['dont-pass', 5], ['field', 5], ['hard-4', 5], ['horn-12', 1], ['place-2', 10], ['place-11', 10], ['buy-12', 20], ['lay-3', 40]], roll: [6, 6] },
    { bets: [['come', 10], ['dont-come', 10], ['pass-odds', 20]], roll: [1, 1] },
    { bets: [['come', 10]], roll: [5, 6] },
    { roll: [1, 1] },
    { roll: [3, 4] },
    { bets: [['pass', 10]], roll: [2, 4] },
    { bets: [['pass-odds', 20]], roll: [3, 3] },
    { bets: [['place-8', 12]], roll: [3, 4] },
    { roll: [4, 5] },
    { bets: [['pass-odds', 20], ['place-6', 12]], roll: [2, 4] },
    { bets: [['come', 10], ['field', 5]], undo: true, roll: [3, 5] },   // MID: snapshot after the bets
    { repeat: true, roll: [5, 6] },
    { roll: [3, 4] },
    { bets: [['place-3', 10], ['horn-2', 1]], roll: [1, 1] },
    { bets: [['dont-come', 5]], roll: [1, 2] },
    { roll: [1, 1] },
    { bets: [['lay-2', 30]], roll: [6, 6] },
    { roll: [3, 4] },
    { bets: [['pass', 10]], roll: [2, 2] },
    { bets: [['buy-4', 20]], roll: [1, 3] },
    { roll: [3, 4] },
    { bets: [['pass', 10]], roll: [5, 5] },
    { roll: [4, 6] },
    { bets: [['place-10', 5]], roll: [6, 6] },
    { roll: [6, 6] },
  ];
  var MID = 10;
  function applyStep(g, st, skipBets) {
    var out = [];
    if (!skipBets) (st.bets || []).forEach(function (b) { out.push(g.placeBet(b[0], b[1])); });
    if (st.undo) out.push(g.undoLastBet());
    if (st.repeat) out.push(g.repeatBets());
    if (st.roll) out.push(g.rd(st.roll[0], st.roll[1]));
    return out;
  }

  var a = mkCl(1000);
  // Hand-computed balances after steps 1-10 (crapless, $1000 start).
  var expect = [965, 980, 997.5, 1072.5, 1096.5, 1086.5, 1120.5, 1137.5, 1137.5, 1119.5];
  for (var i = 0; i < MID; i++) {
    applyStep(a, STEPS[i]);
    bal(a, expect[i]);
  }
  applyStep(a, { bets: STEPS[MID].bets }); // bets only; their roll comes after the restore
  bal(a, 1104.5);
  var snap = viaJSON(a.snapshot());
  var b = mk(1000); // standard by default: restore must make it crapless
  assert.strictEqual(b.restore(snap), true);
  assert.strictEqual(b.isCrapless(), true);
  assert.deepStrictEqual(b.getBets(), a.getBets());
  assert.strictEqual(b.getBalance(), a.getBalance());

  for (var j = MID; j < STEPS.length; j++) {
    var skip = j === MID;
    var ra = applyStep(a, STEPS[j], skip);
    var rb = applyStep(b, STEPS[j], skip);
    assert.strictEqual(JSON.stringify(rb), JSON.stringify(ra), 'results differ at step ' + (j + 1));
    assert.strictEqual(b.getBalance(), a.getBalance(), 'balance differs at step ' + (j + 1));
    assert.deepStrictEqual(b.getBets(), a.getBets(), 'bets differ at step ' + (j + 1));
    assert.strictEqual(b.getPhase(), a.getPhase(), 'phase differs at step ' + (j + 1));
    assert.strictEqual(b.getPoint(), a.getPoint(), 'point differs at step ' + (j + 1));
    if (j === MID) bal(a, 1123.5); // come 10 undone field; place-8 wins 14 on the 8
  }
  assert.deepStrictEqual(b.getStats(), a.getStats());
  assert.strictEqual(b.getBalance(), a.getBalance());
  assert.strictEqual(a.getHistory().length, 25);
});

test('crapless: switching to standard forgets repeat bets the standard table lacks; emits mode-changed; snapshot stays valid', function () {
  var g = mkCl(1000); point(g, 6);
  g.ok('place-2', 10); g.ok('place-6', 12); g.ok('come', 10);
  g.r(11);                 // come travels to 11
  g.r(7);                  // seven-out: table cleared
  assert.deepStrictEqual(g.getBets(), {});
  var events = [];
  g.on('mode-changed', function (e) { events.push(e.crapless); });
  assert.strictEqual(g.setCrapless(false).success, true);
  assert.deepStrictEqual(events, [false]);
  var snap = viaJSON(g.snapshot());
  assert.strictEqual(snap.crapless, false);
  assert.ok(snap.lastRoundBets.every(function (b) { return b.betType !== 'place-2' && b.point !== 11; }));
  assert.strictEqual(mk(1).restore(snap), true);
  var rep = g.repeatBets();  // place-6 only
  assert.strictEqual(rep.placed, 1); assert.strictEqual(total(g, 'place-6'), 12);
});

test('crapless: a standard come-out 11 still wins and 2/3/12 still lose when another game is crapless', function () {
  var cl = mkCl(100), st = mk(100);
  cl.ok('pass', 10); st.ok('pass', 10);
  assert.strictEqual(st.r(11).outcome, 'natural'); assert.strictEqual(cl.r(11).outcome, 'point-set');
  assert.strictEqual(st.r(12).outcome, 'craps'); bal(st, 100);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed, ' + (passed + failed) + ' total');
process.exit(failed ? 1 : 0);
