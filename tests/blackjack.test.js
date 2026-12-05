/* Blackjack rules tests. Run from the repo root:  node tests/blackjack.test.js */
'use strict';

var assert = require('node:assert');
var path = require('node:path');

global.self = global;
require(path.join(__dirname, '..', 'blackjack-engine.js'));

var BlackjackGame = global.BlackjackGame;
var Strategy = global.BlackjackStrategy;
var score = global.BlackjackScore;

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

function cards(list) { return list.map(function (r) { return { r: r, s: 'S' }; }); }

/**
 * One seat, $100 bet, cards in dealing order: player, dealer up, player,
 * dealer hole, then whatever is drawn afterwards.
 */
function start(stack, bets) {
  var g = new BlackjackGame(1000);
  bets = bets || [100];
  bets.forEach(function (b, i) { if (b) assert.ok(g.placeBet(i, b).success); });
  g.stack(stack);
  assert.ok(g.deal().success);
  return g;
}
function ready(stack, bets) {
  var g = start(stack, bets);
  assert.strictEqual(g.getPhase(), 'peek');
  g.peek();
  return g;
}

// ------------------------------------------------------------------
test('score: soft and hard totals', function () {
  assert.deepStrictEqual(score(cards(['A', '6'])), { total: 17, soft: true, bust: false });
  assert.deepStrictEqual(score(cards(['A', '6', '10'])), { total: 17, soft: false, bust: false });
  assert.deepStrictEqual(score(cards(['A', 'A', '9'])), { total: 21, soft: true, bust: false });
  assert.deepStrictEqual(score(cards(['K', 'Q', '2'])), { total: 22, soft: false, bust: true });
});

test('shoe: six decks, every card present', function () {
  var g = new BlackjackGame(1000);
  var st = g.getState();
  assert.strictEqual(st.shoe, 312);
  assert.strictEqual(st.shoeSize, 312);
  var counts = {};
  g._shoe.forEach(function (c) { counts[c.r + c.s] = (counts[c.r + c.s] || 0) + 1; });
  assert.strictEqual(Object.keys(counts).length, 52);
  Object.keys(counts).forEach(function (k) { assert.strictEqual(counts[k], 6); });
});

test('betting: bets leave the balance, undo and clear give them back', function () {
  var g = new BlackjackGame(1000);
  assert.ok(g.placeBet(0, 25).success);
  assert.ok(g.placeBet(0, 25).success);
  assert.ok(g.placeBet(2, 100).success);
  assert.strictEqual(g.getBalance(), 850);
  assert.deepStrictEqual(g.getState().bets, [50, 0, 100]);
  assert.strictEqual(g.undoLastBet().refund, 100);
  assert.strictEqual(g.getBalance(), 950);
  assert.strictEqual(g.clearBets().refund, 50);
  assert.strictEqual(g.getBalance(), 1000);
  assert.strictEqual(g.undoLastBet().success, false);
});

test('betting: refuses bad amounts, more than the balance, and an empty deal', function () {
  var g = new BlackjackGame(100);
  assert.strictEqual(g.placeBet(0, 2.5).success, false);
  assert.strictEqual(g.placeBet(0, 0).success, false);
  assert.strictEqual(g.placeBet(0, 3).success, false, 'below the minimum');
  assert.strictEqual(g.placeBet(5, 25).success, false);
  assert.strictEqual(g.placeBet(0, 125).success, false);
  assert.strictEqual(g.deal().success, false);
  assert.strictEqual(g.getBalance(), 100);
});

test('deal: two cards each, dealer hole card stays hidden', function () {
  var g = start(['10', '9', '8', '7']);
  var st = g.getState();
  assert.strictEqual(st.hands.length, 1);
  assert.deepStrictEqual(st.hands[0].cards.map(function (c) { return c.r; }), ['10', '8']);
  assert.strictEqual(st.dealer.cards[0].r, '9');
  assert.strictEqual(st.dealer.cards[1].hidden, true);
  assert.strictEqual(st.dealer.cards[1].r, undefined, 'hole card rank must not leak');
  assert.strictEqual(st.dealer.total, 9);
  assert.strictEqual(g.getBalance(), 900);
});

test('player wins even money on a higher total', function () {
  var g = ready(['10', '9', '10', '8']); // 20 v 17
  assert.ok(g.stand().success);
  assert.strictEqual(g.getPhase(), 'dealer');
  var r = g.playDealer();
  assert.strictEqual(r.type, 'settle');
  assert.strictEqual(g.getState().hands[0].result, 'win');
  assert.strictEqual(g.getBalance(), 1100);
  assert.strictEqual(g.getState().roundNet, 100);
});

test('push returns the bet; lower total loses', function () {
  var g = ready(['10', '10', '8', '8']); // 18 v 18
  g.stand(); g.playDealer();
  assert.strictEqual(g.getState().hands[0].result, 'push');
  assert.strictEqual(g.getBalance(), 1000);

  g = ready(['10', '10', '7', '9']); // 17 v 19
  g.stand(); g.playDealer();
  assert.strictEqual(g.getState().hands[0].result, 'lose');
  assert.strictEqual(g.getBalance(), 900);
  assert.strictEqual(g.getState().roundNet, -100);
});

test('blackjack pays 3 to 2', function () {
  var g = ready(['A', '9', 'K', '7']);
  var st = g.getState();
  assert.strictEqual(st.hands[0].result, 'blackjack');
  assert.strictEqual(g.getBalance(), 1150);
  assert.strictEqual(g.getPhase(), 'dealer');
  g.playDealer();
  assert.strictEqual(g.getState().dealer.cards.length, 2, 'dealer does not draw with nobody left');
  assert.strictEqual(g.getState().roundNet, 150);
});

test('blackjack on a $5 bet pays $7.50', function () {
  var g = new BlackjackGame(100);
  g.placeBet(0, 5);
  g.stack(['A', '9', 'K', '7']);
  g.deal(); g.peek();
  assert.strictEqual(g.getBalance(), 107.5);
});

test('dealer blackjack under a ten: hands lose at once, player blackjack pushes', function () {
  // p0, p1, dealer up, p0, p1, dealer hole
  var g = start(['10', 'A', 'K', '9', 'Q', 'A'], [100, 100]);
  assert.strictEqual(g.getPhase(), 'peek', 'no insurance offer under a ten');
  var r = g.peek();
  assert.strictEqual(r.dealerBlackjack, true);
  var st = g.getState();
  assert.strictEqual(st.phase, 'done');
  assert.strictEqual(st.dealer.hidden, false);
  assert.strictEqual(st.dealer.blackjack, true);
  assert.strictEqual(st.hands[0].result, 'lose');
  assert.strictEqual(st.hands[1].result, 'push');
  assert.strictEqual(g.getBalance(), 900);
});

test('insurance: offered on an ace, pays 2 to 1 when the dealer has blackjack', function () {
  var g = start(['10', 'A', '9', 'K']);
  assert.strictEqual(g.getPhase(), 'insurance');
  assert.ok(g.insurance(true).success);
  assert.strictEqual(g.getBalance(), 850);
  g.peek();
  var st = g.getState();
  assert.strictEqual(st.hands[0].result, 'lose');
  assert.strictEqual(st.hands[0].insuranceResult, 'win');
  assert.strictEqual(g.getBalance(), 1000, 'insured hand breaks even');
  assert.strictEqual(st.roundNet, 0);
});

test('insurance: lost when the dealer has no blackjack, play goes on', function () {
  var g = start(['10', 'A', '9', '6']);
  g.insurance(true);
  var r = g.peek();
  assert.strictEqual(r.dealerBlackjack, false);
  assert.strictEqual(g.getPhase(), 'player');
  assert.strictEqual(g.getState().hands[0].insuranceResult, 'lose');
  g.stand(); g.playDealer(); // dealer has soft 17 and stands; 19 wins
  assert.strictEqual(g.getBalance(), 1050);
});

test('insurance: per-hand choice, and declining costs nothing', function () {
  var g = start(['10', '9', 'A', '9', '9', 'K'], [100, 100]);
  g.insurance([false, true]);
  assert.strictEqual(g.getBalance(), 750);
  g.peek();
  var st = g.getState();
  assert.strictEqual(st.hands[0].insurance, 0);
  assert.strictEqual(st.hands[1].insuranceResult, 'win');
  assert.strictEqual(g.getBalance(), 900); // hand 0 lost 100, hand 1 broke even
});

test('even money: a blackjack against an ace is paid 1 to 1 whatever the dealer has', function () {
  var g = start(['A', 'A', 'K', 'K']);
  g.insurance(true);
  assert.strictEqual(g.getBalance(), 1100);
  g.peek();
  assert.strictEqual(g.getState().hands[0].result, 'even');
  assert.strictEqual(g.getBalance(), 1100);

  g = start(['A', 'A', 'K', '5']);
  g.insurance(true);
  g.peek();
  g.playDealer();
  assert.strictEqual(g.getBalance(), 1100);
});

test('blackjack against an ace without even money pushes a dealer blackjack', function () {
  var g = start(['A', 'A', 'K', 'K']);
  g.insurance(false);
  g.peek();
  assert.strictEqual(g.getState().hands[0].result, 'push');
  assert.strictEqual(g.getBalance(), 1000);
});

test('hit: bust loses at once and the dealer does not draw', function () {
  var g = ready(['10', '6', '6', '10', 'K']);
  var r = g.hit();
  assert.strictEqual(r.bust, true);
  assert.strictEqual(g.getState().hands[0].result, 'bust');
  assert.strictEqual(g.getPhase(), 'dealer');
  g.playDealer();
  assert.strictEqual(g.getState().dealer.cards.length, 2);
  assert.strictEqual(g.getBalance(), 900);
});

test('hit to 21 stands automatically', function () {
  var g = ready(['5', '10', '6', '7', 'K']);
  g.hit();
  assert.strictEqual(g.getPhase(), 'dealer');
  g.playDealer();
  assert.strictEqual(g.getState().hands[0].result, 'win');
});

test('dealer draws to 17 and stands on soft 17', function () {
  var g = ready(['10', '6', '8', '5', '4', '9']); // dealer 6,5 then 4 (15) then 9 -> 24
  g.stand();
  g.playDealer();
  var st = g.getState();
  assert.strictEqual(st.dealer.cards.length, 4);
  assert.strictEqual(st.dealer.bust, true);
  assert.strictEqual(st.hands[0].result, 'win');

  g = ready(['10', '6', '8', 'A', '10']); // dealer soft 17 stands; the 10 is never drawn
  g.stand();
  g.playDealer();
  st = g.getState();
  assert.strictEqual(st.dealer.cards.length, 2);
  assert.strictEqual(st.dealer.total, 17);
  assert.strictEqual(st.hands[0].result, 'win');
});

test('dealerStep goes one action at a time: reveal, draw, settle', function () {
  var g = ready(['10', '6', '9', '5', '8']);
  g.stand();
  assert.strictEqual(g.dealerStep().type, 'reveal');
  assert.strictEqual(g.getState().dealer.hidden, false);
  assert.strictEqual(g.dealerStep().type, 'draw');
  assert.strictEqual(g.dealerStep().type, 'settle');
  assert.strictEqual(g.getPhase(), 'done');
  assert.strictEqual(g.getState().hands[0].result, 'push');
});

test('double: one card, doubled bet, pays double', function () {
  var g = ready(['6', '6', '5', '10', '10']); // 11 v 16, draws 10 -> 21
  var o = g.getOptions();
  assert.strictEqual(o.double, true);
  assert.ok(g.double().success);
  assert.strictEqual(g.getBalance(), 800);
  assert.strictEqual(g.getPhase(), 'dealer');
  g.stack(['K']);
  g.playDealer(); // dealer 16 + K busts
  assert.strictEqual(g.getBalance(), 1200);
  assert.strictEqual(g.getState().hands[0].bet, 200);
});

test('double: refused after a hit and without the credit', function () {
  var g = ready(['2', '6', '3', '10', '4']);
  g.hit();
  assert.strictEqual(g.getOptions().double, false);
  assert.strictEqual(g.double().success, false);

  g = new BlackjackGame(150);
  g.placeBet(0, 100);
  g.stack(['6', '6', '5', '10']);
  g.deal(); g.peek();
  assert.strictEqual(g.getOptions().double, false);
  assert.strictEqual(g.double().success, false);
  assert.strictEqual(g.getBalance(), 50);
});

test('split: two hands, a second bet, each played in turn', function () {
  // 8,8 v 6,10; first hand gets 3 (11), second gets its card when its turn comes
  var g = ready(['8', '6', '8', '10', '3', '10', 'K', '9']);
  assert.strictEqual(g.getOptions().split, true);
  assert.ok(g.split().success);
  assert.strictEqual(g.getBalance(), 800);
  var st = g.getState();
  assert.strictEqual(st.hands.length, 2);
  assert.strictEqual(st.active, 0);
  assert.deepStrictEqual(st.hands[0].cards.map(function (c) { return c.r; }), ['8', '3']);
  assert.strictEqual(st.hands[1].cards.length, 1, 'second hand waits for its card');
  assert.strictEqual(g.getOptions().surrender, false, 'no surrender after a split');
  assert.strictEqual(g.getOptions().double, true, 'double after split is allowed');

  g.double();                       // 11 + 10 = 21, $200 on it
  st = g.getState();
  assert.strictEqual(st.active, 1);
  assert.deepStrictEqual(st.hands[1].cards.map(function (c) { return c.r; }), ['8', 'K']);
  g.stand();                        // 18
  g.playDealer();                   // dealer 16 + 9 = 25
  st = g.getState();
  assert.strictEqual(st.hands[0].result, 'win');
  assert.strictEqual(st.hands[1].result, 'win');
  assert.strictEqual(g.getBalance(), 1300);
  assert.strictEqual(st.roundNet, 300);
});

test('split: re-split up to four hands, then no more', function () {
  var g = ready(['8', '6', '8', '10', '8', '8', '8']);
  g.split();                        // hands: [8,8] [8]
  assert.strictEqual(g.getOptions().split, true);
  g.split();                        // [8,8] [8] [8]
  g.split();                        // [8,8] [8] [8] [8]
  var st = g.getState();
  assert.strictEqual(st.hands.length, 4);
  assert.strictEqual(g.getOptions().split, false);
  assert.ok(/4 hands/.test(g.getOptions().why.split));
  assert.strictEqual(g.split().success, false);
  assert.strictEqual(g.getBalance(), 600);
});

test('split: any two ten-value cards may be split', function () {
  var g = ready(['K', '6', '10', '10', '5', '5']);
  assert.strictEqual(g.getOptions().split, true);
  g.split();
  assert.strictEqual(g.getState().hands.length, 2);
});

test('split aces: one card each, no blackjack bonus, no re-split', function () {
  var g = ready(['A', '6', 'A', '10', 'K', 'A', '5']);
  g.split();
  var st = g.getState();
  assert.strictEqual(st.phase, 'dealer', 'both aces are finished');
  assert.deepStrictEqual(st.hands[0].cards.map(function (c) { return c.r; }), ['A', 'K']);
  assert.deepStrictEqual(st.hands[1].cards.map(function (c) { return c.r; }), ['A', 'A']);
  assert.strictEqual(st.hands[0].blackjack, false);
  g.playDealer();                   // dealer 16 + 5 = 21
  st = g.getState();
  assert.strictEqual(st.hands[0].result, 'push', '21 from a split is not a blackjack');
  assert.strictEqual(st.hands[1].result, 'lose');
  assert.strictEqual(g.getBalance(), 900);
});

test('split: 21 on a split hand stands by itself and pays even money', function () {
  var g = ready(['10', '6', '10', '10', 'A', '7', '9']);
  g.split();                        // first hand 10,A = 21 -> auto, second gets 7
  var st = g.getState();
  assert.strictEqual(st.active, 1);
  assert.strictEqual(st.hands[0].result, null);
  g.stand();
  g.playDealer();                   // dealer 16 + 9 busts
  assert.strictEqual(g.getBalance(), 1200);
});

test('split: refused without the credit for a second bet', function () {
  var g = new BlackjackGame(150);
  g.placeBet(0, 100);
  g.stack(['8', '6', '8', '10']);
  g.deal(); g.peek();
  assert.strictEqual(g.getOptions().split, false);
  assert.ok(/credit/.test(g.getOptions().why.split));
});

test('surrender: half the bet back, only on the first two cards', function () {
  var g = ready(['10', '10', '6', '9']);
  assert.strictEqual(g.getOptions().surrender, true);
  assert.ok(g.surrender().success);
  assert.strictEqual(g.getBalance(), 950);
  g.playDealer();
  assert.strictEqual(g.getState().hands[0].result, 'surrender');
  assert.strictEqual(g.getState().roundNet, -50);

  g = ready(['2', '10', '3', '9', '4']);
  g.hit();
  assert.strictEqual(g.getOptions().surrender, false);
  assert.strictEqual(g.surrender().success, false);
});

test('three seats play left to right against one dealer hand', function () {
  // p0 p1 p2 d | p0 p1 p2 d
  var g = start(['10', '9', '5', '7', '10', '9', '6', '10', '10'], [100, 50, 25]);
  g.peek();
  var st = g.getState();
  assert.strictEqual(st.hands.length, 3);
  assert.strictEqual(st.active, 0);
  g.stand();                        // 20
  assert.strictEqual(g.getState().active, 1);
  g.stand();                        // 18
  assert.strictEqual(g.getState().active, 2);
  g.hit();                          // 11 + 10 = 21
  g.playDealer();                   // dealer 17
  st = g.getState();
  assert.deepStrictEqual(st.hands.map(function (h) { return h.result; }), ['win', 'win', 'win']);
  assert.strictEqual(g.getBalance(), 1000 + 175);
});

test('a skipped seat is not dealt in', function () {
  var g = start(['10', '9', '7', '10', '8', '10'], [100, 0, 100]);
  var st = g.getState();
  assert.deepStrictEqual(st.hands.map(function (h) { return h.seat; }), [0, 2]);
});

test('after a round: cards stay up, the next bet clears them, repeat restores the bets', function () {
  var g = ready(['10', '9', '10', '8']);
  g.stand(); g.playDealer();
  assert.strictEqual(g.getPhase(), 'done');
  assert.strictEqual(g.getState().hands.length, 1);
  assert.ok(g.repeatBets().success);
  assert.strictEqual(g.getPhase(), 'betting');
  assert.strictEqual(g.getState().hands.length, 0);
  assert.deepStrictEqual(g.getState().bets, [100, 0, 0]);
  assert.strictEqual(g.repeatBets().success, false, 'not on top of bets already down');
});

test('no actions out of turn', function () {
  var g = new BlackjackGame(1000);
  assert.strictEqual(g.hit().success, false);
  assert.strictEqual(g.stand().success, false);
  assert.strictEqual(g.dealerStep().success, false);
  assert.strictEqual(g.insurance(true).success, false);
  g.placeBet(0, 100);
  g.stack(['10', '9', '10', '8']);
  g.deal();
  assert.strictEqual(g.placeBet(0, 25).success, false);
  assert.strictEqual(g.clearBets().success, false);
  assert.strictEqual(g.hit().success, false, 'not before the peek');
});

test('shoe is reshuffled once the cut card is reached, never mid-hand', function () {
  var g = new BlackjackGame(100000);
  var shuffles = 0, rounds = 0;
  while (rounds < 400) {
    g.placeBet(0, 5); g.placeBet(1, 5); g.placeBet(2, 5);
    var before = g.getState().shoe;
    var d = g.deal();
    if (d.shuffled) { shuffles++; assert.ok(before <= 78, 'shuffled early at ' + before); }
    else assert.ok(before > 78, 'played past the cut card at ' + before);
    if (g.getPhase() === 'insurance') g.insurance(false);
    g.peek();
    while (g.getPhase() === 'player') g.stand();
    g.playDealer();
    assert.strictEqual(g.getPhase(), 'done');
    rounds++;
  }
  assert.ok(shuffles >= 5, 'expected several shuffles, saw ' + shuffles);
});

test('decks: 1, 2, 4, 6 or 8, each a full set of cards, changed only between hands', function () {
  var g = new BlackjackGame(1000);
  [1, 2, 4, 8, 6].forEach(function (n) {
    assert.ok(g.setDecks(n).success);
    var counts = {};
    g._shoe.forEach(function (c) { counts[c.r + c.s] = (counts[c.r + c.s] || 0) + 1; });
    assert.strictEqual(g.getState().shoe, 52 * n);
    assert.strictEqual(g.getState().shoeSize, 52 * n);
    assert.strictEqual(Object.keys(counts).length, 52);
    Object.keys(counts).forEach(function (k) { assert.strictEqual(counts[k], n); });
  });
  assert.strictEqual(g.setDecks(3).success, false);
  g.placeBet(0, 100);
  g.stack(['10', '9', '10', '8']);
  g.deal();
  assert.strictEqual(g.setDecks(1).success, false, 'not in the middle of a hand');
  assert.strictEqual(g.getState().shoeSize, 312);
});

test('single deck: shuffled about halfway, and never deals a card that is already out', function () {
  var seed = 99;
  function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }
  var g = new BlackjackGame(10000000, { randomFn: rnd, decks: 1 });
  assert.strictEqual(g.getState().shoe, 52);
  var shuffles = 0;
  for (var n = 0; n < 3000; n++) {
    g.placeBet(0, 5); g.placeBet(1, 5); g.placeBet(2, 5);
    var before = g.getState().shoe;
    var d = g.deal();
    if (d.shuffled) { shuffles++; assert.ok(before <= 26); } else assert.ok(before > 26);
    if (g.getPhase() === 'insurance') g.insurance(false);
    g.peek();
    var guard = 0;
    while (g.getPhase() === 'player') {
      assert.ok(++guard < 200);
      var o = g.getOptions();
      if (o.split) g.split();                       // split everything: burns the most cards
      else if (g.getState().hands[g.getState().active].total < 17) g.hit();
      else g.stand();
    }
    g.playDealer();
    // one deck: no card can be on the table twice
    var seen = {};
    g._hands.forEach(function (h) { h.cards.forEach(function (c) { seen[c.r + c.s] = (seen[c.r + c.s] || 0) + 1; }); });
    g._dealer.cards.forEach(function (c) { seen[c.r + c.s] = (seen[c.r + c.s] || 0) + 1; });
    Object.keys(seen).forEach(function (k) { assert.strictEqual(seen[k], 1, k + ' dealt twice in round ' + n); });
  }
  assert.ok(shuffles > 500, 'expected frequent shuffles, saw ' + shuffles);
});

test('money is conserved over thousands of random hands', function () {
  var seed = 12345;
  function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }
  var g = new BlackjackGame(1000000, { randomFn: rnd });
  var expected = 1000000;
  for (var n = 0; n < 5000; n++) {
    var seats = 1 + Math.floor(rnd() * 3);
    for (var s = 0; s < seats; s++) g.placeBet(s, 5 * (1 + Math.floor(rnd() * 20)));
    g.deal();
    if (g.getPhase() === 'insurance') g.insurance(rnd() < 0.5);
    g.peek();
    var guard = 0;
    while (g.getPhase() === 'player') {
      assert.ok(++guard < 200, 'player phase never ended');
      var o = g.getOptions(), x = rnd();
      if (o.split && x < 0.6) g.split();
      else if (o.double && x < 0.7) g.double();
      else if (o.surrender && x < 0.75) g.surrender();
      else if (g.getState().hands[g.getState().active].total < 15) g.hit();
      else g.stand();
    }
    g.playDealer();
    var st = g.getState();
    assert.strictEqual(st.phase, 'done');
    expected += st.roundNet;
    assert.strictEqual(Math.round(g.getBalance() * 100), Math.round(expected * 100), 'balance drifted in round ' + n);
    // every hand has an outcome, and the pay matches it
    st.hands.forEach(function (h) {
      assert.ok(h.result, 'hand without a result');
      var want = { win: h.bet * 2, push: h.bet, lose: 0, bust: 0, surrender: h.bet / 2, blackjack: h.bet * 2.5, even: h.bet * 2 }[h.result];
      assert.strictEqual(h.payout, want, h.result + ' paid ' + h.payout + ' on ' + h.bet);
    });
    var perSeat = {};
    st.hands.forEach(function (h) { perSeat[h.seat] = (perSeat[h.seat] || 0) + 1; });
    Object.keys(perSeat).forEach(function (k) { assert.ok(perSeat[k] <= 4); });
  }
});

// ------------------------------------------------------------------
// Card counting
// ------------------------------------------------------------------
test('count: Hi-Lo values', function () {
  assert.deepStrictEqual(['2', '3', '4', '5', '6'].map(Strategy.hiLo), [1, 1, 1, 1, 1]);
  assert.deepStrictEqual(['7', '8', '9'].map(Strategy.hiLo), [0, 0, 0]);
  assert.deepStrictEqual(['10', 'J', 'Q', 'K', 'A'].map(Strategy.hiLo), [-1, -1, -1, -1, -1]);
});

test('count: the hole card is not counted until it is turned over', function () {
  var g = start(['5', '6', '4', 'K', '3']);       // player 5,4  dealer 6 up, K down
  assert.strictEqual(g.getCount().running, 3);    // 5, 6, 4
  g.peek();
  g.hit();                                        // 3 -> 12
  assert.strictEqual(g.getCount().running, 4);
  g.stand();
  g.stack(['9']);
  g.dealerStep();                                 // turns the king
  assert.strictEqual(g.getCount().running, 3);
  g.playDealer();                                 // 16 + 9
  assert.strictEqual(g.getCount().running, 3);
});

test('count: carries from hand to hand and matches every card dealt', function () {
  var g = new BlackjackGame(100000);
  var seen = 0;
  for (var n = 0; n < 12; n++) {
    g.placeBet(0, 5); g.placeBet(1, 5);
    var d = g.deal();
    if (d.shuffled) seen = 0;
    if (g.getPhase() === 'insurance') g.insurance(false);
    g.peek();
    while (g.getPhase() === 'player') {
      if (g.getState().hands[g.getState().active].total < 15) g.hit(); else g.stand();
    }
    g.playDealer();
    g._hands.forEach(function (h) { h.cards.forEach(function (c) { seen += Strategy.hiLo(c.r); }); });
    g._dealer.cards.forEach(function (c) { seen += Strategy.hiLo(c.r); });
    assert.strictEqual(g.getCount().running, seen, 'after hand ' + n);
  }
  var c = g.getCount();
  assert.strictEqual(c.decksLeft, g.getState().shoe / 52);
  assert.strictEqual(c.trueCount, Math.round(c.running / c.decksLeft * 10) / 10);
});

test('count: a whole deck counts to zero, and a shuffle starts again', function () {
  var g = new BlackjackGame(1000, { decks: 1 });
  var total = 0;
  g._shoe.forEach(function (c) { total += Strategy.hiLo(c.r); });
  assert.strictEqual(total, 0);
  g.placeBet(0, 5);
  g.stack(['5', '6', '4', '3']);
  g.deal(); g.peek();
  while (g.getPhase() === 'player') g.stand();
  g.playDealer();
  assert.notStrictEqual(g.getCount().running, 0);
  g.setDecks(2);
  assert.strictEqual(g.getCount().running, 0);
});

// ------------------------------------------------------------------
// Basic strategy
// ------------------------------------------------------------------
function book(hand, up, decks, allowed) {
  return Strategy.advise(cards(hand), up, allowed, decks || 6).action;
}

test('strategy: hard totals (4-8 decks)', function () {
  assert.strictEqual(book(['10', '6'], '10'), 'surrender');
  assert.strictEqual(book(['10', '6'], '9'), 'surrender');
  assert.strictEqual(book(['10', '6'], '8'), 'hit');
  assert.strictEqual(book(['10', '6'], '6'), 'stand');
  assert.strictEqual(book(['10', '5'], '10'), 'surrender');
  assert.strictEqual(book(['10', '5'], 'A'), 'hit');
  assert.strictEqual(book(['10', '2'], '2'), 'hit');
  assert.strictEqual(book(['10', '2'], '3'), 'hit');
  assert.strictEqual(book(['10', '2'], '4'), 'stand');
  assert.strictEqual(book(['10', '3'], '2'), 'stand');
  assert.strictEqual(book(['6', '5'], '10'), 'double');
  assert.strictEqual(book(['6', '5'], 'A'), 'hit');
  assert.strictEqual(book(['6', '4'], '9'), 'double');
  assert.strictEqual(book(['6', '4'], '10'), 'hit');
  assert.strictEqual(book(['5', '4'], '2'), 'hit');
  assert.strictEqual(book(['5', '4'], '3'), 'double');
  assert.strictEqual(book(['5', '3'], '6'), 'hit');
  assert.strictEqual(book(['10', '7'], 'A'), 'stand');
});

test('strategy: soft totals (4-8 decks)', function () {
  assert.strictEqual(book(['A', '7'], '2'), 'stand');
  assert.strictEqual(book(['A', '7'], '3'), 'double');
  assert.strictEqual(book(['A', '7'], '8'), 'stand');
  assert.strictEqual(book(['A', '7'], '9'), 'hit');
  assert.strictEqual(book(['A', '7'], 'A'), 'hit');
  assert.strictEqual(book(['A', '6'], '2'), 'hit');
  assert.strictEqual(book(['A', '6'], '3'), 'double');
  assert.strictEqual(book(['A', '2'], '4'), 'hit');
  assert.strictEqual(book(['A', '2'], '5'), 'double');
  assert.strictEqual(book(['A', '4'], '4'), 'double');
  assert.strictEqual(book(['A', '8'], '6'), 'stand');
  assert.strictEqual(book(['A', '9'], '6'), 'stand');
});

test('strategy: pairs (4-8 decks)', function () {
  assert.strictEqual(book(['A', 'A'], 'A'), 'split');
  assert.strictEqual(book(['8', '8'], '10'), 'split');
  assert.strictEqual(book(['8', '8'], 'A'), 'split');
  assert.strictEqual(book(['K', 'Q'], '6'), 'stand');
  assert.strictEqual(book(['5', '5'], '9'), 'double');
  assert.strictEqual(book(['5', '5'], '10'), 'hit');
  assert.strictEqual(book(['9', '9'], '7'), 'stand');
  assert.strictEqual(book(['9', '9'], '8'), 'split');
  assert.strictEqual(book(['9', '9'], '10'), 'stand');
  assert.strictEqual(book(['4', '4'], '4'), 'hit');
  assert.strictEqual(book(['4', '4'], '5'), 'split');
  assert.strictEqual(book(['6', '6'], '2'), 'split');
  assert.strictEqual(book(['6', '6'], '7'), 'hit');
  assert.strictEqual(book(['7', '7'], '7'), 'split');
  assert.strictEqual(book(['7', '7'], '8'), 'hit');
  assert.strictEqual(book(['2', '2'], '7'), 'split');
  assert.strictEqual(book(['3', '3'], '8'), 'hit');
});

test('strategy: falls back when the play is not available', function () {
  var none = { double: false, split: false, surrender: false };
  assert.strictEqual(book(['10', '6'], '10', 6, none), 'hit');          // no surrender
  assert.strictEqual(book(['6', '5'], '6', 6, none), 'hit');            // no double
  assert.strictEqual(book(['A', '7'], '5', 6, none), 'stand');          // soft 18 stands
  assert.strictEqual(book(['8', '8'], '10', 6, none), 'hit');           // 16, no split, no surrender
  assert.strictEqual(book(['8', '8'], '6', 6, none), 'stand');
  assert.strictEqual(book(['A', 'A'], '6', 6, none), 'hit');            // soft 12
  assert.strictEqual(book(['5', '3', '3'], '6'), 'hit');                // 11 in three cards cannot double
  assert.strictEqual(book(['A', '3', '4'], '4'), 'stand');              // soft 18 in three cards
  assert.strictEqual(book(['A', '2', '4'], '4'), 'hit');                // soft 17 in three cards
  assert.strictEqual(book(['10', '4', '2'], '10'), 'hit');              // 16 in three cards cannot surrender
});

test('strategy: two decks differ where the chart says so', function () {
  assert.strictEqual(book(['6', '5'], 'A', 2), 'double');
  assert.strictEqual(book(['5', '4'], '2', 2), 'double');
  assert.strictEqual(book(['10', '6'], '9', 2), 'hit');
  assert.strictEqual(book(['10', '6'], 'A', 2), 'surrender');
  assert.strictEqual(book(['6', '6'], '7', 2), 'split');
  assert.strictEqual(book(['7', '7'], '8', 2), 'split');
  assert.strictEqual(book(['A', '6'], '2', 2), 'hit');
});

test('strategy: one deck differs where the chart says so', function () {
  assert.strictEqual(book(['5', '3'], '5', 1), 'double');
  assert.strictEqual(book(['5', '3'], '4', 1), 'hit');
  assert.strictEqual(book(['6', '5'], 'A', 1), 'double');
  assert.strictEqual(book(['10', '5'], '10', 1), 'hit');
  assert.strictEqual(book(['10', '6'], '10', 1), 'surrender');
  assert.strictEqual(book(['A', '6'], '2', 1), 'double');
  assert.strictEqual(book(['A', '2'], '4', 1), 'double');
  assert.strictEqual(book(['A', '7'], 'A', 1), 'stand');
  assert.strictEqual(book(['A', '8'], '6', 1), 'double');
  assert.strictEqual(book(['A', '8'], '5', 1), 'stand');
  assert.strictEqual(book(['7', '7'], '10', 1), 'surrender');
  assert.strictEqual(book(['7', '7'], '10', 1, { double: true, split: true, surrender: false }), 'stand');
  assert.strictEqual(book(['7', '7'], '8', 1), 'split');
  assert.strictEqual(book(['3', '3'], '8', 1), 'split');
  assert.strictEqual(book(['4', '4'], '4', 1), 'split');
  assert.strictEqual(book(['2', '2'], '8', 1), 'hit');
});

test('strategy: every chart row covers all ten dealer cards with known plays', function () {
  [1, 2, 6].forEach(function (d) {
    var ch = Strategy.chart(d);
    ['hard', 'soft', 'pair'].forEach(function (k) {
      Object.keys(ch[k]).forEach(function (row) {
        assert.ok(/^[HSDdPRr]{10}$/.test(ch[k][row]), d + ' decks ' + k + ' ' + row + ': ' + ch[k][row]);
      });
    });
  });
});

test('strategy: the book play is always one the table allows', function () {
  var seed = 7;
  function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }
  [1, 2, 6].forEach(function (decks) {
    var g = new BlackjackGame(1000000, { randomFn: rnd, decks: decks });
    for (var n = 0; n < 1500; n++) {
      g.placeBet(0, 25); g.placeBet(1, 25);
      g.deal();
      if (g.getPhase() === 'insurance') g.insurance(false);
      g.peek();
      var guard = 0;
      while (g.getPhase() === 'player') {
        assert.ok(++guard < 100);
        var st = g.getState(), h = st.hands[st.active];
        var a = Strategy.advise(h.cards, st.dealer.cards[0].r, g.getOptions(), decks).action;
        assert.ok(g[a]().success, a + ' refused on ' + h.cards.map(function (c) { return c.r; }).join(','));
      }
      g.playDealer();
    }
  });
});

test('strategy: insurance only at a true count of +3 or more', function () {
  assert.strictEqual(Strategy.insure(2.9), false);
  assert.strictEqual(Strategy.insure(3), true);
  assert.strictEqual(Strategy.insure(undefined), false);
});

test('reset restores the starting bankroll and an empty table', function () {
  var g = ready(['10', '9', '10', '8']);
  g.stand(); g.playDealer();
  g.reset();
  var st = g.getState();
  assert.strictEqual(st.balance, 1000);
  assert.strictEqual(st.phase, 'betting');
  assert.strictEqual(st.hands.length, 0);
  assert.strictEqual(st.lastBets, null);
  assert.strictEqual(st.shoe, 312);
});

// ------------------------------------------------------------------
// Snapshot / restore
// ------------------------------------------------------------------
function viaJSON(x) { return JSON.parse(JSON.stringify(x)); }
function seeded(seed) {
  return function () { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
}
/** A fresh game restored from g's snapshot (through JSON, as a save would be). */
function twin(g) {
  var t = new BlackjackGame(1, { randomFn: seeded(1) });
  assert.strictEqual(t.restore(viaJSON(g.snapshot())), true);
  return t;
}
function same(a, b) {
  assert.deepStrictEqual(b.getState(), a.getState());
  assert.deepStrictEqual(b.getOptions(), a.getOptions());
  assert.strictEqual(JSON.stringify(b.snapshot()), JSON.stringify(a.snapshot()));
}
/** Simple fixed play to the end of the round. */
function playOut(g) {
  if (g.getPhase() === 'insurance') g.insurance(false);
  if (g.getPhase() === 'peek') g.peek();
  var guard = 0;
  while (g.getPhase() === 'player') {
    assert.ok(++guard < 100);
    var st = g.getState();
    if (st.hands[st.active].total < 17) g.hit(); else g.stand();
  }
  g.playDealer();
}
function rounds(a, b, n) {
  for (var i = 0; i < n; i++) {
    [a, b].forEach(function (g) {
      g.placeBet(0, 25); g.placeBet(2, 10);
      assert.ok(g.deal().success);
      playOut(g);
    });
    same(a, b);
  }
}

test('snapshot: JSON-safe and complete', function () {
  var g = new BlackjackGame(1000, { randomFn: seeded(7), decks: 2 });
  g.placeBet(0, 25); g.deal(); playOut(g);
  g.placeBet(1, 10);
  var snap = g.snapshot();
  assert.deepStrictEqual(viaJSON(snap), snap);
  assert.strictEqual(snap.v, 1);
  assert.strictEqual(snap.rules.decks, 2);
  assert.strictEqual(snap.shoe.length, g.getState().shoe);
  assert.ok(/^(10|[2-9AJQK])[SHDC]$/.test(snap.shoe[0]));
  assert.deepStrictEqual(snap.bets, [0, 1000, 0]);
  assert.deepStrictEqual(snap.lastBets, [2500, 0, 0]);
});

test('snapshot round trip in betting: same shoe, same play, same results', function () {
  var a = new BlackjackGame(1000, { randomFn: seeded(3) });
  a.placeBet(0, 25); a.deal(); playOut(a);
  a.placeBet(0, 50); a.placeBet(1, 25);           // bets waiting for the deal (and the old cards cleared)
  var b = twin(a);
  same(a, b);
  assert.deepStrictEqual(b.undoLastBet(), a.undoLastBet());
  assert.deepStrictEqual(b.getCount(), a.getCount());
  [a, b].forEach(function (g) { assert.ok(g.deal().success); playOut(g); });
  same(a, b);
  rounds(a, b, 5);
});

test('snapshot round trip at the insurance offer, hole card included', function () {
  var a = start(['10', '7', 'A', '9', '8', 'K'], [100, 0, 50]);
  // seat 0: 10,9; seat 2: 7,8; dealer A up, K in the hole
  assert.strictEqual(a.getPhase(), 'insurance');
  var b = twin(a);
  same(a, b);
  assert.strictEqual(b.getState().dealer.cards[1].hidden, true);
  [a, b].forEach(function (g) { assert.ok(g.insurance([true, false]).success); });
  same(a, b);
  [a, b].forEach(function (g) { g.peek(); });
  same(a, b);
  assert.strictEqual(b.getPhase(), 'done');
  rounds(a, b, 3);
});

test('snapshot round trip after a split, mid-hand', function () {
  var a = ready(['8', '6', '8', '10', '3', '10', 'K', '9', '7']);
  assert.ok(a.split().success);
  assert.strictEqual(a.getPhase(), 'player');
  assert.strictEqual(a.getState().active, 0);
  var b = twin(a);
  same(a, b);
  assert.strictEqual(b.getOptions().double, true);
  [a, b].forEach(function (g) { assert.ok(g.double().success); });   // 8,3 + 10 = 21
  same(a, b);
  var c = twin(b);                                                     // again, on the second hand
  [a, b, c].forEach(function (g) { assert.ok(g.stand().success); });
  same(a, b); same(a, c);
  assert.strictEqual(c.getPhase(), 'dealer');
  [a, b, c].forEach(function (g) { g.dealerStep(); });                // reveal
  var d = twin(c);                                                     // mid dealer play
  [a, b, c, d].forEach(function (g) { g.playDealer(); });
  same(a, b); same(a, c); same(a, d);
  assert.strictEqual(d.getPhase(), 'done');
  rounds(a, d, 3);
});

test('snapshot round trip when the round is done', function () {
  var a = new BlackjackGame(1000, { randomFn: seeded(11), decks: 1 });
  a.placeBet(0, 20); a.placeBet(1, 20); a.deal(); playOut(a);
  assert.strictEqual(a.getPhase(), 'done');
  var b = twin(a);
  same(a, b);
  assert.deepStrictEqual(b.repeatBets(), a.repeatBets());
  same(a, b);
  [a, b].forEach(function (g) { g.deal(); playOut(g); });
  same(a, b);
});

test('restore rejects invalid snapshots and leaves the game untouched', function () {
  var src = ready(['8', '6', '8', '10', '3', '10', 'K', '9']);
  src.split();
  var good = src.snapshot();
  var g = new BlackjackGame(500, { randomFn: seeded(5) });
  g.placeBet(1, 25);
  var before = JSON.stringify(g.snapshot());
  var bad = [
    null, 'x', [], {},
    function (s) { s.v = 2; },
    function (s) { s.balance = -100; },
    function (s) { s.balance = 10.5; },
    function (s) { s.balance = NaN; },
    function (s) { s.phase = 'lunch'; },
    function (s) { s.rules.decks = 3; },
    function (s) { s.rules.seats = 5; },
    function (s) { s.rules.penetration = 1.5; },
    function (s) { s.bets = [0, 0]; },
    function (s) { s.bets[1] = -5; },
    function (s) { s.lastBets = 'no'; },
    function (s) { s.hands[0].cards[0].r = '1'; },
    function (s) { s.hands[0].cards[0].s = 'X'; },
    function (s) { s.hands[0].cards = 'AS'; },
    function (s) { s.hands[0].result = 'jackpot'; },
    function (s) { s.hands[0].bet = 0; },
    function (s) { s.hands[0].seat = 9; },
    function (s) { s.hands[0].done = 'no'; },
    function (s) { s.dealer = { cards: [], hidden: true }; },
    function (s) { s.dealer.hidden = false; },             // hole card face up while the player decides
    function (s) { s.active = 5; },
    function (s) { s.active = -1; },                       // player phase with no active hand
    function (s) { s.shoe.push('11Z'); },
    function (s) { s.shoe = {}; },
    function (s) { s.cardId = 1; },
    function (s) { s.countBase = 0.5; },
    function (s) { s.stacked = 9999; },
    function (s) { s.phase = 'betting'; s.active = -1; },  // cards still on the table
    function (s) { s.bets[0] = 500; },                     // a bet waiting during a round
  ];
  bad.forEach(function (m, i) {
    var s;
    if (typeof m === 'function') { s = viaJSON(good); m(s); } else s = m;
    assert.strictEqual(g.restore(s), false, 'bad snapshot #' + i + ' was accepted');
    assert.strictEqual(JSON.stringify(g.snapshot()), before, 'bad snapshot #' + i + ' changed the game');
  });
  assert.strictEqual(g.restore(viaJSON(good)), true);
  assert.strictEqual(g.getPhase(), 'player');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
