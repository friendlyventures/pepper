import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyNotice, receiptPlacement } from './transcript.ts';
import { pinKeyTarget, pinNeighborSlot, pinOffset, pinReturn } from './pinOrder.ts';
import { emojiPickerHeight, reactionChoices, jumpOffset, messageMenuLayout, observedPage, readableRow, restoreOffset, removedRowKeys, rebaseTranscript, transcriptMetrics, transcriptRange } from './layout.ts';
import { withNews, newsRowKey } from './news.ts';
import { accountNavigation, filterLayout, inboxFilters, inboxLayout, inboxWidthChanged, pinGrid, rowHeight, sidebarWidth, windowMode } from './inboxLayout.ts';

test('a single unread opens at its beginning when tall and at the live edge when short', () => {
  const pane = { content: 3000, viewport: 480 };
  const header = 49, composer = 60;
  const latest = (height) => pane.content - composer - height;
  // A 710-point message at the live edge would hide the divider and its first 339 points.
  assert.equal(restoreOffset(latest(710), header, pane), 2181);
  assert.equal(restoreOffset(latest(70), header, pane), 2520);
  assert.equal(restoreOffset(latest(371), header, pane), 2520);
  assert.equal(restoreOffset(latest(372), header, pane), 2519);
  assert.equal(restoreOffset(latest(710), header, { ...pane, content: 0 }), 2181);
  assert.equal(restoreOffset(100, header, { ...pane, content: 320 }), 0);
});

test('returning to unread keeps the page mounted through a missing scroll or stale resize', () => {
  const chat = { content: 2750, viewport: 470 };
  const scroll = (rows, pane) => ({ contentSize: { height: rows }, layoutMeasurement: { height: pane } });
  assert.equal(observedPage(null, chat), false);
  assert.equal(observedPage(scroll(2695, 470), chat), false);
  assert.equal(observedPage(scroll(2750, 760), chat), false);
  assert.equal(observedPage(scroll(2750, 0), { ...chat, viewport: 0 }), false);
  assert.equal(observedPage(scroll(2750, 470), chat), true);
});

test('empty Chats search gives the list space until filters are opened or used', () => {
  assert.equal(inboxFilters('', 'all', false), false);
  assert.equal(inboxFilters('', 'all', true), true);
  assert.equal(inboxFilters('', 'media', false), true);
  assert.equal(inboxFilters('Jo', 'all', false), true);
});

test('a keyboard move in pinned rows travels one chat height in either desktop layout', () => {
  for (const width of [375, sidebarWidth(930, true)]) {
    const grid = pinGrid(width, true);
    const next = pinKeyTarget(1, 'ArrowDown', grid.columns, 5);
    assert.equal(next, 2);
    assert.equal(Math.floor(next / grid.columns) * grid.height, 2 * rowHeight);
    assert.ok(pinGrid(width).columns > 1);
  }
});

test('news sits after equally recent chats and preserves the conversation on return', () => {
  const chats = [34, 31, 30, 24].map(time => ({ time }));
  const post = { id: 1, title: 'News', body: 'Test', publishedAt: 30 };
  const rows = withNews(chats, post, row => row.time);
  assert.deepEqual(rows.map(row => row.key ?? row.time), [34, 31, 30, newsRowKey, 24]);
  assert.deepEqual(withNews([], post, row => row.time), [{ key: newsRowKey, post }]);
  assert.equal(withNews(chats, undefined, row => row.time), chats);
  assert.equal(accountNavigation('news').retainChat, true);
});

test('the requests shortcut counts incoming contacts and groups only and leaves chat order intact', async () => {
  const { pendingRequests, requestRowKey, withRequests } = await import('./incoming.ts');
  const chats = [{ key: 'chat' }, { key: newsRowKey }];
  const requests = { outgoing: [{}], incoming: [] };
  assert.deepEqual(withRequests(chats, pendingRequests({ requests })), chats);
  const groups = { invitations: [{}] };
  assert.equal(withRequests([], pendingRequests({ groups }))[0].requestCount, 1);
  requests.incoming.push({}, {});
  const [shortcut, ...rest] = withRequests(chats, pendingRequests({ requests, groups }));
  assert.equal(shortcut.key, requestRowKey);
  assert.equal(shortcut.requestCount, 3);
  assert.deepEqual(rest, chats);
});

test('opening requests preserves the transcript and waits for fresh pending state', async () => {
  const { requestNotice } = await import('./incoming.ts');
  const pending = { connection: 'online', requests: { incoming: [{ id: 'other' }] } };
  assert.equal(accountNavigation('requests').retainChat, true);
  assert.match(requestNotice({ ...pending, connection: 'offline' }), /Reconnect/);
  assert.match(requestNotice({ ...pending, catchingUp: true }), /Checking/);
  assert.match(requestNotice({ connection: 'online' }), /No pending/);
  assert.equal(requestNotice(pending), undefined);
  assert.equal(requestNotice({ connection: 'online', groups: { invitations: [{}] } }), undefined);
});

test('a lifted pin returns to its own center without a scale offset or overshoot', () => {
  const slot = { left: 120, top: 10, width: 100, height: 120 };
  // Release 30 points below the slot while the pin is still 5% larger.
  const drawn = { left: 117.5, top: 37, width: 105, height: 126 };
  assert.deepEqual(pinOffset(drawn, slot), { x: 0, y: 30 });
  assert.deepEqual(pinOffset(drawn, { ...slot, left: 220 }), { x: -100, y: 30 });
  const remaining = Array.from({ length: 26 }, (_, i) => 30 * (1 - pinReturn(i / 25)));
  assert.equal(remaining[0], 30);
  assert.equal(remaining.at(-1), 0);
  assert.ok(remaining.every((y, i) => !i || y < remaining[i - 1]));
});

test('a drag and a keyboard move open the same slot across rows, including a short last row', () => {
  const down = pinKeyTarget(2, 'ArrowDown', 3, 5);
  assert.equal(down, 4);
  assert.deepEqual([0, 1, 3, 4].map(i => pinNeighborSlot(i, 2, down)), [0, 1, 2, 3]);
  assert.equal(pinKeyTarget(4, 'ArrowDown', 3, 5), 4);
  const up = pinKeyTarget(4, 'ArrowUp', 3, 5);
  assert.deepEqual([0, 1, 2, 3].map(i => pinNeighborSlot(i, 4, up)), [0, 2, 3, 4]);
  assert.equal(pinKeyTarget(1, 'ArrowUp', 1, 5), 0);
});

test('saving a note never adds a temporary footer, but failures still have a retry row', () => {
  const transition = saved => ['queued', 'saved', 'sent', 'failed'].map(status => receiptPlacement(true, saved, status));
  assert.deepEqual(transition(true), ['beside', 'none', 'none', 'footer']);
  assert.deepEqual(transition(false), ['footer', 'footer', 'footer', 'footer']);
  assert.equal(receiptPlacement(false, true, 'queued'), 'none');
});

test('search and reply targets stay visible behind a tall draft and the glass header', () => {
  assert.equal(jumpOffset({ y: 700, height: 80 }, 600, 50, 150), 490);
  assert.equal(jumpOffset({ y: 700, height: 800 }, 600, 50, 150), 650);
  assert.equal(jumpOffset({ y: 50, height: 80 }, 600, 50, 150), 0);
});

test('the desktop reaction strip keeps selected shortcuts when promoting multiple custom reactions', () => {
  const quick = ['❤️', '👍', '😁', '🎉', '🤯', '👎', '💯'];
  assert.deepEqual(reactionChoices(quick, []), quick);
  assert.deepEqual(reactionChoices(quick, ['🎉', '💯']), quick);
  assert.deepEqual(reactionChoices(quick, ['⭐', '💯', '🐝', '🎉']), ['⭐', '🐝', '❤️', '👍', '😁', '🎉', '💯']);
  assert.deepEqual(reactionChoices(quick, [...quick, '⭐']), ['⭐', ...quick.slice(0, -1)]);
  assert.deepEqual(reactionChoices([], ['⭐']), []);
});

test('reaction menus keep the strip in place and search inside the transcript at either edge', () => {
  for (const pane of [
    { x: 0, y: 0, width: 375, height: 540 },
    { x: 279, y: 30, width: 651, height: 600 },
    { x: 80, y: 30, width: 260, height: 280 },
  ]) {
    for (const point of [undefined, { x: pane.x, y: pane.y }, { x: pane.x + pane.width, y: pane.y + pane.height }]) {
      const menu = messageMenuLayout(pane, point, 270, true);
      assert.deepEqual(messageMenuLayout(pane, point, emojiPickerHeight, true), menu);
      assert.ok(menu.left > 0 && menu.left + menu.width < pane.width);
      assert.ok(menu.top > 0 && menu.top + Math.min(menu.maxHeight, emojiPickerHeight) < pane.height);
      if (!point) assert.equal(menu.left + menu.width / 2, pane.width / 2);
    }
    const center = { x: pane.x + pane.width / 2, y: pane.y + 50 };
    const tall = messageMenuLayout(pane, center, 600, true);
    assert.equal(tall.left + tall.width / 2, pane.width / 2);
    assert.ok(tall.top + Math.min(tall.maxHeight, 600) < pane.height);
  }
});

test('the reaction menu clears selected text in a compact window, or uses a wide side gutter', () => {
  const text = { left: 10, right: 283, top: 285, bottom: 392 };
  const compact = messageMenuLayout({ x: 0, y: 0, width: 375, height: 510 }, { x: 30, y: 305 }, 311, true, text);
  assert.ok(compact.top + compact.maxHeight <= text.top - 8);
  assert.ok(compact.maxHeight > 250);
  const photo = { left: 285, right: 518, top: 96, bottom: 534 };
  const wide = messageMenuLayout({ x: 270, y: 0, width: 660, height: 630 }, { x: 335, y: 430 }, 280, true, photo);
  assert.ok(270 + wide.left >= photo.right + 8);
  assert.ok(wide.top + emojiPickerHeight <= 622);
});

test('the glass header and a growing composer do not trigger early read receipts', () => {
  assert.equal(readableRow(105, 30, 149, 400), false);
  assert.equal(readableRow(355, 35, 149, 400), true);
  assert.equal(readableRow(355, 35, 149, 365), false);
  assert.equal(readableRow(140, 550, 149, 365), true);
});

test('a selected conversation stays visible when crossing both resize thresholds', () => {
  const resize = width => inboxLayout(windowMode(width), false, true, false);
  assert.deepEqual([680, 679, 440, 439, 320, 520, 930].map(resize),
    ['split', 'rail', 'rail', 'detail', 'detail', 'rail', 'split']);
});

test('live resize preserves the sidebar grid and filters without rerendering on each point', () => {
  const widths = Array.from({ length: 801 }, (_, i) => 320 + i);
  for (const detail of [false, true]) {
    let rendered = widths[0];
    let changes = 0;
    for (const width of [...widths, ...widths.toReversed()]) {
      const layout = inboxLayout(windowMode(width), false, detail, false);
      const split = layout === 'split';
      const pins = split || layout === 'list';
      if (inboxWidthChanged(rendered, width, split, pins)) {
        rendered = width;
        changes++;
      }
      assert.equal(inboxLayout(windowMode(rendered), false, detail, false), layout);
      if (!pins) continue;
      assert.equal(filterLayout(rendered, split, false), filterLayout(width, split, false));
      assert.deepEqual(pinGrid(sidebarWidth(rendered, split)), pinGrid(sidebarWidth(width, split)));
    }
    assert.ok(changes < widths.length);
  }
});

test('hiding the sidebar cannot strand someone without a chat list or search', () => {
  for (const width of [320, 440, 930]) {
    const mode = windowMode(width);
    assert.equal(inboxLayout(mode, true, false, false), 'list');
    assert.equal(inboxLayout(mode, true, true, true), 'list');
    assert.equal(inboxLayout(mode, true, true, false), 'detail');
  }
});

test('settings pages return to the index without losing the chat behind it', async () => {
  const { settingsTitles, isSettingsSection } = await import('../../mobile/settingsSections.ts');
  for (const section of Object.keys(settingsTitles)) {
    assert.deepEqual(accountNavigation(section), { parent: 'settings', retainChat: true });
  }
  assert.equal(accountNavigation('settings').parent, null);
  assert.equal(accountNavigation('profile').parent, null);
  assert.equal(isSettingsSection('constructor'), false);
  assert.equal(isSettingsSection(['account']), false);
});

test('tall link cards and new short messages only change their own reserved heights', () => {
  const rows = Array.from({ length: 50 }, (_, i) => String(i));
  const metrics = transcriptMetrics(String);
  const before = metrics.offsets(rows);
  metrics.measure('46', 441);
  metrics.measure('39', 33);
  const after = metrics.offsets(rows);
  assert.equal(after[39], before[39]);
  assert.equal(after[46] - after[39], 33 + before[46] - before[40]);
  assert.equal(after[47] - after[46], 441);
  const calls = new Map([['46', 96]]);
  assert.equal(metrics.offsets(rows, calls)[47], after[47] + 96);
  assert.deepEqual(metrics.offsets(rows), after);
  const initial = { first: 40, end: 50 };
  const range = transcriptRange(after, initial, after[41], 478);
  assert.ok(range.first < 40 && range.end === 50);
  assert.equal(transcriptRange(after, range, after[41] - 15, 478), range);
});

test('a rolling 200-message page keeps mounted identities through prepends and appends', () => {
  const ids = Array.from({ length: 250 }, (_, i) => String(i));
  const newer = ids.slice(50), older = ids.slice(0, 200);
  const visible = { first: 2, end: 23 };
  const moved = rebaseTranscript(newer, older, visible, String);
  assert.deepEqual(older.slice(moved.first, moved.end), newer.slice(2, 23));
  assert.deepEqual(rebaseTranscript(older, newer, moved, String), visible);
  const deleted = older.filter(id => id !== '52' && id !== '72');
  const kept = rebaseTranscript(newer, deleted, visible, String);
  assert.equal(kept.end - kept.first, 21);
  assert.ok(deleted.slice(kept.first, kept.end).includes('62'));
});

test('one sync can page, change an album cover and remove nonadjacent messages', () => {
  const before = ['page', 'a', 'album:old', 'b', 'held', 'c'];
  const after = ['album:new', 'held', 'arrived'];
  const consulted = [];
  const removed = removedRowKeys(before, after, row => row.split(':')[0], row => {
    consulted.push(row);
    return row !== 'page';
  });
  assert.deepEqual(removed, ['a', 'b', 'c']);
  assert.deepEqual(consulted, ['page', 'a', 'b', 'c']);
});

test('empty desktop caches never claim chats are missing during an outage or catch-up', () => {
  const wake = () => {};
  for (const surface of ['chats', 'messages']) {
    const chat = { connection: 'offline', reconnect: wake };
    assert.equal(emptyNotice(chat, surface), undefined);
    assert.equal(emptyNotice(chat, surface, 'Reconnecting…').reconnect, wake);
    assert.equal(emptyNotice({ ...chat, connection: 'revoked' }, surface, 'Reconnecting…'), undefined);
    assert.equal(emptyNotice({ ...chat, catchingUp: true }, surface, 'Updating…'), undefined);
    assert.equal(emptyNotice({ connection: 'online', catchingUp: true }, surface), undefined);
    assert.deepEqual(emptyNotice({ connection: 'online' }, surface), { label: 'No ' + surface + ' yet' });
  }
});
