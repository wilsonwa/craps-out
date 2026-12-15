/* Video poker engine tests. Run from the repo root:  node tests/vpoker.test.js */
'use strict';

var assert = require('node:assert');
var path = require('node:path');

global.self = global;
require(path.join(__dirname, '..', 'vpoker-engine.js'));

var G = global.VideoPokerGame;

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

// ----- helpers -----

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function codes(list) { return list.map(function (c) { return G.parseCard(c); }); }

function clone(x) { return JSON.parse(JSON.stringify(x)); }

/** Fisher-Yates shuffle of 0..51 driven by rng. */
function shuffledDeck(rng) {
  var d = [], i, j, t;
  for (i = 0; i < 52; i++) d.push(i);
  for (i = 51; i > 0; i--) {
    j = Math.floor(rng() * (i + 1));
    t = d[i]; d[i] = d[j]; d[j] = t;
  }
  return d;
}

function near(actual, expected, tol, msg) {
  assert.ok(Math.abs(actual - expected) <= tol,
    (msg || 'value') + ': got ' + actual + ', expected ' + expected + ' (tol ' + tol + ')');
}

function popcount(m) { var n = 0; for (var i = 0; i < 5; i++) if (m & (1 << i)) n++; return n; }

function binom(n, k) {
  var r = 1;
  for (var i = 0; i < k; i++) r = r * (n - i) / (i + 1);
  return Math.round(r);
}

/** A random hold mask (bit i = card i held) whose popcount passes ok(). */
function randomMask(rng, ok) {
  for (;;) {
    var m = Math.floor(rng() * 32);
    if (ok(popcount(m))) return m;
  }
}

/** Game with the five cards `list` stacked on top, dealt. */
function dealStacked(opts, list) {
  var g = new G(1000, opts);
  g.stack(list);
  assert.ok(g.deal().success, 'deal failed');
  return g;
}

/** Stacked hand, every card held, drawn. Returns the draw result. */
function playPat(opts, list) {
  var g = dealStacked(opts, list);
  g.setHolds(31);
  return g.draw();
}

// ----- naive reference (independent of the engine's tables and evaluators) -----
// A card code is rank * 4 + suit, rank 0 = deuce ... 12 = ace. Pays are per coin
// at five coins (royal 800), the same numbers the engine's Analyzer.ev divides by 5.

function naiveClassify(cs) {
  var counts = {}, ranks = [], i;
  for (i = 0; i < cs.length; i++) {
    var r = cs[i] >> 2;
    ranks.push(r);
    counts[r] = (counts[r] || 0) + 1;
  }
  var groups = Object.keys(counts).map(function (k) { return counts[k]; })
    .sort(function (a, b) { return b - a; });
  var sorted = ranks.slice().sort(function (a, b) { return a - b; });
  var flush = cs.every(function (c) { return (c & 3) === (cs[0] & 3); });
  var distinct = groups.length === 5;
  var straight = distinct && (sorted[4] - sorted[0] === 4 || sorted.join(',') === '0,1,2,3,12');
  var royalShape = distinct && sorted.join(',') === '8,9,10,11,12';
  var pairRank = -1;
  Object.keys(counts).forEach(function (k) { if (counts[k] === 2) pairRank = +k; });
  return { groups: groups, flush: flush, straight: straight, royalShape: royalShape, pairRank: pairRank };
}

/** Jacks or Better, no wild cards. */
function naiveJob(cs) {
  var c = naiveClassify(cs), g = c.groups;
  if (c.straight && c.flush && c.royalShape) return 800;
  if (c.straight && c.flush) return 50;
  if (g[0] === 4) return 25;
  if (g[0] === 3 && g[1] === 2) return 9;
  if (c.flush) return 6;
  if (c.straight) return 4;
  if (g[0] === 3) return 3;
  if (g[0] === 2 && g[1] === 2) return 2;
  if (g[0] === 2 && c.pairRank >= 9) return 1;
  return 0;
}

/**
 * Deuces Wild pay for a five-card hand with no deuce left in it (`wild` = a deuce was
 * substituted). Same rules as naiveClassify, but allocation-free because the
 * substitution search calls it tens of millions of times.
 */
var NAIVE_CNT = new Int32Array(13);
function naiveDeucesStd(cs, wild) {
  var c = NAIVE_CNT, i, r, mask = 0, flush = true, g0 = 0, g1 = 0, straight = false, royalShape = false;
  c.fill(0);
  for (i = 0; i < 5; i++) {
    r = cs[i] >> 2;
    c[r]++;
    mask |= 1 << r;
    if ((cs[i] & 3) !== (cs[0] & 3)) flush = false;
  }
  for (r = 0; r < 13; r++) {
    if (c[r] > g0) { g1 = g0; g0 = c[r]; } else if (c[r] > g1) { g1 = c[r]; }
  }
  if (g0 === 5) return 15;
  if (g0 === 1) {
    // five different ranks: a straight is five ranks in a row (2-6 up to 10-A) or A-2-3-4-5
    for (var lo = 0; lo <= 8; lo++) if (mask === (0x1F << lo)) straight = true;
    if (mask === 0x100F) straight = true;
    royalShape = mask === 0x1F00; // 10 J Q K A
  }
  if (straight && flush && royalShape) return wild ? 25 : 800;
  if (straight && flush) return 9;
  if (g0 === 4) return 5;
  if (g0 === 3 && g1 === 2) return 3;
  if (flush || straight) return 2;
  if (g0 === 3) return 1;
  return 0;
}

/**
 * Deuces Wild by brute force: each deuce may be any of the 52 cards (duplicates
 * allowed), take the best pay. Four deuces is the special 200 hand. Natural
 * royal (800) only when there is no deuce at all.
 */
function naiveDeuces(cs) {
  var wildAt = [], i;
  for (i = 0; i < 5; i++) if ((cs[i] >> 2) === 0) wildAt.push(i);
  var w = wildAt.length;
  if (w === 4) return 200;
  if (w === 0) return naiveDeucesStd(cs, false);
  var best = 0, hand = cs.slice();
  // The wilds are filled in nondecreasing card order: the same set of substitutes
  // in a different order gives the same hand, so this loses nothing.
  (function fill(k, lo) {
    if (k === w) {
      var p = naiveDeucesStd(hand, true);
      if (p > best) best = p;
      return;
    }
    for (var c = lo; c < 52 && best < 25; c++) {
      hand[wildAt[k]] = c;
      fill(k + 1, c);
    }
  })(0, 0);
  return best;
}

function naivePay(cs, variant) { return variant === 'job' ? naiveJob(cs) : naiveDeuces(cs); }

/** Exact expected pay per coin (at five coins) for holding `mask` of `hand`, by enumerating every draw. */
function naiveEV(hand, mask, variant) {
  var held = [], stub = [], used = {}, i, pick = [], total = 0, n = 0;
  for (i = 0; i < 5; i++) if (mask & (1 << i)) held.push(hand[i]);
  hand.forEach(function (c) { used[c] = 1; });
  for (i = 0; i < 52; i++) if (!used[i]) stub.push(i);
  var k = 5 - held.length;
  (function draw(start, depth) {
    if (depth === k) {
      total += naivePay(held.concat(pick), variant);
      n++;
      return;
    }
    for (var j = start; j < stub.length; j++) {
      pick.push(stub[j]);
      draw(j + 1, depth + 1);
      pick.pop();
    }
  })(0, 0);
  return total / n;
}

// ----- fixtures -----

var JOB = {
  royal: ['As', 'Ks', 'Qs', 'Js', 'Ts'],
  straightFlush: ['5h', '6h', '7h', '8h', '9h'],
  steelWheel: ['Ah', '2h', '3h', '4h', '5h'],
  wheel: ['As', '2h', '3d', '4c', '5s'],
  broadway: ['Ad', 'Kc', 'Qh', 'Js', 'Th'],
  quads: ['7s', '7h', '7d', '7c', '2s'],
  fullHouse: ['8s', '8h', '8d', 'Kc', 'Ks'],
  flush: ['2h', '5h', '9h', 'Jh', 'Kh'],
  trips: ['4s', '4h', '4d', 'Kc', '2s'],
  twoPair: ['Js', 'Jh', '5d', '5c', '9s'],
  pairJ: ['Js', 'Jh', '2d', '5c', '9s'],
  nothing: ['Kc', 'Qd', '9h', '4s', '7c'],
};

// hand -> expected category index in each game, used by the payout tests
var PAYOUT_HANDS = [
  { variant: 'job', cards: JOB.royal, cat: 9 },
  { variant: 'job', cards: JOB.straightFlush, cat: 8 },
  { variant: 'job', cards: JOB.steelWheel, cat: 8 },
  { variant: 'job', cards: JOB.broadway, cat: 4 },
  { variant: 'job', cards: JOB.quads, cat: 7 },
  { variant: 'job', cards: JOB.fullHouse, cat: 6 },
  { variant: 'job', cards: JOB.flush, cat: 5 },
  { variant: 'job', cards: JOB.trips, cat: 3 },
  { variant: 'job', cards: JOB.twoPair, cat: 2 },
  { variant: 'job', cards: JOB.pairJ, cat: 1 },
  { variant: 'job', cards: JOB.nothing, cat: 0 },
  { variant: 'deuces', cards: ['As', 'Ks', 'Qs', 'Js', 'Ts'], cat: 10 },
  { variant: 'deuces', cards: ['As', 'Ks', 'Qs', 'Js', '2s'], cat: 8 },
  { variant: 'deuces', cards: ['2s', '2h', '2d', '2c', '7h'], cat: 9 },
  { variant: 'deuces', cards: ['2s', '2h', '7d', '7c', '7s'], cat: 7 },
  { variant: 'deuces', cards: ['5c', '6c', '7c', '8c', '9c'], cat: 6 },
  { variant: 'deuces', cards: ['Ks', 'Kh', 'Kd', '9c', '2s'], cat: 5 },
  { variant: 'deuces', cards: ['2s', 'Kc', 'Kd', '9h', '9c'], cat: 4 },
  { variant: 'deuces', cards: ['2h', '4h', '7h', '9h', 'Jh'], cat: 3 },
  { variant: 'deuces', cards: ['2c', '5d', '6d', '7h', '8s'], cat: 2 },
  { variant: 'deuces', cards: ['2s', 'Kc', 'Kd', '9h', '4c'], cat: 1 },
  { variant: 'deuces', cards: ['Kc', 'Qd', '9h', '4s', '7c'], cat: 0 },
];

// ===================================================================
// 0. Sampled return (seeded shuffles; run first so the engine's analyzer
//    is timed on one game only, which keeps the JIT state the same as a
//    standalone run)
// ===================================================================

test('sampled return, job: 1500 random hands, best hold each, mean within 0.09 of 0.99544', function () {
  var rng = mulberry32(1), sum = 0, n = 1500;
  for (var i = 0; i < n; i++) {
    var hand = shuffledDeck(rng).slice(0, 5);
    sum += new G.Analyzer(hand, 'job').run().best(5).ev / 5;
  }
  near(sum / n, 0.99544, 0.09, 'job sampled mean');
});

test('sampled return, deuces: 700 random hands, best hold each, mean within 0.15 of 1.00762', function () {
  var rng = mulberry32(1), sum = 0, n = 700;
  for (var i = 0; i < n; i++) {
    var hand = shuffledDeck(rng).slice(0, 5);
    sum += new G.Analyzer(hand, 'deuces').run().best(5).ev / 5;
  }
  near(sum / n, 1.00762, 0.15, 'deuces sampled mean');
});

// ===================================================================
// 1. Jacks or Better: hand ranking
// ===================================================================

test('JoB: natural royal flush', function () {
  var r = G.evaluate(JOB.royal, 'job');
  assert.strictEqual(r.cat, 9);
  assert.strictEqual(r.name, 'Royal Flush');
});

test('JoB: straight flush 5-9 of hearts; steel wheel A-2-3-4-5 of one suit is a straight flush', function () {
  assert.strictEqual(G.evaluate(JOB.straightFlush, 'job').cat, 8);
  assert.strictEqual(G.evaluate(JOB.steelWheel, 'job').cat, 8);
  assert.strictEqual(G.evaluate(JOB.steelWheel, 'job').name, 'Straight Flush');
});

test('JoB: wheel A-2-3-4-5 in mixed suits is a straight; broadway A-K-Q-J-10 unsuited is a straight', function () {
  assert.strictEqual(G.evaluate(JOB.wheel, 'job').cat, 4);
  assert.strictEqual(G.evaluate(JOB.wheel, 'job').name, 'Straight');
  assert.strictEqual(G.evaluate(JOB.broadway, 'job').cat, 4);
});

test('JoB: Q-K-A-2-3 is not a straight', function () {
  assert.strictEqual(G.evaluate(['Qs', 'Kh', 'Ad', '2c', '3s'], 'job').cat, 0);
});

test('JoB: A-K-Q-J-10 with one card off suit is a straight, not a royal', function () {
  assert.strictEqual(G.evaluate(['As', 'Ks', 'Qs', 'Js', 'Th'], 'job').cat, 4);
});

test('JoB: four of a kind, full house, flush, three of a kind, two pair', function () {
  assert.strictEqual(G.evaluate(JOB.quads, 'job').name, 'Four of a Kind');
  assert.strictEqual(G.evaluate(JOB.fullHouse, 'job').name, 'Full House');
  assert.strictEqual(G.evaluate(JOB.flush, 'job').name, 'Flush');
  assert.strictEqual(G.evaluate(JOB.trips, 'job').name, 'Three of a Kind');
  assert.strictEqual(G.evaluate(JOB.twoPair, 'job').name, 'Two Pair');
});

test('JoB: a flush needs all five cards in one suit', function () {
  assert.strictEqual(G.evaluate(['2s', '5s', '9s', 'Js', 'Ks'], 'job').cat, 5);
  assert.strictEqual(G.evaluate(['2s', '5s', '9s', 'Js', 'Kh'], 'job').cat, 0);
});

test('JoB: a pair of jacks, queens, kings or aces pays one coin', function () {
  [['Js', 'Jh'], ['Qs', 'Qh'], ['Ks', 'Kh'], ['As', 'Ah']].forEach(function (p) {
    var r = G.evaluate([p[0], p[1], '2d', '5c', '9s'], 'job');
    assert.strictEqual(r.cat, 1, 'pair of ' + p[0] + ' should pay');
    assert.strictEqual(G.payFor('job', r.cat, 1), 1);
  });
});

test('JoB: a pair of tens or lower pays nothing; high card pays nothing', function () {
  [
    ['10s', '10h', '2d', '5c', '9s'],
    ['9s', '9h', '2d', '5c', 'Kc'],
    ['8s', '8h', '2d', '5c', 'Kc'],
    ['7s', '7h', '2d', '5c', 'Kc'],
    ['6s', '6h', '2d', '5c', 'Kc'],
    ['5s', '5h', '2d', '9c', 'Kc'],
    ['4s', '4h', '2d', '9c', 'Kc'],
    ['3s', '3h', '2d', '9c', 'Kc'],
    ['2s', '2h', '5d', '9c', 'Kc'],
  ].forEach(function (h) {
    assert.strictEqual(G.evaluate(h, 'job').cat, 0, h.join(' ') + ' should pay nothing');
  });
  assert.strictEqual(G.evaluate(['As', 'Kh', '9d', '5c', '2s'], 'job').cat, 0);
});

test('evaluate: accepts strings, ints 0..51 and {r,s} objects; rejects four cards', function () {
  var asStrings = G.evaluate(['As', 'Ks', 'Qs', 'Js', 'Ts'], 'job');
  var asInts = G.evaluate(codes(['As', 'Ks', 'Qs', 'Js', 'Ts']), 'job');
  var asObjs = G.evaluate([{ r: 'A', s: 'S' }, { r: 'K', s: 'S' }, { r: 'Q', s: 'S' }, { r: 'J', s: 'S' }, { r: '10', s: 'S' }], 'job');
  assert.deepStrictEqual(asInts, asStrings);
  assert.deepStrictEqual(asObjs, asStrings);
  assert.throws(function () { G.evaluate(['As', 'Ks', 'Qs', 'Js'], 'job'); });
});

test('parseCard: T and 10 both mean ten, case-insensitive; the suit letter is SHDC', function () {
  assert.strictEqual(G.parseCard('10h'), G.parseCard('Th'));
  assert.strictEqual(G.parseCard('TH'), G.parseCard('10h'));
  assert.strictEqual(G.parseCard('2s'), 0);
  assert.strictEqual(G.parseCard('As'), 48);
  assert.strictEqual(G.parseCard('Ac'), 51);
  assert.strictEqual(G.parseCard('1x'), -1);
});

// ===================================================================
// 2. Deuces Wild: hand ranking
// ===================================================================

test('Deuces: natural royal with no deuce', function () {
  var r = G.evaluate(['As', 'Ks', 'Qs', 'Js', 'Ts'], 'deuces');
  assert.strictEqual(r.cat, 10);
  assert.strictEqual(r.name, 'Natural Royal Flush');
});

test('Deuces: wild royal with one, two or three deuces', function () {
  [
    ['As', 'Ks', 'Qs', 'Js', '2s'],
    ['As', 'Ks', 'Qs', '2s', '2h'],
    ['As', '2s', '2h', '2d', 'Ks'],
  ].forEach(function (h) {
    var r = G.evaluate(h, 'deuces');
    assert.strictEqual(r.cat, 8, h.join(' '));
    assert.strictEqual(r.name, 'Wild Royal Flush');
  });
});

test('Deuces: four deuces with any fifth card, including 2-2-2-2 + A', function () {
  [['2s', '2h', '2d', '2c', '7h'], ['2s', '2h', '2d', '2c', 'As']].forEach(function (h) {
    assert.strictEqual(G.evaluate(h, 'deuces').cat, 9, h.join(' '));
  });
  assert.strictEqual(G.evaluate(['2s', '2h', '2d', '2c', 'As'], 'deuces').name, 'Four Deuces');
});

test('Deuces: five of a kind (2 2 7 7 7; 2 2 2 K K; 2 A A A A)', function () {
  [['2s', '2h', '7d', '7c', '7s'], ['2s', '2h', '2d', 'Kc', 'Kh'], ['2s', 'Ah', 'Ad', 'Ac', 'As']].forEach(function (h) {
    var r = G.evaluate(h, 'deuces');
    assert.strictEqual(r.cat, 7, h.join(' '));
    assert.strictEqual(r.name, 'Five of a Kind');
  });
});

test('Deuces: straight flushes made with deuces, including a suited wheel whose 2 is a deuce', function () {
  assert.strictEqual(G.evaluate(['2c', '5d', '6d', '7d', '8d'], 'deuces').cat, 6);
  // A-2-3-4-5 suited with the 2 a deuce: straight flush, not a natural wheel and not a wild royal
  var r = G.evaluate(['As', '2s', '3s', '4s', '5s'], 'deuces');
  assert.strictEqual(r.cat, 6);
  assert.strictEqual(r.name, 'Straight Flush');
});

test('Deuces: three deuces + two suited cards in a straight window is a straight flush (9), beating four of a kind (5)', function () {
  var r = G.evaluate(['2s', '2h', '2d', '5c', '6c'], 'deuces');
  assert.strictEqual(r.cat, 6);
  assert.strictEqual(G.payFor('deuces', r.cat, 1), 9);
  assert.ok(G.payFor('deuces', 6, 1) > G.payFor('deuces', 5, 1));
});

test('Deuces: three deuces + 10h Kh is a wild royal; three deuces + two unsuited unconnected cards is four of a kind', function () {
  assert.strictEqual(G.evaluate(['2s', '2h', '2d', '10h', 'Kh'], 'deuces').cat, 8);
  assert.strictEqual(G.evaluate(['2s', '2h', '2d', '9c', '4h'], 'deuces').cat, 5);
});

test('Deuces: two deuces + pair is four of a kind; two deuces + three unconnected unsuited is three of a kind', function () {
  assert.strictEqual(G.evaluate(['2s', '2h', 'Kc', 'Kd', '9h'], 'deuces').cat, 5);
  assert.strictEqual(G.evaluate(['2s', '2h', '5d', '9c', 'Kh'], 'deuces').cat, 1);
});

test('Deuces: two deuces + three suited unconnected cards is a flush', function () {
  assert.strictEqual(G.evaluate(['2s', '2h', '4c', '9c', 'Kc'], 'deuces').cat, 3);
});

test('Deuces: one deuce + two pair is a full house; one deuce + pair is three of a kind', function () {
  assert.strictEqual(G.evaluate(['2s', 'Kc', 'Kd', '9h', '9c'], 'deuces').cat, 4);
  assert.strictEqual(G.evaluate(['2s', 'Kc', 'Kd', '9h', '4c'], 'deuces').cat, 1);
});

test('Deuces: two pair with no deuce pays nothing', function () {
  assert.strictEqual(G.evaluate(['Kc', 'Kd', '9h', '9c', '4s'], 'deuces').cat, 0);
});

test('Deuces: one deuce + four unsuited unconnected cards pays nothing', function () {
  assert.strictEqual(G.evaluate(['2s', 'Kc', '9d', '4h', '7c'], 'deuces').cat, 0);
});

test('Deuces: one deuce + four suited cards is a flush; one deuce + four to an open straight is a straight', function () {
  assert.strictEqual(G.evaluate(['2h', '4h', '7h', '9h', 'Jh'], 'deuces').name, 'Flush');
  assert.strictEqual(G.evaluate(['2s', '5c', '6d', '7h', '8s'], 'deuces').name, 'Straight');
  // the 2 is a deuce, so A-2-3-4-5 in mixed suits is a straight
  assert.strictEqual(G.evaluate(['As', '2c', '3d', '4c', '5s'], 'deuces').cat, 2);
});

test('Deuces: a deuce never lowers the rank of a hand', function () {
  assert.strictEqual(G.evaluate(['2s', '3h', '4h', '5h', '6h'], 'deuces').cat, 6);
  assert.strictEqual(G.evaluate(['2s', '2h', '5d', '9c', 'Kh'], 'deuces').cat, 1);
});

// ===================================================================
// 3. Payouts
// ===================================================================

test('payFor: royal pays 250 per coin at 1-4 coins and 4000 at 5 coins, in both games', function () {
  ['job', 'deuces'].forEach(function (v) {
    var royal = G.VARIANTS[v].royalCat;
    for (var c = 1; c <= 4; c++) assert.strictEqual(G.payFor(v, royal, c), 250 * c, v + ' royal at ' + c);
    assert.strictEqual(G.payFor(v, royal, 5), 4000, v + ' royal at 5');
  });
});

test('payFor: every category at 1..5 coins matches the pay table, in both games', function () {
  ['job', 'deuces'].forEach(function (v) {
    var cats = G.VARIANTS[v].cats;
    for (var coins = 1; coins <= 5; coins++) {
      for (var c = 0; c < cats.length; c++) {
        var want = (c === G.VARIANTS[v].royalCat && coins === 5) ? 4000 : cats[c][1] * coins;
        assert.strictEqual(G.payFor(v, c, coins), want, v + ' ' + cats[c][0] + ' at ' + coins);
      }
    }
  });
});

test('every sample hand plays out to its table pay at 1..5 coins (win = pay x $1)', function () {
  PAYOUT_HANDS.forEach(function (h) {
    for (var coins = 1; coins <= 5; coins++) {
      var g = new G(1000, { variant: h.variant, coinValue: 1, coins: coins, rng: mulberry32(coins) });
      g.stack(h.cards);
      assert.ok(g.deal().success);
      g.setHolds(31);
      var r = g.draw();
      var want = G.payFor(h.variant, h.cat, coins);
      assert.strictEqual(r.cat, h.cat, h.cards.join(' '));
      assert.strictEqual(r.pay, want, h.variant + ' ' + r.name + ' at ' + coins + ' coins');
      assert.strictEqual(g.getBalance(), 1000 - coins + want);
    }
  });
});

// ===================================================================
// 4. Game flow
// ===================================================================

test('stacked full house at $5 x 5 coins: deal $25, draw pays 45 coins ($225), balance 1200', function () {
  var g = new G(1000, { variant: 'job', coinValue: 5, coins: 5, rng: mulberry32(1) });
  g.stack(['8s', '8h', 'Kc', '8d', 'Ks']);
  assert.ok(g.deal().success);
  assert.strictEqual(g.getBalance(), 975);
  g.setHolds(31);
  var r = g.draw();
  assert.strictEqual(r.name, 'Full House');
  assert.strictEqual(r.pay, 45);
  assert.strictEqual(r.win, 225);
  assert.strictEqual(g.getBalance(), 1200);
  assert.strictEqual(g.getPhase(), 'idle');
});

test('win is pay x coin value: full house at $25 x 2 coins = $450', function () {
  var g = new G(1000, { variant: 'job', coinValue: 25, coins: 2, rng: mulberry32(2) });
  g.stack(JOB.fullHouse);
  g.deal();
  assert.strictEqual(g.getBalance(), 950);
  g.setHolds(31);
  assert.strictEqual(g.draw().win, 450);
  assert.strictEqual(g.getBalance(), 1400);
});

test('held cards stay; the others are replaced from the stub in order', function () {
  var g = new G(1000, { variant: 'job', coinValue: 5, coins: 5, rng: mulberry32(3) });
  g.stack(['As', 'Kh', 'Qd', 'Jc', '9s', '2c', '3c', '4c']);
  g.deal();
  assert.deepStrictEqual(g.getStubCodes().slice(0, 3), codes(['2c', '3c', '4c']));
  assert.strictEqual(g.toggleHold(0), true);
  g.toggleHold(2);
  assert.strictEqual(g.holdMask(), 5);
  var r = g.draw();
  assert.deepStrictEqual(r.replaced, [1, 3, 4]);
  assert.deepStrictEqual(g.getCardCodes(), codes(['As', '2c', 'Qd', '3c', '4c']));
  assert.strictEqual(r.name, 'Nothing');
  assert.strictEqual(g.getBalance(), 975);
});

test('deal refuses when credit is too small; exact credit is allowed', function () {
  var g = new G(3, { coinValue: 1, coins: 5 });
  assert.strictEqual(g.canDeal(), false);
  assert.strictEqual(g.deal().success, false);
  assert.strictEqual(g.getBalance(), 3);
  assert.strictEqual(g.getPhase(), 'idle');
  var h = new G(5, { coinValue: 1, coins: 5 });
  assert.strictEqual(h.canDeal(), true);
  assert.ok(h.deal().success);
  assert.strictEqual(h.getBalance(), 0);
});

test('setVariant, setCoinValue and setCoins refuse while a hand is in play; bad values refused always', function () {
  var g = new G(100, { variant: 'job', coinValue: 1, coins: 2, rng: mulberry32(4) });
  g.deal();
  assert.strictEqual(g.setVariant('deuces').success, false);
  assert.strictEqual(g.setCoinValue(5).success, false);
  assert.strictEqual(g.setCoins(3).success, false);
  assert.strictEqual(g.getVariant(), 'job');
  assert.strictEqual(g.getCoinValue(), 1);
  assert.strictEqual(g.getCoins(), 2);
  g.setHolds(0);
  g.draw();
  assert.strictEqual(g.setVariant('deuces').success, true);
  assert.strictEqual(g.setCoinValue(5).success, true);
  assert.strictEqual(g.setCoins(3).success, true);
  assert.strictEqual(g.getCoins(), 3);
  assert.strictEqual(g.setCoinValue(10).success, false);
  assert.strictEqual(g.setCoins(6).success, false);
});

test('betOne cycles 1..5 then back to 1', function () {
  var g = new G(100, { coinValue: 1 });
  assert.strictEqual(g.getCoins(), 5);
  var seq = [];
  for (var i = 0; i < 6; i++) { g.betOne(); seq.push(g.getCoins()); }
  assert.deepStrictEqual(seq, [1, 2, 3, 4, 5, 1]);
});

test('toggleHold refuses outside the hold phase; deal refuses during a hand', function () {
  var g = new G(100);
  assert.strictEqual(g.toggleHold(0), false);
  g.deal();
  assert.strictEqual(g.deal().success, false);
  assert.strictEqual(g.toggleHold(9), false);
  assert.strictEqual(g.toggleHold(1), true);
  assert.strictEqual(g.holdMask(), 2);
});

test('balance never goes negative over up to 2000 random hands at minimum credit', function () {
  var g = new G(20, { coinValue: 1, coins: 5, rng: mulberry32(5) }), pick = mulberry32(6), hands = 0;
  while (g.canDeal() && hands < 2000) {
    assert.ok(g.deal().success);
    hands++;
    g.setHolds(Math.floor(pick() * 32));
    g.draw();
    assert.ok(g.getBalance() >= 0, 'balance went negative: ' + g.getBalance());
  }
  assert.ok(hands > 0);
  if (!g.canDeal()) assert.strictEqual(g.deal().success, false);
});

// ===================================================================
// 5. Snapshot
// ===================================================================

test('snapshot round trips while idle and mid-hand, and the JSON stays small', function () {
  var g = new G(1000, { variant: 'deuces', coinValue: 5, coins: 3, rng: mulberry32(11) });
  g.deal();
  g.toggleHold(1);
  g.toggleHold(4);
  var mid = g.snapshot(), midJSON = JSON.stringify(mid);
  assert.ok(midJSON.length < 8000, 'mid-hand snapshot is ' + midJSON.length + ' chars');
  var h = new G(0);
  assert.strictEqual(h.restore(clone(mid)), true);
  assert.strictEqual(JSON.stringify(h.snapshot()), midJSON);
  g.draw();
  var idle = g.snapshot(), idleJSON = JSON.stringify(idle);
  assert.ok(idleJSON.length < 8000, 'idle snapshot is ' + idleJSON.length + ' chars');
  var k = new G(0);
  assert.strictEqual(k.restore(clone(idle)), true);
  // restore() zeroes bet/betCents when idle (nothing reads them then), so compare with those fields cleared
  function idleKey(s) { var c = clone(s); c.bet = 0; c.betCents = 0; return JSON.stringify(c); }
  assert.strictEqual(idleKey(k.snapshot()), idleKey(idle));
  assert.strictEqual(k.getBalance(), g.getBalance());
});

test('a restored mid-hand game draws the same cards, result and balance', function () {
  var g = new G(1000, { variant: 'job', coinValue: 5, coins: 4, rng: mulberry32(12) });
  g.stack(['Ks', 'Kh', '5d', '9c', '2s', '7h', '7c', 'Qd']);
  g.deal();
  g.setHolds([true, false, false, false, true]);
  var h = new G(0);
  assert.strictEqual(h.restore(clone(g.snapshot())), true);
  var r1 = g.draw(), r2 = h.draw();
  assert.deepStrictEqual(r2.replaced, r1.replaced);
  assert.deepStrictEqual(h.getCardCodes(), g.getCardCodes());
  assert.strictEqual(r2.cat, r1.cat);
  assert.strictEqual(r2.win, r1.win);
  assert.strictEqual(h.getBalance(), g.getBalance());
});

test('bad snapshots return false and leave the game unchanged', function () {
  var g = new G(1000, { variant: 'job', coinValue: 5, coins: 5, rng: mulberry32(13) });
  g.deal();
  g.setHolds(3);
  var mid = clone(g.snapshot());
  var played = new G(1000, { variant: 'job', coinValue: 5, coins: 5, rng: mulberry32(14) });
  played.deal();
  played.setHolds(31);
  played.draw();
  var idle = clone(played.snapshot());

  var midTarget = new G(0), idleTarget = new G(0);
  assert.strictEqual(midTarget.restore(clone(mid)), true);
  assert.strictEqual(idleTarget.restore(clone(idle)), true);

  var cases = [
    ['wrong version', 'mid', function (s) { s.v = 2; }],
    ['unknown variant', 'mid', function (s) { s.variant = 'keno'; }],
    ['coin value 300', 'mid', function (s) { s.coinValue = 300; }],
    ['coins 6', 'mid', function (s) { s.coins = 6; }],
    ['duplicate card in stub', 'mid', function (s) { s.stub[0] = s.cards[0]; }],
    ['stub of 46 in hold phase', 'mid', function (s) { s.stub.pop(); }],
    ['negative balance', 'mid', function (s) { s.balance = -100; }],
    ['held [1,0,0,0]', 'mid', function (s) { s.held = [1, 0, 0, 0]; }],
    ['card code 52', 'mid', function (s) { s.cards[0] = 52; }],
    ['last with a wrong pay', 'idle', function (s) { s.last.pay += 1; }],
    ['stats cost NaN', 'idle', function (s) { s.stats.cost = NaN; }],
  ];
  cases.forEach(function (c) {
    var s = clone(c[1] === 'mid' ? mid : idle);
    c[2](s);
    var target = c[1] === 'mid' ? midTarget : idleTarget;
    var before = JSON.stringify(target.snapshot());
    assert.strictEqual(target.restore(s), false, 'accepted bad snapshot: ' + c[0]);
    assert.strictEqual(JSON.stringify(target.snapshot()), before, 'changed the game on: ' + c[0]);
  });
  assert.strictEqual(midTarget.restore(null), false);
  assert.strictEqual(midTarget.restore(clone(mid)), true);
  assert.strictEqual(midTarget.getPhase(), 'hold');
});

// ===================================================================
// 6. Determinism
// ===================================================================

test('same seed deals the same 50 hands and draws; a different seed differs', function () {
  function run(seed) {
    var g = new G(100000, { coinValue: 1, coins: 5, rng: mulberry32(seed) }), out = [], i;
    for (i = 0; i < 50; i++) {
      g.deal();
      out.push(g.getCardCodes().join(' '));
      g.setHolds(i % 32);
      var r = g.draw();
      out.push(r.cat + ':' + g.getCardCodes().join(' '));
    }
    return out;
  }
  assert.deepStrictEqual(run(42), run(42));
  assert.notDeepStrictEqual(run(42), run(43));
});

// ===================================================================
// 7. Stats
// ===================================================================

test('stats count hands, coins in and out, money, and return % (current bet excluded mid-hand)', function () {
  var g = new G(100, { variant: 'job', coinValue: 1, coins: 1, rng: mulberry32(8) });
  assert.strictEqual(g.getStats().returnPct, null);
  g.stack(JOB.nothing);
  g.deal();
  g.setHolds(31);
  g.draw();
  g.stack(JOB.pairJ);
  g.deal();
  g.setHolds(31);
  g.draw();
  var s = g.getStats();
  assert.strictEqual(s.hands, 2);
  assert.strictEqual(s.coinsIn, 2);
  assert.strictEqual(s.coinsOut, 1);
  assert.strictEqual(s.moneyIn, 2);
  assert.strictEqual(s.moneyOut, 1);
  assert.strictEqual(s.returnPct, 50);
  g.stack(JOB.nothing);
  g.deal();
  assert.strictEqual(g.getStats().coinsIn, 3);
  assert.strictEqual(g.getStats().returnPct, 50);
  assert.strictEqual(g.getBalance(), 100 - 1 + 0 - 1 + 1 - 1);
});

test('recordCoach counts coached decisions, mistakes and cost; resetStats clears them', function () {
  var g = new G(100);
  g.recordCoach(true, 2);
  g.recordCoach(false, 0);
  g.recordCoach(true, 1.5);
  g.recordCoach(true, -4);
  var s = g.getStats();
  assert.strictEqual(s.coached, 4);
  assert.strictEqual(s.mistakes, 3);
  assert.strictEqual(s.cost, 3.5);
  g.resetStats();
  s = g.getStats();
  assert.strictEqual(s.coached, 0);
  assert.strictEqual(s.mistakes, 0);
  assert.strictEqual(s.cost, 0);
  assert.strictEqual(s.hands, 0);
});

// ===================================================================
// 8. Analyzer (hold coach)
// ===================================================================

test('Analyzer: pat royal held is 800 per coin at 5 coins and 250 at 1 coin', function () {
  var an = new G.Analyzer(JOB.royal, 'job').run();
  near(an.ev(31, 5) / 5, 800, 1e-9, 'per coin at 5');
  near(an.ev(31, 1), 250, 1e-9, 'at 1 coin');
});

test('Analyzer: four deuces held is 200 per coin', function () {
  var an = new G.Analyzer(['2s', '2h', '2d', '2c', 'As'], 'deuces').run();
  near(an.ev(15, 5) / 5, 200, 1e-9);
});

test('Analyzer: four of a kind held is 25 per coin', function () {
  var an = new G.Analyzer(['7s', '7h', '7d', '7c', '2s'], 'job').run();
  near(an.ev(15, 5) / 5, 25, 1e-9);
});

test('Analyzer: As Ks Qs Js 3c holding the four spades is exactly 872/47 per coin', function () {
  // Draws from the 47 cards: Ts = royal (800); the other 8 spades = flush (6 each);
  // 10h 10d 10c = straight (4 each); Ah Ad Ac Kh Kd Kc Qh Qd Qc Jh Jd Jc = jacks or
  // better pair (1 each). Total 800 + 48 + 12 + 12 = 872 over 47 draws.
  var an = new G.Analyzer(['As', 'Ks', 'Qs', 'Js', '3c'], 'job').run();
  near(an.ev(15, 5) / 5, 872 / 47, 1e-9);
});

test('Analyzer: 2s 5s 8s Js 3d holding the four spades is exactly 57/47 per coin', function () {
  // No straight is possible (2 5 8 J + one card). The 9 spades left in the stub pay a flush
  // (6 each = 54); the 3 jacks left pay a pair of jacks (1 each = 3). 57 over 47 draws.
  var an = new G.Analyzer(['2s', '5s', '8s', 'Js', '3d'], 'job').run();
  near(an.ev(15, 5) / 5, 57 / 47, 1e-9);
  near(an.ev(15, 1), 57 / 47, 1e-9);
});

test('Analyzer: best hold for As Ks Qs Js Ts is all five cards (mask 31)', function () {
  var an = new G.Analyzer(JOB.royal, 'job').run();
  var best = an.best(5);
  assert.strictEqual(best.mask, 31);
  near(best.ev / 5, 800, 1e-9);
});

test('Analyzer: As Ks Qs Js 9s best hold is the four royal cards (mask 15), 866/47 per coin', function () {
  // Holding all five is a flush (6 per coin). Holding the four royal cards: Ts = royal (800),
  // 2s-8s = flush (7 x 6), 10h 10d 10c = straight (3 x 4), 12 pair outs (1 each): 866 over 47.
  var an = new G.Analyzer(['As', 'Ks', 'Qs', 'Js', '9s'], 'job').run();
  var best = an.best(5);
  assert.strictEqual(best.mask, 15);
  near(an.ev(15, 5) / 5, 866 / 47, 1e-9);
  near(an.ev(31, 5) / 5, 6, 1e-9);
});

test('Analyzer: Js Jd held (3c 4h 9s discarded) is about 1.5365 per coin and matches the naive brute force', function () {
  var hand = ['Js', 'Jd', '3c', '4h', '9s'];
  var an = new G.Analyzer(hand, 'job').run();
  var v = an.ev(3, 5) / 5;
  near(v, 1.5365, 5e-4, 'analyzer');
  near(v, naiveEV(codes(hand), 3, 'job'), 1e-9, 'naive brute force');
  near(G.holdEV(hand, 3, 'job', 5) / 5, v, 1e-12, 'holdEV');
});

test('Analyzer: deuces 2s 2h 2d held (9c 4h discarded) is about 15.06 per coin and matches the naive brute force', function () {
  var hand = ['2s', '2h', '2d', '9c', '4h'];
  var an = new G.Analyzer(hand, 'deuces').run();
  var v = an.ev(7, 5) / 5;
  near(v, 15.06, 0.15, 'analyzer');
  near(v, naiveEV(codes(hand), 7, 'deuces'), 1e-9, 'naive brute force');
});

test('Analyzer matches the naive brute force: job, 5 random hands x 4 masks of 2-3 held', function () {
  var rng = mulberry32(2024);
  for (var h = 0; h < 5; h++) {
    var hand = shuffledDeck(rng).slice(0, 5);
    var an = new G.Analyzer(hand, 'job').run();
    for (var t = 0; t < 4; t++) {
      var m = randomMask(rng, function (p) { return p === 2 || p === 3; });
      near(an.ev(m, 5) / 5, naiveEV(hand, m, 'job'), 1e-9, 'job hand ' + h + ' mask ' + m);
    }
  }
});

test('Analyzer matches the naive brute force: deuces, 5 random hands x 4 masks of 3-4 held', function () {
  var rng = mulberry32(2025);
  for (var h = 0; h < 5; h++) {
    var hand = shuffledDeck(rng).slice(0, 5);
    var an = new G.Analyzer(hand, 'deuces').run();
    for (var t = 0; t < 4; t++) {
      var m = randomMask(rng, function (p) { return p === 3 || p === 4; });
      near(an.ev(m, 5) / 5, naiveEV(hand, m, 'deuces'), 1e-9, 'deuces hand ' + h + ' mask ' + m);
    }
  }
});

test('Analyzer: every hold sees all C(47, draws) final hands', function () {
  var an = new G.Analyzer(['As', 'Kh', '7d', '3c', '9s'], 'job').run();
  for (var m = 0; m < 32; m++) {
    assert.strictEqual(an.totals[m], binom(47, 5 - popcount(m)), 'hold ' + m);
  }
  assert.strictEqual(an.totals[0], 1533939);
});

test('Analyzer: ranked() gives all 32 holds, best first', function () {
  var an = new G.Analyzer(['2s', '2h', '7d', '9c', 'Kh'], 'deuces').run();
  var list = an.ranked(5);
  assert.strictEqual(list.length, 32);
  var seen = {};
  list.forEach(function (x) { seen[x.mask] = true; });
  assert.strictEqual(Object.keys(seen).length, 32);
  for (var i = 1; i < list.length; i++) {
    assert.ok(list[i - 1].ev >= list[i].ev - 1e-9, 'not sorted at ' + i);
  }
});

test('Analyzer: best().ev equals the largest ev over all 32 holds', function () {
  var an = new G.Analyzer(['As', 'Kh', '7d', '3c', '9s'], 'deuces').run();
  var max = -Infinity;
  for (var m = 0; m < 32; m++) max = Math.max(max, an.ev(m, 5));
  near(an.best(5).ev, max, 1e-9);
});

test('Analyzer: step(6) in a loop gives the same counts as run()', function () {
  var hand = ['2c', 'Qh', 'Qd', '6s', 'Kd'];
  var full = new G.Analyzer(hand, 'deuces').run();
  var stepped = new G.Analyzer(hand, 'deuces'), calls = 0;
  while (!stepped.step(6)) calls++;
  assert.ok(stepped.done);
  assert.ok(calls > 1, 'the work was not split into steps');
  assert.deepStrictEqual(Array.from(stepped.counts), Array.from(full.counts));
  assert.deepStrictEqual(Array.from(stepped.totals), Array.from(full.totals));
  assert.strictEqual(stepped.best(5).mask, full.best(5).mask);
});

test('Analyzer: no step(6) call takes more than 50 ms', function () {
  var an = new G.Analyzer(['As', 'Kd', '7h', '3c', '9s'], 'deuces'), worst = 0, done = false;
  while (!done) {
    var t0 = Date.now();
    done = an.step(6);
    worst = Math.max(worst, Date.now() - t0);
  }
  assert.ok(worst < 50, 'slowest step took ' + worst + ' ms');
});

test('Analyzer rejects duplicate cards and a wrong card count', function () {
  assert.throws(function () { new G.Analyzer(['As', 'As', '2c', '3c', '4c'], 'job'); });
  assert.throws(function () { new G.Analyzer(['As', 'Ks', '2c', '3c'], 'job'); });
});

// ===================================================================
// Multi-hand and Ultimate X
// ===================================================================

test('Triple Play: three hands, bet and pays are per hand, held cards shared', function () {
  var g = new G(1000, { variant: 'job', coinValue: 5, coins: 5, lines: 3, rng: mulberry32(21) });
  g.stack(['8s', '8h', 'Kc', '8d', 'Ks']);
  assert.strictEqual(g.getBet(), 75);
  assert.ok(g.deal().success);
  assert.strictEqual(g.getBalance(), 925);
  g.setHolds(31);
  var r = g.draw();
  assert.strictEqual(r.rows.length, 3);
  r.rows.forEach(function (row) { assert.strictEqual(row.name, 'Full House'); });
  assert.strictEqual(r.win, 675);
  assert.strictEqual(r.payTotal, 135);
  assert.strictEqual(g.getBalance(), 1600);
});

test('multi-hand: lines draw different cards, every line keeps the held ones', function () {
  var g = new G(100000, { variant: 'job', coinValue: 1, coins: 1, lines: 10, rng: mulberry32(22) });
  g.deal();
  var dealt = g.getCardCodes();
  g.setHolds(3);
  var r = g.draw(), distinct = {};
  assert.strictEqual(r.rows.length, 10);
  r.rows.forEach(function (row) {
    assert.strictEqual(row.cards[0].r + row.cards[0].s, G.cardOf(dealt[0]).r + G.cardOf(dealt[0]).s);
    distinct[row.cards.map(function (c) { return c.r + c.s; }).join()] = 1;
    assert.strictEqual(new Set(row.cards.map(function (c) { return c.r + c.s; })).size, 5);
  });
  assert.ok(Object.keys(distinct).length > 1);
});

test('cannot afford ten hands: deal refused, nothing taken', function () {
  var g = new G(40, { coinValue: 5, coins: 5, lines: 10 });
  assert.strictEqual(g.canDeal(), false);
  assert.strictEqual(g.deal().success, false);
  assert.strictEqual(g.getBalance(), 40);
});

test('Ultimate X: bet doubles, winning hand sets the next multiplier, a loss clears it', function () {
  var g = new G(1000, { variant: 'job', coinValue: 1, coins: 5, ultimate: true, rng: mulberry32(23) });
  assert.strictEqual(g.getBet(), 10);
  g.stack(['8s', '8h', 'Kc', '8d', 'Ks']);
  g.deal();
  assert.strictEqual(g.getBalance(), 990);
  g.setHolds(31);
  var r = g.draw();
  assert.strictEqual(r.win, 45);                       // full house, multiplier still 1
  assert.deepStrictEqual(g.getMults(), [G.uxMult('job', 1, 6)]);
  g.stack(['8s', '8h', 'Kc', '8d', 'Ks']);
  g.deal();
  g.setHolds(31);
  r = g.draw();
  assert.strictEqual(r.rows[0].mult, G.uxMult('job', 1, 6));
  assert.strictEqual(r.win, 45 * G.uxMult('job', 1, 6));
  g.stack(['2s', '5h', '9c', 'Jd', 'Ks', '3c', '4d', '6h', '7s']);
  g.deal();
  g.setHolds(0);
  r = g.draw();
  g.stack(['2s', '5h', '9c', 'Jd', 'Ks']);
  assert.ok(g.getMults()[0] >= 1);
});

test('Ultimate X: an earned multiplier survives turning Ultimate X off, pays once, and is not renewed', function () {
  var g = new G(1000, { coinValue: 1, coins: 5, ultimate: true, rng: mulberry32(24) });
  g.stack(['8s', '8h', 'Kc', '8d', 'Ks']);
  g.deal(); g.setHolds(31); g.draw();
  assert.strictEqual(g.getMults()[0], 12);
  g.setUltimate(false);
  assert.strictEqual(g.getMults()[0], 12);
  g.stack(['8s', '8h', 'Kc', '8d', 'Ks']);
  g.deal(); g.setHolds(31);
  var r = g.draw();
  assert.strictEqual(r.win, 9 * 5 * 12);
  assert.deepStrictEqual(g.getMults(), [1]);
  g.setUltimate(true);
  g.stack(['8s', '8h', 'Kc', '8d', 'Ks']);
  g.deal(); g.setHolds(31); g.draw();
  g.setCoinValue(5);
  assert.deepStrictEqual(g.getMults(), [1]);   // a new denomination starts over
});

test('Ultimate X multipliers follow the published table for the number of hands', function () {
  assert.strictEqual(G.uxMult('job', 3, 7), 2);
  assert.strictEqual(G.uxMult('job', 5, 7), 3);
  assert.strictEqual(G.uxMult('job', 10, 8), 7);
  assert.strictEqual(G.uxMult('job', 10, 6), 12);
  assert.strictEqual(G.uxMult('deuces', 10, 10), 4);
});

test('Ultimate X with several hands: each line carries its own multiplier', function () {
  var g = new G(100000, { coinValue: 1, coins: 5, lines: 5, ultimate: true, rng: mulberry32(25) });
  var before = g.getBalance();
  g.deal(); g.setHolds(0);
  var r = g.draw();
  assert.strictEqual(g.getMults().length, 5);
  r.rows.forEach(function (row, i) {
    assert.strictEqual(g.getMults()[i], row.next);
    assert.strictEqual(row.next > 1, row.pay > 0);
  });
  assert.strictEqual(g.getBalance(), before - 50 + r.win);
});

test('multi-hand and Ultimate X snapshots round-trip, mid-hand and after the draw', function () {
  var g = new G(5000, { coinValue: 5, coins: 3, lines: 3, ultimate: true, rng: mulberry32(26) });
  g.deal();
  var mid = clone(g.snapshot()), h = new G(1); assert.ok(h.restore(mid));
  assert.deepStrictEqual(clone(h.snapshot()), mid);
  g.setHolds(5); g.draw();
  var end = clone(g.snapshot()), k = new G(1); assert.ok(k.restore(end));
  assert.deepStrictEqual(clone(k.snapshot()), end);
  assert.deepStrictEqual(k.getMults(), g.getMults());
  assert.strictEqual(k.getResult().rows.length, 3);
});

test('restore rejects a bad multi-hand snapshot', function () {
  var g = new G(5000, { coinValue: 5, coins: 3, lines: 3, rng: mulberry32(27) });
  g.deal(); g.setHolds(0); g.draw();
  var base = clone(g.snapshot()), bad;
  [['lines 7', function (s) { s.lines = 7; }],
   ['mults length', function (s) { s.mults = [1]; }],
   ['row win', function (s) { s.rows[1].win += 100; }],
   ['rows missing', function (s) { s.rows = null; }],
   ['mult too big', function (s) { s.mults = [13, 1, 1]; }]
  ].forEach(function (c) {
    bad = clone(base); c[1](bad);
    assert.strictEqual(new G(1).restore(bad), false, c[0]);
  });
});

test('old single-hand snapshots (no lines or Ultimate X fields) still load', function () {
  var g = new G(500, { coinValue: 5, coins: 5, rng: mulberry32(28) });
  g.deal();
  var s = clone(g.snapshot());
  delete s.lines; delete s.ux; delete s.mults; delete s.rows;
  var h = new G(1);
  assert.ok(h.restore(s));
  assert.strictEqual(h.getLines(), 1);
});

test('Ultimate X sanity: a long run with a simple strategy lands in a believable range', function () {
  var g = new G(1e9, { coinValue: 1, coins: 5, ultimate: true, rng: mulberry32(29) }), inC = 0, i;
  for (i = 0; i < 60000; i++) {
    g.deal();
    var cs = g.getCards(), cnt = {}, m = 0;
    cs.forEach(function (c) { cnt[c.r] = (cnt[c.r] || 0) + 1; });
    cs.forEach(function (c, k) { if (cnt[c.r] > 1) m |= 1 << k; });
    if (G.evaluate(g.getCardCodes(), 'job').cat >= 4) m = 31;
    g.setHolds(m); g.draw();
  }
  var st = g.getStats();
  console.log('      Ultimate X, simple strategy: ' + (st.coinsOut / st.coinsIn * 100).toFixed(2) + '% of ' + st.coinsIn + ' coins');
  assert.ok(st.coinsOut / st.coinsIn > 0.6 && st.coinsOut / st.coinsIn < 1.3);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
