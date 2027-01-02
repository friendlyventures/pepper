import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { isMovingTile, moveTile, previewMoves, sameTile } from '../tileMoves.ts';
import { collectionTileArt } from '../collectionIndex.ts';

const hooks = registerHooks({ resolve(name, context, next) {
  return next(name === './collectionIndex' ? name + '.ts' : name, context);
} });
const { quickAddIndex } = await import('../quickAddSearch.ts');
hooks.deregister();

const block = { type: 'quickAdd', id: 'loans', actionId: 'select', field: 'name',
  options: [], recent: [], collection: { moves: true, quantity: 'copies', descriptions: true, pack: 'a'.repeat(64) } };
const pack = {
  version: 1,
  rows: [
    { id: 'p', label: 'Projector', aliases: ['beamer'], art: 'p', related: ['c'], rank: 1 },
    { id: 't', label: 'Tripod', rank: 0 },
    { id: 'c', label: 'Cable', art: 'c', rank: 2 },
    { id: 'a', label: 'Adapter', aliases: ['plug'], rank: 3 },
    { id: 'd', label: 'Digital projector' },
    { id: 'l', label: 'Slide projector' },
    { id: 'f', label: 'Set screw' },
    { id: 's', label: 'Sound and light kit' },
  ],
  policy: { qualities: ['digital'], unitPhrases: ['set screw'], units: ['set', 'rolls', 'ft'],
    quantityUnits: ['ft'], connectors: ['and', '+'], uncertain: ['price'], initials: { P: 'initial' },
    artAliases: { 'spare plug': 'c' } },
  art: { p: 'drawing', c: 'wire', initial: 'monogram' },
};
const index = (input = block, blocks = []) => quickAddIndex(input, blocks, undefined, pack);

test('catalog rank, related items, masks and alias ownership are view-local', () => {
  const ix = index();
  assert.deepEqual(ix.match('', true).slice(0, 3).map(r => r.label), ['Tripod', 'Projector', 'Cable']);
  assert.equal(ix.match('', true, [], 'Projector')[0].label, 'Cable');
  assert.equal(ix.match('beamer')[0].mask, 'drawing');
  assert.equal(ix.match('spare plug').at(-1).mask, 'wire');
  assert.equal(ix.match('Private')[0].mask, 'monogram');
  const custom = index({ ...block, options: [{ label: 'Own', value: 'AB:1', aliases: ['beamer'] }] });
  assert.equal(custom.match('beamer')[0].value, 'AB:1');
  assert.ok(!custom.match('Large beamer').some(r => r.modified));
  const fallback = quickAddIndex(block);
  assert.deepEqual(fallback.match('beamer').map(r => r.value), ['beamer']);
  assert.equal(fallback.match('Private')[0].mask, undefined);
  assert.equal(index().match('beamer')[0].mask, 'drawing');
  for (const tile of [{}, { icon: 'P' }, { mask: 'monogram' }]) {
    assert.equal(collectionTileArt(pack, 'Projector', tile).mask, 'drawing');
  }
  for (const tile of [{ icon: '★' }, { image: 'private' }, { mask: 'own' }]) {
    assert.equal(collectionTileArt(pack, 'Projector', tile), tile);
  }
});

test('only declared units, complete products and distinct notes can change a submission', () => {
  const ix = index();
  for (const [q, value] of [
    ['2 Digital projector', '2 Projector: Digital'], ['2 ft red cable', '2 ft Cable: red'],
    ['2 rolls red cable', '2 rolls Cable: red'], ['Cable blue', 'Cable: blue'],
    ['Studio sound and light kit', 'Sound and light kit: Studio'],
  ]) {
    const rows = ix.match(q);
    assert.deepEqual(rows.filter(r => r.preferred).map(r => r.value), [value]);
    assert.ok(rows.some(r => r.value.toLowerCase() === q.toLowerCase()));
  }
  assert.equal(ix.match('2 set screw')[0].value, '2 Set screw');
  assert.equal(ix.match('Digital projector')[1].label, 'Slide projector');
  assert.equal(ix.quantityChoices('2 ft')[0], '1 ft');
  assert.deepEqual(ix.quantityChoices('2 rolls'), []);
  for (const q of ['Cable, Tripod', 'red cab', 'Cable: blue', 'Cable + Tripod', 'Tripod price', 'Slide projector']) {
    assert.ok(!ix.match(q).some(r => r.preferred), q);
  }
  const recent = index({ ...block, recent: ['2 Projector: Digital', '4 Projector: Studio'] });
  assert.equal(recent.match('digital projector')[0].value, '2 Projector: Digital');
  assert.equal(recent.search('digital projector', false, ['Projector: DIGITAL']).blocked, true);
  assert.equal(recent.search('digital projector', false, ['Projector: Studio']).blocked, false);
  const cell = note => ({ type: 'button', label: 'Projector', style: 'primary',
    tile: { edit: { actionId: note, prompt: { field: 'copies', value: '2: ' + note } } } });
  const selected = cell('Digital');
  const active = index(block, [{ type: 'grid', blocks: [cell('Studio'), selected] }]);
  assert.equal(active.search('Digital projector').blocked, true);
  assert.equal(active.activeItem(active.search('3 Digital projector').target), selected);
  assert.equal(active.match('3 Digital projector')[0].value, '3 Projector: Digital');
});

test('ordered restores keep the same targets through delayed confirmations and further taps', () => {
  const button = (label, order, style = 'primary') => ({ type: 'button', label, style, actionId: 'tap-' + label,
    tile: { order, move: style === 'primary' ? 'secondary' : 'primary', checked: style === 'secondary' } });
  const grid = (...blocks) => ({ type: 'grid', blocks });
  const a = button('A', 4), b = button('B', 7), c = button('C', 1, 'secondary'), d = button('D', 4, 'secondary');
  const before = [block, grid(a, b), grid(c, d)];
  const middle = [block, grid(button('C', 1), a, b), grid(d)];
  const labels = view => view[1].blocks.map(item => item.label);
  const one = previewMoves(before, [c]);
  assert.deepEqual(labels(one), labels(middle));
  assert.equal(isMovingTile(one[1].blocks[0]), true);
  assert.equal(one[1].blocks[0].tile.move, undefined);
  assert.equal(one[1].blocks[1], a);
  const final = ['C', 'A', 'D', 'B'];
  assert.deepEqual(labels(previewMoves(before, [c, d])), final);
  assert.deepEqual(labels(previewMoves(middle, [d])), final);
  assert.equal(moveTile(before, c.actionId), c);
  assert.equal(sameTile(c, button('C', 1)), false);
  assert.equal(moveTile([{ ...block, collection: {} }, ...before.slice(1)], c.actionId), undefined);
  assert.deepEqual(labels(before), ['A', 'B']);
});
