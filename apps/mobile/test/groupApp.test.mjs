import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { registerHooks } from 'node:module';
import { before, beforeEach, test } from 'node:test';

// Keep state across renders to exercise stale dialogs and actual actions.
const state = [];
let cursor;
beforeEach(() => { state.length = 0; });
export const useRef = current => state[cursor++] ??= { current };
export function useState(initial) {
  const i = cursor++;
  if (!(i in state)) state[i] = initial;
  return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
}
export function useLayoutEffect(mount) { mount(); }
export function useMemo(read) { return read(); }
let create, invite, controls, visit, quickAdd, suggestions;
before(async () => {
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === 'react') return { url: import.meta.url, shortCircuit: true };
    if (name === 'expo-crypto') return next('node:crypto', context);
    const local = ['./bots', './model', './quickAddInitials', './quickAddSearch', './groceryCatalog'];
    return next(local.includes(name) ? name + '.ts' : name, context);
  } });
  ({ useGroupBots: create } = await import('../useGroupBots.ts'));
  ({ useBotInvite: invite } = await import('../useBotInvite.ts'));
  ({ quickSuggestions: suggestions, useQuickAdd: quickAdd } = await import('../useQuickAdd.ts'));
  ({ useGroupApp: controls, useGroupAppVisit: visit } = await import('../useGroupApp.ts'));
  hooks.deregister();
});

const account = { id: 'me', name: 'Me' };
const offer = { viewId: 'household', name: 'Household', description: 'Shared groceries.', revision: 'one' };
const contact = { id: 'grocer', name: 'Grocer', bot: { operator: 'My node', status: 'connected',
  accessRevision: 'old', profileVersion: 1, groupCreationVersion: 1, groupCreation: 'approve', assigned: true, groupApp: offer } };
const tab = { id: 'scoped', botId: contact.id, title: offer.name, viewId: offer.viewId, surface: 'tab',
  approved: true, private: false, revision: 1 };
function group(enabled = false, revision = 'grant1') {
  const member = { id: contact.id, name: contact.name, bot: { operator: contact.bot.operator, status: 'connected',
    posting: { grant: 'seat', destinationId: null }, groupApp: { ...offer, revision, enabled } } };
  return { id: 'group:book', name: 'Book club', group: { creator: account.id, members: [account, member], botAdditionRevision: 'a' } };
}

for (const creating of [true, false]) {
  test((creating ? 'new' : 'existing') + ' group review requires an explicit app choice independent of posting', async () => {
    const room = group();
    const choices = [];
    const bots = { addToGroup: async (_id, _group, entry) => { choices.push(entry.bot); } };
    const chat = { account, contacts: [contact, { ...room, group: { ...room.group, members: [account] } }], bots };
    const render = () => {
      cursor = 0;
      return creating ? create(chat, true) : invite(chat, { bot: contact, target: chat.contacts[1] });
    };
    for (const enabled of [false, true]) {
      if (creating) render().toggle(contact);
      const review = creating ? render().review : render();
      assert.equal(review.confirmLabel, 'Set up app');
      assert.equal(review.chatOnlyLabel, 'Chat only');
      assert.equal(review.canAllowUpdates, false);
      review.setUpdates(true);
      await review.confirm(enabled);
      if (creating) {
        assert.equal(render().label(contact.id), enabled ? 'Household' : 'Mentions and replies');
        await render().create({ create: async (_people, _name, _photo, input) => choices.push(...input.bots) }, [], 'New');
        render().toggle(contact);
      }
      assert.equal(choices.at(-1).allowUpdates, false);
      assert.equal(choices.at(-1).groupApp, enabled ? offer.revision : undefined);
    }
    if (creating) render().toggle(contact);
    chat.contacts[0] = { ...contact, bot: { ...contact.bot, groupApp: { ...offer, revision: 'changed' } } };
    if (creating) assert.equal(render().review.stale, true);
    else await assert.rejects(render().confirm(true), /changed/);
    assert.equal(choices.length, 2);
  });
}

test('existing seat requires current review, waits for publication and opens only the granted tab', async () => {
  const writes = [], opened = [];
  const chat = { account, connection: 'online', contacts: [group()], bots: { setupGroupApp: async body => writes.push(body) } };
  const app = { tabs: [], approvals: [] };
  chat.botUI = { forPeer: id => id === group().id ? app : undefined };
  const render = () => { cursor = 0; return controls(chat, group().id, contact.id, v => opened.push(v)); };
  assert.equal(render().label, 'Set up app');
  await render().submit();
  const previous = render();
  assert.ok(previous.review);
  chat.contacts = [group(false, 'new')];
  assert.equal(render().review, false);
  await previous.submit();
  chat.contacts = [group()];
  assert.equal(render().review, false);
  await render().submit();
  render().cancel();
  assert.equal(render().review, false);
  assert.deepEqual(writes, []);
  await render().submit();
  await render().submit();
  assert.deepEqual(writes, [{ group: group().id, id: contact.id, grant: 'seat', botAdditionRevision: 'a', groupApp: 'grant1', enabled: true }]);
  chat.contacts = [group(true, 'active')];
  app.tabs = [{ ...tab, viewId: 'other' }, { ...tab, botId: 'other' }, { ...tab, groupAppRevision: 'retired' }];
  assert.equal(render().label, 'Waiting for Household');
  assert.ok(render().disabled);
  await render().submit();
  assert.equal(opened.length, 0);
  const scoped = { ...tab, groupAppRevision: 'active' };
  app.tabs.push(scoped);
  assert.equal(render().label, 'Open Household');
  await render().submit();
  assert.deepEqual(opened, [scoped]);
  render().remove();
  assert.ok(render().review);
  await render().submit();
  assert.deepEqual(writes[1], { ...writes[0], enabled: false, groupApp: 'active' });
  chat.contacts = [];
  assert.equal(render(), undefined);
});

test('matching pending offers use the reviewed handover once, guests only open approved public tabs', async () => {
  const approvals = [], opened = [];
  const pending = { ...tab, approved: false, canApprove: true };
  const app = { tabs: [], approvals: [], pendingGroupApps: [pending], approve: assert.fail };
  const chat = { account, connection: 'online', contacts: [group()], bots: { setupGroupApp: async command => approvals.push(command) }, botUI: { forPeer: () => app } };
  const render = () => { cursor = 0; return controls(chat, group().id, contact.id, v => opened.push(v)); };
  assert.equal(render().label, 'Set up Grocer');
  await render().submit();
  const review = render();
  await review.submit();
  await review.submit();
  assert.deepEqual(approvals, [{ group: group().id, id: contact.id, grant: 'seat', botAdditionRevision: 'a', groupApp: 'grant1', enabled: true }]);
  app.pendingGroupApps = [];
  app.tabs = [tab];
  await render().submit();
  assert.equal(render().removeLabel, undefined);
  chat.account = { id: 'guest' };
  delete chat.contacts[0].group.members[1].bot.groupApp;
  await render().submit();
  assert.deepEqual(opened, [tab, tab]);
  app.tabs = [{ ...tab, private: true }];
  assert.equal(render(), undefined);
  app.tabs = [tab, { ...tab, viewId: 'another' }];
  assert.equal(render(), undefined);
  app.tabs = [];
  app.approvals = [pending];
  assert.equal(render(), undefined);
});

const creation = { label: 'List name', placeholder: 'Groceries', submit: 'Create shared list' };
for (const mode of ['create', 'invite', 'setup']) {
  test(mode + ' sends a name only with explicit app setup and validates UTF-8 limits', async () => {
    const host = { ...contact, bot: { ...contact.bot, groupApp: { ...offer, creation, instances: true } } };
    const room = group();
    const seat = room.group.members.pop();
    if (mode === 'setup') room.group.members.push({ ...seat, bot: { ...seat.bot, groupApp: { ...seat.bot.groupApp, creation, instances: true } } });
    const writes = [];
    const chat = { account, connection: 'online', contacts: [host, room], bots: {
      setupGroupApp: async command => writes.push(command),
      addToGroup: async (_id, _group, entry) => writes.push(entry.bot),
    } };
    const render = () => {
      cursor = 0;
      if (mode === 'setup') return controls(chat, room.id, contact.id);
      if (mode === 'invite') return invite(chat, { bot: host, target: room });
      const picks = create(chat, true);
      if (!picks.review && !picks.selected(host.id)) picks.toggle(host);
      return picks.review ?? picks;
    };
    if (mode === 'setup') {
      assert.equal(render().label, 'Set up Grocer');
      await render().submit();
    } else render();
    if (mode === 'invite') assert.match(render().explanation, /Everyone in Book club/);
    assert.equal(render().confirmLabel, creation.submit);
    assert.deepEqual(render().creation, creation);
    render().setName('🌶'.repeat(21));
    assert.ok(render().nameError);
    render().setName('  Weekend  ');
    assert.equal(render().nameDraft, '  Weekend  ');
    assert.equal(render().nameError, '');
    if (mode === 'setup') await render().submit();
    else await render().confirm(true);
    if (mode === 'create') await render().create({ create: async (_ids, _title, _photo, data) => writes.push(data.bots[0]) }, [], 'Test');
    assert.equal(writes[0].initialName, 'Weekend');
    assert.equal(writes[0].allowUpdates ?? false, false);
  });
}

test('migrating an approved legacy tab keeps Open, and removing a family names the installation after root withdrawal', async () => {
  const writes = [];
  const room = group();
  const app = { tabs: [tab], approvals: [] };
  const chat = { account, connection: 'online', contacts: [room], bots: { setupGroupApp: async c => writes.push(c) },
    botUI: { forPeer: () => app } };
  const render = () => { cursor = 0; return controls(chat, room.id, contact.id); };
  const declaration = room.group.members[1].bot.groupApp;
  Object.assign(declaration, { name: 'Lists', instances: true });
  assert.equal(render().label, 'Open Household');
  assert.equal(render().setupLabel, 'Share Grocer with group');
  render().setup();
  assert.equal(render().creation, undefined);
  await render().submit();
  assert.equal(writes[0].initialName, undefined);
  declaration.enabled = true;
  app.tabs = [{ ...tab, viewId: 'second', instanceOf: tab.viewId, groupAppRevision: declaration.revision, title: 'Trip' }];
  assert.equal(render().label, 'Open Trip');
  assert.equal(render().removeLabel, 'Remove Lists');
  assert.match(render().question, /all its tabs/);
});

test('only this foreground grant can select the first published tab and a late repaint never opens it again', () => {
  const choices = [];
  const choose = (v, local) => choices.push([v.title, local]);
  let consumed = false;
  const app = { tabs: [] };
  const peer = group().id;
  const chat = { connection: 'online', botUI: { forPeer: () => app }, groupAppVisit: {
    group: peer, bot: contact.id, viewId: tab.viewId, revision: 'active',
    consume() { if (consumed) return false; consumed = true; return true; },
  } };
  const render = active => { cursor = 0; visit(chat, peer, active, choose, false); };
  render(true);
  app.tabs = [{ ...tab, groupAppRevision: 'old' }];
  render(true);
  assert.equal(choices.length, 0);
  app.tabs = [{ ...tab, groupAppRevision: 'active' }];
  render(true);
  render(true);
  assert.deepEqual(choices, [['Household', true]]);
  consumed = false;
  render(false);
  render(true);
  assert.equal(choices.length, 1);
  app.tabVisit = { view: tab, local: false, consume: () => true };
  render(true);
  assert.deepEqual(choices.at(-1), ['Household', false]);
});

test('local quick entry matches aliases and quantities while preserving unsubmitted text on offline and failed send', () => {
  const block = { type: 'quickAdd', id: 'search', actionId: 'commit', field: 'items', recent: ['Apples', 'Milk', 'milk'],
    options: [{ label: 'Green apples', value: 'Green apples', aliases: ['gala'] }, { label: 'Café' }] };
  assert.deepEqual(suggestions(block, '').map(s => s.value), ['Apples', 'Milk']);
  assert.equal(suggestions(block, '2 kg ga')[0].value, '2 kg Green apples');
  assert.equal(suggestions(block, 'cafe')[0].value, 'Café');
  assert.equal(suggestions(block, 'app')[0].recent, true);
  const sent = [];
  const queue = { draft: '', setDraft(v) { queue.draft = v; }, send(v) { sent.push(v); return sent.length > 1; } };
  const render = (online = true) => { cursor = 0; return quickAdd({ quickAdd: () => queue }, tab, block, online); };
  render().setText('  2 kg Gala  ');
  assert.equal(render(false).send(), false);
  assert.deepEqual(sent, []);
  assert.equal(render().send(), false);
  assert.equal(render().text, '  2 kg Gala  ');
  assert.ok(render().send());
  assert.equal(render().text, '');
  assert.equal(queue.draft, '');
  assert.deepEqual(sent, ['2 kg Gala', '2 kg Gala']);
});

test('the newest group notice owns setup once, independent of posting and other groups', () => {
  const room = group();
  const a = { id: 'a', botNotice: true, sender: 'me', botNoticeId: contact.id, recipient: room.id, createdAt: 5 };
  const b = { ...a, id: 'b' };
  const chat = { account, connection: 'online', contacts: [room], bots: { setupGroupApp() {} },
    messages: [a, b, { ...a, id: 'c', recipient: 'group:else' }, { ...a, id: 'd', botNoticeId: 'other' }] };
  const render = row => { cursor = 0; return controls(chat, room.id, contact.id, () => {}, row); };
  assert.equal(render(a), undefined);
  assert.equal(render(b).label, 'Set up app');
  chat.messages = [{ id: 'ordinary', recipient: room.id }];
  chat.history = { latestBotNotice: (peer, bot) => peer === room.id && bot === contact.id ? b : null };
  assert.equal(render(a), undefined);
  assert.equal(render(b).label, 'Set up app');
  chat.contacts = [group(true, 'active')];
  chat.botUI = { forPeer: () => ({ tabs: [{ ...tab, groupAppRevision: 'active' }] }) };
  assert.equal(render(b), undefined);
  assert.equal(render().label, 'Open Household');
});

test('the pending app invitation discloses the audience and grants only the visible revision once', async () => {
  const writes = [];
  const row = { id: 'a', botNotice: true, sender: 'me', botNoticeId: contact.id, recipient: group().id, createdAt: 5 };
  const app = { tabs: [], pendingGroupApps: [{ ...tab, approved: false, canApprove: true }] };
  const chat = { account, connection: 'online', contacts: [group()], messages: [row],
    bots: { setupGroupApp: async c => writes.push(c) }, botUI: { forPeer: () => app } };
  const render = () => { cursor = 0; return controls(chat, row.recipient, contact.id, () => {}, row); };
  const stale = render();
  chat.contacts = [group(false, 'next')];
  const current = render();
  await stale.submit();
  assert.equal(writes.length, 0);
  assert.match(current.hint, /Everyone in Book club/);
  assert.equal(current.label, 'Share Grocer with group');
  await current.submit();
  await current.submit();
  assert.deepEqual(writes, [{ group: row.recipient, id: contact.id, grant: 'seat', botAdditionRevision: 'a', groupApp: 'next', enabled: true }]);
});

test('catalog art comes only from this tab and never changes the submission', () => {
  const block = { type: 'quickAdd', id: 'q', actionId: 'add', field: 'item', recent: [],
    options: [{ label: 'Apples', aliases: ['apple'] }, { label: 'Apple juice' }] };
  const view = { ...tab, blocks: [block, { type: 'section', collapsed: true, blocks: [
    { type: 'grid', blocks: [{ type: 'button', label: 'Apples', tile: { mask: 'art' } }] },
  ] }] };
  const render = () => { cursor = 0; return quickAdd({}, view, block, false); };
  render().setText('2 kg app');
  const rows = render().suggestions;
  assert.deepEqual(rows.map(r => r.value), ['2 kg Apples', '2 kg Apple juice', '2 kg app']);
  assert.equal(rows[0].amount, '2 kg');
  assert.equal(rows[0].mask, 'art');
  assert.equal(rows.at(-1).custom, true);
  view.blocks = [block];
  assert.notEqual(render().suggestions[0].mask, 'art');
});

test('quick entry uses a theme mask for the initial without changing text, amount or detail', async () => {
  const { initials } = await import('../quickAddInitials.ts');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ?';
  assert.equal(new Set(Object.values(initials)).size, alphabet.length);
  for (const letter of alphabet) {
    const runs = Buffer.from(initials[letter], 'base64');
    assert.ok(runs.length <= 2304);
    assert.equal(runs.reduce((sum, byte) => sum + (byte & 63) + 1, 0), 120 * 120);
  }
  const block = { type: 'quickAdd', options: [], recent: [] };
  for (const [text, key] of [['2 kg …Éclair: fresh', 'E'], ['½ lb e\u0301clair', 'E'], ['🌱', '?'], ['“fox”', 'F'], ['Ｆｉｇ', 'F']]) {
    const [row] = suggestions(block, text);
    assert.equal(row.mask, initials[key]);
    assert.equal(row.value, text);
  }
  for (const text of ['煎茶', 'жито', '7up', '𐐀word']) {
    assert.equal(suggestions(block, text)[0].icon, Array.from(text)[0]);
  }
});

test('local suggestions prefer current exact art, and do not borrow another product’s photo or icon', async () => {
  const { initials } = await import('../quickAddInitials.ts');
  const block = { type: 'quickAdd', id: 'q', actionId: 'add', field: 'item',
    recent: ['2 kg Juniper: ripe'], options: [{ label: 'Gift' }, { label: 'Gift wrap' }] };
  const view = { ...tab, blocks: [block, { type: 'grid', blocks: [
    { type: 'button', label: 'Juniper', tile: { image: 'photo' } },
    { type: 'button', label: 'Gift', tile: { icon: '🎁' } },
    { type: 'button', label: 'Cider', tile: { mask: 'override', checked: true } },
  ] }] };
  const render = () => { cursor = 0; return quickAdd({}, view, block, true); };
  assert.equal(render().suggestions[0].image, 'photo');
  render().setText('gift');
  const [gift, wrap] = render().suggestions;
  assert.equal(gift.icon, '🎁');
  assert.equal(wrap.mask, initials.G);
  render().setText('2 bottles cider: dry');
  const [custom] = render().suggestions;
  assert.equal(custom.mask, 'override');
  assert.equal(custom.value, '2 bottles cider: dry');
  assert.equal(custom.checked, undefined);
  view.blocks = [block];
  assert.equal(render().suggestions[0].mask, initials.C);
});

test('opening search suggests other products and keeps the history searchable', () => {
  const block = { type: 'quickAdd', id: 'q', actionId: 'add', field: 'item',
    recent: ['2 kg Apples: Gala', 'Milk'], options: [{ label: 'Milk' }, { label: 'Apple', aliases: ['Apples'] },
      { label: 'Spinach' }, { label: 'Bread' }, { label: 'bread' }, { label: 'Eggs' }] };
  const view = { ...tab, blocks: [block, { type: 'grid', blocks: [
    { type: 'button', label: 'SPINACH', tile: { icon: 'leaf' } },
    { type: 'button', label: 'Milk', tile: { icon: 'milk' } },
  ] }] };
  const render = () => { cursor = 0; return quickAdd({}, view, block, true); };
  assert.deepEqual(render().ideas.map(item => item.label), ['Bread', 'Eggs']);
  render().setText('milk');
  assert.deepEqual(render().suggestions.map(item => item.value), ['Milk']);
  assert.equal(render().suggestions[0].icon, 'milk');
});

test('search ranks exact matches, app-ordered prefixes, words and infixes independently of input case', () => {
  const block = { recent: ['Sour apple'], options: [
    { label: 'Pineapple' }, { label: 'Apple juice' }, { label: 'Apples', aliases: ['Apple'] },
    { label: 'Apricot' }, { label: 'Papaya' }, { label: 'Açaí' }, { label: 'Cider', aliases: ['apple drink'] },
  ] };
  const values = text => suggestions(block, text).map(row => row.value);
  assert.deepEqual(values('a'), ['Apple juice', 'Apples', 'Apricot', 'Açaí', 'a']);
  assert.deepEqual(values('apple'), ['Apples', 'Apple juice', 'Cider', 'Sour apple', 'Pineapple']);
  assert.deepEqual(values('acai'), ['Açaí']);
  assert.deepEqual(values('apricots'), ['Apricot']);
  assert.deepEqual(values('New item: red'), ['New item: red']);
});

test('history, aliases and new quantities share one result and keep the latest note', () => {
  const block = { recent: ['2 kg Pears: firm', '4 Pears: firm', 'Fresh herbs'], options: [
    { label: 'Pears', aliases: ['Pear', 'Poires'] }, { label: 'Fresh herbs' },
  ] };
  const values = text => suggestions(block, text).map(row => row.value);
  assert.deepEqual(values('pear'), ['2 kg Pears: firm']);
  assert.deepEqual(values('poi'), ['2 kg Pears: firm', 'poi']);
  assert.deepEqual(values('1 1/2 kg poires'), ['1 1/2 kg Pears: firm']);
  assert.deepEqual(values('pear: ripe'), ['pear: ripe']);
});

test('selected tiles exclude aliases, explicit edits remain available and opaque identifiers stay distinct', () => {
  const block = { type: 'quickAdd', id: 'q', actionId: 'add', field: 'item', recent: [],
    options: [{ label: 'Carrots', aliases: ['carrot'] }, { label: 'Card', value: 'key-A' },
      { label: 'Card', value: 'key-a' }] };
  const view = { ...tab, blocks: [block, { type: 'grid', blocks: [
    { type: 'button', label: 'Carrot', tile: { checked: false }, style: 'primary' },
  ] }] };
  const render = () => { cursor = 0; return quickAdd({}, view, block, true); };
  assert.deepEqual(render().ideas.map(row => row.value), ['key-A', 'key-a']);
  render().setText('car');
  assert.deepEqual(render().suggestions.map(row => row.value), ['key-A', 'key-a', 'car']);
  render().setText('3 carrots');
  assert.deepEqual(render().suggestions.map(row => row.value), ['3 Carrots']);
  render().setText('carrot: purple');
  assert.deepEqual(render().suggestions.map(row => row.value), ['carrot: purple']);
});

test('grocery choices are opt-in, preserve notes and quantities, and leave numbered products intact', async () => {
  const block = { type: 'quickAdd', id: 'catalog.grocery.v1.find', actionId: 'add', field: 'item',
    options: [{ label: 'Formula' }, { label: 'Formula 1' }, { label: 'Apples', aliases: ['apple'] }],
    recent: ['2 kg Apples: Gala, ripe', '4 Apples: Fuji'] };
  const view = { ...tab, blocks: [block] };
  const render = () => { cursor = 0; return quickAdd({}, view, block, false); };
  const values = text => { render().setText(text); return render().suggestions.map(row => row.value); };
  assert.deepEqual(values('3 kg apple').slice(0, 2), ['3 kg Apples: Gala, ripe', '3 kg Apples: Fuji']);
  assert.deepEqual(values('apples 2'), ['2 Apples: Gala, ripe', '2 Apples: Fuji', 'apples 2']);
  assert.deepEqual(values('formula 1'), ['Formula 1']);
  assert.ok(values('ff').includes('Coffee'));
  assert.ok(values('grap').includes('grap'));
  const { initials } = await import('../quickAddInitials.ts');
  render().setText('milk');
  assert.ok(render().suggestions[0].mask);
  const mask = render().suggestions[0].mask;
  assert.notEqual(mask, initials.M);
  const milk = { type: 'button', label: 'Milk', tile: { icon: 'M' } };
  view.blocks.push({ type: 'grid', blocks: [milk] });
  assert.equal(render().suggestions[0].mask, mask);
  milk.tile = { image: 'private' };
  assert.equal(render().suggestions[0].image, 'private');
  view.blocks.pop();
  assert.deepEqual(render().quantityChoices('1 kg'), ['1 kg', '2 kg', '3 kg', '4 kg', '5 kg', '6 kg']);
  assert.deepEqual(render().quantityChoices('3 scoops'), []);
  assert.deepEqual(render().quantityChoices('2 kg: Gala, ripe'), []);
  for (const id of ['catalog.grocery.v10.find', 'catalog.grocery.v1.', 'find']) {
    block.id = id;
    assert.deepEqual(values('milk'), ['milk']);
    assert.equal(render().suggestions[0].mask, initials.M);
    assert.deepEqual(render().quantityChoices('2 kg'), []);
  }
});

test('rapidly submitted picks leave suggestions while pending, scoped to one entry field', () => {
  const block = { type: 'quickAdd', id: 'q', actionId: 'add', field: 'item', recent: [],
    options: [{ label: 'Red' }, { label: 'Oak', aliases: ['Acorn'] }, { label: 'Maple' }, { label: 'Elm' }] };
  const tile = label => ({ type: 'button', label, tile: { icon: '🌱' } });
  const view = { ...tab, blocks: [block,
    { type: 'grid', blocks: [{ ...tile('Elm'), style: 'primary' }] },
    { type: 'section', blocks: [{ type: 'grid', blocks: [tile('Oak'), tile('Maple')] }] }] };
  const queue = { pending: 0, setDraft() {}, send() { this.pending++; return true; } };
  const render = () => { cursor = 0; return quickAdd({ quickAdd: () => queue }, view, block, true); };
  assert.equal(render().activeLabel('2 Elm'), 'Elm');
  assert.ok(render().send('Oak'));
  assert.deepEqual(render().related('Oak').map(row => row.label), ['Maple', 'Red']);
  assert.ok(render().send('Maple'));
  render().setText('acorn');
  assert.deepEqual(render().suggestions, []);
  assert.deepEqual(render().ideas.map(row => row.label), ['Red']);
  view.id = 'other-list';
  assert.deepEqual(render().ideas.map(row => row.label), ['Oak', 'Maple', 'Red']);
});

test('quantity edits use the unique active spelling when the grocery catalog has been trimmed', () => {
  const block = { type: 'quickAdd', id: 'catalog.grocery.v1.find', actionId: 'add', field: 'item',
    options: [], recent: ['3 Apples: Fuji'] };
  const product = (label, value, detail) => ({ type: 'button', label, style: 'primary',
    tile: { detail, edit: { prompt: { field: 'quantity', value } } } });
  const grid = { type: 'grid', blocks: [product('Plastic wrap', '4'), product('Smoothies', '2'),
    product('Pumpkin puree', '1'), product('Ice cubes', '3'), product('Apples', '2 kg', '2 kg · Gala, ripe')] };
  const view = { ...tab, blocks: [block, grid] };
  const render = () => { cursor = 0; return quickAdd({}, view, block, true); };
  const picks = text => { render().setText(text); return render().suggestions.filter(row => !row.custom).map(row => row.value); };
  for (const item of ['Plastic wrap', 'Smoothies', 'Pumpkin puree', 'Ice cubes']) {
    assert.equal(picks('6 ' + item)[0], '6 ' + item);
    assert.equal(picks(item + ' 6')[0], '6 ' + item);
  }
  assert.deepEqual(picks('4 kg apple').slice(0, 2), ['4 kg Apples: Gala, ripe', '4 kg Apples: Fuji']);
  assert.equal(picks('apples: fu')[0], '3 Apples: Fuji');
  assert.equal(render().activeLabel('Apples: Fuji'), undefined);
  grid.blocks.push(product('Plastic wrap', '1: large'));
  assert.equal(render().activeLabel('Plastic wrap'), undefined);
  assert.deepEqual(picks('6 Plastic wrap'), []);
  block.options = [{ label: 'Smoothies', value: 'sku.ID' }];
  assert.equal(picks('6 Smoothies')[0], '6 sku.ID');
});
