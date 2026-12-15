/* Ultimate Texas Hold'em engine tests. Run from the worktree root:  node tests/uth.test.js */
'use strict';

var assert = require('node:assert');
var path = require('node:path');

global.self = global;
require(path.join(__dirname, '..', 'uth-engine.js'));
require(path.join(__dirname, '..', 'holdem-engine.js'));

var UTHGame = global.UTHGame;
var R = global.UTHRules;
var HoldemEval = global.HoldemEval;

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
function newGame(balance) { return new UTHGame(balance == null ? 10000 : balance, { rng: mulberry32(7) }); }

/** Deal order P P D D F F F T R. */
function cards(p, d, board) { return p.concat(d, board); }

/**
 * Play a stacked hand. actions: list of 'check' | 'fold' | 4 | 3 | 2 | 1.
 * Returns the outcome of the last action (the settle).
 */
function hand(g, ante, trips, deck, actions) {
  assert.ok(g.placeBet('ante', ante).success, 'ante');
  if (trips) assert.ok(g.placeBet('trips', trips).success, 'trips');
  g.stack(deck);
  assert.ok(g.deal().success, 'deal');
  var out;
  actions.forEach(function (a) {
    out = a === 'check' ? g.check() : a === 'fold' ? g.fold() : g.play(a);
    assert.ok(out.success, 'action ' + a + ': ' + out.message);
  });
  assert.strictEqual(g.getPhase(), 'done');
  return out;
}
function lineOf(o, k) { return o.lines[k] ? o.lines[k].result + ' ' + o.lines[k].net : 'none'; }

// ------------------------------------------------------------------
// Evaluator
// ------------------------------------------------------------------
test('hand names and order', function () {
  assert.strictEqual(R.name(['AS', 'KS', 'QS', 'JS', 'TS', '2H', '3D']), 'Royal flush');
  assert.strictEqual(R.name(['9S', 'KS', 'QS', 'JS', 'TS', '2H', '3D']), 'Straight flush, King high');
  assert.strictEqual(R.name(['AS', '2S', '3S', '4S', '5S', 'KH', 'KD']), 'Straight flush, Five high');
  assert.strictEqual(R.name(['9S', '9H', '9D', '9C', '2S', '2H', '3D']), 'Four Nines');
  assert.strictEqual(R.name(['9S', '9H', '9D', '2C', '2S', '3H', '3D']), 'Nines full of Threes');
  assert.strictEqual(R.name(['AH', '2D', '3C', '4S', '5H', 'KD', 'QD']), 'Straight, Five high');
  assert.strictEqual(R.name(['AH', 'AD', '7C', '7S', '5H', '5D', 'QD']), 'Aces and Sevens');
  assert.ok(R.score(['AH', 'AD', 'KC', '7S', '5H']) > R.score(['AH', 'AD', 'QC', 'JS', 'TH']));
  assert.strictEqual(R.score(['AH', 'KD', '9C', '7S', '5H', '3D', '2C']), R.score(['AS', 'KC', '9D', '7H', '5S', '4D', '2D']), 'only the best five count');
});

test('evaluator agrees with HoldemEval on 20,000 random 7-card hands', function () {
  var rng = mulberry32(99), conv = function (c) { return '23456789TJQKA'.charAt(c >> 2) + 'shdc'.charAt(c & 3); };
  var ours = [], theirs = [];
  for (var n = 0; n < 20000; n++) {
    var deck = [];
    for (var i = 0; i < 52; i++) deck.push(i);
    for (i = 0; i < 7; i++) { var j = i + Math.floor(rng() * (52 - i)); var t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
    var h = deck.slice(0, 7);
    var a = R.score(h), b = HoldemEval.score(h.map(conv));
    assert.strictEqual(a >> 20, b >> 20, 'category of ' + h.map(R.str).join(' '));
    ours.push(a); theirs.push(b);
  }
  // same ordering of every adjacent pair
  for (var k = 1; k < ours.length; k++) {
    assert.strictEqual(Math.sign(ours[k] - ours[k - 1]), Math.sign(theirs[k] - theirs[k - 1]), 'order at ' + k);
  }
});

// ------------------------------------------------------------------
// Payouts, to the cent
// ------------------------------------------------------------------
test('4x pre-flop win, dealer qualifies, Blind pushes on less than a straight', function () {
  var g = newGame(1000);
  // you: AA, dealer: KK, board 2 7 9 J 4 (rainbow) -> aces beat kings
  var o = hand(g, 10, 0, cards(['AS', 'AH'], ['KS', 'KH'], ['2D', '7C', '9S', 'JD', '4C']), [4]);
  assert.strictEqual(o.winner, 'player');
  assert.strictEqual(lineOf(o, 'play'), 'win 40');
  assert.strictEqual(lineOf(o, 'ante'), 'win 10');
  assert.strictEqual(lineOf(o, 'blind'), 'push 0');
  assert.strictEqual(o.net, 50);
  assert.strictEqual(g.getBalance(), 1050);
});

test('3x pre-flop loss loses Ante, Blind and Play', function () {
  var g = newGame(1000);
  var o = hand(g, 10, 0, cards(['KS', 'KH'], ['AS', 'AH'], ['2D', '7C', '9S', 'JD', '4C']), [3]);
  assert.strictEqual(o.winner, 'dealer');
  assert.strictEqual(lineOf(o, 'play'), 'lose -30');
  assert.strictEqual(lineOf(o, 'ante'), 'lose -10');
  assert.strictEqual(lineOf(o, 'blind'), 'lose -10');
  assert.strictEqual(g.getBalance(), 950);
});

test('dealer does not qualify: Ante pushes, Play and Blind still settle', function () {
  var g = newGame(1000);
  // you: A-K high, dealer: Q-8 high, board 2 5 9 J 3 (no pair for the dealer, no straight)
  var o = hand(g, 25, 0, cards(['AS', 'KH'], ['QD', '8C'], ['2D', '5C', '9S', 'JD', '3H']), [4]);
  assert.strictEqual(o.qualifies, false);
  assert.strictEqual(o.winner, 'player');
  assert.strictEqual(lineOf(o, 'ante'), 'push 0');
  assert.strictEqual(lineOf(o, 'play'), 'win 100');
  assert.strictEqual(lineOf(o, 'blind'), 'push 0');
  assert.strictEqual(g.getBalance(), 1100);
  // and a loss to a dealer who does not qualify: Ante still pushes, Play and Blind lose
  var o2 = hand(g, 25, 0, cards(['QD', '8C'], ['AS', 'KH'], ['2D', '5C', '9S', 'JD', '3H']), ['check', 2]);
  assert.strictEqual(o2.qualifies, false);
  assert.strictEqual(lineOf(o2, 'ante'), 'push 0');
  assert.strictEqual(lineOf(o2, 'play'), 'lose -50');
  assert.strictEqual(lineOf(o2, 'blind'), 'lose -25');
  assert.strictEqual(g.getBalance(), 1025);
});

test('a tie pushes Ante, Blind and Play', function () {
  var g = newGame(1000);
  // board plays: royal-free broadway straight on board, both play the board
  var o = hand(g, 10, 0, cards(['2S', '3H'], ['2D', '3C'], ['AS', 'KH', 'QD', 'JC', 'TH']), ['check', 'check', 1]);
  assert.strictEqual(o.winner, 'tie');
  assert.strictEqual(lineOf(o, 'play'), 'push 0');
  assert.strictEqual(lineOf(o, 'ante'), 'push 0');
  assert.strictEqual(lineOf(o, 'blind'), 'push 0');
  assert.strictEqual(o.net, 0);
  assert.strictEqual(g.getBalance(), 1000);
});

test('Blind pays on every winning hand from a straight up', function () {
  var cases = [
    // [you, dealer, board, Blind net on $10, name]
    [['9S', '8H'], ['2C', '2D'], ['7D', '6C', '5S', 'KD', '3H'], 10, 'Straight, Nine high'],
    [['AS', '4S'], ['KC', 'KD'], ['9S', '6S', '2S', 'JD', '3H'], 15, 'Flush, Ace high'],
    [['9S', '9H'], ['KC', 'KD'], ['9D', '6S', '6C', 'JD', '3H'], 30, 'Nines full of Sixes'],
    [['9S', '9H'], ['KC', 'KD'], ['9D', '9C', '6C', 'JD', '3H'], 100, 'Four Nines'],
    [['9S', '8S'], ['KC', 'KD'], ['7S', '6S', '5S', 'JD', '3H'], 500, 'Straight flush, Nine high'],
    [['AS', 'KS'], ['AC', 'AD'], ['QS', 'JS', 'TS', '2D', '3H'], 5000, 'Royal flush'],
  ];
  cases.forEach(function (c) {
    var g = newGame(1000);
    var o = hand(g, 10, 0, cards(c[0], c[1], c[2]), [4]);
    assert.strictEqual(o.player.name, c[4]);
    assert.strictEqual(o.winner, 'player', c[4]);
    assert.strictEqual(lineOf(o, 'blind'), 'win ' + c[3], c[4]);
    assert.strictEqual(lineOf(o, 'play'), 'win 40', c[4]);
    assert.strictEqual(g.getBalance(), 1000 + c[3] + 40 + 10, c[4]);
  });
});

test('Blind 3 to 2 on an odd Ante keeps whole cents', function () {
  var g = newGame(1000);
  var o = hand(g, 7, 0, cards(['AS', '4S'], ['KC', 'KD'], ['9S', '6S', '2S', 'JD', '3H']), [4]);
  assert.strictEqual(o.lines.blind.net, 10.5);
  assert.strictEqual(g.getBalance(), 1000 + 10.5 + 7 + 28);
});

test('a straight that loses to a better hand loses the Blind', function () {
  var g = newGame(1000);
  var o = hand(g, 10, 0, cards(['9S', '8H'], ['AS', '4S'], ['7S', '6S', '5D', 'KS', '3H']), [4]);
  assert.strictEqual(o.player.short, 'Straight');
  assert.strictEqual(o.dealer.short, 'Flush');
  assert.strictEqual(lineOf(o, 'blind'), 'lose -10');
  assert.strictEqual(g.getBalance(), 1000 - 60);
});

test('Play bet sizes per street: 4x / 3x pre-flop, 2x flop, 1x river', function () {
  var deck = cards(['AS', 'AH'], ['KS', 'KH'], ['2D', '7C', '9S', 'JD', '4C']);
  [[[4], 40], [[3], 30], [['check', 2], 20], [['check', 'check', 1], 10]].forEach(function (c) {
    var g = newGame(1000);
    var o = hand(g, 10, 0, deck, c[0]);
    assert.strictEqual(o.lines.play.stake, c[1]);
    assert.strictEqual(o.mult, c[1] / 10);
    assert.strictEqual(g.getBalance(), 1000 + 10 + c[1]);
  });
  var g = newGame(1000);
  g.placeBet('ante', 10); g.stack(deck); g.deal();
  assert.strictEqual(g.play(2).success, false, '2x not allowed pre-flop');
  assert.strictEqual(g.play(1).success, false);
  assert.strictEqual(g.fold().success, false, 'no fold pre-flop');
  g.check();
  assert.strictEqual(g.play(4).success, false, '4x not allowed on the flop');
  assert.strictEqual(g.fold().success, false, 'no fold on the flop');
  g.check();
  assert.strictEqual(g.check().success, false, 'no check on the river');
  assert.strictEqual(g.play(2).success, false);
  assert.ok(g.play(1).success);
  assert.strictEqual(g.play(1).success, false, 'only one Play bet');
});

test('fold loses Ante and Blind; Trips still pays', function () {
  var g = newGame(1000);
  // you: 7-7 with a 7 on board = trips, dealer makes a full house; you fold anyway
  var o = hand(g, 10, 5, cards(['7S', '7H'], ['KC', 'KD'], ['7D', 'KS', '2C', '9D', '4H']), ['check', 'check', 'fold']);
  assert.strictEqual(o.folded, true);
  assert.strictEqual(lineOf(o, 'ante'), 'lose -10');
  assert.strictEqual(lineOf(o, 'blind'), 'lose -10');
  assert.ok(!o.lines.play);
  assert.strictEqual(lineOf(o, 'trips'), 'win 15');
  assert.strictEqual(g.getBalance(), 1000 - 20 + 15);
});

test('Trips pays on your own hand, whatever the dealer has', function () {
  var cases = [
    [['7S', '7H'], ['7D', 'KS', '2C', '9D', '4H'], 3],
    [['9S', '8H'], ['7D', '6C', '5S', 'KD', '3H'], 4],
    [['AS', '4S'], ['9S', '6S', '2S', 'JD', '3H'], 7],
    [['9S', '9H'], ['9D', '6S', '6C', 'JD', '3H'], 8],
    [['9S', '9H'], ['9D', '9C', '6C', 'JD', '3H'], 30],
    [['9S', '8S'], ['7S', '6S', '5S', 'JD', '3H'], 40],
    [['AS', 'KS'], ['QS', 'JS', 'TS', '2D', '3H'], 50],
    [['AS', 'KS'], ['AD', 'KD', '7C', '2D', '3H'], -1],
  ];
  cases.forEach(function (c) {
    var g = newGame(1000);
    // the dealer gets two cards nobody else holds; the main game's result does not matter here
    var used = c[0].concat(c[1]);
    var dealer = ['2H', '4D', '8C', '8D', 'QC', 'QD'].filter(function (x) { return used.indexOf(x) === -1; }).slice(0, 2);
    var o = hand(g, 10, 10, cards(c[0], dealer, c[1]), [4]);
    assert.strictEqual(o.lines.trips.net, c[2] === -1 ? -10 : 10 * c[2], o.player.name);
  });
});

test('a Play bet you cannot afford is refused with a clear message', function () {
  var g = newGame(100);
  // $40 Ante + $40 Blind leaves $20: 4x ($160), 3x ($120), 2x ($80) and 1x ($40) are all refused
  g.placeBet('ante', 40);
  g.stack(cards(['AS', 'AH'], ['KS', 'KH'], ['2D', '7C', '9S', 'JD', '4C']));
  var d = g.deal();
  assert.strictEqual(d.canPlay, false);
  var r = g.play(4);
  assert.strictEqual(r.success, false);
  assert.ok(/Not enough credit for a 4x Play bet \(\$160\)\. You can check\./.test(r.message), r.message);
  assert.strictEqual(g.getBalance(), 20);
  g.check(); assert.strictEqual(g.play(2).success, false);
  g.check();
  r = g.play(1);
  assert.ok(/You can only fold/.test(r.message), r.message);
  var o = g.fold();
  assert.ok(o.success);
  assert.strictEqual(g.getBalance(), 20);
});

test('bets: Ante and Blind move together, limits, undo, clear, rebet', function () {
  var g = newGame(100);
  assert.strictEqual(g.placeBet('ante', 1).success, false, 'below the $5 minimum');
  assert.ok(g.placeBet('blind', 5).success);
  assert.deepStrictEqual(g.getBets(), { ante: 5, blind: 5, trips: 0 });
  assert.strictEqual(g.getBalance(), 90);
  assert.ok(g.placeBet('trips', 5).success);
  assert.strictEqual(g.placeBet('ante', 50).success, false, '$100 for Ante and Blind is more than $85');
  assert.ok(g.undoLastBet().success);
  assert.deepStrictEqual(g.getBets(), { ante: 5, blind: 5, trips: 0 });
  assert.ok(g.placeBet('trips', 5).success);
  assert.ok(g.clearBets().success);
  assert.strictEqual(g.getBalance(), 100);
  g = newGame(100);
  assert.strictEqual(g.placeBet('trips', 5).success, true);
  assert.strictEqual(g.deal().success, false, 'Trips alone cannot be dealt');
  g.placeBet('ante', 5);
  g.stack(cards(['AS', 'AH'], ['KS', 'KH'], ['2D', '7C', '9S', 'JD', '4C']));
  g.deal(); g.play(4);
  var bal = g.getBalance();
  assert.ok(g.rebet().success);
  assert.strictEqual(g.getBalance(), bal - 15);
  assert.deepStrictEqual(g.getBets(), { ante: 5, blind: 5, trips: 5 });
  assert.strictEqual(g.getPhase(), 'betting');
});

// ------------------------------------------------------------------
// Strategy (Wizard of Odds simple strategy)
// ------------------------------------------------------------------
test('pre-flop advice: 4x hands and checks', function () {
  var raise = [['3S', '3H'], ['AS', '2H'], ['KS', '2S'], ['KS', '5H'], ['QS', '6S'], ['QS', '8H'], ['JS', '8S'], ['JS', 'TH']];
  var check = [['2S', '2H'], ['KS', '4H'], ['QS', '5S'], ['QS', '7H'], ['JS', '7S'], ['JS', '9H'], ['TS', '9S']];
  raise.forEach(function (h) { assert.strictEqual(R.advisePre(h).action, '4x', h.join(' ')); });
  check.forEach(function (h) { assert.strictEqual(R.advisePre(h).action, 'check', h.join(' ')); });
});

test('flop advice: hidden pair, two pair, four-flush with a hidden ten', function () {
  assert.strictEqual(R.adviseFlop(['9S', '4H'], ['9D', 'KC', '2S']).action, '2x', 'hidden pair');
  assert.strictEqual(R.adviseFlop(['5S', '5H'], ['9D', 'KC', '2S']).action, '2x', 'pocket pair');
  assert.strictEqual(R.adviseFlop(['2S', '2H'], ['9D', 'KC', '7S']).action, 'check', 'pocket deuces');
  assert.strictEqual(R.adviseFlop(['AS', '4H'], ['9D', '9C', '2S']).action, 'check', 'pair on board only');
  assert.strictEqual(R.adviseFlop(['TS', '4H'], ['9S', 'KS', '2S']).action, '2x', 'four-flush, hidden ten');
  assert.strictEqual(R.adviseFlop(['9S', '4H'], ['8S', 'KS', '2S']).action, 'check', 'four-flush, hidden nine');
  assert.strictEqual(R.adviseFlop(['AS', 'KH'], ['9D', '9C', '9S']).action, 'check', 'trips on board only');
});

test('river advice: dealer outs, fewer than 21 raise', function () {
  // you: A-K, board 2 5 8 J 9 rainbow-ish: dealer outs = cards that pair the board (5 ranks x 3 = 15) only; you hold the best kicker
  var hole = ['AH', 'KD'], board = ['2S', '5C', '8D', 'JH', '9S'];
  assert.strictEqual(R.dealerOuts(hole, board), 15);
  assert.strictEqual(R.adviseRiver(hole, board).action, '1x');
  // you: 4-3, board 2 6 9 J K: pairs (15) + every A, Q, T, 8, 7, 5 kicker (6 x 4 = 24) -> fold
  hole = ['4H', '3D']; board = ['2S', '6C', '9D', 'JH', 'KS'];
  assert.strictEqual(R.dealerOuts(hole, board), 39);
  assert.strictEqual(R.adviseRiver(hole, board).action, 'fold');
  assert.strictEqual(R.adviseRiver(['4H', '6D'], board).action, '1x', 'hidden pair');
});

// ------------------------------------------------------------------
// Save / resume
// ------------------------------------------------------------------
test('snapshot round trips mid-hand on every street and after the result', function () {
  var deck = cards(['AS', 'AH'], ['KS', 'KH'], ['2D', '7C', '9S', 'JD', '4C']);
  var g = newGame(1000);
  g.placeBet('ante', 10); g.placeBet('trips', 5); g.stack(deck); g.deal();
  ['preflop', 'flop', 'river'].forEach(function (ph) {
    assert.strictEqual(g.getPhase(), ph);
    var s = JSON.parse(JSON.stringify(g.snapshot()));
    assert.ok(JSON.stringify(s).length < 1000);
    var h = newGame(5);
    assert.ok(h.restore(s), 'restore at ' + ph);
    assert.deepStrictEqual(h.getState(), g.getState());
    if (ph !== 'river') { g.check(); }
  });
  var s = g.snapshot();
  var h = newGame(5);
  h.restore(JSON.parse(JSON.stringify(s)));
  var a = g.play(1), b = h.play(1);
  assert.deepStrictEqual(a, b);
  assert.strictEqual(g.getBalance(), h.getBalance());
  var after = newGame(5);
  assert.ok(after.restore(JSON.parse(JSON.stringify(g.snapshot()))));
  assert.deepStrictEqual(after.getState(), g.getState());
});

test('restore refuses bad snapshots and changes nothing', function () {
  var g = newGame(1000);
  g.placeBet('ante', 10); g.stack(cards(['AS', 'AH'], ['KS', 'KH'], ['2D', '7C', '9S', 'JD', '4C'])); g.deal();
  var good = g.snapshot();
  function bad(mut, why) {
    var s = JSON.parse(JSON.stringify(good));
    mut(s);
    var h = newGame(777);
    assert.strictEqual(h.restore(s), false, why);
    assert.strictEqual(h.getBalance(), 777, why);
  }
  bad(function (s) { s.v = 2; }, 'version');
  bad(function (s) { s.balance = -1; }, 'negative balance');
  bad(function (s) { s.balance = 1.5; }, 'fractional cents');
  bad(function (s) { s.phase = 'turn'; }, 'phase');
  bad(function (s) { s.hand.p = 'ASAS'; }, 'duplicate card');
  bad(function (s) { s.hand.b = '2D7C9S'; }, 'short board');
  bad(function (s) { s.hand.stakes.blind = 5; }, 'blind != ante');
  bad(function (s) { s.hand.stakes.play = 40; s.hand.mult = 4; }, 'play bet while still deciding');
  bad(function (s) { s.phase = 'flop'; }, 'flop without a check');
  bad(function (s) { s.phase = 'done'; s.hand.mult = 5; s.hand.street = 'preflop'; s.hand.stakes.play = 50000; }, '5x');
  bad(function (s) { s.hand = null; }, 'no hand mid-hand');
  bad(function (s) { s.bets.ante = 500; s.bets.blind = 500; }, 'new bets mid-hand');
  assert.strictEqual(newGame(1).restore(null), false);
  assert.strictEqual(newGame(1).restore('x'), false);
});

// ------------------------------------------------------------------
// Simulation
// ------------------------------------------------------------------
test('400,000 hands with the simple strategy: money balances and the edge is plausible', function () {
  var g = new UTHGame(1e9, { rng: mulberry32(20261215) });
  var N = 400000, ante = 10, start = g.getBalance(), antes = 0, tripsNet = 0, staked = 0, returned = 0;
  for (var i = 0; i < N; i++) {
    g.placeBet('ante', ante);
    g.placeBet('trips', 5);
    g.deal();
    var o = null;
    while (!o) {
      var a = g.advice();
      if (a.action === 'check') g.check();
      else if (a.action === 'fold') o = g.fold();
      else o = g.play(parseInt(a.action, 10));
    }
    antes += ante;
    tripsNet += o.lines.trips.net;
    staked += o.staked; returned += o.returned;
  }
  var st = g.getState();
  assert.ok(Math.abs(g.getBalance() - (start - st.wagered + st.returned)) < 1e-6, 'balance = start - wagered + returned');
  assert.ok(Math.abs(st.wagered - staked) < 1e-6 && Math.abs(st.returned - returned) < 1e-6);
  var mainNet = (returned - staked) - tripsNet;
  var edge = -100 * mainNet / antes, tripsEdge = -100 * tripsNet / (5 * N);
  console.log('      simple strategy: house edge ' + edge.toFixed(2) + '% of the Ante (Wizard: 2.43%), Trips ' + tripsEdge.toFixed(2) + '% (Wizard: 3.50%)');
  assert.ok(edge > 1.0 && edge < 4.0, 'main game edge ' + edge);
  assert.ok(tripsEdge > 1.5 && tripsEdge < 5.5, 'trips edge ' + tripsEdge);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed, ' + (passed + failed) + ' total');
process.exit(failed ? 1 : 0);
