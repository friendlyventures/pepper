import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, before, test } from 'node:test';

// Keep old handlers to exercise presses across worker revisions.
let cursor, renderKit, previewMoves, quickAddIndex;
const state = [];
export const useBrowserOpen = () => false;
export const useRef = current => state[cursor++] ??= { current };
export function useState(initial) {
  const i = cursor++;
  if (!(i in state)) state[i] = initial;
  return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
}
export function useLayoutEffect(mount, deps) {
  const i = cursor++;
  if (deps && state[i] && deps.every((value, j) => state[i].deps[j] === value)) return;
  state[i]?.cleanup?.();
  state[i] = { cleanup: mount(), deps };
}
afterEach(() => { for (const item of state.splice(0)) item?.cleanup?.(); });
before(async () => {
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === 'react' || name === './links/browser') return { url: import.meta.url, shortCircuit: true };
    return next(['./tileMoves', './quickAddSearch', './collectionIndex'].includes(name) ? name + '.ts' : name, context);
  } });
  ({ useBotAppKit: renderKit } = await import('../botAppKit.ts'));
  ({ previewMoves } = await import('../tileMoves.ts'));
  ({ quickAddIndex } = await import('../quickAddSearch.ts'));
  hooks.deregister();
});

function setup() {
  const calls = [];
  const queue = { pending: 0, draft: 'apple' };
  const bot = { quickAdd: () => queue, invoke: async (...args) => { calls.push(args); } };
  const input = { type: 'quickAdd', id: 'pick', collection: { quantity: 'quantity', moves: true, pack: 'a'.repeat(64) }, recent: [], options: [{ label: 'Apples' }] };
  const edit = { actionId: 'amend', prompt: { title: 'Edit', field: 'quantity', value: '2 kg', label: 'Quantity', submit: 'Save' } };
  const cell = { type: 'button', style: 'primary', label: 'Apples', actionId: 'move', tile: { move: 'secondary', edit } };
  const grid = { type: 'grid', blocks: [cell] };
  const view = { packs: new Map([['a'.repeat(64), { version: 1, rows: [{ id: 'a', label: 'Apples' }], policy: { quantityUnits: ['kg'] } }]]),
    id: 'one', viewId: 'board', botId: 'test', approved: true, surface: 'tab', revision: 1, blocks: [input, grid] };
  const render = options => {
    cursor = 0;
    return renderKit(bot, view, { scope: 'test', active: true, online: true, ...options });
  };
  return { render, queue, calls, bot, view, grid, input, cell, edit };
}

test('quantity keeps draft, only sends the edit and locks until the next revision', async () => {
  const { render, queue, calls, view, edit } = setup();
  const kit = render();
  assert.equal(kit.quickQuantity('Apples', edit, '3 kg'), true);
  assert.equal(kit.quickQuantity('Apples', edit, '3 kg'), false);
  await Promise.resolve();
  assert.equal(kit.quickQuantity('Apples', edit, '4 kg'), false);
  assert.equal(render().quantity.value, '3 kg');
  assert.equal(render().quickQuantity('Apples', edit, '4 kg'), false);
  assert.deepEqual(calls.map(args => args.slice(0, 3)), [[view, 'amend', { quantity: '3 kg' }]]);
  calls[0][3]({ kind: 'toast', text: 'Saved' });
  assert.equal(render().feedback, undefined);
  assert.equal(queue.draft, 'apple');
  view.revision++;
  assert.equal(render().quantity, undefined);
  assert.equal(kit.quickQuantity('Apples', edit, '5 kg'), false);
});

test('only approved, visible, online opted-in tabs with one eligible item can submit', () => {
  const { render, bot, queue, view, cell, input, grid, edit, calls } = setup();
  const attempt = (kit = render()) => kit.quickQuantity('Apples', edit, '3 kg');
  for (const props of [{ active: false }, { online: false }, { covered: true }]) assert.equal(attempt(render(props)), false);
  for (const [object, key, value] of [
    [view, 'approved', false], [view, 'surface', 'message'], [bot, 'pending', true], [bot, 'loading', true],
    [input, 'collection', undefined], [queue, 'pending', 1], [queue, 'error', 'Retry'], [edit.prompt, 'field', 'note'],
    [cell, 'disabled', true], [cell, 'confirm', 'Really?'], [cell.tile, 'checked', true], [cell, 'style', 'secondary'],
    [grid, 'blocks', [cell, { ...cell, label: 'Apple', tile: {} }]], [edit.prompt, 'value', '2 kg: Gala'],
  ]) {
    const previous = object[key];
    object[key] = value;
    assert.equal(attempt(), false, key);
    object[key] = previous;
  }
  const kit = render();
  for (const value of ['2 kg', '0 kg', '3 lb', '3 kg: Gala', '3 kg\n', '42 kg']) {
    assert.equal(kit.quickQuantity('Apples', edit, value), false);
  }
  assert.equal(kit.quickQuantity('Apples', { ...edit, actionId: 'move' }, '3 kg'), false);
  assert.equal(kit.quickQuantity('Apples', { ...edit, prompt: { ...edit.prompt, value: '1 kg' } }, '3 kg'), false);
  kit.edit('Apples', edit);
  assert.equal(attempt(), false);
  assert.equal(calls.length, 0);
});

test('failed edit clears provisional quantity and allows explicit retry', async () => {
  const { render, calls, edit } = setup();
  assert.equal(render().quickQuantity('Apples', edit, '3 kg'), true);
  await Promise.resolve();
  calls[0][3]({ kind: 'error', text: 'List changed' });
  assert.equal(render().quantity, undefined);
  assert.equal(render().error, 'List changed');
  assert.equal(render().quickQuantity('Apples', edit, '3 kg'), true);
});

function recentPick() {
  const app = setup();
  const { grid, cell, view, render } = app;
  const source = { ...cell, style: 'secondary', actionId: 'restore.1', tile: { move: 'primary', checked: true, detail: '2 kg' } };
  cell.actionId = 'complete.recent.done.2';
  cell.tile.detail = '2 kg';
  grid.blocks = [source];
  const tap = () => render().invoke(source.actionId);
  function confirm() {
    view.revision++;
    grid.blocks = [cell];
    return render();
  }
  return { ...app, source, tap, confirm };
}

test('a recent restore waits for worker confirmation and reuses the guarded quantity action', async () => {
  const { tap, source, render, grid, cell, confirm, edit, calls, queue, view } = recentPick();
  await tap();
  assert.equal(render().restored, undefined);
  grid.blocks = [{ ...source, disabled: true, style: 'primary', tile: { checked: false } }];
  assert.equal(render().restored, undefined);
  const kit = confirm();
  assert.deepEqual(kit.restored, { label: 'Apples', edit, values: ['1 kg', '2 kg', '3 kg', '4 kg', '5 kg', '6 kg'] });
  assert.equal(kit.quickQuantity(cell.label, kit.restored.edit, '3 kg'), true);
  await Promise.resolve();
  assert.equal(render().quantity.value, '3 kg');
  assert.deepEqual(calls.map(args => args.slice(1, 3)), [[source.actionId, {}], [edit.actionId, { quantity: '3 kg' }]]);
  assert.equal(queue.draft, 'apple');
  view.revision++;
  assert.equal(render().restored, undefined);
});

test('another action or navigation cancels a pending or visible restore', async () => {
  const { tap, confirm, render, grid, source, cell, view } = recentPick();
  await tap();
  render().dismissRestore();
  assert.equal(confirm().restored, undefined);
  for (const props of [{ active: false }, { covered: true }, { online: false }]) {
    grid.blocks = [source];
    await tap();
    assert.equal(render(props).restored, undefined);
    assert.equal(confirm().restored, undefined);
  }
  grid.blocks = [source];
  await tap();
  assert.ok(confirm().restored);
  await render().invoke(cell.actionId);
  view.revision++;
  assert.equal(render().restored, undefined);
});

for (const [scenario, change] of [
  ['unrelated catalog', ({ input }) => { input.id = 'find'; }],
  ['new grant', ({ view }) => { view.groupAppRevision = 'v2'; }],
  ['ambiguous identity', ({ grid, cell }) => { grid.blocks.push({ ...cell, actionId: 'complete.other' }); }],
  ['mismatched quantity', ({ cell }) => { cell.tile.detail = '4 kg'; }],
  ['note', ({ edit }) => { edit.prompt.value = '2 kg: Gala'; }],
  ['changed access', ({ view }) => { view.approved = false; }],
  ['pending addition', ({ queue }) => { queue.pending = 1; }],
  ['failed action', ({ calls }) => { calls[0][3]({ kind: 'error', text: 'List changed' }); }],
]) test('never offer a quick edit on restore with ' + scenario, async () => {
  const app = recentPick();
  await app.tap();
  app.view.revision++;
  app.grid.blocks = [app.cell];
  change(app);
  assert.equal(app.render().restored, undefined);
  assert.equal(app.calls.length, 1);
});

test('rapid consecutive restores leave the board usable and offer only the last confirmed pick', async () => {
  const { render, source, grid, cell, view, tap, calls, edit } = recentPick();
  const second = { ...source, label: 'Bananas', actionId: 'restore.3' };
  grid.blocks.push(second);
  const original = view.blocks;
  await tap();
  view.blocks = previewMoves(original, [source]);
  const kit = render();
  assert.equal(kit.disabled, false);
  await kit.invoke(second.actionId);
  assert.deepEqual(calls.map(args => args[1]), [source.actionId, second.actionId]);
  view.revision++;
  view.blocks = previewMoves([original[0], { type: 'grid', blocks: [cell] }, { type: 'grid', blocks: [second] }], [second]);
  assert.equal(render().restored, undefined);
  view.revision++;
  const fresh = { ...cell, label: 'Bananas', actionId: 'complete.done.4',
    tile: { ...cell.tile, edit: { ...edit, actionId: 'edit.banana' } } };
  view.blocks = [original[0], { type: 'grid', blocks: [cell, fresh] }];
  assert.equal(render().restored.label, 'Bananas');
  render().dismissRestore();
  assert.equal(render().restored, undefined);
});

test('an ordinary source cannot opt into a restore by changing the next view', async () => {
  const { tap, input, confirm } = recentPick();
  const config = input.collection;
  input.collection = undefined;
  await tap();
  input.collection = config;
  assert.equal(confirm().restored, undefined);
});

test('quantity-only controls preserve app options, aliases and opaque values without pack data', () => {
  const { input } = setup();
  input.options = [{ label: 'Badge', value: 'Sku:A.01', aliases: ['pass'] }, { label: 'Badge', value: 'sku:a.01' },
    { label: 'Cable' }, { label: 'Milk' }];
  const pack = { version: 1, rows: [{ id: 'a', label: 'Milk', art: 'a' }], art: { a: 'mask' } };
  assert.equal(quickAddIndex(input, [], undefined, pack).match('Milk')[0].mask, 'mask');
  input.collection = { quantity: 'quantity' };
  const index = quickAddIndex(input);
  assert.deepEqual(index.quantityChoices('2'), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(index.quantityChoices('2: blue'), []);
  assert.deepEqual(index.match('', true).map(row => row.value), ['Sku:A.01', 'sku:a.01', 'Cable', 'Milk']);
  assert.deepEqual(index.match('badge').map(row => row.value), ['Sku:A.01', 'sku:a.01']);
  assert.deepEqual(index.match('2 pass').map(row => row.value), ['Sku:A.01']);
  assert.equal(index.match('2 pass')[0].amount, undefined);
  assert.equal(index.match('Milk')[0].icon, 'M');
  for (const line of ['fresas', 'apples', 'cable 3', 'milk 2']) {
    assert.deepEqual(index.match(line).map(row => row.value), [line]);
  }
  assert.deepEqual(index.match('', true, [], 'Milk').map(row => row.label), ['Badge', 'Badge', 'Cable']);
  for (const id of ['equipment', 'gear']) {
    const ordinary = quickAddIndex({ ...input, id, collection: undefined });
    assert.deepEqual(ordinary.quantityChoices('2'), []);
    assert.equal(ordinary.match('2 pass')[0].value, '2 Sku:A.01');
  }
});

test('custom quantities require one eligible current edit and the declared field', async () => {
  const { render, calls, queue, view, cell, input, edit } = setup();
  input.collection = { quantity: 'quantity' };
  input.options = [{ label: 'Badge: VIP', aliases: ['pass'], value: 'Sku:A.01' }];
  cell.label = 'Badge: VIP';
  edit.prompt.value = '1';
  const index = quickAddIndex(input, view.blocks);
  assert.equal(index.activeLabel('pass'), cell.label);
  assert.equal(index.activeLabel('Badge: general'), undefined);
  assert.equal(render({ online: false }).quickQuantity(cell.label, edit, '2'), false);
  queue.pending = 1;
  assert.equal(render().quickQuantity(cell.label, edit, '2'), false);
  queue.pending = 0;
  edit.prompt.field = 'ticket';
  assert.equal(render().quickQuantity(cell.label, edit, '2'), false);
  edit.prompt.field = 'quantity';
  assert.equal(render().quickQuantity(cell.label, edit, '2 kg'), false);
  assert.equal(render().quickQuantity(cell.label, edit, '2'), true);
  await Promise.resolve();
  assert.deepEqual(calls.map(args => args.slice(1, 3)), [['amend', { quantity: '2' }]]);
});

test('quantity-only catalogs enable the same confirmed secondary-to-primary restore', async () => {
  const { render, tap, source, cell, input, edit, confirm, calls } = recentPick();
  input.id = 'tools';
  source.label = cell.label = 'Cable';
  input.options = [{ label: 'Cable', value: 'part:usb-c' }];
  source.tile.detail = cell.tile.detail = edit.prompt.value = '2';
  await tap();
  assert.equal(render().restored, undefined);
  const kit = confirm();
  assert.equal(kit.restored.label, cell.label);
  assert.equal(kit.restored.edit, edit);
  assert.equal(kit.quickQuantity(kit.restored.label, edit, '4'), true);
  await Promise.resolve();
  assert.deepEqual(calls.map(args => args.slice(1, 3)), [[source.actionId, {}], [edit.actionId, { quantity: '4' }]]);
});

for (const [name, change] of [
  ['missing target', ({ source }) => { delete source.tile.move; }],
  ['mixed grid', ({ grid, source }) => { grid.blocks.push({ ...source, label: 'Lens', actionId: 'ordinary', tile: {} }); }],
  ['shelf sharing the action', ({ view, source }) => {
    view.blocks.push({ type: 'section', label: 'Extras', blocks: [{ type: 'grid', blocks: [
      { type: 'button', label: 'Lens', actionId: source.actionId, tile: {} },
    ] }] });
  }],
]) test('an unsupported source keeps ordinary action semantics without a restore offer — ' + name, async () => {
  const app = recentPick();
  change(app);
  await app.tap();
  assert.deepEqual(app.calls.map(args => args.slice(1, 3)), [[app.source.actionId, {}]]);
  app.view.blocks = [app.input, { type: 'grid', blocks: [app.cell] }];
  app.view.revision++;
  assert.equal(app.render().restored, undefined);
});
