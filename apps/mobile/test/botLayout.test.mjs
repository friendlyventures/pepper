import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { isBotBlock, isBotBlocks } from '../botBlock.ts';
import { drawingFrame, rangeLabel, rangeValue } from '../botLayout.ts';

const field = { type: 'range', id: 'tempo', label: 'Tempo', min: 40, max: 200, step: 5, value: 80, unit: 'bpm' };
const line = { kind: 'line', x: 0, y: 0, x2: 1000, y2: 1000, color: 'accent', thickness: 4 };
const drawing = { type: 'drawing', label: 'Rising slope', height: 100, shapes: [line] };
const intent = { type: 'intent', label: 'Export', kind: 'share', text: 'Draft' };

test('layout fields remain unique and conditional branches are passive', () => {
  const panel = { type: 'panel', direction: 'wrap', tone: 'card', motion: 'rise', gap: 0, padding: 32, radius: 8,
    blocks: [field, { type: 'input', id: 'notes', label: 'Notes', lines: 8, keyboard: 'text' }, intent] };
  const when = { type: 'when', field: field.id, equals: '80', blocks: [drawing] };
  assert.ok(isBotBlocks([panel, when]));
  assert.ok(!isBotBlocks([field, panel]));
  for (const child of [field, intent, { type: 'button', actionId: 'run', label: 'Run' }]) {
    assert.ok(!isBotBlock({ ...when, blocks: [{ type: 'panel', blocks: [child] }] }));
  }
  for (const extra of [{ gap: -1 }, { radius: 33 }, { direction: 'absolute' }, { motion: 'loop' }, { onLoad: 'run' }]) {
    assert.ok(!isBotBlock({ ...panel, ...extra }));
  }
  for (const extra of [{ lines: 9 }, { keyboard: 'password' }, { submitActionId: 'run' }]) {
    assert.ok(!isBotBlock({ ...panel.blocks[1], ...extra }));
  }
  assert.ok(!isBotBlock({ ...intent, kind: 'execute' }));
});

test('range drag snaps and clamps to the exact integer lattice', () => {
  assert.equal(rangeValue(field, -1), 40);
  assert.equal(rangeValue(field, 0.251), 80);
  assert.equal(rangeLabel(field, rangeValue(field, 3)), '200 bpm');
  assert.equal(rangeValue(field, NaN), 80);
  assert.equal(rangeValue({ ...field, min: -100, max: 100 }, 0.5), 0);
  for (const extra of [{ value: 81 }, { step: 0 }, { step: 1.2 }, { min: 200 }, { max: 201 }, { unit: '😀'.repeat(9) }]) {
    assert.ok(!isBotBlock({ ...field, ...extra }));
  }
});

test('drawing geometry respects aspect ratio and drawing bounds are strict', () => {
  const frame = drawingFrame(line, 300, 400);
  assert.equal(frame.width, 500);
  assert.equal(frame.height, 4);
  assert.equal(frame.angle, Math.atan2(400, 300));
  assert.deepEqual(drawingFrame({ ...line, kind: 'oval', x: 750, x2: 250 }, 200, 50),
    { left: 50, top: 0, width: 100, height: 50, angle: 0 });
  for (const extra of [{ x: -1 }, { y2: 1001 }, { kind: 'oval' }, { color: 'url' }, { thickness: 13 }, { href: 'file' }]) {
    assert.ok(!isBotBlock({ ...drawing, shapes: [{ ...line, ...extra }] }));
  }
  assert.ok(isBotBlock({ ...drawing, shapes: Array(48).fill(line) }));
  assert.ok(!isBotBlock({ ...drawing, shapes: Array(49).fill(line) }));
});

test('opt-in collections and tile ordering validate independently of action names', () => {
  const input = { type: 'quickAdd', id: 'find', actionId: 'append', field: 'entry', allowCustom: true,
    placeholder: 'Find', options: [], recent: [] };
  const collection = { pack: 'ab'.repeat(32), moves: true, quantity: 'volume', secondaryCaption: 'Played', descriptions: true };
  const button = { type: 'button', label: 'Play', actionId: 'track' };
  assert.ok(isBotBlock({ ...input, collection }));
  for (const value of [{}, { quantity: '__proto__' }, { moves: false }, { pack: 'AB'.repeat(32) },
    { secondaryCaption: 'Played' }, { descriptions: true, code: true }]) {
    assert.ok(!isBotBlock({ ...input, collection: value }));
  }
  for (const order of [0, 1, 1000000]) assert.ok(isBotBlock({ ...button, tile: { order, move: 'primary' } }));
  for (const order of [-1, 1.5, 1000001, '0', null]) assert.ok(!isBotBlock({ ...button, tile: { order } }));
  assert.ok(!isBotBlock({ ...button, tile: { move: 'auto' } }));
});

// Capture the review handlers the native and desktop controls actually use.
let cursor = 0;
const state = [];
let unmount;
export function useRef(value) { return state[cursor++] ??= { current: value }; }
export function useLayoutEffect(mount) { unmount ??= mount(); }
export function useState(value) {
  const i = cursor++;
  return [state[i] ??= value, next => { state[i] = next; }];
}
test('no copy or share on render, cancel, stale confirmation, double tap or disabled control', async () => {
  const hooks = registerHooks({ resolve(name, context, next) {
    return name === 'react' ? { url: import.meta.url, shortCircuit: true } : next(name, context);
  } });
  const { useBotIntent: drive } = await import('../useBotIntent.ts');
  hooks.deregister();
  const events = [];
  function render(block = intent, disabled = false) {
    cursor = 0;
    return drive(block, disabled, async text => events.push('share ' + text), async text => events.push('copy ' + text));
  }
  await render().confirm();
  render(intent, true).review();
  await render().confirm();
  render().review();
  const stale = render();
  stale.cancel();
  await stale.confirm();
  assert.deepEqual(events, []);
  render().review();
  const action = render();
  await Promise.all([action.confirm(), action.confirm()]);
  await action.confirm();
  assert.deepEqual(events, ['share Draft']);
  const copy = { ...intent, kind: 'copy' };
  render(copy).review();
  await render(copy).confirm();
  render(copy).review();
  const disposed = render(copy);
  unmount();
  await disposed.confirm();
  assert.deepEqual(events, ['share Draft', 'copy Draft']);
});
