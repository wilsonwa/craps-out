# Adding a table to the casino

Craps (`app.js`) and blackjack (`blackjack.js`) are the two original tables. Every other
table is a **hub game**: it is loaded on demand by `hub.js`, listed in the "Choose a game"
picker, and saved through `save.js`. This is the contract.

## Files (all in the repo root, ids: `roulette`, `baccarat`, `holdem`, `vpoker`, `ultimatex`)

| File | What it is |
|------|------------|
| `<id>-engine.js` | The rules. No DOM, no timers. UMD like `blackjack-engine.js` (`root.XxxGame = ...`, `module.exports` under Node). Money in whole cents inside, dollars at the API edge. Must have `snapshot()` / `restore(snap)` (plain JSON, small: well under 8 KB) and accept an injected RNG (`opts.rng`, default `Math.random`) so tests can be exact. A game that shares another's rules has no engine of its own and names the file in its `GAMES` entry in `hub.js` (`engine: 'vpoker-engine.js'`, as `ultimatex` does). |
| `<id>.js` | The table UI. Wrapped in an IIFE. Ends with `window.CasinoHub.define('<id>', function (ctx) { ... return controller; })`. |
| `<id>.css` | Styles. **Every selector is prefixed `.<id>-`** or scoped under `#g-<id>` so nothing leaks into the other tables. |
| `tests/<id>.test.js` | `node tests/<id>.test.js`, same tiny harness as `tests/blackjack.test.js`. |

Do **not** edit `index.html`, `app.js`, `hub.js`, `save.js`, `service-worker.js`, `package.json`
or `scripts/copy-web.mjs` (the integrator wires those). If you need a change in a shared
file, say so in your final report instead of making it.

## The factory

```js
window.CasinoHub.define('roulette', function (ctx) {
  // ctx.root      the empty <div id="g-roulette" class="game-root" hidden> to fill (a CSS grid, see below)
  // ctx.shell     window.CasinoShell: chips, money(), chipClass(), chipLabel(), play(kind), soundOn(),
  //               getChip(), setChip(), startBankroll, reduceMotion, confirm(title,text,okText,onOk), heal(), debug
  // ctx.saved     this table's saved snapshot (from the last save) or null
  // ctx.money     shell.money
  // ctx.toast(msg, kind)    kind: 'good' | 'warn' | undefined. Container already in ctx.root.
  // ctx.changed() call after every state change worth saving (debounced for you)
  // ctx.menu(opts)  -> { el, body, open(), close(), isOpen(), refresh(), onOpen }
  //               The standard menu sheet: "Choose a game", Sound, New Game, Save & sync.
  //               opts: { title, onNewGame }. Append your own sections to menu.body
  //               (use <section class="sheet-sec"><h3>..</h3>..</section>, tables with class "pay-table",
  //               segmented controls with class "bj-seg" like blackjack.css, lists with "roll-list").
  // ctx.tray(container, onPick) -> { el, sync() }   the shared chip tray (selected chip is shared by all tables)
  // ctx.openPicker()
  // ctx.isVisible()
  return {
    show() {},            // the table just became visible: render, refit, resume anything paused
    hide() {},            // it was hidden: stop timers/animations, close dialogs
    snapshot() {},        // plain JSON of the table (balance, bets, history...). Never null once running.
    apply(snap) {},       // replace the table with a snapshot that arrived from another device
    canApply() { return true; },   // false while a hand/spin is mid-animation; the hub retries
  };
});
```

Restore from `ctx.saved` once at creation (if it validates; ignore a bad one). The table
must also be fully usable if `ctx.saved` is null (a brand-new game).

## Layout

`.game-root` is the same grid the other tables use: rows `meters / felt / tray / controls`
(`grid-template-areas: "meters" "felt" "tray" "controls"`). Build:

1. `<header class="meters">` with `.meter` children (`.m-credit`, `.m-bet`, `.m-win`, a fourth meter that suits the game)
   and the hamburger `<button class="menu-btn"><span></span><span></span><span></span></button>` that opens `menu.open()`.
   Copy the markup of `#bj` in `index.html` (lines of `<header class="meters"...>`).
2. a felt element in the `felt` grid area (`grid-area: felt`) that owns the table drawing,
3. `ctx.tray(ctx.root)` for the chips (omit for a table with no betting chips, e.g. video poker uses coin buttons),
4. a `.game-controls` row of buttons (`grid-area: controls`) styled with the existing `.btn-pri`, `.btn-sec`, `.btn-danger`.

It must work and look right at **390x844 (portrait phone), 844x390 and 932x430 (landscape phone)** and at a
desktop width, and respect the safe-area variables the way `.bj` does. Test with `?debug=1&safe=1` to fake the
iPhone insets. Tap targets are at least 40 px where the screen allows. Honour
`shell.reduceMotion.matches` (no flashy animation). Sound only through `shell.play(kind)`:
kinds are `chip`, `dice`, `win`, `lose`, `tick`, `card`, `fanfare`.

## Money

Each table has its **own credit**, starting at `shell.startBankroll`. The table must never let
the credit go negative and must handle running out (offer "New game" in a toast/dialog, like blackjack does).
"New Game" (menu) resets credit and clears the table.

## Debug hook

When `shell.debug` is true, expose `window.__<id> = { game, render, ... }` so the integrator can script it
in the browser (`/?debug=1`): at least the engine instance plus a way to inject a deterministic RNG/shuffle
and to trigger a round.

## Testing and review standards

* Engine tests must check payouts and edge cases against hand-computed values, to the cent.
* Run `node tests/<id>.test.js` and also `node tests/engine.test.js && node tests/blackjack.test.js` before reporting.
* Drive the table in the browser (the dev server is started with `preview_start` using the launch config
  `craps-v2`; open `http://localhost:5500/?debug=1`; choose the game from the menu's "Choose a game") and look at
  screenshots at the three sizes above. Report what you verified and what you could not.
* The app is a play-money simulator with a training angle: every table should explain its odds/house edge in its
  menu "Rules" section and, where there is a clearly best play, offer an optional coach/hint like blackjack's.
* Plain ES5-style JS like the rest of the repo (`var`, function expressions, no modules, no build step).
