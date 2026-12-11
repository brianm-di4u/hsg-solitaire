# Spa City Solitaire: core mechanics

This is the technical foundation, synthesized from the samples in `SAMPLES.md`. Everything lives in one
hand-written `index.html`: inline CSS, then one `<script>`, organized in the sections below.

## 1. Loop and timing

- **Render on demand.** One `requestAnimationFrame` loop runs only while something is "live": tweens,
  dragging, hint pulses, the steam effect, or the win cascade. Otherwise the loop stops and the canvas holds its
  last frame. `markDirty()` schedules a single frame.
- **Tweens** are time-based (`performance.now()`) with ease-out-cubic curves. Card moves take 180 ms, cascaded
  deals 26 ms per card, and flips 160 ms (a scale-X squash). Motion level `reduced` cuts every duration to
  0, so cards jump; the win cascade becomes a 400 ms fade.
- **Game clock.** It starts on the first move, pauses when the tab is hidden or a modal is open, and is stored
  in state as `elapsedMs`. The clock is shown to the second.
- `isIdle()` is `true` when no tween, drag, cascade or deal animation is in flight. Hint pulses and the steam
  idle effect don't count, because they are decorative.

## 2. State model (one serializable object)

```js
state = {
  v: 1,
  mode: 'klondike' | 'freecell' | 'spider' | 'yukon',
  opts: { draw: 1|3, suits: 1|2|4 },          // per mode; unused keys ignored
  deal: 123456,                                // deal number (seed)
  daily: '2026-10-28' | null,
  cards: [{ s: 0..3, r: 1..13 }],              // uid → identity; ♣0 ♦1 ♥2 ♠3
  up:    [true|false],                         // uid → face up?
  piles: { stock:[uid], waste:[uid], f0:[uid].., t0:[uid].., c0:[uid].. },
  score: 0, rawScore: 0, moves: 0, elapsedMs: 0, recycles: 0, runs: 0,
  scoring: 'standard' | 'timed' | 'none',      // locked at deal start (None toggles HUD visibility live)
  winnable: true|false, grade: ''|'easy'|'medium'|'hard',
  started: false, won: false, usedUndo: false, usedHint: false, assisted: false, replay: false,
}
```

- **Pile ids:** `stock` and `waste` (Klondike); `stock` (Spider); `f0…f3` (`f0…f7` in Spider); `t0…t6`
  (`t0…t9` in Spider, `t0…t7` in FreeCell); `c0…c3` (FreeCell cells).
- A **uid** is the index into `cards`. Spider uses 104 uids.
- **Test notation:** `getState()` and `setState()` use a readable form for piles, such as
  `{ t0: ['#KS', '#4H', 'QD'] }`. Ranks are `A 2–9 T J Q K`, suits are `C D H S`, and `#` marks a face-down card.
- **Undo** is a stack of snapshots, each holding `piles`, `up`, the counters and `won`. It is unlimited in
  memory; the last 400 snapshots are saved. **Redo** is a mirror stack, cleared by any new move. One player
  action, including the safe autoplay moves it triggers, is one undo step.

## 3. Rules engine

Shared primitives:

- `color(s)`: red for 1 and 2, black otherwise.
- `isAltDesc(a, b)`: b is one rank below a, in the opposite color.
- `isSameSuitDesc(a, b)`.
- `topOf(pile)`.

Each game is a rule object with these methods:

| Method | Purpose |
|---|---|
| `layoutSpec()` | pile ids, their rows and kinds (`stock waste foundation tableau cell`) |
| `deal(rng or dealNo)` | builds piles from a deal string. Klondike column *i* is `d`×*i* + `u`; Spider columns 0–3 are `ddddd u` and columns 4–9 are `dddd u` |
| `canPick(pileId, index)` | can the run starting at `index` be lifted? |
| `canDrop(run, toId, fromId)` | is the drop legal? |
| `maxRun(toId)` | FreeCell supermove capacity |
| `stockAction()` | draw or recycle (Klondike); deal a row (Spider, only when no column is empty) |
| `afterMove()` | flip exposed tableau tops face up; Spider moves a completed K→A suit run to the next foundation (+100) |
| `isWon()`, `canAutoComplete()`, `score hooks` | win test, auto-complete test, scoring |

| Game | Tableau build | Lift a run | Empty column takes | Foundation | Stock |
|---|---|---|---|---|---|
| Klondike | down, alternating colors | any face-up run | K only (or a run headed by K) | A→K by suit | draw 1 or 3; unlimited recycles |
| Yukon | down, alternating colors | **any face-up card with everything above it** (the run need not be ordered) | K-headed group | A→K by suit | none |
| FreeCell | down, alternating colors | an ordered run, ≤ `(freeCells+1)·2^(emptyCols)`, the empty-column factor excluding the target | any card or run (capacity halves) | A→K by suit | none; 4 cells |
| Spider | down, any suit | a same-suit descending run | any card or run | a completed K→A same-suit run only, automatically | 5 deals of 10; blocked while a column is empty |

**Deals**
- **FreeCell deal numbers** use the classic LCG: `seed = (214013·seed + 2531011) mod 2^31`, `rand = seed >> 16`.
  - The deck is ordered `AC AD AH AS 2C … KS`.
  - The shuffle repeatedly takes `i = rand % n`, swaps card *i* with the last card, and pops it. The popped
    cards are dealt in row order across 8 columns.
  - Deals 1 and 617 are checked against the published layouts.
- **Other games** use `mulberry32(dealNo)` and a Fisher–Yates shuffle. Spider with 1 or 2 suits uses ♠, or
  ♠ and ♥, across 104 cards.

**Safe autoplay** (setting: `off` / `safe` / `all`). After each player action, repeatedly move any exposed card
that can legally go to a foundation:
- `safe` moves a card only if its rank is 2 or lower, or both opposite-color foundations have reached rank − 1.
- `all` moves any foundation-legal card.
- Spider never autoplays, since its runs complete themselves.

**Hints** come from a one-ply move generator ranked by heuristics:
- foundation moves: +50
- reveals a face-down card: +40
- empties a column: +15
- Spider same-suit join: +30
- waste to tableau: +20
- a pointless shuttle, where the same run moves onto an equivalent card without revealing anything: excluded
- moving a king run into an empty column when it is already at the column bottom: excluded

The ranking only orders the hints. Which moves count is decided by a **look-ahead search**, so a hint never
sends the player round in circles:
- **Potential.** Each position gets a score: 1000 × cards on foundations − 100 × face-down cards − 10 ×
  stock and waste cards + 5 × empty cells and columns − (Spider) suit breaks in face-up runs. Moving cards
  around, cycling the stock or parking a card and taking it back leave the score where it was. A won
  position beats every other one.
- **Search.** Breadth-first, on throwaway copies of the position, using every legal move (the ranker's
  "pointless shuttle" pruning is off) plus the auto-moves the player would get from the auto-foundation
  setting. Klondike's stock is searched as "draw until card X is on top, then play it", not as single
  draws. Columns, cells and foundations are interchangeable, and Spider's identical cards count as the
  same, so swapping them doesn't make a new position. The search stops at 5,000 positions (hints) or 2,500
  (the automatic check).
- **Hints** are the first moves of paths that beat the current score, nearest payoff first, with tableau
  moves before the stock. The search never passes through a position this game has already been in, so
  following hints can't loop. A drawing or dealing hint only appears when the stock leads somewhere.
- **No more moves.** If the search checks every reachable position and none beats the current one, the
  deal can't be won from here. A "No more moves" popup offers Undo, Restart this deal, New deal and Keep
  looking. The check runs on its own about half a second after each move, undo or redo, once the cards
  have settled. It shows once per position, and Hint brings it back.
- **Too big to finish** (mostly FreeCell and four-suit Spider mid-game): no popup. Hints fall back to the
  ranked list, minus moves and draws that return to an earlier position. If the only way on is back through
  an earlier position, the hint says "No useful moves found. Try Undo or a new deal".

Pressing H again cycles through the hints. A press of the Hint button, H or the gamepad's X searches a few milliseconds at a time between frames (the searches are generators that yield every 40 positions), so the table never holds still for a hard position; the `hint` hook asks for the whole search at once and gets the same answer.

**Auto-complete.** Klondike and Yukon offer it when no face-down tableau cards remain. FreeCell offers it
when every column and cell is in descending order with no blockers. The loop plays foundation moves (and
virtual stock draws/recycles in Klondike without adding animation stagger padding, while preserving exact
move counts and recycle fees) until the game is won or a full pass makes no progress. Spider Finish staggers
each completed run fanfare to its lift delay on the cancellable auto-cue bus (while player-triggered runs at
`d = 0` sound immediately). Under Reduced Motion, Finish and autoplay wins skip `finishRun` and enter the
calm emblem after the standard 250 ms beat. Rotating or resizing during a Finish run cancels pending chimes
and enters the ceremony after the 250 ms beat; opening any modal (`openModal`) cleanly tears down an active
Finish or ceremony so the Bath Ticket opens once. Auto-complete counts as one undo step.

## 4. Input

- **Pointer Events** cover mouse, pen and touch: `pointerdown`, `pointermove`, `pointerup` on the canvas,
  with `touch-action: none`.
  - A gesture becomes a drag after it moves more than 6 CSS px (10 px on touch). The lifted run follows the
    pointer at the grab offset.
  - On drop, the target is the pile whose rectangle, extended down to the bottom of its fanned column,
    overlaps the dragged card's center. If that is not legal, the best-overlapping legal pile is used. If
    nothing is legal, the cards animate back and a soft "nope" sound plays.
- **Tap, click or double-click to auto-move.** The best legal destination is chosen in this order:
  foundation; a tableau move that reveals a card; a non-empty tableau; an empty column; a free cell. Tapping
  the stock draws or deals.
- **Keyboard** works when the table has focus (`tabindex=0`, `role="application"`):
  - **Moving the cursor:** ←/→ move between piles in the current row. ↑/↓ move between the top row and the
    tableau; inside a tableau pile, ↑ and ↓ step the selection depth through face-up cards.
  - **Picking up and dropping:** Enter or Space picks up the cards at the cursor, or draws when the cursor
    is on the stock. Pressing it again drops the cards on the cursor pile. Esc cancels.
  - **Shortcuts:**
    - number keys 1–9 and 0 jump to a tableau column
    - F sends the cursor card to a foundation; T auto-moves it, as a tap would
    - D draws
    - U, Z or Ctrl+Z undoes; Y or Ctrl+Y redoes
    - H shows a hint; A auto-completes
    - N starts a new deal; ? opens help; P or Esc (with nothing held) opens the menu
  - **Gamepad:** a pad presses these same keys. D-pad and left stick are the arrow keys (held, they repeat), A is
    Enter, B is Esc while a card is held and U otherwise, X is H, Y is D, Start is P. In a dialog or on the
    title the D-pad steps between the controls, A presses the one in focus, B and Start close the dialog and
    left/right move a slider. It starts polling (25 times a second) when the browser reports a pad.
  - **Feedback:** a `role="status"` live region announces picks, drops, flips and wins in words, for
    example "Seven of hearts to column 3".

## 5. Rendering

> **v3 visual campaign (2026-10).** The sections below describe v1–v2. The v3 changes are listed first; the
> full write-up is `VISUAL-REPORT.md`.
>
> - **Lit tables.** Each table is a frameless texture (`tex-<id>-l` / `-p`, picked by orientation), lit in code
>   (`drawLitTable`): a tone wash, a soft-light lamp pool, a vignette, and for the Fordyce Bath Hall a coloured
>   skylight glow. Then comes a brass inlay with Blender-rendered Deco fans (`brassInlay`), and on tall phones a
>   faint printed emblem (`feltEmblem`). It is drawn once per resize into the table canvas.
> - **Brass slot inlays** (`brassPlaceholder`): Blender renders with an engraved A, K or fan, and a recycle token.
> - **Card motion.** `dispPos` returns `{x, y, lift, rot}`. Moves fly on an arc that lifts the card (scale +5.5%, a
>   longer and softer shadow) and leans it toward the direction of travel. Drops settle with a small overshoot
>   (`easeBack`). Flips foreshorten with a perspective shear and a sweeping sheen. A dragged run tilts with hand
>   speed, wears a gold rim and leaves ghost copies on fast flicks. Gold glints play where a card lands on a
>   foundation.
> - **Win ceremony** (`startCascade` / `planCascade` / `drawCascade`). The board fades and dims, then the cards gather into a rosette
>   (950 ms) under a skylight-coloured glow, hold (650 ms with a 130 ms radial inhale), and peel off in alternating
>   opposing-halves arcs with height-scaled gravity (`4.0·H` for 52 cards, `4.8·H` for 104-card Spider) and a single
>   0.5-restitution floor bounce, clearing the active list as soon as each card's rotated half-diagonal clears `H`.
>   Launch spacing is derived from the live table's worst-case single-card flight bound so simultaneous flyers stay
>   strictly below the 40-flyer safety cap (`<= 160` pooled echo stamps, no offscreen trail), with bounded 1.45–1.95 s
>   fading foil flakes that never gate exit. Physics runs in fixed `<= 1/60 s` substeps on one unified ceremony clock
>   (shifting timestamps across hidden tabs/stalls and firing `sfx('spray')` on clock crossing `T2`; reduced-motion's
>   600 ms calm timer also pauses while hidden), and mid-ceremony resize/rotation rescales active flyers, clears stale
>   echoes, and recomputes the flight bound. Then the bath ticket rises and the next of the 21 holes is punched.
>   `act('ceremonyAt', ms, stepMs?)` steps and holds one exact frame for tests, returning spacing/launch/flyer/flake telemetry.
> - **Indices.** Three bundled faces (`assets/fonts.css`): Libre Bodoni for indices, Josefin Sans for the UI,
>   Limelight for display. `idxScale` gives phones a jumbo index (46% of card width, 52% Large). Corner ranks are
>   placed from measured glyph ink (`measureCornerRank`/`drawCornerRank`) so overhanging glyphs (such as `J` and `A`)
>   stay inside the card edge and Art Deco border cutouts; `wasteFanStep` widens horizontal Klondike Draw-3 waste
>   fans to clear the widest rank ink within the empty adjacent slot. The face-up fan step is never smaller than the
>   measured rank glyph (`indexBottom`). If a column can't fit at that step, `relayout` shrinks the cards in 6% steps
>   until it does. If `assets/fonts.css` arrives after the 4 s startup timeout, cards, hands, and table slot letters
>   rebake once on arrival (deferred until idle if a drag, deal/Finish, or ceremony is running).
> - **Courts.** Two sets: `deco-*` (flat Art Deco, the default) and `court-*` (the v2 painted portraits), chosen by
>   the `courts` setting. Deco courts are full-bleed and double-ended, with feathered ivory corners sized to measured
>   rank ink. Painted and vector court panels clamp their top inset below `indexBottom` plus half the gilded frame
>   stroke so `Q` descenders clear cleanly in Large size while preserving Standard layout and bottom clearance. On
>   phones (`small` cards), both Deco and Painted courts render a single upright head-and-shoulders portrait filling
>   the lower panel without a center band, cover-fit and clamped via `COURT_FOCUS` / `COURT_MOB` so no cream void shows.
> - **Pips & small-card center suits.** Large `9` and `10` open their vertical pip span and trim pip height slightly so
>   side-column pips keep clear separation while staying `>= 4 px` clear of both corner indices (Standard unchanged).
>   On small phone cards, the single center suit for `2–10` and the small Ace medallion sit in the lower ivory field
>   strictly below portrait `fanUp` (`.46h` Standard, `.48h` Large) so buried tableau cards never poke slivers.
> - **Low-end fallback.** A watchdog (an EMA of frame CPU over 12 ms) or `?fx=low` turns off glints, confetti,
>   ceremony steam and the glow. `?art=0` still gives the full vector look.

- **Layers**
  1. A cached **table canvas** (felt, linen and so on), redrawn on resize or theme change.
  2. The **main canvas**: pile outlines, cards, the cursor ring, hint glows, drag shadow, and the steam and
     cascade effects.
  3. **DOM chrome**: top bar (menu, title, timer and score), bottom toolbar (New, Undo, Hint, Auto, Deal #), and
     modal dialogs (title, settings, backs, stats, help, win), all as real `<button>` elements.
- **DPR-correct canvas.** The backing store is CSS size × `devicePixelRatio`, and every coordinate is in CSS
  px.
- **Sprite cache.** Each card face and back is drawn once into an offscreen canvas at `cardW × dpr`, keyed by
  `(face or back, size, fourColor, largeIndex)`. Each frame then only blits sprites, so 104 cards cost 104
  `drawImage` calls.
- **Painted art.** `assets/*.webp` (listed in `assets/manifest.json`) are loaded with `new Image()` and
  `decode()`, so they work from `file://` too, and are baked into the sprites:
  - 12 court portraits, waist-up, drawn twice (the second copy rotated 180°) for a double-ended card;
  - an ace medallion, 12 backs, 5 tables and the title painting.

  The courts, the ace medallion, the current back and table, and the title painting load at boot; the other
  backs and tables load when the picker opens. When an image arrives, the sprites are cleared and redrawn.
  `isIdle()` stays false while art is loading. With `?art=0`, or for any image that is missing, the vector
  drawing below is used instead.
- **Shadows.** A blurred shadow sprite is baked once per card size, in a resting and a lifted version. It is
  drawn under every card, so each card in a fan shades the one below. Dragged and cascading cards use the
  lifted shadow, and a flipping card darkens as it turns edge-on.
- **Card art**
  - Rounded rectangles on ivory card stock with a faint grain. The large corner index is about 34% of card width for the
    rank and 28% for the suit, so it stays readable at 36 px wide.
  - Standard pip layouts for ranks 2–10. Suit glyphs are vector paths, not font glyphs.
  - Court cards are framed geometric archetypes (town-content §4).
  - Red suits use `#B3261E` and black suits `#1F2A24`. The four-color option makes ♦ blue `#1F5BA8` and
    ♣ green `#2E6A3C`.
- **Layout.** Card width is the smaller of the width fit `(W − margins − gaps)/cols` and a height fit, scaled
  by the size setting. Each pile's fan offsets (face-down 18% of card height, face-up 28%) are compressed so
  the pile ends above the bottom toolbar. Left-handed layout mirrors the top row horizontally.

## 6. AI

None. The only "AI" is the hint ranker and the look-ahead search behind it (§3). Auto-complete is
deterministic.

## 7. RNG

- `mulberry32(seed)` drives every deal except FreeCell, which uses the MS-compatible LCG.
- Cosmetic randomness (steam, cascade jitter, skylight glass) uses a separate RNG seeded per draw, so it never
  disturbs deal reproducibility.
- `__game.seed(n)` reseeds the next default deal number and the cosmetic RNG.
- The **daily deal** seed is FNV-1a of `"YYYY-MM-DD|modeKey"`; for FreeCell it maps to `1 + h % 32000`.

## 8. Save format (localStorage, every access wrapped in try/catch)

| Key | Value |
|---|---|
| `spa-solitaire:v1:settings` | `{sound, volume, volumeCurve:'linear'/'square' (a new profile is 'square' with volume 0.75; a stored profile without the key reads 'linear'), sfx, sfxVol, music, musicVol, ambience, ambVol, haptics, motion:'auto'/'full'/'reduced', leftHanded, cardSize:'compact'/'standard'/'large', layout:'fit'/'classic', fourColor, autoFoundation:'off'/'safe'/'all', tapMove:'tap'/'double'/'select'/'drag', scoring:'standard'/'timed'/'none', dealFairness:'winnable'/'easy'/'medium'/'hard'/'random', dealGrade:'any'/'easy'/'medium'/'hard', winnable, courts:'deco'/'painted', back, table, showTimer, deckSeed, autoNoted, tips, tipStep, tipModes}` (`undoCost` is permanently retired and deleted on load) |
| `spa-solitaire:v1:stats` | `{ [modeKey]: {played, won, assistedWon, streak, bestStreak, bestTimeMs, fewestMoves, bestScore, bestStandardScore, bestTimedScore, totalMs, recent} }`, where modeKey is one of `klondike1 klondike3 freecell spider1 spider2 spider4 yukon` (`bestStandardScore` and `bestTimedScore` are tracked independently; pre-v2 saves migrate legacy `bestScore` on load) |
| `spa-solitaire:v1:current` | `{state, undo:[≤400 snapshots]}`, written 300 ms after each move (flushed on hide/title), cleared on a win; `state` and snapshots preserve signed `rawScore` (`score = Math.max(0, rawScore)`) and `state.scoring` locks the deal's scoring lane at deal start |
| `spa-solitaire:v1:meta` | `{lastMode, lastOpts, totalWins, daily:{'YYYY-MM-DD|modeKey': 'won'/'won-archive'/'played'} (400 days kept), dailyBest, seenDeals:[≤200], wonDeals:[≤200], gradeWins:{easy, medium, hard}, seenFacts:[indices], unlock:{ids:[...]}, ach:{[id]:'YYYY-MM-DD'}}` |

**Scoring & progression invariants (WF-1 contract):**
- **Standard efficiency bonus (`EFF_PAR`):** applied in `onWin()` strictly for non-Spider Standard wins (`moves > 0`): `max(0, min(maxBonus, round((parCeil − moves) × ptsPerMove)))` — FreeCell `160/5/540`, Yukon `140/5/475`, Klondike Draw 1 `220/3/450`, Klondike Draw 3 `240/3/450`. Direct Klondike `waste → found` awards `+15`. Timed mode remains orthogonal (`cardPoints + timeBonus(ms)`).
- **Three-state victory flags:** `alreadyWon` (Daily slot already won, or non-daily deal in `wonDeals`), `retried = !alreadyWon && !!S.replay`, and `clean = !alreadyWon && !retried && !S.assisted`. All `!alreadyWon` wins advance `totalWins`, the 21-bath ticket punch, `gradeWins`, `UNLOCKS`, and completion/Daily `ACH`; streaks, personal bests, and speed/unaided achievements (`quick`, `rush`, `alone`) require clean unaided first-try wins (`earn()` receives `w: null` on retried wins; `quick` and `rush` require `!usedUndo && !usedHint`).

If storage is missing or throws, the game runs from memory and the stats screen notes "Stats can't be saved in
this browser".

## 9. `window.__game` hooks

| Method | Returns / does |
|---|---|
| `seed(n)` | sets the next deal number to `n` and reseeds the cosmetic RNG |
| `getState()` | `{scene, mode, opts, deal, daily, piles:{id:[notation]}, score, moves, elapsedMs, won, canAutoComplete, undoDepth, redoDepth, held, cursor, settings, stockCount, runs, modal, stuck}`; `stuck` is the last dead-end verdict: `'dead'`, `'live'`, `'unknown'` (search ran out) or `null` |
| `setState(s)` | loads `{mode, opts, deal, piles, score?, moves?}` in notation, clears undo, redraws |
| `isIdle()` | no animation in flight |
| `scene(name)` | `title`, `game`, `settings`, `backs`, `stats`, `help`, `win`, `deal` |
| `newGame(opts)` | `{mode, draw, suits, deal, daily}` |
| `act(name, ...args)` | `move(from, to, count)`, `draw`, `undo`, `redo`, `hint` (`{move}`, `{stock: true}` or `{stuck: true}`), `checkStuck` (runs the dead-end check now, `{verdict}`), `autoComplete`, `tap(pileId, index)`, `key(key)`, `skip` (finish animations). Returns `{ok, ...}` |
| `getLayout()` | `{cardW, cardH, indexPx, idxFull, idxCap, fanUp, bottom, fit, piles:{id:{x,y,w,h,cards:[{x,y,w,h,up}]}}}` in page CSS px, for pointer-driven and layout tests |
| `act('ceremonyAt', ms)` / `act('unfreeze')` | renders the win ceremony at exactly `ms` and holds that frame (v3) |
| `frameStats(reset)` | `{frames, avgMs, p50Ms, p95Ms, maxMs}`: CPU time per drawn frame (v3 perf tests) |
| `fxLevel()` | `'full'` or `'low'` (v3 low-effects fallback) |
| `legalMoves()` | `[{from, index, to, count, score}]` |
| `setSettings(obj)` | merge settings, re-layout and redraw |
| `freecellDeal(n)` | the 8 columns of deal `n` in notation (a test vector helper) |
| `stats()` | the stats object |
| `cueTones(name, arg)`, `volumeGain(v, curve)`, `masterGain()`, `dailyDealFor(mode, opts, date)` | (wave 4, batch C) the pitch of every tone a cue starts, the gain a slider position gives on a curve, the live master gain, the deal a date gives |
| `pad()`, `sky()`, `skyDue(t)`, `scoreFx()`, `glideOf(pile)`, `hintYields(reset)`, `hintCurrent()` | (wave 4) the gamepad poll count, the title sky loop (`running`, `frames`, `gap`), the sky's 30-a-second throttle, the floating score texts, the glide time of a pile's top card, how often the last hint search yielded, the hint on show |
| `canvasFilter()`, `tableBlur(id, px)`, `backMean(seed)` | (wave 4) whether canvas filters exist, set a table's blur and redraw, the mean colour of the Skylight back for a deck seed |
| `cardGeometry(w, h, large)` | corner index boxes, pip boxes, `courtFocus`, per-rank measured ink boxes (`rankInk`), and small-card center suit/ace bounds (`smallCenter`) |
| `backGuard(opts)`, `canvasLoss()` | (2026-12 Android fix) the Android Back guard `{android, armed, onEntry, live, arms, caught}`; `opts.android` turns the Android behaviour (the guard and the `html.android` edge insets) on or off, `opts.arm` arms it now if a game is live. The canvas context-loss state `{lost, recoveries, sprites}` |
