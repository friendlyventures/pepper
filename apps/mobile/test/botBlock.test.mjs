import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { tileMaskUri } from '../tileMask.ts';
import { isBotBlock, isBotBlocks, isBotFeedback, isBotMenu, linkHost, returnAction } from '../botBlock.ts';

test('theme changes recolor ink and preserve all four coverage levels and row order', () => {
  const runs = Buffer.alloc(225, 0xff);
  runs.set([0x3f, 0x7f, 0xbf]);
  for (const color of ['ffc012', '22cafe']) {
    const png = Buffer.from(tileMaskUri(runs.toString('base64'), '#' + color).split(',')[1], 'base64');
    const chunk = name => {
      const i = png.indexOf(name);
      return png.subarray(i + 4, i + 4 + png.readUInt32BE(i - 4));
    };
    assert.equal(chunk('PLTE').toString('hex'), color.repeat(4));
    assert.deepEqual([...chunk('tRNS')], [0, 85, 170, 255]);
    const rows = inflateSync(chunk('IDAT'));
    assert.equal(rows.length, 120 * 31);
    const indices = Buffer.concat(Array.from({ length: 120 }, (_, i) => {
      assert.equal(rows[i * 31], 0);
      return rows.subarray(i * 31 + 1, i * 31 + 31);
    }));
    assert.deepEqual(indices, Buffer.concat([Buffer.alloc(16), Buffer.alloc(16, 0x55),
      Buffer.alloc(16, 0xaa), Buffer.alloc(3552, 0xff)]));
  }
});

test('bot links disclose the HTTPS authority and reject credentials and ambiguous targets', () => {
  assert.equal(linkHost('https://pepper.example/post?p=cat'), 'pepper.example');
  for (const url of ['javascript:alert(1)', 'http://pepper.example/', 'https://name@elsewhere.example/',
    'https://host\\evil', 'https://host/\npath', 'https:///elsewhere.example']) {
    assert.equal(isBotBlock({ type: 'link', label: 'Read', url }), false, url);
  }
});

test('nested forms have one field namespace and a bounded render tree', () => {
  const field = { type: 'input', label: 'Source', id: 'url' };
  const stack = (...blocks) => ({ type: 'stack', blocks });
  const row = stack(field, { type: 'button', actionId: 'save', label: 'Save' });
  assert.ok(isBotBlock(stack(stack(row))));
  assert.equal(isBotBlock(stack(stack(stack(row)))), false);
  assert.equal(isBotBlocks([row, { type: 'toggle', id: 'url', label: 'Enable' }]), false);
  assert.equal(isBotBlocks(Array(43).fill(stack({ type: 'divider' }, { type: 'divider' }))), false);
  for (const id of ['__proto__', 'constructor', 'prototype']) assert.equal(isBotBlock({ ...field, id }), false);
  assert.equal(isBotBlock({ ...field, value: '📬'.repeat(1025) }), false);
  assert.equal(isBotBlock({ ...field, value: 'bad\0text' }), false);
  assert.equal(isBotBlock({ ...field, script: 'no' }), false);
  assert.equal(isBotBlocks(Array(12).fill({ type: 'text', text: 'a'.repeat(4096) })), false);
});

test('a collapsed section cannot include hidden fields under any layout', () => {
  const section = block => ({ type: 'section', label: 'Details', collapsed: true, blocks: [block] });
  const nest = block => section({ type: 'row', blocks: [section(block)] });
  assert.ok(isBotBlock(nest({ type: 'button', label: 'Load more', actionId: 'more' })));
  assert.equal(isBotBlock(nest({ type: 'input', label: 'Name', id: 'name' })), false);
  assert.equal(isBotBlock(nest({ type: 'toggle', label: 'Opt in', id: 'optIn', value: true })), false);
});

test('article and sheet images share a bounded baseline JPEG budget and cannot trigger remote loads', () => {
  // A 16 by 16 red square encoded as a baseline JPEG.
  const jpeg = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEwAAQEAAAAAAAAAAAAAAAAAAAAGAQEBAAAAAAAAAAAAAAAAAAAGBxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIABAAEAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AIsATX9//9k=';
  const photo = { type: 'image', image: jpeg, alt: 'Red' };
  const story = { type: 'article', title: 'News', source: 'Daily', image: jpeg, featured: true, url: 'https://news.example/1' };
  assert.ok(isBotBlocks([story, photo]));
  const tile = { type: 'button', label: 'Basil', actionId: 'buy', tile: { image: jpeg, detail: '1 bunch', checked: false } };
  const grid = { type: 'grid', browse: 'items', blocks: [tile] };
  assert.ok(isBotBlocks([grid, story]));
  const mask = '/'.repeat(300);
  assert.ok(isBotBlock({ ...tile, tile: { mask } }));
  for (const invalid of [{ mask, image: jpeg }, { mask: 'A'.repeat(300) }, { mask: mask + '////' },
    { mask: Buffer.alloc(2400, 5).toString('base64') }, { mask: '='.repeat(768) }]) {
    assert.equal(isBotBlock({ ...tile, tile: invalid }), false);
  }
  assert.equal(isBotBlocks([grid, grid]), false);
  assert.equal(isBotBlocks([grid, ...Array(12).fill(photo)]), false);
  assert.equal(isBotBlock({ ...grid, blocks: [tile, { type: 'input', label: 'Password', id: 'pass' }] }), false);
  for (const bad of [{ image: story.url }, { checked: 'yes' }, { icon: '🍅'.repeat(9) }, { detail: 'x'.repeat(129) }, { url: story.url }]) {
    assert.equal(isBotBlock({ ...tile, tile: bad }), false);
  }
  assert.equal(isBotMenu([{ actionId: 'buy', label: 'Replace' }], [grid]), false);
  assert.equal(isBotBlock({ ...story, url: 'http://news.example' }), false);
  for (const image of [story.url, 'data:image/jpeg;base64,' + jpeg, jpeg.slice(0, -2), jpeg + 'AAAA', 'A'.repeat(32_772)]) {
    assert.equal(isBotBlock({ ...story, image }), false);
  }
  const bytes = Buffer.from(jpeg, 'base64');
  const frame = bytes.indexOf(Buffer.from([255, 192]));
  bytes[frame + 1] = 194;
  assert.equal(isBotBlock({ ...photo, image: bytes.toString('base64') }), false);
  bytes[frame + 1] = 192;
  bytes.writeUInt16BE(1024, frame + 5);
  bytes.writeUInt16BE(1024, frame + 7);
  const large = { ...photo, image: bytes.toString('base64') };
  assert.ok(isBotBlocks([large, large]));
  const sheet = [{ label: 'More', blocks: [photo] }];
  assert.equal(isBotMenu(sheet, [large, large]), false);
  assert.equal(isBotMenu(sheet, Array(12).fill(photo)), false);
});

test('sheets have local fields, distinct titles and unambiguous actions', () => {
  const field = { type: 'input', id: 'name', label: 'Name' };
  const save = { type: 'button', label: 'Save', actionId: 'save' };
  const sheet = { label: 'Edit', blocks: [field, save] };
  const add = { label: 'Add', actionId: 'add', prompt: { title: 'Add', label: 'URL', field: 'url', submit: 'Go' } };
  assert.ok(isBotMenu([sheet, add], [field]));
  assert.equal(isBotMenu([sheet], [save]), false);
  assert.equal(isBotMenu([sheet, { ...add, actionId: 'save' }]), false);
  assert.equal(isBotMenu([sheet, { ...add, label: ' Edit ' }]), false);
  assert.equal(isBotMenu([{ ...add, confirm: 'Add?' }]), false);
  assert.equal(isBotMenu([{ ...add, prompt: { ...add.prompt, field: 'constructor' } }]), false);
  assert.equal(isBotMenu([{ ...add, blocks: [field] }]), false);
  assert.equal(isBotMenu([sheet], Array(127).fill({ type: 'divider' })), false);
});

test('feedback requires an exact request ID and bounded copy', () => {
  const note = { requestId: '42298ec7-f569-46ae-a708-eebe63bafeb3', kind: 'toast', text: 'Subscribed' };
  assert.ok(isBotFeedback(note));
  assert.equal(isBotFeedback({ ...note, requestId: note.requestId.toUpperCase() }), false);
  assert.equal(isBotFeedback({ ...note, text: '🔔'.repeat(65) }), false);
  assert.equal(isBotFeedback({ ...note, kind: 'run' }), false);
});

test('activity markers require a positive cursor covering nested stories and text', () => {
  const story = { type: 'article', title: 'Story', source: 'Daily', newSince: 4 };
  const text = { type: 'text', text: 'Revised', newSince: 2 };
  const menu = [{ label: 'More', blocks: [story] }];
  assert.ok(isBotMenu(menu, [text], 4));
  assert.equal(isBotMenu(menu, [text], 3), false);
  assert.equal(isBotBlocks([story]), false);
  for (const newSince of [null, 0, -1, 1.1, 5, '2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isBotBlocks([{ ...text, newSince }], 4), false);
  }
  assert.equal(isBotBlocks([{ type: 'divider', newSince: 1 }], 4), false);
});

test('local segments validate every option as a read-only tree within the shared view budget', () => {
  const link = { type: 'link', label: 'Report', url: 'https://stats.example/' };
  const today = { id: 'today', label: 'Today', blocks: [link] };
  const panel = (...blocks) => ({ type: 'segments', id: 'period', options: [today, { id: 'week', label: 'Week', blocks }] });
  const section = (...blocks) => ({ type: 'section', label: 'Details', blocks });
  assert.ok(isBotBlock(panel(section(link))));
  assert.equal(isBotMenu([{ label: 'More', blocks: [panel(link)] }], [panel(link)]), false);
  assert.equal(isBotBlock(panel(section(section(section(link))))), false);
  assert.equal(isBotBlock(panel(...Array(127).fill(link))), false);
  for (const hidden of [panel(link), { type: 'button', actionId: 'pay', label: 'Pay' },
    { type: 'toggle', label: 'On', id: 'state' }, { type: 'input', id: 'name', label: 'Name' }]) {
    assert.equal(isBotBlock(panel(section(hidden))), false);
  }
  for (const options of [[today], [today, today], [today, { ...today, id: 'week', extra: true }],
    Array.from({ length: 6 }, (_, i) => ({ ...today, id: String(i) }))]) {
    assert.equal(isBotBlock({ ...panel(link), options }), false);
  }
});

test('only declared input buttons submit on Return, and optional menu prompts require placeholders', () => {
  const input = { type: 'input', id: 'name', label: 'Name', submitActionId: 'create' };
  const button = { type: 'button', label: 'Save', actionId: 'create' };
  const blocks = [input, { ...button, actionId: 'other' }, button];
  assert.ok(isBotBlocks(blocks));
  assert.equal(returnAction(blocks, input), button);
  assert.equal(returnAction([...blocks, button], input), undefined);
  assert.equal(returnAction([{ ...button, disabled: true }], input), undefined);
  assert.equal(isBotBlocks([{ type: 'stack', blocks }]), false);
  const prompt = { label: 'Name', title: 'New list', submit: 'Create', field: 'name', allowEmpty: true };
  const item = { label: 'New', actionId: 'new' };
  assert.equal(isBotMenu([{ ...item, prompt }]), false);
  assert.ok(isBotMenu([{ ...item, prompt: { ...prompt, placeholder: 'Groceries' } }]));
});

test('quick add and one-time instance navigation reject unexpected fields and invalid lines', () => {
  const quick = { type: 'quickAdd', id: 'add', actionId: 'add', field: 'items', placeholder: 'Search', allowCustom: true,
    recent: ['Milk'], options: Array.from({ length: 300 }, (_, i) => ({ label: 'Item ' + i, aliases: ['alias' + i] })) };
  assert.ok(isBotBlock(quick));
  assert.equal(isBotBlocks([{ type: 'divider' }, quick]), false);
  assert.equal(isBotBlocks([{ type: 'row', blocks: [quick] }]), false);
  assert.equal(isBotBlock({ ...quick, field: '__proto__' }), false);
  assert.equal(isBotBlock({ ...quick, recent: ['a\nb'] }), false);
  assert.equal(isBotBlock({ ...quick, options: [{ label: 'Milk', url: 'https://example.org' }] }), false);
  const receipt = { kind: 'toast', requestId: '10000000-0000-4000-8000-000000000001', text: 'Ready', selectViewId: 'list.1' };
  assert.ok(isBotFeedback(receipt));
  assert.equal(isBotFeedback({ ...receipt, kind: 'error' }), false);
  assert.equal(isBotFeedback({ ...receipt, selectViewId: '?' }), false);
});

test('tile details use their own action, independent of tap and menu actions', () => {
  const prompt = { title: 'Edit Apples', label: 'Quantity', field: 'quantity', value: '2 kg', submit: 'Save' };
  const edit = { actionId: 'quantity.1', prompt };
  const button = { type: 'button', label: 'Apples', actionId: 'toggle.1' };
  const tile = e => ({ ...button, tile: { checked: false, detail: '2 kg', edit: e } });
  const row = tile(edit);
  assert.ok(isBotBlocks([row]));
  assert.ok(isBotBlock({ ...row, disabled: true }));
  assert.equal(isBotBlocks([row, row]), false);
  assert.equal(isBotBlocks([row, { ...button, actionId: edit.actionId }]), false);
  assert.equal(isBotMenu([{ label: 'Other', actionId: edit.actionId }], [row]), false);
  assert.equal(isBotBlock(tile({ ...edit, actionId: button.actionId })), false);
  for (const value of ['', ' ', '3\n4', 'x'.repeat(4097)]) {
    assert.equal(isBotBlock(tile({ ...edit, prompt: { ...prompt, value } })), false);
  }
  assert.equal(isBotBlock(tile({ ...edit, prompt: { ...prompt, field: '__proto__' } })), false);
  assert.equal(isBotBlock(tile({ ...edit, prompt: { ...prompt, allowEmpty: true } })), false);
});
