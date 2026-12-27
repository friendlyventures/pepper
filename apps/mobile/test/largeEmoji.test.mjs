import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.endsWith('.json')) return { ...next(name, context), importAttributes: { type: 'json' } };
    return next(name.startsWith('./') ? name + '.ts' : name, context);
  },
});
const { largeEmoji, emojiReplyLayout } = await import('../largeEmoji.ts');
const { categories } = await import('../reactionCatalog.ts');
hooks.deregister();

test('a standalone emoji keeps the exact glyph, including picker choices and joined variants', () => {
  const variants = ['👍🏽', '✌🏾', '👩‍👩‍👦‍👦', '👩🏿‍💻', '🫱🏿‍🫲🏻', '🏳️‍🌈', '🇬🇧', '1️⃣', '1\u20e3'];
  for (const glyph of [...categories.flatMap(group => group.emoji), ...variants]) {
    assert.equal(largeEmoji({ body: glyph + ' ', status: 'queued' }), glyph);
  }
  assert.equal(largeEmoji({ body: '🤣', reactions: { mine: '🎉' }, editedAt: 42 }), '🤣');
});

test('plain text, multiple emoji and malformed sequences stay in the bubble', () => {
  for (const body of ['', ' ', '1', '#', '©', '™', 'á', '❤️!', '🤣🤣', '😂 😂', '🇬', '🏽', '👍🏽🏾',
    '🍕🏽', '🍕‍🍕', '🫱🏿‍🫲', '😄\u200d', '❤\ufe0e', ':joy:', '**😄**']) {
    assert.equal(largeEmoji({ body }), undefined, body);
  }
});

test('single emoji replies keep the glyph and reserve room for a readable quote', () => {
  const replyTo = { sender: 'alex', id: '123' };
  assert.equal(largeEmoji({ body: '😭', replyTo }), '😭');
  assert.equal(largeEmoji({ body: '😭😭', replyTo }), undefined);
  for (const available of [166, 226, 243, 300, 600]) {
    const { side, width, gap } = emojiReplyLayout(available, 108);
    assert.ok(width >= 116 && width <= 184);
    assert.ok(side ? width + gap + 108 <= available : width <= available);
    assert.equal(side, available >= 232);
  }
});

test('the emoji never displaces a caption, credit, mention or notice', () => {
  for (const extra of [{ image: {} }, { attachment: {} }, { linkPreview: {} },
    { forwardedFrom: 'Jess' }, { mentions: [{ id: 'alex', start: 0, length: 2 }] }, { botNotice: true }]) {
    assert.equal(largeEmoji({ body: '🤗', ...extra }), undefined);
  }
});
