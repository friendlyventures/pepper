import assert from 'node:assert/strict';
import test from 'node:test';
import { sentInput } from '../sentInput.ts';

const caret = end => ({ start: end, end });

test('an iOS correction during Send edits the submitted text only', () => {
  for (const callbacks of [1, 2]) {
    const input = sentInput('Cat', caret(3));
    for (let i = 0; i < callbacks; i++) input.press('cat');
    assert.equal(input.change('cat', caret(3)), undefined);
    input.press('n');
    assert.equal(input.change('catn', caret(4)), 'n');
    input.press('e');
    assert.equal(input.change('catne', caret(5)), 'ne');
  }
});

test('replacement offsets work within a draft and across UTF-16 characters', () => {
  const input = sentInput('🥐 cafe!', caret(7));
  input.press('café');
  assert.equal(input.change('🥐 café!', caret(7)), undefined);
  input.press('☕');
  assert.equal(input.change('🥐 café☕!', caret(8)), '☕');
  const longer = sentInput('I dont', caret(6));
  longer.press('don’t');
  assert.equal(longer.change('I don’t', caret(7)), undefined);
  assert.equal(longer.change('I don’t again', caret(13)), ' again');
});

test('a fresh key, repeated message, paste and dictation survive the send batch', () => {
  const first = sentInput('A', caret(1));
  first.press('B');
  assert.equal(first.change('AB', caret(2)), 'B');
  const again = sentInput('Yes', caret(3));
  assert.equal(again.change('YesYes', caret(6)), 'Yes');
  assert.equal(again.change('Yes', caret(3)), 'Yes');
  assert.equal(again.change('Yeshello world', caret(14)), 'hello world');
  assert.equal(again.change('yes', caret(3)), 'yes');
});

test('an explicit selection is a user edit, even with a case-only change', () => {
  const replace = sentInput('Hello', { start: 0, end: 5 });
  replace.press('hello');
  assert.equal(replace.change('hello', caret(5)), 'hello');
  const part = sentInput('abc', { start: 1, end: 2 });
  part.press('B');
  assert.equal(part.change('aBc', caret(2)), 'B');
});

test('composition, unknown ranges and inconsistent events preserve the native value', () => {
  const input = sentInput('Hello', caret(5));
  input.press('かな');
  assert.equal(input.change('かな', { start: 0, end: 2 }), 'かな');
  input.press('hello');
  assert.equal(input.change('hello'), 'hello');
  assert.equal(input.change('hello', caret(5)), 'hello');
  assert.equal(sentInput('A').change('AB', caret(2)), 'AB');
  const middle = sentInput('ok?', caret(2));
  middle.press('OK');
  assert.equal(middle.change('OK!', caret(2)), 'OK!');
  assert.equal(middle.change('ok?', caret(99)), 'ok?');
  const stale = sentInput('Hello', caret(5));
  stale.press('ab');
  assert.equal(stale.change('Hello!', caret(6)), '!');
  stale.press('ab');
  assert.equal(stale.change('HELLO', caret(5)), 'HELLO');
});

test('React Native control key labels never count as replacement text', () => {
  for (const [key, value] of [['Enter', '\n'], ['Tab', '\t'], ['Escape', 'x'], ['Backspace', 'y']]) {
    const input = sentInput('abcdefghij', caret(10));
    input.press(key);
    assert.equal(input.change('abcdefghij' + value, caret(10 + value.length)), value);
  }
});
