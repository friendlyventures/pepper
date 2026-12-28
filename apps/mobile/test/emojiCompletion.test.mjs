import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { emoticonEdit, emoticonSend, restoreEmoticon } from '../emoticons.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.endsWith('.json')) return { ...next(name, context), importAttributes: { type: 'json' } };
    return next(name.startsWith('./') ? name + '.ts' : name, context);
  },
});
const { emojiMenu, insertEmoji } = await import('../emojiCompletion.ts');
const { searchReactions } = await import('../reactionCatalog.ts');
hooks.deregister();

const menu = (text, end = text.length, quick) => emojiMenu(text, { start: end, end }, quick);

function type(text) {
  let state = { text: '' };
  for (const letter of text) {
    const next = state.text + letter;
    state = emoticonEdit(state.text, next, state.undo) ?? { text: next };
  }
  return state;
}

test('Backspace restores the exact spelling once', () => {
  for (const token of [':)', ':-)', ':-P', 'xD', ':((', ":'(", ':’(', ';-)', 'O:)', 'T_T']) {
    const input = '🎂 ' + token;
    const result = type(input);
    assert.ok(result.undo, token);
    assert.equal(result.caret, result.text.length);
    const restored = { text: input, caret: input.length };
    assert.deepEqual(restoreEmoticon(result.text, result.caret, result.undo), restored);
    assert.deepEqual(emoticonEdit(result.text, '🎂 ', result.undo), restored);
    assert.equal(menu(input), undefined, token);
    assert.equal(emoticonEdit(input, input + ' ', restored.undo), undefined);
    assert.equal(emoticonEdit(input, input.slice(0, -1)), undefined);
    assert.equal(restoreEmoticon(result.text, 0, result.undo), undefined);
  }
});

test('hearts and shortcode prefixes wait for space or send, and undo stays literal even on send', () => {
  for (const [token, emoji] of [['<3', '❤️'], ['</3', '💔'], [':p', '😛'], [':P', '😛'], [':D', '😃'],
    [':o', '😮'], [':O', '😮'], [':X', '😶'], [':3', '😻']]) {
    const raw = 'ok ' + token;
    const pending = type(raw);
    assert.equal(pending.text, raw);
    assert.equal(emoticonSend(raw, pending.undo), 'ok ' + emoji);
    assert.equal(emoticonSend(raw), raw);
    assert.equal(emoticonEdit('', raw), undefined);
    const spaced = type(raw + ' ');
    assert.equal(spaced.text, 'ok ' + emoji + ' ');
    assert.equal(type(raw + ' hello').text, 'ok ' + emoji + ' hello');
    const undo = emoticonEdit(spaced.text, spaced.text.slice(0, -1), spaced.undo);
    assert.deepEqual(undo, { text: raw, caret: raw.length });
    assert.equal(emoticonSend(undo.text, undo.undo), raw);
    assert.equal(emoticonEdit(raw, raw + ' ', undo.undo), undefined);
  }
  assert.equal(type('<30 ').text, '<30 ');
  assert.equal(type('x<3 ').text, 'x<3 ');
  assert.equal(type('a <3.5').text, 'a <3.5');
  assert.equal(emoticonEdit('<3', '<3 '), undefined);
});

test('typing a shortcode keeps the suggestion strip open through an ambiguous face', () => {
  const prefix = 'Thank you ';
  for (const query of [':', ':p', ':pr', ':pra', ':pray']) {
    const { text, undo } = type(prefix + query);
    assert.equal(text, prefix + query);
    assert.equal(menu(text)?.query, query.slice(1));
    if (query.length > 2) assert.equal(emoticonSend(text, undo), text);
  }
  const text = prefix + ':pray';
  assert.equal(insertEmoji(text, menu(text), '🙏').text, prefix + '🙏');
});

test('only the current insertion is replaced and ordinary typing stays intact', () => {
  const edit = emoticonEdit('Hi : there', 'Hi :) there', undefined, 5);
  assert.equal(edit.text, 'Hi 🙂 there');
  assert.deepEqual(emoticonEdit(edit.text, 'Hi  there', edit.undo, 3), { text: 'Hi :) there', caret: 5 });
  assert.equal(emoticonEdit('', 'pasted :)'), undefined);
  for (const text of ['a<3', 'x <30', 'https://example.org/:)', '@gif :)', '`code :)`', '```\n<3', ':party', ':ok', ':dog', ':-1']) {
    assert.equal(type(text).text, text);
  }
  assert.ok(menu(type(':party').text).choices.length);
});

test('a standalone colon shows quick choices and narrows them in picker order', () => {
  const quick = ['🫶🏾', '😄', '🎉'];
  assert.deepEqual(menu('Great :', 7, quick).choices, quick);
  assert.ok(menu(':').choices.length);
  for (const query of ['a', 'smi', 'Smile', 'thumbs_up', 'red-heart', '+1', '-1']) {
    const expected = searchReactions(query, quick).slice(0, 24).map(item => item.emoji);
    const text = '(:' + query;
    assert.deepEqual(menu(text, text.length, quick).choices, expected);
  }
  assert.equal(menu(':+1').choices[0], '👍');
  assert.equal(menu(':-1').choices[0], '👎');
  assert.equal(menu(':thumbs_up:').choices[0], '👍');
});

test('ordinary punctuation, links, commands, code and text selections do not start a search', () => {
  for (const text of ['Time:','11:30', 'https:', 'https://site.com/:fire', '::1', 'hey :)', ':-)',
    ':smile ', '@gif :smile', '`type :fire', '```js\nconst x = :fire', ':zzzzzz', 'a:b']) {
    assert.equal(menu(text), undefined, text);
  }
  assert.equal(emojiMenu(':fire', { start: 1, end: 5 }), undefined);
  assert.ok(menu('```js\nconst x = 1\n```\n:fire'));
});

test('picking an emoji replaces just the active shortcode and keeps UTF-16 caret offsets', () => {
  for (const token of [':fire', ':fire:']) {
    const prefix = 'Hi 👋 ', suffix = ', ask Eric';
    const text = prefix + token + suffix;
    const suggestion = menu(text, prefix.length + token.length);
    assert.deepEqual(insertEmoji(text, suggestion, '🔥'), { text: prefix + '🔥' + suffix, caret: prefix.length + 2 });
  }
  assert.equal(insertEmoji(':fire:', menu(':fire:', 5), '🔥').text, '🔥');
  assert.equal(insertEmoji(':fire::cat:', menu(':fire::cat:', 6), '🔥').text, '🔥:cat:');
  const old = menu(':fi');
  assert.equal(insertEmoji(':fire', old, old.choices[0]).text, ':fire');
  assert.equal(insertEmoji(':fo', old, old.choices[0]).text, ':fo');
});
