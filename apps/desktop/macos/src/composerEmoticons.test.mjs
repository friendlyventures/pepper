import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { emoticonSend } from '../../../mobile/emoticons.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.endsWith('/emoticons') ? name + '.ts' : name, context);
  },
});
const { selectionChanged, textChanged } = await import('./composerEmoticons.ts');
hooks.deregister();

// AppKit reports the caret first. Fabric may reverse the two callbacks.
// In a prefilled edit the selection can also be the first source of text.
function composer(selectionFirst, editing) {
  let input = {}, value = editing ? 'Hi ' : '';
  function move(start) {
    input = selectionChanged(input, { start, end: start });
  }
  function press(key, text = value + key) {
    const previous = value;
    input = { key, undo: input.undo };
    function change() {
      const result = textChanged(input, previous, text, true);
      if (!result) return;
      input = result.input;
      value = result.replacement?.text ?? text;
    }
    function select() {
      if (editing) change();
      if (input.raw !== text) move(text.length);
    }
    if (selectionFirst) select();
    change();
    if (!selectionFirst) select();
    return value;
  }
  return { press, move, send: () => emoticonSend(value, input.undo) };
}

for (const first of [true, false]) for (const editing of [true, false]) {
  test(`${editing ? 'edit' : 'draft'}, ${first ? 'selection' : 'text'} first preserves Space and Backspace`, () => {
    const { press, send } = composer(first, editing);
    const prefix = editing ? 'Hi ' : '';
    press(':');
    assert.equal(press('p'), prefix + ':p');
    assert.equal(send(), prefix + '😛');
    assert.equal(press(' '), prefix + '😛 ');
    assert.equal(press('Backspace', prefix + '😛'), prefix + ':p');
    assert.equal(send(), prefix + ':p');
    assert.equal(press(' '), prefix + ':p ');
  });
}

test('continuing a shortcode, moving the caret, and pasting leave literal text', () => {
  const { press, move, send } = composer(true, false);
  for (const key of ':pray') press(key);
  assert.equal(send(), ':pray');
  for (const key of ' :p') press(key);
  move(0);
  move(8);
  assert.equal(press(' '), ':pray :p ');
  assert.equal(press(undefined, ':pray :p :p '), ':pray :p :p ');
});
