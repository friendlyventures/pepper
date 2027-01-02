import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { appOnlyOptions, tabUnread } from '../botUi.ts';
import { inboxContentAt, listChats } from '../groups.ts';
import { botTimeline } from '../botPlacement.ts';

const hook = registerHooks({ resolve(name, context, next) {
  return next(name.startsWith('./') && !name.endsWith('.ts') ? name + '.ts' : name, context);
} });
const { cachedAppOnly, createBotUI } = await import('../botUiSession.ts');
hook.deregister();

const bot = { id: 'bot', bot: { status: 'connected', assigned: true, accessRevision: 'first' } };
const group = { id: 'group:1', group: { creator: 'me', members: [bot] } };
const tab = { id: 'tab1', viewId: 'feeds', botId: bot.id, botName: 'RSS', surface: 'tab', created: 1,
  title: 'Feeds', fallback: 'No feeds', revision: 1, blocks: [{ type: 'button', actionId: 'add', label: 'Add' }],
  notify: false, unread: false, open: false, private: false, approved: true, canApprove: true, alerts: false };

function client(who, request, peer = bot, disk = new Map(), uuid) {
  let active = true, open = true, ui, seq = 0;
  const directory = [peer], writes = [], visible = [];
  const session = createBotUI({
    request: async body => { writes.push(body); return request(body); },
    account: 'me', directory, publish: snapshot => {
      ui = snapshot;
      const app = snapshot.forPeer(peer.id);
      if (app && !app.loading) visible.push(app.selected?.id);
    }, uuid: uuid ?? (() => who + ++seq),
    store: { read: () => disk, save: (key, raw) => raw ? disk.set(key, raw) : disk.delete(key) },
    current: () => open, active: () => active,
  });
  return {
    app: () => ui.forPeer(peer.id), visible, writes, disk, focus: () => ui.focus(peer.id),
    close: () => { open = false; }, offline: () => { active = false; },
    wake: async (version, people = directory) => { session.sync(version, people); await setImmediate(); },
  };
}

test('legacy alert activity survives a paired read, quiet refresh and offline restart only within its grant', async () => {
  const direct = { ...tab, surface: 'message', direct: true, createdMs: 1700, unread: true };
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [direct] };
  const phone = client('phone', () => page);
  const desktop = client('desktop', () => page);
  const check = (device, time) => {
    const botUI = { forPeer: device.app };
    assert.equal(inboxContentAt({ botUI }, bot.id), time);
    assert.deepEqual(listChats([bot], [], [], {}, botUI), time ? [bot] : []);
  };
  await Promise.all([phone.wake(1), desktop.wake(1)]);
  check(phone, 1700);
  // Simulate a cache written before the client learned to retain alert times.
  const disk = new Map([[bot.id, JSON.stringify({ page, edits: [], accessRevision: 'first' })]]);
  const returning = client('returning', () => page, bot, disk);
  page.views = [{ ...direct, unread: false }];
  page.revision++;
  await phone.wake(2);
  check(phone, 1700);
  page.views = [{ ...direct, unread: false, revision: 2, blocks: [{ type: 'text', text: 'Updated' }] }];
  page.revision++;
  for (const device of [phone, desktop, returning]) {
    await device.wake(3);
    assert.equal(device.app().messages[0].unread, false);
    check(device, 1700);
    check(client('offline', () => assert.fail(), bot, device.disk), 1700);
  }
  const silent = client('silent', () => page);
  await silent.wake(3);
  check(silent, 0);
  const changed = { ...bot, bot: { ...bot.bot, accessRevision: 'new' } };
  await desktop.wake(4, [changed]);
  check(desktop, 0);
  page.views = [{ ...direct, revision: 3, unread: false, alertAt: 8900 }];
  page.revision = 4;
  await phone.wake(4);
  check(phone, 8900);
  page.views = [{ ...direct, viewId: 'other', revision: 4, unread: false }];
  await phone.wake(++page.revision);
  check(phone, 0);
});

test('legacy tab and attached notice clocks end with the scoped view', async () => {
  const notice = { ...tab, id: 'notice', surface: 'message', viewId: 'notice:' + tab.id,
    noticeFor: tab.viewId, private: true, created: 3, notify: true };
  const page = { ok: true, selected: null, ack: 0, revision: 1, views: [{ ...tab, notify: true }, notice] };
  const phone = client('phone', () => page, group);
  const activity = () => inboxContentAt({ botUI: { forPeer: phone.app } }, group.id);
  await phone.wake(1);
  page.views = [{ ...tab, revision: 2 }, { ...notice, revision: 2, notify: false }];
  await phone.wake(++page.revision);
  assert.equal(activity(), 3000);
  page.views.pop();
  await phone.wake(++page.revision);
  assert.equal(activity(), 1000);
  page.views = [{ ...tab, approved: false, revision: 3 }];
  await phone.wake(++page.revision);
  page.views = [{ ...tab, revision: 4 }, { ...notice, notify: false, revision: 4 }];
  await phone.wake(++page.revision);
  assert.equal(activity(), 0);
});

test('direct cards follow their triggering messages, stay in place on revision and leave with the grant', async () => {
  const one = { ...tab, id: 'one', viewId: 'tracking', surface: 'message', direct: true, createdMs: 1700, canApprove: false };
  const two = { ...one, id: 'two', viewId: 'later', createdMs: 1900 };
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [two, one,
    { ...one, id: 'bad', createdMs: 2100 }, { ...one, id: 'unsafe', archive: true }] };
  const phone = client('phone', () => page);
  await phone.wake(1);
  const rows = [{ createdAt: 1500 }, { createdAt: 1800 }];
  const placement = () => {
    const events = botTimeline(phone.app().messages, rows, true, false);
    assert.deepEqual(events.before.get(rows[1]).map(v => v.id), ['one']);
    assert.deepEqual(events.tail.map(v => v.id), ['two']);
    assert.equal(events.archived.size, 0);
  };
  placement();
  const original = phone.app().messages[0];
  const legacy = new Map([[bot.id, JSON.stringify({ page: { ...page, views: [tab, one] }, edits: [] })]]);
  const upgraded = client('legacy', () => page, bot, legacy);
  assert.deepEqual(upgraded.app().messages, []);
  assert.deepEqual(JSON.parse(legacy.get(bot.id)).page.views.map(v => v.id), [tab.id]);
  page.revision++;
  page.views[1] = { ...one, revision: 2, title: 'Delivered' };
  await phone.wake(2);
  placement();
  assert.equal(phone.app().messages[0].title, 'Delivered');
  await assert.rejects(phone.app().invoke(original, 'add'));
  const room = client('room', () => page, group);
  await room.wake(2);
  assert.deepEqual(room.app().messages, []);
  const restored = client('phone', () => page, bot, phone.disk);
  assert.equal(restored.app().messages[0].createdMs, 1700);
  restored.offline();
  await restored.wake(2, [{ ...bot, bot: { ...bot.bot, accessRevision: 'changed' } }]);
  assert.equal(restored.disk.has(bot.id), false);
  assert.deepEqual(restored.app().messages, []);
});

test('a focused quiet tab advances paired progress independently of alerts or the selected tab', async () => {
  const blocks = [{ type: 'article', newSince: 5, title: 'Latest', source: 'Journal' }];
  const feed = { ...tab, blocks, cursor: 5, seenCursor: 0 };
  const other = { ...tab, id: 'tab2', viewId: 'second' };
  const page = { ok: true, ack: 0, selected: other.id, revision: 1, views: [feed, other] };
  const request = body => {
    if (body.action === 'seen') {
      assert.deepEqual(body, { action: 'seen', peer: bot.id, id: tab.id, revision: 1 });
      page.views[0] = { ...feed, seenCursor: feed.cursor };
      page.revision++;
    }
    return page;
  };
  const a = client('phone', request), b = client('desktop', request);
  await a.wake(1);
  await b.wake(1);
  const quiet = a.app().tabs[0];
  assert.deepEqual(quiet.blocks, blocks);
  assert.equal(quiet.unread, false);
  a.app().seen(quiet);
  assert.equal(a.writes.length, 1);
  const leave = a.focus();
  a.app().seen(quiet);
  await setImmediate();
  leave();
  await b.wake(2);
  for (const s of [a, b, client('phone', request, bot, a.disk)]) {
    assert.equal(s.app().tabs[0].seenCursor, 5);
    assert.equal(s.app().selected.id, other.id);
    assert.deepEqual(s.app().messages, []);
  }
  assert.deepEqual(a.writes.map(w => w.action), ['sync', 'seen']);
  assert.deepEqual(b.writes.map(w => w.action), ['sync', 'sync']);
});

test('independent notices cannot leak into Chat, attach to another bot or clear a later alert', async () => {
  const other = { ...bot, id: 'second' };
  const room = { ...group, group: { ...group.group, members: [bot, other] } };
  const copy = { ...tab, id: 'other', botId: other.id };
  const notice = { ...tab, id: 'n', viewId: 'notice:' + tab.id, noticeFor: tab.viewId,
    surface: 'message', private: true, unread: true, notify: true, alerts: true };
  const card = { ...notice, id: 'card', viewId: 'vote', noticeFor: undefined };
  const page = { ok: true, ack: 0, selected: tab.id, revision: 1, views: [notice, card, copy, tab,
    { ...notice, id: 'spoof', botId: other.id }, { ...notice, id: 'withdrawn', viewId: 'notice:old' }] };
  const a = client('phone', body => {
    if (body.action === 'seen') {
      assert.deepEqual(body, { action: 'seen', peer: room.id, id: notice.id, revision: 2 });
      page.views[0] = { ...page.views[0], unread: false };
      page.revision++;
    }
    return page;
  }, room);
  a.focus();
  await a.wake(1);
  const old = a.app();
  assert.deepEqual(old.notices.map(v => v.id), [notice.id]);
  assert.equal(old.notices[0].alerts, false);
  assert.deepEqual(old.messages.map(v => v.id), [card.id]);
  assert.equal(tabUnread(old, copy), false);
  assert.equal(tabUnread(old, tab), true);
  await assert.rejects(old.invoke(notice, 'add'));
  page.views[0] = { ...notice, revision: 2 };
  page.revision++;
  await a.wake(2);
  old.seen(tab);
  a.app().seen(copy);
  assert.equal(a.writes.length, 2);
  a.app().seen(tab);
  await setImmediate();
  assert.equal(tabUnread(a.app(), tab), false);
  assert.equal(a.app().messages[0].unread, true);
  assert.equal(a.app().selected.revision, tab.revision);
  page.views = [notice, card, copy];
  page.revision++;
  await a.wake(page.revision);
  assert.deepEqual(a.app().notices, []);
  assert.equal(a.app().selected, undefined);
  assert.doesNotMatch(a.disk.get(room.id), /notice:tab1/);
});

test('private notice feedback belongs only to the initiating tab and is never restored from disk', async () => {
  const requestId = '10000000-0000-4000-8000-000000000002';
  const active = { ...tab, supportsAppOnly: true, appOnly: true };
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [active] };
  const a = client('phone', () => page, group, new Map(), () => requestId);
  const b = client('desktop', () => page, group);
  a.focus();
  b.focus();
  await a.wake(1);
  await b.wake(1);
  const events = [];
  await a.app().invoke(active, 'add', {}, event => events.push(event.text));
  const text = 'Target updated';
  page.views.push({ ...tab, id: 'reply', viewId: 'notice:' + tab.id, noticeFor: tab.viewId,
    surface: 'message', private: true, fallback: text, blocks: [{ type: 'text', text }],
    feedback: { kind: 'toast', text, requestId } });
  for (const version of [2, 3]) {
    page.revision = version;
    for (const phone of [b, a]) {
      await phone.wake(version);
      assert.deepEqual(phone.app().messages, []);
      assert.equal(phone.app().appOnly.revision, tab.revision);
      assert.doesNotMatch(phone.disk.get(group.id), /Target updated|requestId/);
    }
    assert.deepEqual(events, [text]);
  }
});

test('leaving the page cancels its queued exposure, and stale revisions cannot advance a cursor', async () => {
  const feed = { ...tab, cursor: 12, seenCursor: 0 };
  const page = { ok: true, ack: 0, selected: tab.id, revision: 1, views: [feed] };
  const pending = Promise.withResolvers();
  const a = client('phone', body => body.action === 'invoke' ? pending.promise : page);
  a.focus();
  await a.wake(1);
  const invoke = a.app().invoke(feed, 'add');
  const release = a.app().seen(feed);
  release();
  pending.resolve(page);
  await invoke;
  page.views = [{ ...feed, revision: 2, cursor: 14 }];
  page.revision++;
  await a.wake(2);
  a.app().seen(feed);
  assert.deepEqual(a.writes.map(w => w.action), ['sync', 'invoke', 'sync']);
});

test('a live bot response is private to one focused device and never reaches cached or restored pages', async () => {
  const menu = [{ label: 'Add', actionId: 'more', prompt: { title: 'Add', label: 'Website', field: 'url', submit: 'Add' } }];
  const offer = { ...tab, menu, appOnly: true, supportsAppOnly: true };
  const page = { ok: true, ack: 0, revision: 1, selected: tab.id, views: [offer] };
  const feedback = { kind: 'toast', text: 'Added', requestId: '00000000-0000-4000-8000-000000000001' };
  const a = client('a', () => page, bot, new Map(), () => feedback.requestId);
  const b = client('b', () => page, bot, new Map(), () => feedback.requestId.replace(/1$/, '2'));
  a.focus();
  b.focus();
  const events = [];
  for (const phone of [a,b]) {
    await phone.wake(1);
    assert.deepEqual(phone.app().appOnly.menu, menu);
    await phone.app().invoke(offer, 'more', { url: 'https://example.org' },
      value => events.push([phone === a ? 'a' : 'b', value]));
  }
  assert.deepEqual(events, []);
  page.views = [{ ...offer, revision: 2, feedback }];
  for (const version of [2,3]) {
    page.revision = version;
    await a.wake(version);
    await b.wake(version);
    assert.deepEqual(events, [['a', feedback]]);
    for (const phone of [a,b]) {
      assert.equal(phone.app().appOnly.feedback, undefined);
      assert.doesNotMatch(phone.disk.get(bot.id), /Added|requestId|example.org/);
    }
  }
  a.close();
  const restored = client('a', () => page, bot, a.disk);
  restored.focus();
  await restored.wake(3);
  assert.equal(restored.app().appOnly.feedback, undefined);
  assert.deepEqual(events, [['a', feedback]]);
});

test('group responses require a live source, private recipient, matching identity and uninterrupted focus', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const feedback = { kind: 'error', text: 'Try again', requestId: '10000000-0000-4000-8000-000000000001' };
  const reply = { ...tab, surface: 'message', id: 'reply', private: true, feedback };
  for (const change of ['public', 'withdrawn', 'blocked', 'malformed', 'blur', 'late', 'valid']) {
    const page = { ok: true, ack: 0, revision: 1, selected: tab.id, views: [tab] };
    const a = client('a', () => page, group, new Map(), () => feedback.requestId);
    const blur = a.focus();
    await a.wake(1);
    const events = [];
    await a.app().invoke(tab, 'add', {}, result => events.push(result));
    if (change === 'blur') { blur(); a.focus(); }
    if (change === 'late') t.mock.timers.tick(60_000);
    const item = change === 'public' ? { ...reply, private: false } :
      change === 'malformed' ? { ...reply, feedback: { ...feedback, kind: 'html' } } : reply;
    page.views = change === 'withdrawn' ? [item] : [tab, item];
    await a.wake(++page.revision, change === 'blocked' ? [group, { ...bot, bot: { ...bot.bot, blocked: true } }] : undefined);
    assert.deepEqual(events, change === 'valid' ? [feedback] : []);
  }
});

test('menus cannot attach to messages, collide with root actions or escape a malformed view', async () => {
  const menu = [{ label: 'Visit', actionId: 'go' }];
  const page = { ok: true, ack: 0, revision: 1, selected: tab.id, views: [
    { ...tab, menu: [{ label: 'Wrong', actionId: 'add' }] },
    { ...tab, menu, id: 'message', surface: 'message' },
    { ...tab, menu, id: 'broken', blocks: [{ type: 'script' }] },
  ] };
  const a = client('a', () => page);
  await a.wake(1);
  assert.equal(a.app().tabs.length, 2);
  for (const view of [...a.app().tabs, ...a.app().messages]) assert.equal(view.menu, undefined);
});

test('offline selection survives restart, converges across paired clients without messages, and falls back after removal', async () => {
  const state = { ok: true, revision: 0, views: [tab], selected: null };
  const paired = (id, disk) => {
    let ack = 0;
    return client(id, body => {
      if (body.action === 'select') {
        ack = body.seq;
        state.selected = body.id;
        state.revision++;
      }
      return { ...state, ack };
    }, group, disk);
  };
  let a = paired('phone');
  const b = paired('desktop');
  await a.wake(undefined);
  assert.equal(a.writes.length, 0); // Old node.
  await a.wake(0);
  await b.wake(0);
  a.offline();
  a.app().select(tab);
  assert.equal(a.app().selected.id, tab.id);
  a.close();
  a = paired('phone', a.disk);
  assert.equal(a.app().selected.id, tab.id);
  assert.equal(a.app().loading, true);
  await a.wake(0);
  await b.wake(state.revision);
  assert.equal(b.app().selected.id, tab.id);
  assert.equal(b.app().loading, false);
  b.app().select();
  await setImmediate();
  await a.wake(state.revision);
  assert.equal(a.app().selected, undefined);
  a.offline();
  a.app().select(tab);
  a.close();
  state.views = [];
  a = paired('phone', a.disk);
  await a.wake(++state.revision);
  assert.equal(a.app().selected, undefined);
  assert.deepEqual(a.writes.map(w => w.action), ['sync']);
});

test('a late acknowledgement cannot clobber a newer choice or replay after a sibling takes over', async () => {
  const first = Promise.withResolvers();
  const page = { ok: true, ack: 0, revision: 1, views: [tab], selected: null };
  const a = client('phone', async body => {
    if (body.seq === 1) return first.promise;
    if (body.seq === 2) throw new Error('response lost');
    return page;
  });
  await a.wake(1);
  a.app().select(tab);
  a.app().select();
  first.resolve({ ...page, revision: 2, selected: tab.id, ack: 1 });
  await setImmediate();
  assert.equal(a.app().selected, undefined);
  assert.deepEqual(a.writes.map(w => w.seq), [undefined, 1, 2]);
  a.close();
  const resumed = client('phone', () => ({ ...page, revision: 4, selected: tab.id, ack: 2 }), bot, a.disk);
  await resumed.wake(4);
  assert.equal(resumed.app().selected.id, tab.id);
  assert.deepEqual(resumed.writes.map(w => w.action), ['sync']);
});

for (const peer of [bot, group]) test('only the invoking foreground conversation can open its keyboard once in ' + peer.id, async () => {
  const page = { ok: true, ack: 0, revision: 1, views: [tab], selected: null };
  const a = client('phone', () => page, peer);
  const b = client('desktop', () => page, peer);
  const blur = a.focus();
  b.focus();
  await a.wake(1);
  await b.wake(1);
  await Promise.all([a, b].map(c => c.app().invoke(tab, 'add', { field: 'one-off input' })));
  const keyboard = { ...tab, surface: 'keyboard', id: 'kb', open: true, private: true, openRequestId: 'phone1' };
  page.views = [tab, keyboard];
  await a.wake(++page.revision);
  await b.wake(page.revision);
  assert.equal(b.app().keyboards[0].open, false);
  assert.equal(a.app().keyboards[0].open, true);
  assert.equal(a.app().consume(keyboard), true);
  assert.equal(a.app().consume(keyboard), false);
  assert.equal(a.disk.get(peer.id).includes('one-off input'), false);
  await a.app().invoke(tab, 'add');
  blur();
  a.focus();
  page.views = [tab, { ...keyboard, revision: 2, openRequestId: 'phone2' }];
  await a.wake(++page.revision);
  assert.equal(a.app().keyboards[0].open, false);
});

test('an in-flight page followed by a newer hint resolves before another mailbox wake', async () => {
  const first = Promise.withResolvers();
  const page = { ok: true, ack: 0, revision: 1, views: [tab], selected: null };
  let reads = 0;
  const a = client('phone', () => ++reads === 1 ? first.promise : { ...page, revision: 2, selected: tab.id });
  await a.wake(1);
  await a.wake(2);
  first.resolve(page);
  await setImmediate();
  assert.equal(a.app().selected.id, tab.id);
  assert.deepEqual(a.visible, [tab.id]);
  assert.deepEqual(a.writes.map(w => w.action), ['sync', 'sync']);
});

test('pending tabs are never selected or invoked and only acknowledged views clear their own badges', async () => {
  let page = { ok: true, ack: 0, revision: 1, views: [{ ...tab, approved: false }], selected: tab.id };
  const a = client('phone', cmd => {
    if (cmd.action === 'approve') page = { ...page, revision: 2, views: [{ ...tab, unread: true }] };
    if (cmd.action === 'seen') page = { ...page, revision: 3, views: [tab] };
    return page;
  }, group);
  await a.wake(1);
  assert.equal(a.app().selected, undefined);
  const review = a.app().approvals[0];
  a.app().select(review);
  await assert.rejects(a.app().invoke(review, 'add'));
  await a.app().approve(review, true);
  assert.equal(a.app().selected.unread, true);
  a.focus();
  a.app().seen(a.app().selected);
  await setImmediate();
  assert.equal(a.app().selected.unread, false);
  assert.deepEqual(a.writes.map(w => w.action), ['sync', 'approve', 'seen']);
  assert.deepEqual(a.writes.at(-1), { action: 'seen', peer: group.id, id: tab.id, revision: 1 });
});

test('blocking direct messages keeps shared group tabs but retires private views and pending keyboards', async () => {
  const keyboard = { ...tab, id: 'kb', surface: 'keyboard', private: true };
  const page = { ok: true, ack: 0, revision: 1, views: [tab, keyboard], selected: tab.id };
  const a = client('phone', () => page, group);
  await a.wake(1);
  const before = a.app();
  assert.equal(before.keyboards.length, 1);
  await a.wake(1, [group, { ...bot, bot: { ...bot.bot, blocked: true } }]);
  assert.equal(a.app().selected.id, tab.id);
  assert.equal(a.app().keyboards.length, 0);
  assert.equal(a.disk.get(group.id).includes('"kb"'), false);
  await assert.rejects(before.invoke(keyboard, 'add'));
});

test('withdrawal while invoking suppresses a late result and old renderer callbacks', async () => {
  const pending = Promise.withResolvers();
  const page = { ok: true, ack: 0, revision: 1, views: [tab], selected: null };
  const a = client('phone', body => body.action === 'invoke' ? pending.promise : page);
  await a.wake(1);
  const app = a.app();
  const request = app.invoke(tab, 'add');
  await assert.rejects(app.invoke(tab, 'add'));
  await a.wake(2, []);
  pending.resolve(page);
  await request;
  app.select(tab);
  await assert.rejects(app.invoke(tab, 'add'));
  assert.equal(a.app(), undefined);
  assert.equal(a.disk.size, 0);
  assert.deepEqual(a.writes.map(w => w.action), ['sync', 'invoke']);
});

test('a new direct assignment retires held responses, badges and offline changes before the first refresh', async () => {
  const dashboard = { ...tab, canApprove: false, supportsAppOnly: true, appOnly: true, alerts: true };
  const notice = { ...tab, surface: 'message', viewId: 'notice:' + tab.id, id: 'news', noticeFor: tab.viewId, unread: true };
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [dashboard, notice] };
  const next = { ...bot, bot: { ...bot.bot, accessRevision: 'second' } };
  const held = Promise.withResolvers(), refresh = Promise.withResolvers();
  let first = true;
  const phone = client('phone', command => command.action === 'invoke' ? held.promise : first ? page : refresh.promise);
  const desktop = client('desktop', () => page);
  await phone.wake(1);
  await desktop.wake(1);
  const old = phone.app();
  const result = old.invoke(dashboard, 'add');
  old.alerts(dashboard, false);
  desktop.offline();
  desktop.app().alerts(dashboard, false);
  desktop.close();
  // Neither the message cursor nor the UI hint needs to advance on reassignment.
  first = false;
  await phone.wake(1, [next]);
  const restarted = client('desktop', () => refresh.promise, next, desktop.disk);
  held.resolve(page);
  await result;
  for (const device of [phone, restarted]) {
    assert.equal(device.app().appOnly, undefined);
    assert.deepEqual(device.app().notices, []);
    assert.equal(device.disk.has(bot.id), false);
  }
  await assert.rejects(old.invoke(dashboard, 'add'));
  await restarted.wake(1);
  refresh.resolve({ ...page, views: [{ ...dashboard, id: 'replacement' }] });
  await setImmediate();
  for (const device of [phone, restarted]) {
    assert.equal(device.app().appOnly.id, 'replacement');
    assert.equal(device.app().appOnly.alerts, true);
    assert.equal(device.writes.some(w => w.action === 'alerts'), false);
  }
});

test('same-grant offline edits survive an upgrade and reconnect, but a missing grant cannot restore the page', async () => {
  const page = { ok: true, ack: 0, selected: tab.id, revision: 1, views: [tab] };
  const disk = new Map([[bot.id, JSON.stringify({ page, edits: [{ seq: 1, action: 'alerts', id: tab.id, enabled: true }] })]]);
  const a = client('phone', () => page, bot, disk);
  assert.equal(a.app().selected.alerts, true);
  a.close();
  const b = client('phone', cmd => cmd.seq ? { ...page, views: [{ ...tab, alerts: true }], ack: 1 } : page,
    { ...bot, bot: { ...bot.bot, status: 'offline' } }, disk);
  assert.equal(b.app().selected.alerts, true);
  await b.wake(1);
  assert.deepEqual(b.writes.map(w => w.action), ['sync', 'alerts']);
  for (const accessRevision of [undefined, '  ', 12]) {
    await b.wake(1, [{ ...bot, bot: { ...bot.bot, accessRevision } }]);
    assert.equal(b.app(), undefined);
    assert.equal(disk.has(bot.id), false);
  }
});

test('owner app-only is restored offline and hides chat, keyboards and obsolete private actions', async () => {
  const dashboard = { ...tab, canApprove: false, supportsAppOnly: true, appOnly: true };
  const update = { ...tab, id: 'vote', surface: 'message', private: true, unread: true };
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [
    dashboard, update, { ...tab, id: 'public', surface: 'message' }, { ...tab, id: 'keys', surface: 'keyboard' },
  ] };
  const a = client('phone', () => page);
  await a.wake(1);
  assert.equal(a.app().appOnly.id, tab.id);
  assert.equal(cachedAppOnly(a.disk.get(bot.id)), true);
  assert.deepEqual(a.app().messages, []);
  assert.deepEqual(a.app().keyboards, []);
  a.app().select();
  await assert.rejects(a.app().setAppOnly(dashboard, false));
  await assert.rejects(a.app().invoke(update, 'add'));
  assert.deepEqual(a.writes.map(w => w.action), ['sync']);
  a.close();
  const restored = client('phone', () => ({ ...page, revision: 2, views: [] }), bot, a.disk);
  assert.equal(restored.app().appOnly.id, tab.id);
  assert.deepEqual(restored.app().messages, []);
  assert.equal(restored.app().selected.id, tab.id);
  await restored.wake(2);
  assert.equal(restored.app().appOnly, undefined);
  assert.equal(restored.app().selected, undefined);
  assert.equal(cachedAppOnly(restored.disk.get(bot.id)), false);
});

test('a quiet form repaint preserves the local form key while invoking only the current revision', async () => {
  const form = { ...tab, contentVersion: 999, blocks: [{ type: 'input', id: 'url', label: 'URL' }, ...tab.blocks] };
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [form] };
  const a = client('phone', () => page);
  await a.wake(1);
  const old = a.app().tabs[0];
  assert.equal(old.contentVersion, 1);
  page.views = [{ ...form, revision: 2, contentVersion: 88 }];
  await a.wake(++page.revision);
  const latest = a.app().tabs[0];
  assert.equal(latest.contentVersion, old.contentVersion);
  await assert.rejects(a.app().invoke(old, 'add'));
  await a.app().invoke(latest, 'add', { url: 'https://example.com' });
  assert.equal(a.writes.at(-1).revision, 2);
  page.views = [{ ...form, revision: 3, blocks: tab.blocks }];
  await a.wake(++page.revision);
  assert.equal(a.app().tabs[0].contentVersion, 3);
});

test('a pending group app takes one confirmation and one pending state on both node versions', async () => {
  for (const atomic of [false, true]) {
    const offer = { ...tab, supportsAppOnly: true, approved: false, ...(atomic && { directAppOnly: true }) };
    const approved = { ...tab, supportsAppOnly: true };
    const other = { ...approved, id: 'second' };
    const page = { ok: true, ack: 0, revision: 1, selected: null, views: [offer, other, { ...tab, id: 'chat' }] };
    const approve = Promise.withResolvers(), activate = Promise.withResolvers();
    const a = client('phone', cmd => cmd.action === 'sync' ? page :
      cmd.action === 'approve' ? approve.promise : activate.promise, group);
    await a.wake(1);
    const choices = appOnlyOptions(a.app());
    assert.deepEqual(choices.map(v => v.id), [other.id, offer.id]);
    const pending = a.app().setAppOnly(choices[1], true);
    assert.equal(a.app().pending, offer.id);
    if (!atomic) {
      assert.equal(a.writes.at(-1).action, 'approve');
      approve.resolve({ ...page, revision: 2, views: [approved, other] });
      await setImmediate();
    }
    assert.equal(a.app().pending, offer.id);
    assert.equal(a.app().appOnly, undefined);
    await assert.rejects(a.app().setAppOnly(other, true));
    assert.deepEqual(a.writes.at(-1), atomic
      ? { action: 'activateApp', id: offer.id, peer: group.id, revision: offer.revision }
      : { action: 'appOnly', id: offer.id, peer: group.id, enabled: true });
    // A bot may publish new content between the mode switch and its receipt.
    activate.resolve({ ...page, revision: 3, views: [{ ...approved, appOnly: true, revision: 2 }, other] });
    await pending;
    assert.equal(a.app().appOnly.revision, 2);
    assert.equal(a.app().pending, undefined);
    assert.deepEqual(appOnlyOptions(a.app()).map(v => v.id), [offer.id]);
    await assert.rejects(a.app().setAppOnly(other, true));
    assert.equal(a.writes.length, atomic ? 2 : 3);
  }
});

test('Restore chat retires a temporary placement without adding the app to the tab bar', async () => {
  const active = { ...tab, supportsAppOnly: true, appOnly: true };
  const offered = { ...tab, supportsAppOnly: true, directAppOnly: true, approved: false, revision: 2 };
  const page = { ok: true, ack: 0, revision: 1, selected: tab.id, views: [active] };
  const a = client('phone', cmd => cmd.action === 'appOnly'
    ? { ...page, revision: 2, selected: null, views: [offered] } : page, group);
  await a.wake(1);
  await a.app().setAppOnly(a.app().appOnly, false);
  assert.equal(a.app().appOnly, undefined);
  assert.deepEqual(a.app().tabs, []);
  assert.equal(appOnlyOptions(a.app())[0].directAppOnly, true);
  assert.deepEqual(a.writes.map(w => w.action), ['sync', 'appOnly']);
});

test('approval cannot activate a stale revision or continue after losing creator authority', async () => {
  for (const roleLoss of [false, true]) {
    const offer = { ...tab, supportsAppOnly: true, approved: false };
    const page = { ok: true, ack: 0, revision: 1, selected: null, views: [offer] };
    const approve = Promise.withResolvers();
    const a = client('phone', cmd => cmd.action === 'approve' ? approve.promise : page, group);
    await a.wake(1);
    const pending = a.app().setAppOnly(offer, true);
    if (roleLoss) await a.wake(1, [{ ...group, group: { ...group.group, creator: 'other' } }]);
    page.revision++;
    page.views = [{ ...offer, approved: true, revision: roleLoss ? 1 : 2 }];
    approve.resolve(page);
    await assert.rejects(pending);
    await setImmediate();
    assert.equal(a.app().appOnly, undefined);
    assert.equal(a.writes.filter(w => w.action !== 'sync').length, 1);
    assert.equal(appOnlyOptions(a.app()).length, roleLoss ? 0 : 1);
  }
});

test('a failed atomic activation never downgrades and a partial legacy retry skips approval', async () => {
  for (const atomic of [false, true]) {
    const offer = { ...tab, supportsAppOnly: true, approved: false, ...(atomic && { directAppOnly: true }) };
    const page = { ok: true, ack: 0, revision: 1, selected: null, views: [offer] };
    const a = client('phone', cmd => {
      if (cmd.action === 'approve') {
        page.revision++;
        page.views = [{ ...tab, supportsAppOnly: true }];
      } else if (cmd.action !== 'sync') throw new Error('private server detail');
      return page;
    }, group);
    await a.wake(1);
    await assert.rejects(a.app().setAppOnly(offer, true), atomic ? /confirm/ : /tab/i);
    await setImmediate();
    assert.equal(a.app().pending, undefined);
    await assert.rejects(a.app().setAppOnly(appOnlyOptions(a.app())[0], true));
    assert.deepEqual(a.writes.filter(w => w.action !== 'sync').map(w => w.action),
      atomic ? ['activateApp', 'activateApp'] : ['approve', 'appOnly', 'appOnly']);
  }
});

test('lost creator confirmation reconciles without a second write or a speculative switch', async () => {
  const offer = { ...tab, supportsAppOnly: true };
  const page = { ok: true, ack: 0, revision: 1, selected: null, views: [offer] };
  const a = client('phone', cmd => {
    if (cmd.action === 'appOnly') {
      page.revision++;
      page.views = [{ ...offer, appOnly: true }];
      throw new Error('reply lost');
    }
    return page;
  }, group);
  await a.wake(1);
  await assert.rejects(a.app().setAppOnly(offer, true));
  await setImmediate();
  assert.equal(a.app().appOnly.id, tab.id);
  assert.deepEqual(a.writes.map(w => w.action), ['sync', 'appOnly', 'sync']);
});

test('only creator confirmation activates a supported group tab, siblings follow without losing their preference', async () => {
  const offer = { ...tab, supportsAppOnly: true };
  const previous = { ...tab, id: 'sales' };
  const page = { ok: true, ack: 0, revision: 1, selected: previous.id, views: [previous, offer] };
  const enable = Promise.withResolvers();
  const creator = client('phone', cmd => {
    if (cmd.action === 'appOnly') {
      if (cmd.enabled) return enable.promise;
      page.views = [previous, offer];
      page.revision++;
    }
    return page;
  }, group);
  const sibling = client('desktop', () => page, group);
  await creator.wake(1);
  await sibling.wake(1);
  const original = sibling.app();
  await assert.rejects(creator.app().setAppOnly(previous, true));
  const enabling = creator.app().setAppOnly(offer, true);
  assert.equal(creator.app().selected.id, previous.id);
  assert.equal(creator.app().appOnly, undefined);
  assert.deepEqual(creator.writes.at(-1), { action: 'appOnly', peer: group.id, id: tab.id, enabled: true });
  page.revision++;
  page.views = [previous, { ...offer, appOnly: true }];
  enable.resolve(page);
  await enabling;
  await sibling.wake(page.revision);
  assert.equal(sibling.app().appOnly.id, tab.id);
  original.select();
  assert.equal(sibling.app().selected.id, tab.id);
  assert.deepEqual(sibling.writes.map(w => w.action), ['sync', 'sync']);
  const member = client('member', () => page, { ...group, group: { ...group.group, creator: 'another' } });
  await member.wake(page.revision);
  assert.equal(member.app().appOnly.canApprove, false);
  await assert.rejects(member.app().setAppOnly(member.app().appOnly, false));
  await creator.app().setAppOnly(creator.app().appOnly, false);
  await sibling.wake(page.revision);
  assert.equal(sibling.app().appOnly, undefined);
  assert.equal(sibling.app().selected.id, previous.id);
});

test('unsupported, private, malformed or unapproved flags cannot take over a group', async () => {
  const active = { ...tab, supportsAppOnly: true, appOnly: true };
  const views = [{ ...active, id: 'bad', appOnly: 'yes' }, { ...active, id: 'unsupported', supportsAppOnly: false },
    { ...active, id: 'private', private: true }, { ...active, id: 'message', surface: 'message' },
    { ...active, id: 'pending', approved: false }];
  const a = client('phone', () => ({ ok: true, ack: 0, revision: 1, selected: null, views }), group);
  await a.wake(1);
  assert.equal(a.app().appOnly, undefined);
  for (const view of views) await assert.rejects(a.app().setAppOnly(view, true));
  assert.equal(a.writes.length, 1);
});

test('revoking a group app discards its cached tab and late response without affecting other tabs', async () => {
  const room = (enabled = true, revision = 'old') => ({ ...group, group: { ...group.group, members: [
    { ...bot, bot: { ...bot.bot, groupApp: { enabled, revision, viewId: 'shared' } } },
  ] } });
  const app = { ...tab, id: 'shared', viewId: 'shared', canApprove: false, groupAppRevision: 'old' };
  const page = { ok: true, ack: 0, selected: app.id, revision: 1, views: [tab, app] };
  const held = Promise.withResolvers();
  const phone = client('phone', () => page, room());
  await phone.wake(1);
  assert.equal(phone.app().selected.id, app.id);
  const desktop = client('desktop', () => held.promise, room(), new Map(phone.disk));
  assert.equal(desktop.app().selected.id, app.id);
  await desktop.wake(1);
  await desktop.wake(1, [room(false, 'revoked')]);
  assert.deepEqual(desktop.app().tabs.map(v => v.id), [tab.id]);
  assert.equal(desktop.app().selected, undefined);
  await desktop.wake(1, [room(true, 'new')]);
  held.resolve(page);
  await setImmediate();
  assert.deepEqual(desktop.app().tabs.map(v => v.id), [tab.id]);
  const restarted = client('desktop', () => page, room(true, 'new'), desktop.disk);
  assert.deepEqual(restarted.app().tabs.map(v => v.id), [tab.id]);
  page.views[1] = { ...app, id: 'regranted', groupAppRevision: 'new' };
  page.revision++;
  await restarted.wake(2, [room(true, 'new')]);
  assert.deepEqual(restarted.app().tabs.map(v => v.id), [tab.id, 'regranted']);
  assert.equal(restarted.app().selected, undefined);
});

test('Allow tab opens the confirmed tab once, even from Chat, only on the approving device', async () => {
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [{ ...tab, approved: false }] };
  const a = client('mac', cmd => {
    if (cmd.action === 'approve') {
      page.views = [tab];
      page.revision++;
    }
    return page;
  }, group);
  const b = client('tablet', () => page, group);
  await a.wake(1);
  a.focus();
  b.focus();
  await a.app().approve(a.app().approvals[0], true);
  await b.wake(2);
  assert.equal(b.app().tabVisit, undefined);
  const visit = a.app().tabVisit;
  assert.equal(visit.view.id, tab.id);
  assert.equal(visit.consume(), true);
  assert.equal(visit.consume(), false);
  assert.equal(client('mac', assert.fail, group, a.disk).app().tabVisit, undefined);
});

test('declared pending tab leaves one review, legacy and unrelated approvals stay available', async () => {
  const room = { ...group, group: { ...group.group, botAdditionRevision: 'rev', members: [{ ...bot, bot: {
    ...bot.bot, posting: { grant: 'seat', destinationId: null },
    groupApp: { enabled: false, revision: 'grant', name: 'Shared', description: '', viewId: tab.viewId },
  } }] } };
  const pending = { ...tab, approved: false };
  const other = { ...pending, id: 'other', viewId: 'other' };
  const page = { ok: true, ack: 0, selected: null, revision: 1, views: [pending, other] };
  const a = client('phone', () => page, room);
  await a.wake(1);
  assert.deepEqual(a.app().approvals.map(v => v.id), [other.id]);
  assert.deepEqual(a.app().pendingGroupApps.map(v => v.id), [tab.id]);
  await a.wake(1, [group]);
  assert.deepEqual(a.app().approvals.map(v => v.id), [tab.id, other.id]);
});

test('new instance feedback visits only the initiating tab family and never surfaces a private keyboard', async () => {
  for (const scenario of ['member', 'personal', 'elsewhere', 'wrong family', 'wrong request', 'pending', 'leave', 'ordinary keyboard']) {
    const direct = scenario === 'personal';
    const source = { ...tab, canApprove: false, title: 'Market' };
    const list = { ...source, title: 'Groceries', id: 'two', viewId: 'second',
      instanceOf: scenario === 'wrong family' ? 'else' : source.viewId, approved: scenario !== 'pending' };
    const requestId = '10000000-0000-4000-8000-000000000001';
    const page = { ok: true, ack: 0, selected: source.id, revision: 1, views: [source] };
    const peer = direct ? bot : group;
    const a = client('phone', () => page, peer, new Map(), () => requestId);
    const b = client('mac', () => page, peer);
    await a.wake(1);
    await b.wake(1);
    const leave = a.focus();
    b.focus();
    const events = [];
    await a.app().invoke(source, 'create', {}, feedback => events.push(feedback));
    if (scenario === 'elsewhere') a.app().select();
    if (scenario === 'leave') leave();
    const feedback = { requestId: scenario === 'wrong request' ? requestId.replace(/1$/, '2') : requestId,
      text: 'List created', kind: 'toast', selectViewId: list.viewId };
    const keyboard = { ...source, surface: 'keyboard', private: true, id: 'feedback', viewId: 'feedback',
      feedbackOnly: scenario === 'ordinary keyboard' ? undefined : true, blocks: [{ type: 'text', text: 'Receipt' }], feedback };
    page.views = direct ? [{ ...source, feedback }, list] : [source, list, keyboard];
    page.revision++;
    await a.wake(2);
    await b.wake(2);
    assert.equal(a.app().tabVisit?.view.id, ['member', 'personal'].includes(scenario) ? list.id : undefined, scenario);
    assert.equal(b.app().tabVisit, undefined);
    if (scenario !== 'ordinary keyboard') {
      assert.deepEqual(a.app().keyboards, []);
      assert.deepEqual(b.app().keyboards, []);
      assert.ok(!a.disk.get(peer.id).includes('Receipt'));
    }
    assert.ok(!a.disk.get(peer.id).includes(requestId));
    if (scenario === 'member' || direct) {
      assert.deepEqual(events, [feedback]);
      const visit = a.app().tabVisit;
      assert.ok(visit.consume() && visit.local);
      a.app().select(visit.view, visit.local);
      assert.equal(a.app().selected.id, list.id);
      assert.equal(b.app().selected.id, source.id);
      assert.equal(client('restore', assert.fail, peer, a.disk).app().selected.id, source.id);
      assert.ok(!a.writes.some(w => w.action === 'select'));
    }
  }
});

const field = { type: 'quickAdd', id: 'find', actionId: 'add', field: 'items', placeholder: 'Search',
  options: [{ label: 'Milk', aliases: ['dairy'] }], recent: ['Oats'], allowCustom: true };

test('quick add retains local drafts across switches and serializes exact envelopes on lost response', async () => {
  const root = { ...tab, blocks: [field] };
  const second = { ...root, id: 'two', viewId: 'list.2', instanceOf: root.viewId };
  const page = { ok: true, ack: 0, selected: tab.id, revision: 1, views: [root, second] };
  const sent = [];
  const held = Promise.withResolvers();
  const a = client('mobile', async cmd => {
    if (cmd.action === 'invoke') {
      sent.push(cmd);
      if (sent.length === 1) await held.promise;
      page.revision++;
      page.views = [{ ...root, revision: page.revision, title: 'Renamed' }, second];
    } else if (cmd.action === 'select') page.ack = cmd.seq;
    return page;
  }, group);
  await a.wake(1);
  const input = (i = 0) => a.app().quickAdd(a.app().tabs[i]);
  input().setDraft('unsent private typing');
  a.app().select(second);
  assert.equal(input(1).draft, '');
  assert.equal(input().draft, 'unsent private typing');
  assert.equal(a.disk.get(group.id).includes('unsent private'), false);
  assert.equal(input().send(''), false);
  assert.equal(input().send('line\nbreak'), false);
  assert.equal(input().send('2 gal milk'), true);
  assert.equal(input().send('oats'), true);
  assert.equal(input().pending, 2);
  assert.equal(sent.length, 1);
  page.revision = 2;
  page.views[0] = { ...root, revision: 2, title: 'New title' };
  held.reject(new Error('lost response'));
  await setImmediate();
  assert.match(input().error, /2 gal milk/);
  assert.equal(sent.length, 1);
  assert.equal(input().draft, 'unsent private typing');
  input().retry();
  input().retry();
  await setImmediate();
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(sent[2].revision, 3);
  assert.notEqual(sent[2].requestId, sent[1].requestId);
  assert.deepEqual(sent[2].fields, { items: 'oats' });
  assert.equal(input().pending, 0);
  assert.equal(a.disk.get(group.id).includes('2 gal milk'), false);
  const stale = input();
  await a.wake(5, []);
  assert.equal(stale.send('do not send'), false);
});

test('queued additions never move to another instance or an updated field, even with matching display text', async () => {
  const page = { ok: true, ack: 0, selected: tab.id, revision: 1, views: [{ ...tab, blocks: [field] }] };
  const held = Promise.withResolvers();
  const a = client('mobile', async cmd => {
    if (cmd.action === 'invoke') await held.promise;
    return page;
  }, group);
  await a.wake(1);
  const input = () => a.app().quickAdd(a.app().tabs[0]);
  input().setDraft('private');
  input().send('milk');
  input().send('oats');
  page.revision++;
  page.views = [{ ...tab, revision: 2, blocks: [{ ...field, field: 'changed' }] }];
  held.resolve();
  await setImmediate();
  assert.equal(input().draft, '');
  assert.match(input().error, /oats/);
  input().retry();
  assert.equal(a.writes.filter(w => w.action === 'invoke').length, 1);
  input().discard();
  assert.equal(input().pending, 0);
});

test('a member seeing a quiet group tab advances the exact receipt on a paired app without a message', async () => {
  const room = { ...group, group: { ...group.group, creator: 'other' } };
  const shared = { ...tab, alerts: true, canApprove: false, cursor: 9, seenCursor: 6 };
  const page = { ok: true, ack: 0, revision: 1, selected: shared.id, views: [shared] };
  const request = cmd => {
    if (cmd.action === 'seen') {
      assert.deepEqual(cmd, { action: 'seen', peer: room.id, id: shared.id, revision: shared.revision });
      page.views = [{ ...shared, seenCursor: shared.cursor }];
      page.revision++;
    }
    return page;
  };
  const phone = client('phone', request, room), desktop = client('desktop', request, room);
  await phone.wake(1);
  await desktop.wake(1);
  const leave = phone.focus();
  assert.equal(phone.app().selected.unread, false);
  phone.app().seen(phone.app().selected);
  await setImmediate();
  leave();
  await desktop.wake(2);
  assert.equal(desktop.app().selected.seenCursor, shared.cursor);
  assert.deepEqual(desktop.app().messages, []);
  desktop.focus();
  desktop.app().seen(desktop.app().selected);
  assert.deepEqual(phone.writes.map(c => c.action), ['sync', 'seen']);
  assert.deepEqual(desktop.writes.map(c => c.action), ['sync', 'sync']);
});

test('an accepted action raises a shared tab on a paired device without a message or badge', async () => {
  const page = { ok: true, selected: null, ack: 0, revision: 1, views: [tab] };
  const request = command => {
    if (command.action === 'invoke') {
      page.revision++;
      page.views = [{ ...tab, interactedAt: 8_500 }];
    }
    return page;
  };
  const desktop = client('desktop', request, group);
  const phone = client('phone', request, group);
  const time = device => inboxContentAt({ botUI: { forPeer: device.app } }, group.id);
  await desktop.wake(1);
  await phone.wake(1);
  assert.equal(time(desktop), 0);
  await desktop.app().invoke(desktop.app().tabs[0], 'add');
  assert.equal(time(desktop), 8_500);
  assert.equal(time(phone), 0);
  await phone.wake(2);
  assert.equal(time(phone), 8_500);
  assert.equal(phone.app().tabs[0].unread, false);
  assert.deepEqual(phone.app().messages, []);
  const cold = client('phone', request, group, phone.disk);
  assert.equal(time(cold), 8_500);
  assert.deepEqual(cold.writes, []);
});

const find = { type: 'quickAdd', collection: { moves: true, secondaryCaption: 'Recently used' }, id: 'find', actionId: 'add', field: 'items', placeholder: 'Add',
  allowCustom: true, options: [], recent: [] };
const moveButton = (label, style, suffix = label) => ({ type: 'button', label, style,
  tile: { icon: label, move: style === 'primary' ? 'secondary' : 'primary' }, actionId: 'tap.' + suffix });
const first = moveButton('One', 'primary'), second = moveButton('Two', 'primary'), third = moveButton('Three', 'secondary');
const lane = (...blocks) => ({ type: 'grid', blocks });
const caption = { type: 'text', text: 'Past', style: 'caption' };
const shelf = { type: 'section', label: 'Options', collapsed: true, blocks: [lane(moveButton('Four'))] };
const board = (revision, ...blocks) => ({ ok: true, revision, ack: 0, selected: tab.id,
  views: [{ ...tab, revision, blocks: [find, ...blocks] }] });
const tap = (client, button) => client.app().invoke(client.app().selected, button.actionId);
function layout(client) {
  return client.app().selected.blocks.slice(1).map(b => b.type === 'grid'
    ? b.blocks.map(t => t.style + ':' + t.label + (t.disabled ? '*' : '')) : b.text ?? b.label);
}

test('an empty recent grid appears with its caption before the first response', async () => {
  const item = moveButton('One', 'primary', 'recent.done.1');
  const next = board(2, { ...caption, text: 'Recently used' }, lane(moveButton('One', 'secondary')));
  const ack = Promise.withResolvers();
  const phone = client('p', c => c.action === 'invoke' ? ack.promise : board(1, lane(item)));
  await phone.wake(1);
  const sent = tap(phone, item);
  assert.deepEqual(layout(phone), ['Recently used', ['secondary:One*']]);
  ack.resolve(next);
  await sent;
  await setImmediate();
  assert.deepEqual(layout(phone), ['Recently used', ['secondary:One']]);
});

test('tile taps move immediately in both directions, serializing against each fresh paint, never an ACK', async () => {
  let page = board(1, lane(first, second), caption, lane(third), shelf);
  const ack = Promise.withResolvers();
  const phone = client('p', c => c.action === 'invoke' && c.revision === 1 ? ack.promise : page);
  const desktop = client('d', () => page);
  await Promise.all([phone.wake(1), desktop.wake(1)]);
  const original = layout(desktop);
  phone.app().quickAdd(phone.app().selected).setDraft('Not submitted');
  const firstAction = tap(phone, first);
  assert.deepEqual(layout(phone), [['primary:Two'], 'Past', ['secondary:One*', 'secondary:Three'], 'Options']);
  assert.equal(phone.app().pending, undefined);
  await firstAction;
  await tap(phone, first); // queued event from the same cell
  await tap(phone, third);
  await tap(phone, second);
  const expected = [['primary:Three*'], 'Past', ['secondary:Two*', 'secondary:One*'], 'Options'];
  assert.deepEqual(layout(phone), expected);
  assert.deepEqual(layout(client('cold', () => assert.fail(), bot, phone.disk)), original);
  assert.deepEqual(layout(desktop), original);
  const actions = () => phone.writes.filter(c => c.action === 'invoke').map(c => [c.actionId, c.revision, c.fields]);
  assert.deepEqual(actions(), [[first.actionId, 1, {}]]);
  ack.resolve(page);
  await setImmediate();
  assert.deepEqual(layout(phone), expected);
  const one = moveButton('One', 'secondary'), three = moveButton('Three', 'primary');
  page = board(2, lane(second), caption, lane(one, third), shelf);
  await phone.wake(2);
  assert.deepEqual(layout(phone), [['primary:Three*'], 'Past', ['secondary:Two*', 'secondary:One'], 'Options']);
  page = board(3, lane(second, three), caption, lane(one), shelf);
  await phone.wake(3);
  assert.deepEqual(actions(), [[first.actionId, 1, {}], [third.actionId, 2, {}], [second.actionId, 3, {}]]);
  page = board(4, lane(three), caption, lane(moveButton('Two', 'secondary'), one), shelf);
  await Promise.all([phone.wake(4), desktop.wake(4)]);
  assert.deepEqual(layout(phone), [['primary:Three'], 'Past', ['secondary:Two', 'secondary:One'], 'Options']);
  assert.deepEqual(layout(phone), layout(desktop));
  assert.equal(phone.app().quickAdd(phone.app().selected).draft, 'Not submitted');
  assert.equal(phone.app().selected.unread, false);
});

test('shelf move creates a missing lane, rejection rolls back and never retries a queued gesture', async () => {
  const page = board(1, caption, shelf);
  const response = Promise.withResolvers();
  const phone = client('p', c => c.action === 'invoke' ? response.promise : page);
  await phone.wake(1);
  await tap(phone, shelf.blocks[0].blocks[0]);
  assert.deepEqual(layout(phone), [['primary:Four*']]);
  response.reject(new Error('offline'));
  await setImmediate();
  assert.deepEqual(layout(phone), ['Past', 'Options']);
  assert.equal(phone.writes.filter(c => c.action === 'invoke').length, 1);
});

test('rejection feedback and missing worker repaint both retire the preview', async t => {
  const page = board(1, lane(first));
  const requestId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const phone = client('p', () => page, bot, undefined, () => requestId);
  await phone.wake(1);
  phone.focus();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await tap(phone, first);
  assert.deepEqual(layout(phone), ['Recently used', ['secondary:One*']]);
  page.views[0].feedback = { requestId, kind: 'error', text: 'No' };
  await phone.wake(++page.revision);
  assert.deepEqual(layout(phone), [['primary:One']]);
  delete page.views[0].feedback;
  await tap(phone, first);
  await setImmediate();
  assert.deepEqual(layout(phone), ['Recently used', ['secondary:One*']]);
  t.mock.timers.tick(10_001);
  assert.deepEqual(layout(phone), [['primary:One']]);
  assert.match(phone.app().error, /confirm/);
});

test('a replacement grant or changed tile never inherits a queued action', async () => {
  for (const revoke of [true, false]) {
    let page = board(1, lane(first, second));
    const phone = client('p', () => page);
    await phone.wake(1);
    await tap(phone, first);
    await tap(phone, second);
    await setImmediate();
    page = board(2, lane(revoke ? second : { ...second, label: 'Other' }));
    await phone.wake(2, revoke ? [{ ...bot, bot: { ...bot.bot, accessRevision: 'new' } }] : undefined);
    assert.deepEqual(layout(phone), [[revoke ? 'primary:Two' : 'primary:Other']]);
    assert.equal(phone.writes.filter(c => c.action === 'invoke').length, 1);
  }
});

test('legacy, mixed, confirmation and unrecognized tile actions retain ordinary locking', async () => {
  for (const button of [{ ...first, tile: {} }, { ...first, confirm: 'Sure?' },
    { ...first, tile: { move: 'primary' } }, { ...first, tile: { checked: false } }]) {
    const page = board(1, lane(button));
    const ack = Promise.withResolvers();
    const phone = client('p', c => c.action === 'invoke' ? ack.promise : page);
    await phone.wake(1);
    const sent = tap(phone, button);
    assert.equal(phone.app().pending, tab.id);
    assert.deepEqual(layout(phone), [['primary:One']]);
    ack.resolve(page);
    await sent;
  }
});

test('duplicate action IDs cannot opt an ambiguous board into movement', async () => {
  const page = board(1, lane(first, { ...first, label: 'Same action' }));
  const ack = Promise.withResolvers();
  const phone = client('p', c => c.action === 'invoke' ? ack.promise : page);
  await phone.wake(1);
  const promise = tap(phone, first);
  assert.equal(phone.app().pending, tab.id);
  assert.deepEqual(layout(phone), [['primary:One', 'primary:Same action']]);
  ack.resolve(page);
  await promise;
});
