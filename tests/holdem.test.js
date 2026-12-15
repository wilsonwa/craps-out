/* Texas Hold'em engine tests. Run from the repo root:  node tests/holdem.test.js */
'use strict';

var assert = require('node:assert');
var path = require('node:path');

global.self = global;
require(path.join(__dirname, '..', 'holdem-engine.js'));

var HoldemGame = global.HoldemGame;
var HoldemEval = global.HoldemEval;
var HoldemBot = global.HoldemBot;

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

/** mulberry32: a small seeded generator returning numbers in [0, 1). */
function mulberry32(a) {
  return function () {
    var t = (a += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function score(cards) { return HoldemEval.score(cards); }

/** Stacks in cents, one per seat from seat 0. */
function setStacks(g, cents) {
  cents.forEach(function (c, i) { g.seats[i].stack = c; });
}

/** Everyone checks when they can and folds otherwise; the board runs out. Returns the phase. */
function finish(g) {
  var steps = 0;
  while (g.getPhase() === 'betting' || g.getPhase() === 'deal') {
    if (g.getPhase() === 'deal') {
      assert.ok(g.step().success);
    } else {
      var i = g.hand.toAct;
      var L = g.legal(i);
      var r = g.act(i, { type: L.canCheck ? 'check' : 'fold' });
      assert.ok(r.success, r.message);
    }
    assert.ok(++steps < 500, 'hand did not end');
  }
  return g.getPhase();
}

/** Every seat plays the bot brain. Each decision must be accepted; stacks must stay sane. */
function botHand(g, limit) {
  var steps = 0;
  while (g.getPhase() === 'betting' || g.getPhase() === 'deal') {
    if (g.getPhase() === 'deal') {
      assert.ok(g.step().success);
    } else {
      var i = g.hand.toAct;
      var a = HoldemBot.decide(g, i);
      var r = g.act(i, a);
      assert.ok(r.success, 'seat ' + i + ' ' + JSON.stringify(a) + ': ' + r.message);
    }
    g.seats.forEach(function (s) {
      assert.ok(s.stack >= 0, 'negative stack');
      assert.ok(s.total <= s.start, 'put in more than the stack this hand');
    });
    assert.ok(++steps < (limit || 300), 'hand did not end');
  }
  return steps;
}

// ------------------------------------------------------------------
// 1. Evaluator
// ------------------------------------------------------------------
test('evaluator: the nine categories are recognised and each ranks above the one before', function () {
  var hands = [
    ['As', 'Kd', '9c', '5h', '3s'],   // high card
    ['Ah', 'Ad', '9c', '5h', '3s'],   // pair
    ['Ah', 'Ad', '9c', '9h', '3s'],   // two pair
    ['7h', '7d', '7c', 'Ks', '2h'],   // trips
    ['5s', '6d', '7c', '8h', '9s'],   // straight
    ['Kh', '9h', '7h', '4h', '2h'],   // flush
    ['Kh', 'Kd', 'Kc', '9s', '9h'],   // full house
    ['8h', '8d', '8c', '8s', '2d'],   // quads
    ['5h', '6h', '7h', '8h', '9h'],   // straight flush
  ];
  var last = -1;
  hands.forEach(function (h, k) {
    var sc = score(h);
    assert.strictEqual(HoldemEval.category(sc), k, h.join(' '));
    assert.ok(sc > last, h.join(' ') + ' should beat the category below');
    last = sc;
  });
});

test('evaluator: royal flush is category 8 and named', function () {
  var h = ['As', 'Ks', 'Qs', 'Js', 'Ts'];
  assert.strictEqual(HoldemEval.category(score(h)), 8);
  assert.strictEqual(HoldemEval.name(h), 'Royal flush');
});

test('evaluator: steel wheel is a five-high straight flush and ranks below six-high', function () {
  var wheel = ['Ah', '2h', '3h', '4h', '5h'];
  assert.strictEqual(HoldemEval.category(score(wheel)), 8);
  assert.strictEqual(HoldemEval.name(wheel), 'Straight flush, Five high');
  assert.ok(score(['2h', '3h', '4h', '5h', '6h']) > score(wheel));
});

test('evaluator: straight flush beats four of a kind', function () {
  var sf = ['5h', '6h', '7h', '8h', '9h'];
  var quads = ['As', 'Ad', 'Ah', 'Ac', 'Kd'];
  assert.ok(score(sf) > score(quads));
  assert.strictEqual(HoldemEval.name(sf), 'Straight flush, Nine high');
});

test('evaluator: four of a kind, the kicker decides between equal quads', function () {
  var withAce = ['7c', '7d', '7h', '7s', 'Ac'];
  var withKing = ['7c', '7d', '7h', '7s', 'Kc'];
  assert.ok(score(withAce) > score(withKing));
  assert.strictEqual(HoldemEval.name(withAce), 'Four of a kind, Sevens');
});

test('evaluator: full house, the trips rank first (aces full of kings beats kings full of aces)', function () {
  var acesFull = ['Ac', 'Ad', 'Ah', 'Kc', 'Kd'];
  var kingsFull = ['Kc', 'Kd', 'Kh', 'Ac', 'Ad'];
  assert.strictEqual(HoldemEval.name(kingsFull), 'Full house, Kings full of Aces');
  assert.strictEqual(HoldemEval.name(acesFull), 'Full house, Aces full of Kings');
  assert.ok(score(acesFull) > score(kingsFull));
});

test('evaluator: two trips in seven cards make a full house (best five picked)', function () {
  var seven = ['Ks', 'Kd', 'Kh', 'Ac', 'Ad', 'Ah', '2c'];
  assert.strictEqual(HoldemEval.name(seven), 'Full house, Aces full of Kings');
  assert.deepStrictEqual(HoldemEval.best5(seven), ['Ks', 'Kd', 'Ac', 'Ad', 'Ah']);
});

test('evaluator: two pair, the kicker decides', function () {
  var q = ['Ac', 'Ad', 'Kh', 'Kd', 'Qs'];
  var nine = ['Ac', 'Ad', 'Kh', 'Kd', '9s'];
  assert.strictEqual(HoldemEval.name(q), 'Two pair, Aces and Kings');
  assert.ok(score(q) > score(nine));
});

test('evaluator: three pairs in seven cards use the top two pairs and the best kicker', function () {
  var seven = ['Ac', 'Ad', 'Kh', 'Kd', 'Qs', 'Qc', '2h'];
  assert.strictEqual(HoldemEval.name(seven), 'Two pair, Aces and Kings');
  assert.deepStrictEqual(HoldemEval.best5(seven), ['Ac', 'Ad', 'Kh', 'Kd', 'Qs']);
});

test('evaluator: flush, the fifth card decides', function () {
  var a = ['Ah', 'Kh', '9h', '5h', '3h'];
  var b = ['Ah', 'Kh', '9h', '5h', '2h'];
  assert.strictEqual(HoldemEval.name(a), 'Flush, Ace high');
  assert.ok(score(a) > score(b));
});

test('evaluator: a flush in seven cards is the top five of the suit', function () {
  var seven = ['Ah', 'Kh', 'Qh', 'Jh', '9h', '2h', '3c'];
  assert.strictEqual(HoldemEval.name(seven), 'Flush, Ace high');
  assert.deepStrictEqual(HoldemEval.best5(seven), ['Ah', 'Kh', 'Qh', 'Jh', '9h']);
});

test('evaluator: straight names; the wheel is five high and ranks below the six-high straight', function () {
  assert.strictEqual(HoldemEval.name(['5c', '6d', '7h', '8s', '9c']), 'Straight, Nine high');
  var wheel = ['Ac', '2d', '3h', '4s', '5c'];
  assert.strictEqual(HoldemEval.name(wheel), 'Straight, Five high');
  assert.ok(score(['2c', '3d', '4h', '5s', '6c']) > score(wheel));
});

test('evaluator: trips, pair and high card names', function () {
  assert.strictEqual(HoldemEval.name(['7h', '7d', '7c', 'Ks', '2h']), 'Three of a kind, Sevens');
  assert.strictEqual(HoldemEval.name(['Ah', 'Ad', '9c', '5h', '3s']), 'Pair of Aces');
  assert.strictEqual(HoldemEval.name(['As', 'Kd', '9c', '5h', '3s']), 'Ace high');
  assert.strictEqual(HoldemEval.category(score(['As', 'Kd', '9c', '5h', '3s'])), 0);
});

test('evaluator: AK beats AQ on a paired board (kicker decides)', function () {
  var ak = ['Ac', 'Kc', '9s', '9d', '5h', '3c', '2s'];
  var aq = ['Ah', 'Qc', '9s', '9d', '5h', '3c', '2s'];
  assert.strictEqual(HoldemEval.name(ak), 'Pair of Nines');
  assert.ok(score(ak) > score(aq));
});

test('evaluator: a royal flush on the board is a tie for everyone', function () {
  var board = ['As', 'Ks', 'Qs', 'Js', 'Ts'];
  var a = score(['2c', '3d'].concat(board));
  var b = score(['4h', '5h'].concat(board));
  assert.strictEqual(a, b);
  assert.strictEqual(HoldemEval.name(['2c', '3d'].concat(board)), 'Royal flush');
});

test('evaluator: best five of six cards is the higher straight', function () {
  var six = ['3c', '4d', '5h', '6s', '7c', '8d'];
  assert.strictEqual(HoldemEval.name(six), 'Straight, Eight high');
  assert.deepStrictEqual(HoldemEval.best5(six), ['4d', '5h', '6s', '7c', '8d']);
});

test('evaluator: best five of quads plus a kicker is the quads and the top kicker', function () {
  var seven = ['8c', '8d', '8h', '8s', 'Ac', 'Kd', '2h'];
  assert.strictEqual(HoldemEval.name(seven), 'Four of a kind, Eights');
  assert.deepStrictEqual(HoldemEval.best5(seven), ['8c', '8d', '8h', '8s', 'Ac']);
});

test('evaluator: the score ignores card order and accepts "10" as well as "T"', function () {
  assert.strictEqual(score(['10h', '9c', '8d', '7s', '2c']), score(['Th', '9c', '8d', '7s', '2c']));
  assert.strictEqual(score(['2c', '7s', '8d', '9c', 'Th']), score(['Th', '9c', '8d', '7s', '2c']));
});

// ------------------------------------------------------------------
// 1b. Equity, Chen, hole names
// ------------------------------------------------------------------
test('equity: pocket aces against one random hand is about 85% (4000 samples)', function () {
  var r = HoldemEval.equity(['As', 'Ad'], [], 1, { rng: mulberry32(1), samples: 4000, timeMs: 0 });
  assert.strictEqual(r.n, 4000);
  assert.ok(Math.abs(r.eq - 0.852) < 0.04, 'equity was ' + r.eq);
});

test('equity: the same seed gives the same answer', function () {
  var a = HoldemEval.equity(['Kc', 'Qd'], ['2s', '7h', 'Jc'], 2, { rng: mulberry32(9), samples: 500, timeMs: 0 });
  var b = HoldemEval.equity(['Kc', 'Qd'], ['2s', '7h', 'Jc'], 2, { rng: mulberry32(9), samples: 500, timeMs: 0 });
  assert.deepStrictEqual(a, b);
});

test('equity: quads on the board with the hole cards win every sample', function () {
  var r = HoldemEval.equity(['As', 'Ad'], ['Ah', 'Ac', 'Kd', 'Kh', '2s'], 2, { rng: mulberry32(4), samples: 300, timeMs: 0 });
  assert.strictEqual(r.eq, 1);
  assert.strictEqual(r.win, 1);
});

test('equity: a royal flush on the board is a dead tie (0.5 against one hand)', function () {
  var r = HoldemEval.equity(['2c', '3d'], ['As', 'Ks', 'Qs', 'Js', 'Ts'], 1, { rng: mulberry32(5), samples: 200, timeMs: 0 });
  assert.strictEqual(r.eq, 0.5);
  assert.strictEqual(r.tie, 1);
  assert.strictEqual(r.win, 0);
});

test('chen and hole names for a few hands', function () {
  assert.strictEqual(HoldemEval.chen(['As', 'Ad']), 20);
  assert.strictEqual(HoldemEval.chen(['As', 'Ks']), 12);
  assert.strictEqual(HoldemEval.chen(['7c', '2d']), -1);
  assert.strictEqual(HoldemEval.holeName(['As', 'Ks']), 'Ace-King suited');
  assert.strictEqual(HoldemEval.holeName(['Ah', '8c']), 'Ace-Eight offsuit');
  assert.strictEqual(HoldemEval.holeName(['8h', '8c']), 'Pair of Eights');
});

// ------------------------------------------------------------------
// 2. Side pots, folds, odd chips
// ------------------------------------------------------------------
test('side pots: four players all-in for different stacks make three pots; every stack ends right', function () {
  // $10/$20 blinds. Seat 0 is you ($1000), seat 1 SB ($800), seat 2 BB ($2000), seat 3 first to act ($600).
  // Board 2c 7d 9h Js 3s: seat 3 AA (pair of aces), seat 1 KK, seat 2 QQ, seat 0 44.
  var g = new HoldemGame({ rng: mulberry32(3), seats: 4, blinds: 0 });
  setStacks(g, [100000, 80000, 200000, 60000]);
  var c0 = g._chips();
  assert.ok(g.startHand({
    holes: { 0: ['4c', '4d'], 1: ['Kc', 'Kh'], 2: ['Qc', 'Qh'], 3: ['As', 'Ad'] },
    board: ['2c', '7d', '9h', 'Js', '3s'],
  }).success);
  assert.strictEqual(g.hand.toAct, 3);
  assert.ok(g.act(3, { type: 'allin' }).success);
  assert.ok(g.act(0, { type: 'allin' }).success);
  assert.ok(g.act(1, { type: 'allin' }).success);
  assert.ok(g.act(2, { type: 'allin' }).success);
  assert.strictEqual(g.getPhase(), 'deal');
  while (g.getPhase() === 'deal') assert.ok(g.step().success);
  assert.strictEqual(g.getPhase(), 'done');
  var st = g.getState();
  // seat 0 busted; seat 1 won the middle pot; seat 2 took the top pot back-stack; seat 3 won the main pot
  assert.deepStrictEqual(st.seats.map(function (s) { return s.stack; }), [0, 600, 1400, 2400]);
  assert.deepStrictEqual(st.result.pots.map(function (p) { return p.amount; }), [2400, 600, 400]);
  assert.deepStrictEqual(st.result.pots.map(function (p) { return p.winners; }), [[3], [1], [2]]);
  assert.deepStrictEqual(st.result.pots.map(function (p) { return p.hand; }), ['Pair of Aces', 'Pair of Kings', 'Pair of Queens']);
  assert.strictEqual(g._chips(), c0);
});

test('side pots: a player who folds after putting chips in keeps them in the pot and wins nothing', function () {
  // Seat 1 (SB) folds holding the best hand (AA); its $10 stays in the pot. Seat 0 (KK) beats seat 2 (QQ).
  var g = new HoldemGame({ rng: mulberry32(15), seats: 3, blinds: 0 });
  setStacks(g, [100000, 100000, 100000]);
  assert.ok(g.startHand({
    holes: { 0: ['Ks', 'Kd'], 1: ['Ac', 'Ah'], 2: ['Qc', 'Qh'] },
    board: ['2c', '7d', '9h', 'Js', '3s'],
  }).success);
  assert.ok(g.act(0, { type: 'raise', to: 60 }).success);
  assert.ok(g.act(1, { type: 'fold' }).success);
  assert.ok(g.act(2, { type: 'call' }).success);
  assert.strictEqual(g.getPhase(), 'deal');
  assert.strictEqual(finish(g), 'done');
  var st = g.getState();
  assert.strictEqual(st.result.showdown, true);
  assert.deepStrictEqual(st.result.pots.map(function (p) { return p.amount; }), [130]);
  assert.deepStrictEqual(st.result.pots[0].winners, [0]);
  assert.deepStrictEqual(st.seats.map(function (s) { return s.stack; }), [1070, 990, 940]);
});

test('fold to one player: the uncalled part of a raise comes back and the pot goes to the last player', function () {
  var g = new HoldemGame({ rng: mulberry32(18), seats: 3, blinds: 0 });
  setStacks(g, [100000, 100000, 100000]);
  assert.ok(g.startHand({}).success);
  assert.ok(g.act(0, { type: 'raise', to: 60 }).success);
  assert.ok(g.act(1, { type: 'fold' }).success);
  assert.strictEqual(g.getPhase(), 'betting');
  assert.ok(g.act(2, { type: 'fold' }).success);
  assert.strictEqual(g.getPhase(), 'done');
  var st = g.getState();
  assert.strictEqual(st.result.showdown, false);
  assert.deepStrictEqual(st.result.pots.map(function (p) { return p.amount; }), [50]);
  assert.deepStrictEqual(st.seats.map(function (s) { return s.stack; }), [1030, 990, 980]);
});

test('split pot: the odd dollar goes to the first winner left of the button', function () {
  // Button seat 0. Pot is 3 x $41 + $0 = $123 preflop, then $100 each from seats 1 and 2 on the flop: $323.
  // Seats 1 and 2 tie with a pair of aces (K Q J kickers); seat 0 folds on the flop.
  var g = new HoldemGame({ rng: mulberry32(16), seats: 3, blinds: 0 });
  setStacks(g, [100000, 100000, 100000]);
  assert.ok(g.startHand({
    holes: { 0: ['Ks', 'Kd'], 1: ['2c', '3c'], 2: ['2d', '4d'] },
    board: ['Ah', 'Ad', 'Kc', 'Qs', 'Js'],
  }).success);
  assert.ok(g.act(0, { type: 'raise', to: 41 }).success);
  assert.ok(g.act(1, { type: 'call' }).success);
  assert.ok(g.act(2, { type: 'call' }).success);
  g.step();
  assert.strictEqual(g.hand.toAct, 1);
  assert.ok(g.act(1, { type: 'bet', to: 100 }).success);
  assert.ok(g.act(2, { type: 'call' }).success);
  assert.ok(g.act(0, { type: 'fold' }).success);
  assert.strictEqual(finish(g), 'done');
  var st = g.getState();
  assert.deepStrictEqual(st.result.pots.map(function (p) { return p.amount; }), [323]);
  assert.deepStrictEqual(st.result.pots[0].winners, [1, 2]);
  assert.strictEqual(st.seats[1].won, 162);
  assert.strictEqual(st.seats[2].won, 161);
  assert.deepStrictEqual(st.seats.map(function (s) { return s.stack; }), [959, 1021, 1020]);
});

// ------------------------------------------------------------------
// 3. Min raises and legality
// ------------------------------------------------------------------
test('min raise: below the minimum is refused, the exact minimum accepted, the next minimum follows', function () {
  var g = new HoldemGame({ rng: mulberry32(11), seats: 3, blinds: 0 });
  assert.ok(g.startHand({}).success);
  var L = g.legal(0);
  assert.strictEqual(L.toCall, 20);
  assert.strictEqual(L.minTo, 40);
  assert.strictEqual(L.maxTo, 2000);
  var r = g.act(0, { type: 'raise', to: 30 });
  assert.strictEqual(r.success, false);
  assert.match(r.message, /minimum is \$40/);
  assert.strictEqual(g.act(0, { type: 'raise', to: 2001 }).success, false, 'more than the stack');
  assert.ok(g.act(0, { type: 'raise', to: 40 }).success);
  assert.strictEqual(g.legal(1).minTo, 60);
  assert.strictEqual(g.act(1, { type: 'raise', to: 50 }).success, false);
  assert.ok(g.act(1, { type: 'raise', to: 60 }).success);
  assert.strictEqual(g.legal(2).minTo, 80);
  assert.ok(g.act(2, { type: 'raise', to: 180 }).success);   // a $120 raise
  assert.strictEqual(g.legal(0).minTo, 300);
});

test('illegal actions: check facing a bet, call with nothing to call, acting out of turn', function () {
  var g = new HoldemGame({ rng: mulberry32(12), seats: 3, blinds: 0 });
  assert.ok(g.startHand({}).success);
  var r = g.act(0, { type: 'check' });
  assert.strictEqual(r.success, false);
  assert.match(r.message, /cannot check/);
  r = g.act(1, { type: 'call' });
  assert.strictEqual(r.success, false);
  assert.match(r.message, /Not your turn/);
  assert.ok(g.act(0, { type: 'call' }).success);
  assert.ok(g.act(1, { type: 'call' }).success);
  assert.ok(g.act(2, { type: 'check' }).success);
  assert.strictEqual(g.getPhase(), 'deal');
  g.step();
  assert.strictEqual(g.hand.toAct, 1);
  assert.strictEqual(g.act(0, { type: 'check' }).success, false, 'not your turn after the flop');
  assert.ok(g.act(1, { type: 'check' }).success);
  r = g.act(2, { type: 'call' });
  assert.strictEqual(r.success, false);
  assert.match(r.message, /Nothing to call/);
  assert.ok(g.act(2, { type: 'check' }).success);
});

test('postflop: the minimum bet is one big blind; a smaller bet is refused', function () {
  var g = new HoldemGame({ rng: mulberry32(13), seats: 3, blinds: 0 });
  assert.ok(g.startHand({}).success);
  assert.ok(g.act(0, { type: 'call' }).success);
  assert.ok(g.act(1, { type: 'call' }).success);
  assert.ok(g.act(2, { type: 'check' }).success);
  g.step();
  var L = g.legal(1);
  assert.strictEqual(L.canCheck, true);
  assert.strictEqual(L.minTo, 20);
  var r = g.act(1, { type: 'bet', to: 10 });
  assert.strictEqual(r.success, false);
  assert.match(r.message, /minimum is \$20/);
  assert.ok(g.act(1, { type: 'bet', to: 20 }).success);
  assert.strictEqual(g.legal(2).toCall, 20);
});

/** Seat 0 (you) has $150 and goes all-in short of the $180 minimum after seat 3 opens to $100. */
function shortAllInTable() {
  var g = new HoldemGame({ rng: mulberry32(21), seats: 4, blinds: 0 });
  setStacks(g, [15000, 100000, 100000, 100000]);
  assert.ok(g.startHand({}).success);      // button seat 0, SB seat 1, BB seat 2, seat 3 first
  assert.ok(g.act(3, { type: 'raise', to: 100 }).success);
  assert.ok(g.act(0, { type: 'allin' }).success);
  assert.strictEqual(g.getState().seats[0].allIn, true);
  assert.strictEqual(g.getState().seats[0].bet, 150);
  return g;
}

test('short all-in does not reopen betting for a player who has already acted', function () {
  var g = shortAllInTable();
  assert.strictEqual(g.legal(1).minTo, 230);
  assert.strictEqual(g.legal(1).canRaise, true, 'a player yet to act may still raise');
  assert.ok(g.act(1, { type: 'call' }).success);
  assert.ok(g.act(2, { type: 'call' }).success);
  assert.strictEqual(g.hand.toAct, 3);
  var L = g.legal(3);
  assert.strictEqual(L.toCall, 50);
  assert.strictEqual(L.canRaise, false);
  var r = g.act(3, { type: 'raise', to: 300 });
  assert.strictEqual(r.success, false);
  assert.match(r.message, /not allowed/);
  assert.ok(g.act(3, { type: 'call' }).success);
  assert.strictEqual(g.getPhase(), 'deal');
});

test('a full raise after a short all-in reopens betting for the player who acted', function () {
  var g = shortAllInTable();
  assert.ok(g.act(1, { type: 'raise', to: 300 }).success);   // a $150 raise: full
  assert.ok(g.act(2, { type: 'call' }).success);
  assert.strictEqual(g.hand.toAct, 3);
  var L = g.legal(3);
  assert.strictEqual(L.canRaise, true);
  assert.strictEqual(L.minTo, 450);
  assert.strictEqual(g.act(3, { type: 'raise', to: 400 }).success, false);
  assert.ok(g.act(3, { type: 'raise', to: 450 }).success);
});

// ------------------------------------------------------------------
// 4. Blinds, button, first to act, big blind option
// ------------------------------------------------------------------
test('six-handed: button and blinds move one seat per hand; blinds posted; first to act is left of the big blind', function () {
  var g = new HoldemGame({ rng: mulberry32(31), seats: 6, blinds: 0 });
  for (var h = 0; h < 7; h++) {
    assert.ok(g.startHand({}).success);
    var st = g.getState();
    assert.strictEqual(st.button, h % 6, 'button, hand ' + (h + 1));
    assert.strictEqual(st.sbSeat, (h + 1) % 6, 'small blind, hand ' + (h + 1));
    assert.strictEqual(st.bbSeat, (h + 2) % 6, 'big blind, hand ' + (h + 1));
    assert.strictEqual(st.toAct, (h + 3) % 6, 'first to act, hand ' + (h + 1));
    assert.strictEqual(st.seats[st.sbSeat].bet, 10);
    assert.strictEqual(st.seats[st.bbSeat].bet, 20);
    assert.strictEqual(finish(g), 'done');
  }
});

test('three-handed: positions rotate; after the flop the small blind acts first', function () {
  var g = new HoldemGame({ rng: mulberry32(20), seats: 3, blinds: 0 });
  for (var h = 0; h < 3; h++) {
    assert.ok(g.startHand({}).success);
    var st = g.getState();
    assert.deepStrictEqual([st.button, st.sbSeat, st.bbSeat, st.toAct], [h, (h + 1) % 3, (h + 2) % 3, h]);
    assert.strictEqual(finish(g), 'done');
  }
  // hand 4: button 0, SB 1, BB 2; everyone limps and the flop comes
  assert.ok(g.startHand({}).success);
  assert.ok(g.act(0, { type: 'call' }).success);
  assert.ok(g.act(1, { type: 'call' }).success);
  assert.ok(g.act(2, { type: 'check' }).success);
  g.step();
  assert.strictEqual(g.hand.toAct, 1);
});

test('heads-up: the button posts the small blind and acts first before the flop; the big blind first after', function () {
  var g = new HoldemGame({ rng: mulberry32(19), seats: 2, blinds: 0 });
  assert.ok(g.startHand({}).success);
  var st = g.getState();
  assert.deepStrictEqual([st.button, st.sbSeat, st.bbSeat, st.toAct], [0, 0, 1, 0]);
  assert.strictEqual(g.legal(0).toCall, 10);
  assert.ok(g.act(0, { type: 'call' }).success);
  assert.strictEqual(g.hand.toAct, 1);
  assert.ok(g.act(1, { type: 'check' }).success);
  assert.strictEqual(g.getPhase(), 'deal');
  g.step();
  assert.strictEqual(g.hand.toAct, 1, 'big blind acts first after the flop');
  assert.strictEqual(finish(g), 'done');
  assert.ok(g.startHand({}).success);
  st = g.getState();
  assert.deepStrictEqual([st.button, st.sbSeat, st.bbSeat, st.toAct], [1, 1, 0, 1]);
});

test('big blind option: when everyone limps, the big blind may check or raise', function () {
  var g = new HoldemGame({ rng: mulberry32(17), seats: 6, blinds: 0 });
  assert.ok(g.startHand({}).success);
  [3, 4, 5, 0].forEach(function (seat) { assert.ok(g.act(seat, { type: 'call' }).success); });
  assert.ok(g.act(1, { type: 'call' }).success);
  assert.strictEqual(g.hand.toAct, 2);
  var L = g.legal(2);
  assert.strictEqual(L.canCheck, true);
  assert.strictEqual(L.canRaise, true);
  assert.ok(g.act(2, { type: 'check' }).success);
  assert.strictEqual(g.getPhase(), 'deal');
});

test('stakes: $250/$500 posts the blinds, and a buy-in is 100 big blinds ($50,000)', function () {
  var g = new HoldemGame({ rng: mulberry32(22), seats: 3, blinds: 2 });
  assert.strictEqual(g.getState().seats[0].stack, 50000);
  assert.ok(g.startHand({}).success);
  var st = g.getState();
  assert.deepStrictEqual(st.blinds, { sb: 250, bb: 500 });
  assert.strictEqual(st.seats[st.sbSeat].bet, 250);
  assert.strictEqual(st.seats[st.bbSeat].bet, 500);
  assert.strictEqual(finish(g), 'done');
});

// ------------------------------------------------------------------
// 5. Bots
// ------------------------------------------------------------------
test('bots: two games with the same seed make the same decisions and deal the same cards', function () {
  function play(seed) {
    var g = new HoldemGame({ rng: mulberry32(seed), seats: 6, allBots: true, botTimeMs: 0, botSamples: 150 });
    var out = [];
    for (var h = 0; h < 12; h++) {
      assert.ok(g.startHand().success);
      botHand(g, 300);
      out.push(JSON.stringify(g.getState()));
    }
    return out;
  }
  var a = play(77), b = play(77);
  assert.deepStrictEqual(a, b);
  assert.ok(a.some(function (s) { return /raises to|bets /.test(s); }), 'the bots should have raised at least once');
});

test('bots: 40 hands at six seats, every decision accepted, no stack goes negative', function () {
  var g = new HoldemGame({ rng: mulberry32(55), seats: 6, allBots: true, botTimeMs: 0, botSamples: 150 });
  for (var h = 0; h < 40; h++) {
    assert.ok(g.startHand().success);
    botHand(g, 300);
  }
  assert.strictEqual(g.stats.hands, 40);
});

// ------------------------------------------------------------------
// 6. Fuzz: 3200 all-bot hands over 2..6 seats
// ------------------------------------------------------------------
[2, 3, 4, 5, 6].forEach(function (n) {
  test('fuzz: 640 all-bot hands at ' + n + ' seats (2 seeds): terminate, conserve chips, no negative stacks', function () {
    [1, 2].forEach(function (seed) {
      var g = new HoldemGame({ rng: mulberry32(seed * 100 + n), seats: n, allBots: true, botTimeMs: 0, botSamples: 120 });
      for (var h = 0; h < 320; h++) {
        assert.ok(g.startHand().success, 'startHand failed');
        var c0 = g._chips();
        botHand(g, 300);
        assert.strictEqual(g._chips(), c0, 'chips not conserved at hand ' + (h + 1));
        g.seats.forEach(function (s) { assert.ok(s.stack >= 0); });
      }
      assert.strictEqual(g.stats.hands, 320);
    });
  });
});

// ------------------------------------------------------------------
// 7. Snapshot / restore
// ------------------------------------------------------------------
test('snapshot: JSON round trip restores the same table on a new game', function () {
  var g = new HoldemGame({ rng: mulberry32(8), seats: 4, botTimeMs: 0 });
  for (var h = 0; h < 3; h++) {
    assert.ok(g.startHand().success);
    assert.strictEqual(finish(g), 'done');
  }
  var json = JSON.stringify(g.snapshot());
  var g2 = new HoldemGame({ rng: mulberry32(99), seats: 2 });
  assert.strictEqual(g2.restore(JSON.parse(json)), true);
  assert.strictEqual(g2.getPhase(), 'idle');
  assert.strictEqual(g2.seats.length, 4);
  assert.deepStrictEqual(g2.snapshot(), JSON.parse(json));
});

test('snapshot: taken mid-hand equals the snapshot from the start of that hand', function () {
  var g = new HoldemGame({ rng: mulberry32(23), seats: 3, blinds: 0 });
  assert.ok(g.startHand({}).success);
  assert.strictEqual(finish(g), 'done');
  var before = g.snapshot();
  assert.ok(g.startHand({}).success);
  assert.ok(g.act(g.hand.toAct, { type: 'call' }).success);
  var mid = g.snapshot();
  assert.deepStrictEqual(mid, before);
  assert.deepStrictEqual(g.snapshot(), before);
});

test('snapshot: restore refuses malformed snapshots and leaves the game unchanged', function () {
  var g = new HoldemGame({ rng: mulberry32(4), seats: 3 });
  var base = g.snapshot();
  var before = JSON.stringify(g.snapshot());
  function bad(mutate) {
    var s = JSON.parse(JSON.stringify(base));
    mutate(s);
    return s;
  }
  var cases = [
    null,
    'x',
    [],
    bad(function (s) { s.v = 2; }),
    bad(function (s) { s.credit = -1; }),
    bad(function (s) { s.credit = 1.5; }),
    bad(function (s) { s.blinds = 7; }),
    bad(function (s) { s.seats.length = 1; }),
    bad(function (s) { s.button = 3; }),
    bad(function (s) { s.seats[1][0] = s.seats[0][0]; }),
    bad(function (s) { s.seats[1][2] = 'nope'; }),
    bad(function (s) { s.stats = [1, 2, 3]; }),
    bad(function (s) { s.seats[2][3] = 'x'; }),
    bad(function (s) { s.seats[0][4] = 0; }),
  ];
  cases.forEach(function (c, k) {
    assert.strictEqual(g.restore(c), false, 'case ' + k + ' should be refused');
    assert.strictEqual(JSON.stringify(g.snapshot()), before, 'case ' + k + ' changed the game');
  });
  assert.strictEqual(g.restore(base), true);
});

test('snapshot: JSON is under 4096 characters at six seats, mid-hand and between hands', function () {
  var g = new HoldemGame({ rng: mulberry32(2), seats: 6, botTimeMs: 0 });
  assert.ok(g.startHand({}).success);
  var mid = JSON.stringify(g.snapshot());
  assert.ok(mid.length < 4096, 'mid-hand length ' + mid.length);
  assert.strictEqual(finish(g), 'done');
  var after = JSON.stringify(g.snapshot());
  assert.ok(after.length < 4096, 'between-hands length ' + after.length);
});

// ------------------------------------------------------------------
// 8. Between hands: seats, stakes, rebuys, guards
// ------------------------------------------------------------------
test('setSeats: 2 to 6 seats, only between hands', function () {
  var g = new HoldemGame({ rng: mulberry32(6), seats: 6 });
  assert.strictEqual(g.setSeats(4).success, true);
  assert.strictEqual(g.seats.length, 4);
  assert.strictEqual(g.setSeats(4).changed, false);
  assert.strictEqual(g.setSeats(1).success, false);
  assert.strictEqual(g.setSeats(7).success, false);
  assert.strictEqual(g.setSeats(2.5).success, false);
  assert.strictEqual(g.seats.length, 4);
  assert.ok(g.startHand({}).success);
  assert.strictEqual(g.setSeats(3).success, false);
  assert.strictEqual(g.seats.length, 4);
  assert.strictEqual(finish(g), 'done');
  assert.strictEqual(g.setSeats(2).success, true);
  assert.strictEqual(g.seats.length, 2);
});

test('setBlinds: refused mid-hand; a new stake buys you in again for 100 big blinds from your money', function () {
  var g = new HoldemGame({ rng: mulberry32(24), seats: 3 });
  assert.ok(g.startHand({}).success);
  assert.strictEqual(g.setBlinds(2).success, false);
  assert.strictEqual(finish(g), 'done');
  assert.strictEqual(g.setBlinds(9).success, false);
  assert.strictEqual(g.setBlinds(1).changed, false);
  assert.strictEqual(g.setBlinds(2).success, true);
  var st = g.getState();
  assert.strictEqual(st.blindsIdx, 2);
  assert.strictEqual(st.seats[0].stack, 50000);
  assert.strictEqual(st.credit, 0);
});

test('rebuy: tops up from credit to 100 big blinds; refused when full or mid-hand', function () {
  var g = new HoldemGame({ rng: mulberry32(9), seats: 6 });
  // $50/$100 table: full stack $10,000, credit $40,000 after the first buy-in
  g.seats[0].stack = 400000;
  assert.strictEqual(g.rebuyAmount(), 6000);
  assert.deepStrictEqual(g.rebuy(), { success: true, amount: 6000 });
  assert.strictEqual(g.seats[0].stack, 1000000);
  assert.strictEqual(g.getCredit(), 34000);
  var full = g.rebuy();
  assert.strictEqual(full.success, false);
  assert.match(full.message, /already full/);
  assert.ok(g.startHand({}).success);
  assert.strictEqual(g.rebuyAmount(), 0);
  assert.strictEqual(g.rebuy().success, false);
  assert.strictEqual(finish(g), 'done');
});

test('broke: no chips and no credit means isBroke, and no hand will start', function () {
  var g = new HoldemGame({ rng: mulberry32(10), seats: 3 });
  g.seats[0].stack = 0;
  g.credit = 50;
  assert.strictEqual(g.isBroke(), true);
  var r = g.startHand({});
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.needRebuy, true);
  var rb = g.rebuy();
  assert.strictEqual(rb.success, false);
  assert.match(rb.message, /No credit/);
  g.seats[0].stack = 1000;
  assert.strictEqual(g.isBroke(), false);
});

test('guards: no second hand while one is live; no action once the hand is done', function () {
  var g = new HoldemGame({ rng: mulberry32(33), seats: 3, blinds: 0 });
  assert.ok(g.startHand({}).success);
  assert.strictEqual(g.startHand({}).success, false);
  assert.strictEqual(finish(g), 'done');
  assert.strictEqual(g.act(0, { type: 'check' }).success, false);
  assert.strictEqual(g.step().success, false);
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
