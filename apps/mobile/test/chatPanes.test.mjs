import assert from 'node:assert/strict';
import test from 'node:test';
import { chatListPosition, chatPanes, sidebarPreference, sidebarWidth } from '../chatPanes.ts';

const screen = { paddingLeft: 0, paddingRight: 0, fold: null };
const layout = (width, height, insets = screen, fontScale = 1) =>
  chatPanes({ width, height, fontScale }, insets, true);

test('the sidebar fits portrait and landscape, then yields to the chat in narrow windows', () => {
  const portrait = layout(768, 1024);
  const landscape = layout(1194, 834);
  assert.ok(sidebarWidth(portrait) < sidebarWidth(landscape));
  for (const width of [600, 744, 768, 820, 1024, 1194, 1366]) {
    const bounds = layout(width, 768);
    assert.ok(sidebarWidth(bounds) >= 280);
    assert.ok(width - sidebarWidth(bounds, 440) >= 320);
    assert.equal(sidebarWidth(bounds, 72), 72);
  }
  assert.equal(sidebarWidth(layout(600, 400), 400), 280);
  assert.equal(sidebarWidth(landscape, 400), 400);
  assert.equal(layout(599, 1024), undefined);
  assert.equal(layout(624, 900, { ...screen, paddingLeft: 25 }), undefined);
  assert.equal(layout(800, 310), undefined);
  assert.equal(layout(800, 1024, screen, 2), undefined);
});

test('Duo keeps the physical division clear and its original resizable layout elsewhere', () => {
  assert.deepEqual(sidebarPreference(72), { width: 0, collapsed: true });
  assert.deepEqual(sidebarPreference(290), { width: 290, collapsed: false });
  const rail = sidebarPreference({ width: 400, collapsed: true });
  assert.equal(sidebarWidth(layout(600, 800), rail.width), 280);
  assert.equal(sidebarWidth(layout(1280, 800), rail.width), 400);
  const window = { width: 690, height: 920, fontScale: 1 };
  const duo = { ...screen, paddingLeft: 60 };
  assert.equal(sidebarWidth(chatPanes(window, duo, false)), 280);
  assert.deepEqual(chatPanes(window, { ...duo, fold: { start: 320, gap: 20 } }, false),
    { preferred: 320, gap: 20, fixed: true });
  assert.equal(chatPanes({ ...window, width: 390 }, screen, false), undefined);
});

test('only the visible Chats pane can change the position restored on return', () => {
  const position = chatListPosition();
  const home = {}, detail = {};
  assert.equal(position.read(), undefined);
  const blur = position.focus(home);
  position.scroll(home, 283);
  const close = position.focus(detail);
  position.scroll(home, 0);
  assert.equal(position.read(), 283);
  blur();
  position.scroll(detail, 415);
  close();
  position.scroll(detail, 0);
  position.focus(home);
  assert.equal(position.read(), 415);
  position.scroll(home, -12);
  assert.equal(position.read(), 0);
});
