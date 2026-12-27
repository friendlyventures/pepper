import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { listChats } from '../groups.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !name.endsWith('.ts') ? name + '.ts' : name, context);
  },
});
const { draftPreview, messagePreview } = await import('../chatPreview.ts');
hooks.deregister();

test('the inbox and drafts display formatted caption text without altering the source', () => {
  const body = [
    '**Blossie’s Markdown test** 🌸', '', '- *Italic text*', '- **Bold text**',
    '- ~~Strikethrough~~', '- `Inline code`', '- [GitHub](https://github.com/shayne/)', '', '> Hello from Pepper!',
  ].join('\n');
  const caption = { body, image: {} };
  const preview = 'Blossie’s Markdown test 🌸 • Italic text • Bold text • Strikethrough • Inline code • GitHub Hello from Pepper!';
  assert.equal(messagePreview(caption), preview);
  assert.equal(draftPreview({ body }), preview);
  assert.equal(caption.body, body);
  assert.equal(messagePreview({ body: '', image: {} }), 'Photo');
  assert.equal(messagePreview({ body: '', attachment: { kind: 'file', name: '_test_.md' } }), '_test_.md');
  assert.equal(draftPreview({ body: '## Title\n`**literal**` *unfinished' }), 'Title **literal** *unfinished');
});

test('a first draft makes bots and Saved Messages reachable until cleared', () => {
  const people = [{ id: 'bot', bot: {} }, { id: 'me', saved: true }, { id: 'peer' }];
  const drafts = {
    bot: { body: 'Weather on\nthe 30th' },
    me: { body: 'A note' },
    peer: { body: '', reply: { id: 'm', sender: 'peer' } },
  };
  assert.deepEqual(listChats(people, [], [], drafts), people);
  assert.equal(draftPreview(drafts.bot), 'Weather on the 30th');
  assert.equal(draftPreview(drafts.peer), 'Reply');
  assert.deepEqual(listChats(people, [], [], { bot: { body: '' } }), [people[2]]);
});
