import assert from 'node:assert/strict';
import test from 'node:test';
import { pinActionLayout } from '../pinActionLayout.ts';

const screen = { paddingLeft: 0, paddingRight: 0, paddingTop: 48, bottom: 34, fold: null };

for (const rows of [2, 3]) test(`phone menu keeps ${rows} actions clear of edges and the held pin`, () => {
  for (const window of [{ width: 393, height: 852, fontScale: 1 }, { width: 320, height: 570, fontScale: 2 }]) {
    const scene = { left: 0, top: 24, width: window.width, height: window.height - 24 };
    for (const left of [0, window.width - 100]) {
      for (const top of [80, window.height - 160]) {
        const menu = pinActionLayout({ left, top, width: 100, height: 116 }, scene, screen, window, rows);
        const y = menu.top + scene.top;
        const bottom = y + rows * menu.rowHeight + 8;
        assert.ok(y >= screen.paddingTop && bottom <= window.height - screen.bottom);
        assert.ok(y >= top + 116 || bottom <= top);
        assert.ok(menu.left >= 0 && menu.left + menu.width <= window.width);
      }
    }
  }
});

test('Duo opens beside compact avatars and keeps a full grid menu on the correct side of the fold', () => {
  const window = { width: 690, height: 920, fontScale: 1 };
  const geometry = { ...screen, paddingLeft: 60, fold: { start: 320, gap: 20 } };
  const scene = { left: 16, top: 0, width: 674, height: 920 };
  const pin = { left: 60, top: 120, width: 72, height: 62 };
  const menu = pinActionLayout(pin, scene, geometry, window);
  assert.ok(menu.left + scene.left >= pin.left + pin.width);
  assert.ok(menu.left + scene.left + menu.width <= 380);
  const edge = pinActionLayout({ ...pin, left: 270, width: 110 }, scene, geometry, window);
  assert.ok(edge.left + scene.left + edge.width <= 380);
});
