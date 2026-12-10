// Android: a tap that drifts inside the system Back-gesture strip at either side edge is read as Back and leaves the game
// (REPORT 2026-12-10). On Android no toolbar button may start inside that strip, a stray Back while a game is live is caught
// once, and the table repaints itself after the GPU process drops its canvases.
import { baseSettings, nearWinKlondike } from './_util.mjs';

const GUARD = 32; // CSS px kept clear at each side edge (Android's strip is 24 dp by default, ~32 dp at high sensitivity)

async function sizeTo(t, w, h) {
  await t.page.setViewportSize({ width: w, height: h });
  await t.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
const buttons = (t) => t.page.evaluate(() => [...document.querySelectorAll('#tools button')].map((e) => {
  const q = e.getBoundingClientRect();
  return { id: e.id, l: q.left, r: innerWidth - q.right, t: q.top, b: innerHeight - q.bottom, h: q.height };
}));
const bg = (t, o) => t.game('backGuard', o);
const settle = (t, ms = 120) => t.page.waitForTimeout(ms);
// A press on an empty stretch of felt: a user activation, which the guard needs before it may add a history entry.
async function tapFelt(t) {
  const p = await t.page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.bottom - 12 }; });
  await t.page.mouse.click(p.x, p.y);
  await settle(t);
}

export const tests = [
  {
    name: 'android-01 toolbar buttons stay out of the Back-gesture strips',
    viewports: ['desktop'],
    async run(t) {
      await baseSettings(t, { tips: false });
      await t.game('newGame', { mode: 'klondike', draw: 1, deal: 5 });
      await bg(t, { android: true });
      for (const [w, h, lh] of [[412, 783], [360, 740], [863, 256], [844, 300], [844, 390], [863, 256, true], [915, 412, true]]) {
        await t.game('setSettings', { leftHanded: !!lh });
        await sizeTo(t, w, h);
        const tag = `${w}x${h}${lh ? ' left-handed' : ''}`;
        for (const b of await buttons(t)) {
          t.expect(b.l >= GUARD - .5 && b.r >= GUARD - .5, `${tag}: #${b.id} clears both side strips (left ${b.l.toFixed(0)}, right ${b.r.toFixed(0)})`);
          t.expect(b.t >= -.5 && b.b >= -.5, `${tag}: #${b.id} inside the viewport`);
        }
        const bar = await t.page.evaluate(() => { const r = document.getElementById('bar'); return { over: r.scrollWidth - r.clientWidth, btns: [...r.querySelectorAll('button')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().width > 0).map((e) => { const q = e.getBoundingClientRect(); return [e.id, q.left, innerWidth - q.right]; }) }; });
        t.expect(bar.over <= 1, `${tag}: the top bar does not overflow (${bar.over}px)`);
        for (const [id, l, r] of bar.btns) t.expect(l >= GUARD - .5 && r >= GUARD - .5, `${tag}: bar button #${id} clears the strips (left ${l.toFixed(0)}, right ${r.toFixed(0)})`);
        if (w === 863 && !lh) await t.shot('android-863x256');
        if (w === 412) await t.shot('android-412x783');
      }
      await t.game('setSettings', { leftHanded: false });
      await bg(t, { android: false });
    },
  },
  {
    name: 'android-02 the landscape rail fits the site player on every platform',
    viewports: ['desktop'],
    async run(t) {
      await baseSettings(t, { tips: false });
      await t.game('newGame', { mode: 'klondike', draw: 1, deal: 5 });
      for (const [w, h, minH] of [[863, 256, 36], [844, 300, 44], [844, 390, 44]]) {
        await sizeTo(t, w, h);
        const bs = await buttons(t);
        t.expect(bs.length === 5, `${w}x${h}: five rail buttons`);
        for (const b of bs) {
          t.expect(b.t >= -.5 && b.b >= -.5, `${w}x${h}: #${b.id} inside the viewport (top ${b.t.toFixed(0)}, bottom ${b.b.toFixed(0)})`);
          t.expect(b.h >= minH - .5, `${w}x${h}: #${b.id} ${b.h.toFixed(0)}px tall (≥ ${minH})`);
          t.expect(b.r >= 3.5 && b.r <= 8, `${w}x${h}: without Android the rail keeps its edge (right ${b.r.toFixed(0)})`);
        }
      }
      await sizeTo(t, 863, 256);
      await t.shot('rail-863x256');
    },
  },
  {
    name: 'android-03 one stray Back is caught while a game is live',
    viewports: ['desktop'],
    async run(t) {
      // Put a page before the game so a Back that is not caught has somewhere to go.
      const url = t.page.url();
      await t.page.goto('about:blank');
      await t.page.goto(url, { waitUntil: 'load' });
      await t.page.waitForFunction(() => !!window.__game, null, { timeout: 10000 });
      await baseSettings(t, { tips: false });
      await t.game('newGame', { mode: 'klondike', draw: 1, deal: 5 });
      await t.waitForStable();

      t.expect(!(await bg(t)).armed, 'off Android the guard never arms');
      await tapFelt(t);
      t.expect(!(await bg(t)).armed && !(await bg(t)).onEntry, 'off Android a press adds no history entry');

      await bg(t, { android: true });
      t.expect(!(await bg(t)).armed, 'not armed before a press');
      await tapFelt(t);
      let g = await bg(t);
      t.expect(g.armed && g.onEntry && g.arms === 1, `a press on a live table arms the guard ${JSON.stringify(g)}`);
      const before = await t.state();

      await t.page.evaluate(() => history.back());
      await settle(t, 300);
      g = await bg(t);
      let s = await t.state();
      t.expect(g.caught === 1 && !g.armed, `the first Back is caught ${JSON.stringify(g)}`);
      t.equal(s.scene, 'game', 'still on the table after the first Back');
      t.equal([s.deal, s.moves, s.undoDepth], [before.deal, before.moves, before.undoDepth], 'the game is untouched');
      t.expect(/again to leave/.test(await t.page.evaluate(() => document.getElementById('toast').textContent)), 'a toast says how to leave');
      await t.shot('back-caught');

      // Back closes an open dialog before anything else.
      await t.page.click('#bMenu');
      await settle(t, 300);
      t.equal((await t.state()).modal, 'menu', 'menu open');
      t.expect((await bg(t)).armed, 'the press that opened the menu re-armed the guard');
      await t.page.evaluate(() => history.back());
      await settle(t, 300);
      s = await t.state();
      t.equal([s.modal, s.scene], [null, 'game'], 'Back closed the menu and stayed on the table');

      // Unarmed, Back leaves as usual.
      t.expect(!(await bg(t)).armed, 'not armed again until the next press');
      await t.page.evaluate(() => { setTimeout(() => history.back(), 0); }); // the page goes away under the call, so let it return first
      await t.page.waitForURL('about:blank', { timeout: 5000 });
      t.equal(t.page.url(), 'about:blank', 'the next Back leaves the page');
    },
  },
  {
    name: 'android-04 the guard steps aside on the title screen and after a win',
    viewports: ['desktop'],
    async run(t) {
      await baseSettings(t, { tips: false, motion: 'reduced' });
      await t.game('newGame', { mode: 'klondike', draw: 1, deal: 5 });
      await bg(t, { android: true });
      await tapFelt(t);
      t.expect((await bg(t)).armed, 'armed in a live game');
      const len = await t.page.evaluate(() => history.length);

      await t.game('scene', 'title');
      await settle(t, 300);
      let g = await bg(t);
      t.expect(!g.armed && !g.onEntry && !g.live, `the title screen disarms and steps off the entry ${JSON.stringify(g)}`);
      t.equal(g.caught, 0, 'stepping off is not counted as a caught Back');
      await t.page.mouse.click(5, 5);
      await settle(t);
      t.expect(!(await bg(t)).armed, 'a press on the title screen does not arm');
      t.equal(await t.page.evaluate(() => history.length), len, 'no extra history entries');

      await t.game('setState', nearWinKlondike());
      await t.game('scene', 'game');
      await t.waitForStable();
      await tapFelt(t);
      t.expect((await bg(t)).armed, 'armed one move from a win');
      await t.game('act', 'move', 't0', 'f3');
      await settle(t, 300);
      g = await bg(t);
      t.expect((await t.state()).won && !g.armed && !g.onEntry, `a win disarms ${JSON.stringify(g)}`);
      await t.page.mouse.click(5, 5);
      await settle(t);
      t.expect(!(await bg(t)).armed, 'a press on a won table does not arm');
      await bg(t, { android: false });
    },
  },
  {
    name: 'android-05 cards repaint after the canvas context comes back',
    viewports: ['desktop'],
    async run(t) {
      await baseSettings(t, { tips: false });
      await t.game('newGame', { mode: 'klondike', draw: 1, deal: 5 });
      await t.waitForStable();
      const before = await t.game('canvasLoss');
      t.expect(before.sprites > 0 && !before.lost, `sprites cached before the loss ${JSON.stringify(before)}`);
      await t.page.evaluate(() => document.getElementById('cv').dispatchEvent(new Event('contextlost')));
      t.expect((await t.game('canvasLoss')).lost, 'contextlost noted');
      await t.page.evaluate(() => { for (const id of ['cv', 'tbl', 'amb']) { const c = document.getElementById(id); if (c) c.dispatchEvent(new Event('contextrestored')); } });
      await t.waitForStable();
      const after = await t.game('canvasLoss');
      t.equal([after.lost, after.recoveries], [false, before.recoveries + 1], 'one recovery for the three canvases');
      t.expect(after.sprites > 0, `sprites rebuilt after the restore (${after.sprites})`);
      const s = await t.state();
      t.equal(s.scene, 'game', 'still on the table');
      await t.shot('after-context-restore');
    },
  },
];
