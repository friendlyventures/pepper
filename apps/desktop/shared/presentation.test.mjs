import assert from 'node:assert/strict';
import test from 'node:test';
import { fitScreen, panScreen, presentationFrame, presentationKey, sceneTransform } from './presentation.ts';

const narrow = { width: 320, height: 400 };
const wide = { width: 960, height: 540 };
const screen = { width: 1920, height: 1080 };

test('Windows center offsets and Mac frames agree across resize and rotation', () => {
  const zoom = { scale: 2, x: -0.5, y: 0.5 };
  for (const port of [narrow, wide]) {
    for (const source of [screen, { width: 1080, height: 1920 }]) {
      const mac = presentationFrame(port, source, zoom);
      const win = sceneTransform(port, source, zoom);
      assert.equal(win.zoom, zoom.scale);
      assert.equal(win.panX + (port.width - mac.width) / 2, mac.left);
      assert.equal(win.panY + (port.height - mac.height) / 2, mac.top);
    }
  }
  assert.deepEqual(sceneTransform(narrow, { width: 0, height: 0 }, zoom), { zoom: 1, panX: 0, panY: 0 });
});

test('fit waits for a real frame and keeps letterboxing centered while dragging', () => {
  assert.equal(presentationFrame(narrow, { width: 0, height: 0 }, fitScreen), undefined);
  assert.deepEqual(presentationFrame(narrow, screen, fitScreen), { left: 0, top: 110, width: 320, height: 180 });
  const zoom = presentationKey(narrow, screen, fitScreen, '+');
  const atEdge = panScreen(narrow, screen, zoom, -3000, 900);
  assert.deepEqual(presentationFrame(narrow, screen, atEdge), { left: -160, top: 65, width: 480, height: 270 });
  const portrait = { width: 1080, height: 1920 };
  const rotated = presentationFrame(wide, portrait, panScreen(wide, portrait, atEdge, 3000, -3000));
  assert.equal(rotated.left, (wide.width - rotated.width) / 2);
  assert.equal(rotated.top + rotated.height, wide.height);
});

test('arrows pan, zoom keeps the focal point through resize, and Escape only consumes a reset', () => {
  let zoom = fitScreen;
  const key = k => { zoom = presentationKey(wide, screen, zoom, k); };
  key('-');
  assert.deepEqual(zoom, fitScreen);
  key('=');
  key('ArrowRight');
  key('ArrowDown');
  const pos = presentationFrame(wide, screen, zoom);
  assert.equal(pos.left, -288);
  assert.equal(pos.top, -183);
  for (let i = 0; i < 10; i++) key('+');
  assert.equal(zoom.scale, 4);
  const resized = presentationFrame(narrow, wide, zoom);
  assert.equal((160 - resized.left) / resized.width, (480 - pos.left) / pos.width);
  key('0');
  assert.deepEqual(zoom, fitScreen);
  key('+');
  key('Escape');
  assert.deepEqual(zoom, fitScreen);
  key('Escape');
  assert.equal(zoom, undefined);
});
