import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { before, beforeEach, test } from 'node:test';
import ts from 'typescript';

// Exercise the native TextInput handlers with the real search and queue hook.
// Keep hook state across renders, including incoming shared-list revisions.
let QuickAdd, cursor, input;
const state = [];
beforeEach(() => { state.length = 0; });
export function useState(initial) {
  const i = cursor++;
  if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial;
  return [state[i], value => { state[i] = value; }];
}
export const useRef = current => state[cursor++] ??= { current };
export const useMemo = read => read();
const noop = () => {};
export default {
  createContext: noop, useContext: noop, useEffect: noop, useLayoutEffect: noop, useImperativeHandle: noop,
  createElement(type, props) {
    if (type === TextInput) input = props;
    return { type, props };
  },
};
export const Platform = { OS: 'macos' };
export const Animated = { Value: class { interpolate() {} } };
export const TextInput = 'TextInput', View = 'View', Pressable = 'Pressable', Text = 'Text';
export const AccessibilityInfo = {}, Keyboard = {}, ScrollView = 'ScrollView', Image = 'Image';
export const useWindowDimensions = () => ({ height: 600, fontScale: 1 });
export const useAppearance = () => ({ active: 'mocha' }), colorsById = { mocha: {} };
export const useChat = () => ({ connection: 'online' }), noScrollIndicators = {}, tileMaskUri = noop;

before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (['react', 'react-native', '../appearance', '../chatContext', '../scrollIndicators', '../tileMask'].includes(name)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return next(['../useQuickAdd', './quickAddSearch', './quickAddInitials', './groceryCatalog'].includes(name) ? name + '.ts' : name, context);
    },
    load(url, context, next) {
      if (!url.endsWith('/screens/QuickAdd.tsx')) return next(url, context);
      const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React },
      });
      return { shortCircuit: true, format: 'module', source: outputText };
    },
  });
  try { ({ QuickAdd } = await import('../screens/QuickAdd.tsx')); }
  finally { hooks.deregister(); }
});

function search() {
  const sent = [];
  const queue = { pending: 0, setDraft: noop, send: line => !!sent.push(line) };
  const bot = { quickAdd: () => queue };
  const block = { type: 'quickAdd', id: 'quantity.v1.gear', field: 'item', actionId: 'add', recent: [],
    options: [{ label: 'Microphone', aliases: ['mic'] }, { label: 'Microscope' }] };
  const view = { approved: true, surface: 'tab', revision: 1, blocks: [block] };
  const render = () => {
    cursor = 0;
    const entry = QuickAdd({ bot, view });
    entry.type(entry.props);
    return input;
  };
  const arrow = key => render().onKeyDown({ nativeEvent: { key } });
  const submit = () => render().onSubmitEditing({ nativeEvent: { text: input.value } });
  render().onFocus();
  render().onChangeText('mic');
  arrow('ArrowDown');
  return { block, view, sent, render, submit, arrow };
}

test('Return after another shopper adds the highlighted match preserves the draft and sends nothing', () => {
  const { block, view, sent, render, submit } = search();
  view.revision++;
  view.blocks = [block, { type: 'grid', blocks: [{ type: 'button', style: 'primary', label: 'Microphone', tile: {} }] }];
  let focused = false;
  render().ref.current = { focus() { focused = true; } };
  submit();
  submit(); // A native Return can deliver two submit events.
  assert.deepEqual(sent, []);
  assert.equal(focused, true);
  assert.equal(render().value, 'mic');
  render().onChangeText('mic cable');
  submit();
  assert.deepEqual(sent, ['mic cable']);
});

test('keyboard selection survives reorder but never follows a reused option value to another label', () => {
  const { block, view, sent, render, submit, arrow } = search();
  view.revision++;
  view.blocks = [{ ...block, options: [{ label: 'Mixer', value: 'Microphone', aliases: ['mic'] }] }];
  submit();
  assert.deepEqual(sent, []);
  assert.equal(render().value, 'mic');
  arrow('ArrowDown');
  view.revision++;
  view.blocks = [{ ...block, options: [{ label: 'Microchip', aliases: ['mic'] }, ...view.blocks[0].options] }];
  submit();
  assert.deepEqual(sent, ['Microphone']);
});

test('explicitly clearing the highlight allows the typed draft to be submitted', () => {
  const { arrow, sent, submit } = search();
  arrow('ArrowUp');
  submit();
  assert.deepEqual(sent, ['mic']);
});

test('a late Return cannot reclaim focus from another control', () => {
  const { block, view, sent, render, submit } = search();
  view.revision++;
  view.blocks = [{ ...block, options: [] }];
  render().ref.current = { focus: () => assert.fail('unexpected refocus') };
  render().onBlur();
  submit();
  assert.deepEqual(sent, []);
  assert.equal(render().value, 'mic');
});
