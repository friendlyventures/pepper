import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';

// Render the same search session across keystrokes with a controlled clock.
let chatSearch, conversationSearch, index;
let dirty;
const slots = [];
function render(...args) {
  index = 0;
  return chatSearch(...args);
}
function dispose() {
  for (const slot of slots.splice(0)) slot.cleanup?.();
}
function changed(i, deps) {
  return !slots[i] || deps.some((d, j) => !Object.is(d, slots[i].deps[j]));
}
export function useMemo(compute, deps) {
  const i = index++;
  if (changed(i, deps)) slots[i] = { deps, value: compute() };
  return slots[i].value;
}
export function useRef(current) {
  const i = index++;
  return slots[i] ??= { current };
}
export function useState(initial) {
  const i = index++;
  const state = slots[i] ??= { value: initial };
  return [state.value, value => {
    if (!Object.is(value, state.value)) dirty = true;
    state.value = value;
  }];
}
export function useEffect(mount, deps) {
  const i = index++;
  if (changed(i, deps)) {
    slots[i]?.cleanup?.();
    slots[i] = { deps, cleanup: mount() };
  }
}

export const requireNativeModule = () => ({ canPreview: () => false });
registerHooks({
  resolve(name, context, next) {
    if (name === 'react' || name === 'expo') return { url: import.meta.url, shortCircuit: true };
    return next(name.startsWith('.') && !name.endsWith('.ts') ? name + '.ts' : name, context);
  },
});
before(async () => {
  ({ useChatSearch: chatSearch } = await import('../useChatSearch.ts'));
  ({ useConversationSearch: conversationSearch } = await import('../useConversationSearch.ts'));
});

const account = { id: 'me', name: 'Sam' };
const person = { id: 'alex', name: 'Álex' };
const group = { id: 'group:1', name: 'Family', group: { members: [account, person] } };
const contacts = [group, { id: 'hidden', name: 'Alex', deleted: true }, person];
const message = { id: '1', sender: person.id, recipient: 'me', body: 'Alex', status: 'received' };

function navigator(t, chat) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(dispose);
  const jumps = [];
  function search(peer) {
    for (let i = 0; i < 10; ++i) {
      dirty = false;
      index = 0;
      const page = conversationSearch(chat, peer, hit => jumps.push(hit.message.id));
      if (!dirty) return page;
    }
    assert.fail('search render loop');
  }
  const session = () => search(person.id);
  function settle() {
    let page = session();
    for (let i = 0; i < 10 && page.loading; ++i) {
      t.mock.timers.tick(1);
      page = session();
    }
    assert.equal(page.loading, false);
    return page;
  }
  return { search, session, settle, jumps };
}

test('scoped search jumps once per query, never navigates stale matches, and keeps list selection', t => {
  const chat = { account, contacts, messages: [message, { ...message, id: '2', body: 'Alex at the pier' }] };
  const { search, session, settle, jumps } = navigator(t, chat);
  session().type('alex');
  const initial = settle();
  assert.equal(initial.countLabel, '1 of 2');
  assert.equal(initial.canNewer, false);
  initial.older();
  assert.equal(session().countLabel, '2 of 2');
  session().newer();
  session();
  assert.deepEqual(jumps, ['2', '1', '2']);
  session().setList(true);
  session().type('pier');
  session().choose(initial.results[1]);
  assert.equal(session().current, undefined);
  const list = settle();
  assert.equal(list.list, true);
  assert.deepEqual(jumps, ['2', '1', '2']);
  list.choose(list.results[0]);
  assert.equal(session().list, false);
  assert.equal(session().selectedKey, list.results[0].key);
  session().type('missing');
  assert.equal(settle().countLabel, 'No results');
  assert.deepEqual(jumps, ['2', '1', '2', '2']);
  assert.equal(search(group.id).query, '');
  assert.equal(search(undefined).countLabel, '');
});

test('older crosses a page once, keeps a match through arrivals, and resolves deletion without a stale jump', t => {
  const messages = Array.from({ length: 33 }, (_, i) => ({ ...message, id: String(i), createdAt: i }));
  const chat = { account, contacts, messages };
  const { session, settle, jumps } = navigator(t, chat);
  session().type('alex');
  const first = settle();
  assert.equal(first.countLabel, '1 of 32+');
  first.choose(first.results[31]);
  session().older();
  const last = settle();
  assert.equal(last.countLabel, '33 of 33');
  assert.equal(last.canOlder, false);
  assert.deepEqual(jumps, ['32', '1', '0']);
  chat.messages = [...messages, { ...message, id: '33', createdAt: 33 }];
  assert.equal(settle().current.message.id, '0');
  assert.deepEqual(jumps, ['32', '1', '0']);
  chat.messages = chat.messages.slice(1);
  assert.equal(settle().current.message.id, '1');
  assert.deepEqual(jumps, ['32', '1', '0', '1']);
});

test('a synced voice transcript reveals and copies the matching note without indexing spoken links', async t => {
  const { voiceExcerpt } = await import('../searchIndex.ts');
  const { searchCopy } = await import('../../desktop/shared/messageCopy.ts');
  const note = { ...message, body: '', attachment: { kind: 'voice', size: 32044, durationMs: 1000 },
    voiceTranscript: 'Early directions. '.repeat(12) + '🌊 At the cafe\u0301\nby the pier. https://example.org' };
  const chat = { account, contacts, messages: [note] };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(dispose);
  render(chat, 'cafe by');
  t.mock.timers.tick(1);
  const [hit] = render(chat, 'cafe by').results;
  assert.equal(hit.message, note);
  assert.equal(render(chat, 'cafe by').voiceHit, undefined);
  render(chat, 'cafe by').revealVoice(hit);
  assert.equal(render(chat, 'cafe by').voiceHit.message, note);
  assert.match(hit.snippet, /^Voice · …/);
  assert.equal(hit.snippet.slice(...hit.match), 'cafe\u0301 by');
  assert.deepEqual(searchCopy(hit.message), { copyText: note.voiceTranscript, copyLink: undefined });
  assert.equal(searchCopy({ ...note, notificationPreview: true }), undefined);
  const compact = voiceExcerpt(note.voiceTranscript, 'cafe by', false);
  assert.equal(compact.match, 'cafe\u0301 by');
  assert.ok(compact.clipped && compact.before.startsWith('…'));
  assert.ok(voiceExcerpt(note.voiceTranscript, 'cafe by', true).before.startsWith('Early'));
  assert.equal(render(chat, 'example', 'links').voiceHit, undefined);
  t.mock.timers.tick(1);
  assert.deepEqual(render(chat, 'example', 'links').results, []);
});

test('thread search follows a late transcript to the original voice once and clears it on delete', t => {
  const note = { ...message, body: '', createdAt: 1, attachment: { kind: 'voice', size: 32044, durationMs: 1000 } };
  const chat = { account, contacts, messages: [note] };
  const { session, settle, jumps } = navigator(t, chat);
  session().type('harbor');
  assert.equal(settle().countLabel, 'No results');
  const synced = { ...note, voiceTranscript: 'Meet at the harbor, near the harbor steps' };
  chat.messages = [synced];
  assert.equal(settle().current.message, synced);
  chat.messages = [{ ...synced, body: 'harbor' }];
  assert.equal(settle().countLabel, '1 of 1');
  assert.deepEqual(jumps, [note.id]);
  chat.messages = [];
  assert.equal(settle().countLabel, 'No results');
});

test('names rank before group members, message highlights survive emoji and combining marks', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const messages = [message, { ...message, id: '2', recipient: group.id,
    body: 'Long introduction with emoji 👀 before\nAle\u0301x' }, { ...message, id: '3', status: 'failed' }];
  const chat = { account, contacts, messages };
  const initial = render(chat, ' alex ');
  assert.deepEqual(initial.results.map(hit => hit.title), ['Álex', 'Family']);
  assert.equal(initial.loading, true);
  t.mock.timers.tick(1);
  const hits = render(chat, ' alex ').results.filter(hit => hit.message);
  assert.deepEqual(hits.map(hit => hit.title), ['Family', 'Álex']);
  const hit = hits[0];
  assert.ok(hit.snippet.startsWith('Álex: …'));
  assert.equal(hit.snippet.slice(...hit.match), 'Ale\u0301x');
  dispose();
});

test('chat and message hits use clean captions and highlight the visible match or a searched destination', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(dispose);
  const body = '**🌸** [Alex](https://example.org)';
  const chat = { account, contacts: [person], messages: [{ ...message, body }] };
  assert.equal(render(chat, 'alex').results[0].snippet, '🌸 Alex');
  t.mock.timers.tick(1);
  const hit = render(chat, 'alex').results[1];
  assert.equal(hit.snippet, '🌸 Alex');
  assert.equal(hit.snippet.slice(...hit.match), 'Alex');
  render(chat, 'example');
  t.mock.timers.tick(1);
  const link = render(chat, 'example').results[0];
  assert.equal(link.snippet.slice(...link.match), 'example');
});

test('short previews stay intact and late matches start with whole words', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const body = 'Meet me by the north harbor at sunrise';
  const messages = [{ ...message, body }, { ...message, id: '2', body: 'We have a change of plans. ' + body }];
  const chat = { account, contacts, messages };
  render(chat, 'harbor');
  t.mock.timers.tick(1);
  const [long, short] = render(chat, 'harbor').results;
  assert.equal(short.snippet, body);
  assert.ok(long.snippet.startsWith('…'));
  assert.ok(long.message.body.endsWith(' ' + long.snippet.slice(1)));
  for (const hit of [long, short]) assert.equal(hit.snippet.slice(...hit.match), 'harbor');
  dispose();
});

test('cancelled queries never scan, scoped browsing follows empty slices and skips unavailable hits', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const images = Array.from({ length: 33 }, (_, i) => ({
    ...message, id: String(i), recipient: group.id, body: '', image: { kind: 'gif' },
  }));
  const history = { searchPage(query, filter, peer, cursor) {
    calls.push([query, filter, peer, cursor]);
    if (!cursor) return { messages: [], next: 'a' };
    if (cursor === 'a') return { messages: images.slice(0, 32), next: 'b' };
    return { messages: [images[31], images[32], message] };
  } };
  const chat = { account, contacts, messages: [], history };
  render(chat, 'obsolete');
  const search = () => render(chat, '', 'media', group.id);
  search();
  t.mock.timers.tick(1);
  let page = search();
  assert.equal(page.results.length, 32);
  assert.equal(page.more, true);
  page.loadMore();
  page.loadMore();
  t.mock.timers.tick(1);
  page = search();
  assert.deepEqual(calls, [undefined, 'a', 'b'].map(cursor => ['', 'media', group.id, cursor]));
  assert.deepEqual(page.results.map(hit => hit.message), images);
  assert.equal(page.results[0].snippet, 'Álex: GIF');
  assert.equal(page.more, false);
  dispose();
});

test('typing keeps one stable snapshot until the latest query resolves, including no matches', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chat = { account, contacts, messages: [message, { ...message, id: '2', body: 'Alphabet' }] };
  render(chat, 'al');
  t.mock.timers.tick(1);
  const previous = render(chat, 'al');
  assert.equal(previous.results.length, 4);
  for (const query of ['ale', 'alp', 'alph']) {
    const next = render(chat, query);
    assert.equal(next.results, previous.results);
    assert.equal(next.refreshing, true);
    assert.equal(next.showProgress, false);
    assert.equal(next.more, false);
  }
  t.mock.timers.tick(1);
  const final = render(chat, 'alph');
  assert.equal(final.refreshing, false);
  assert.deepEqual(final.results.map(hit => hit.snippet), ['Alphabet']);
  assert.equal(final.results[0].key, previous.results[2].key);
  render(chat, 'nothing');
  t.mock.timers.tick(1);
  const empty = render(chat, 'nothing');
  assert.deepEqual(empty.results, []);
  assert.equal(render(chat, 'nothing else').results, empty.results);
  assert.equal(render(chat, '').loading, false);
  dispose();
});

test('changing the source or scope immediately removes old search results', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chat = { account, contacts, messages: [message] };
  for (const args of [[chat, 'alex', 'messages', group.id], [chat, 'alex', 'links'],
    [{ ...chat, messages: [] }, 'alex', 'messages'],
    [{ ...chat, account: { id: 'other' } }, 'alex', 'messages'], [chat, '']]) {
    render(chat, 'alex', 'messages');
    t.mock.timers.tick(1);
    assert.equal(render(chat, 'alex', 'messages').results.length, 1);
    assert.deepEqual(render(...args).results, []);
  }
  dispose();
});

test('equally ranked chat hits use alert activity without showing a hidden transcript', t => {
  t.after(dispose);
  const chat = {
    account, contacts: [{ ...group, name: 'Sales' }, { ...person, name: 'Sales' }],
    messages: [{ ...message, createdAt: 20_000 }, { ...message, recipient: group.id, createdAt: 40_000 }],
  };
  const search = alertAt => render({ ...chat, botUI: { forPeer: id => id === group.id
    ? { appOnly: { created: 10, alertAt, unread: false, fallback: 'Today' } } : undefined } }, 'sales', 'chats').results;
  assert.equal(search(15_000)[0].person.id, person.id);
  const results = search(30_000);
  assert.equal(results[0].person.id, group.id);
  assert.equal(results[0].snippet, 'Today');
});
