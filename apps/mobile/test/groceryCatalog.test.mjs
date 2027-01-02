import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const imports = registerHooks({ resolve(name, context, next) {
  return next(['./quickAddInitials', './groceryCatalog'].includes(name) ? name + '.ts' : name, context);
} });
const { groceryCategory, groceryMask, groceryOptions } = await import('../groceryCatalog.ts');
const { quickAddIndex } = await import('../quickAddSearch.ts');
imports.deregister();

test('local suggestions keep app order, submissions and alias ownership', () => {
  const choice = Object.freeze({ label: 'Oat milk', value: 'special.2', aliases: ['oats'] });
  const app = Object.freeze([choice, { label: 'House blend', aliases: ['coffee', 'broccoli'] },
    { label: 'Apples', detail: 'Pink Lady' }, { label: 'Fresh produce', value: 'Eggs' }]);
  const options = groceryOptions(app);
  assert.equal(options[0], choice);
  assert.equal(options[1], app[1]);
  assert.equal(options[2].detail, 'Pink Lady');
  assert.ok(options[2].aliases.includes('manzanas'));
  assert.equal(app[2].aliases, undefined);
  assert.equal(options[3], app[3]);
  const extra = options.slice(app.length);
  assert.ok(extra.some(row => row.label === 'Cat litter'));
  assert.ok(!extra.some(row => ['Oat milk', 'Oats', 'Coffee', 'Broccoli', 'Apples', 'Eggs'].includes(row.label)));
});

test('partial catalogs cannot consume distinct product names through approximate aliases', () => {
  const rows = groceryOptions([{ label: 'Fresh ginger' }, { label: 'Green peas' }]);
  for (const label of ['Fresh ginger', 'Green peas', 'Ginger', 'Peas']) {
    assert.equal(rows.filter(row => row.label === label).length, 1);
  }
  const pane = groceryOptions([{ label: 'Fresh ginger', aliases: ['ginger'] }]);
  assert.ok(!pane.some(row => row.label === 'Ginger'));
});

test('literal product names keep their spelling without turning aliases into extra tiles', () => {
  const search = options => quickAddIndex({ id: 'catalog.grocery.v1.test', options, recent: [] }).match;
  for (const options of [[], [{ label: 'Deli meat' }, { label: 'Peas' }]]) {
    const match = search(options);
    for (const name of ['Cold cuts', 'Deli meat', 'Ginger', 'Pea', 'Peas', 'Soybeans', 'Edamame']) {
      assert.equal(match(name.toLowerCase())[0].value, name);
    }
    assert.equal(match('2 Cold cuts')[0].value, '2 Cold cuts');
    assert.equal(match('crisps')[0].value, 'Potato chips');
    assert.equal(match('ground cinnamon')[0].value, 'Cinnamon');
    assert.equal(match('pe').filter(row => /^peas?$/i.test(row.label)).length, 1);
  }
  const app = search([{ label: 'Shop special', value: '42', aliases: ['cold cuts'] }]);
  assert.equal(app('cold cuts')[0].value, '42');
  const supplied = search([{ label: 'Peas' }, { label: 'Pea' }]);
  assert.deepEqual(supplied('pe').filter(r => /^peas?$/i.test(r.label)).map(r => r.value), ['Peas']);
  assert.equal(supplied('pea')[0].value, 'Pea');
  assert.equal(supplied('cold cuts 2')[0].value, '2 Cold cuts');
  const distinct = search([{ label: 'Peas', detail: 'Green' }, { label: 'Pea', value: 'unit' }]);
  assert.deepEqual(distinct('pe').slice(0, 2).map(r => r.value), ['Peas', 'unit']);
});

test('a shared suggestion keeps distinct quantity targets on a trimmed list', () => {
  const cell = (label, note) => ({ type: 'button', style: 'primary', label,
    tile: { edit: { prompt: { field: 'quantity', value: '1: ' + note } } } });
  const shrimp = cell('Shrimp', 'raw');
  const prawn = cell('Prawn', 'cooked');
  const options = [{ label: 'Shrimp', aliases: ['prawns'] }, { label: 'Deli meat' }];
  for (const shelf of [[], options, [...options, { label: 'Prawn' }]]) {
    const block = { id: 'catalog.grocery.v1.test', options: shelf, recent: [] };
    const lookup = (...blocks) => quickAddIndex(block, [{ type: 'grid', blocks }]);
    const one = lookup(shrimp, cell('Deli meat', 'sliced'));
    assert.equal(one.activeLabel('Prawn'), undefined);
    assert.equal(one.activeLabel('prawns'), 'Shrimp');
    assert.equal(one.match('2 Prawn')[0].value, '2 Prawn');
    assert.equal(one.match('Prawn 2')[0].value, '2 Prawn');
    assert.equal(one.match('Cold cuts 2')[0].value, '2 Cold cuts');
    assert.equal(one.match('2 Deli meat')[0].value, '2 Deli meat: sliced');
    const both = lookup(shrimp, prawn);
    for (const [query, expected] of [['Prawn', 'Prawn: cooked'], ['Shrimp', 'Shrimp: raw'], ['prawns', 'Shrimp: raw']]) {
      assert.equal(both.match('2 ' + query)[0].value, '2 ' + expected);
      assert.equal(both.match(query + ' 2')[0].value, '2 ' + expected);
    }
    assert.equal(lookup().match('pra').filter(row => /^(Shrimp|Prawn)$/.test(row.label)).length, 1);
  }
});

test('a small shelf keeps grocery, household and personal care options searchable', () => {
  const rows = groceryOptions([{ label: 'Edamame' }, { label: 'Chicken broth' }]);
  const labels = new Set(rows.map(row => row.label));
  for (const label of ['Soybeans', 'Chicken stock', 'Garden hose', 'Blister bandages', 'Dog treats']) {
    assert.ok(labels.has(label), label);
  }
  const notes = rows.find(row => row.label === 'Sticky notes');
  for (const spelling of ["post-it's", 'post-it’s', 'post-its']) {
    assert.ok(notes.aliases.includes(spelling));
  }
});

test('a trimmed view retains illustrated suggestions with unambiguous spellings', () => {
  const choices = groceryOptions([]);
  const seen = new Set();
  const masks = new Set();
  for (const { label, aliases } of choices) {
    const mask = groceryMask(label);
    assert.ok(mask, label);
    masks.add(mask);
    for (const name of [label, ...aliases ?? []]) {
      const key = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
      assert.ok(!seen.has(key), name);
      seen.add(key);
      assert.equal(groceryMask(key), mask, name);
    }
  }
  for (const mask of masks) {
    const runs = Buffer.from(mask, 'base64');
    assert.equal(runs.reduce((n, run) => n + 1 + (run & 63), 0), 120 * 120);
  }
  assert.equal(groceryCategory('fresas'), groceryCategory('Apples'));
  assert.equal(groceryMask('PAPIER TOILETTE'), groceryMask('Toilet paper'));
  assert.equal(groceryMask('Milkweed'), undefined);
  assert.equal(groceryMask('Aluminium foil'), groceryMask('Tin foil'));
  assert.notEqual(groceryMask('Aluminum foil'), groceryMask('Pasta'));
  assert.notEqual(groceryMask('Asparagus'), groceryMask('Artichoke'));
  assert.notEqual(groceryMask('Artichoke'), groceryMask('Broccoli'));
});

// Render the form once, without a React Native shell.
export const useState = value => [value, () => {}];
export const useRef = current => ({ current });
export const useMemo = read => read();
test('only a grocery board restores missing art and placeholder initials', async () => {
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === 'react') return { url: import.meta.url, shortCircuit: true };
    return next(['./botBlock', './groceryCatalog'].includes(name) ? name + '.ts' : name, context);
  } });
  const { useBotBlocks: render } = await import('../useBotBlocks.ts').finally(() => hooks.deregister());
  const form = id => render({ blocks: [{ type: 'quickAdd', id }] });
  const { tileArt } = form('catalog.grocery.v1.shop');
  const apple = tile => ({ type: 'button', label: 'Apples', actionId: 'buy.1', tile });
  const original = Object.freeze({ icon: 'A', checked: false, detail: '2 kg', edit: { actionId: 'edit.1' } });
  const result = tileArt(apple(original));
  assert.equal(result.mask, groceryMask('Apples'));
  assert.equal(result.edit, original.edit);
  assert.equal(result.detail, original.detail);
  assert.equal(result.icon, undefined);
  assert.equal(tileArt(apple({})).mask, result.mask);
  assert.equal(form('plain').tileArt(apple(original)), original);
  for (const tile of [{ icon: '★' }, { icon: 'B' }, { image: 'photo' }, { mask: 'custom' }]) {
    assert.equal(tileArt(apple(tile)), tile);
  }
});
