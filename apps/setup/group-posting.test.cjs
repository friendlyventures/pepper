// Run with Google Chrome installed and playwright-core available on NODE_PATH.
// All requests, including the setup origin, are intercepted in a fresh context.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function admin(t) {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(4000);
  const nodeId = 'a'.repeat(64);
  const bot = { id: 'b'.repeat(64), name: 'Untrusted bot', description: 'Untrusted description', status: 'new' };
  const destinationId = 'cng_' + 'c'.repeat(32);
  const relays = ['https://relay.example.org/'];
  const groups = [], assignments = [], calls = [];
  const people = [{ name: 'Owner', owner: true, id: nodeId, role: 'owner' }];
  const policy = { revision: 0, directMessages: true, ownerAlerts: true, personalApps: false, groupMode: 'all', groups: [] };
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
  });
  await page.route('**/*', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      if (!['/admin', '/style.css', '/admin.css', '/admin.js', '/mark.svg', '/wordmark.svg'].includes(path)) return route.abort();
      return route.fulfill({ path: __dirname + (path === '/admin' ? '/admin.html' : path) });
    }
    const action = path.slice('/admin/'.length);
    const body = request.postDataJSON();
    calls.push({ action, body });
    if (action === 'bot-access') return route.fulfill({ json: policy });
    if (action === 'set-bot-access') {
      const { id, ...update } = body;
      if (update.revision !== policy.revision) return route.fulfill({ status: 409, json: { error: 'group_changed' } });
      Object.assign(policy, update, { revision: policy.revision + 1 });
      return route.fulfill({ json: policy });
    }
    if (action === 'assign') {
      for (const person of body.people) {
        if (body.assigned) assignments.push({ bot: body.id, person });
        else {
          const index = assignments.findIndex(a => a.person === person && a.bot === body.id);
          if (index >= 0) assignments.splice(index, 1);
        }
      }
    }
    if (action === 'create-group') groups.push({ group: 'private', name: body.name, grant: null, destinationId: null });
    if (action === 'add-group-bot') groups[0].grant = 'membership';
    if (action === 'cancel-group-contact') {
      const row = groups.find(item => item.group === body.group);
      if (row?.pendingInvitation?.requestId !== body.requestId) {
        return route.fulfill({ status: 409, json: { error: 'group_changed' } });
      }
      delete row.pendingInvitation;
    }
    if (action === 'group-posting') {
      if (body.previousDestinationId !== groups[0].destinationId) {
        return route.fulfill({ status: 409, json: { error: 'group_changed' } });
      }
      groups[0].destinationId = body.enabled ? destinationId : null;
    }
    const result = {
      list: { name: 'Untrusted node', bots: [bot], actorId: nodeId, role: 'owner', version: '1.0.0',
        people, assignments },
      link: { link: 'https://example.org/bot' },
      detail: { nodeId, bot, token: 'cn_do_not_copy', relays },
      status: { bot }, groups: { groups }, 'create-group': { group: 'private' },
      'group-posting': { destinationId: groups[0]?.destinationId },
    };
    return route.fulfill({ json: result[action] || { ok: true } });
  });

  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click();
  const confirm = name => click(name, page.getByRole('dialog'));
  const clipboard = () => page.evaluate(() => window.copied);
  t.after(() => assert.deepEqual(errors, []));
  return { page, click, confirm, clipboard, nodeId, bot, destinationId, relays, groups, calls, policy, people };
}

test('bot editor keeps transparent pixels within the node portrait budget', async t => {
  const { page, click, bot, calls } = await admin(t);
  await page.goto('http://localhost/admin#edit/' + bot.id);
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext('2d');
    const noise = ctx.createImageData(160, 160);
    for (let i = 0; i < noise.data.length; i += 32000) crypto.getRandomValues(noise.data.subarray(i, i + 32000));
    ctx.putImageData(noise, 0, 0);
    ctx.clearRect(0, 0, 40, 40);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('input[type=file]').setInputFiles({
    name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64'),
  });
  const preview = page.locator('.avatar.large img');
  const src = await preview.evaluate(async img => {
    await img.decode();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(img, 0, 0);
    return { url: img.src, alpha: ctx.getImageData(1, 1, 1, 1).data[3], size: img.naturalWidth };
  });
  assert.equal(src.alpha, 0);
  assert.ok(src.size >= 48 && src.size < 160);
  assert.match(src.url, /^data:image\/png;base64,/);
  await click('Save changes');
  await page.waitForURL('http://localhost/admin#bots/' + bot.id);
  const { photo } = calls.find(c => c.action === 'edit').body;
  assert.equal(photo, src.url.split(',')[1]);
  assert.ok(photo.length <= 24576);
});

test('access limits are independent and group setup stays out of general instructions', async t => {
  const { page, click, confirm, clipboard, bot, nodeId, destinationId, groups, calls, policy } = await admin(t);
  groups.push({ group: 'team', name: 'Team', grant: 'member', destinationId },
    { group: 'future', name: 'Future', grant: null, destinationId: null });
  await page.goto('http://localhost/admin#bots/' + bot.id);
  await click('Copy instructions');
  const general = await clipboard();
  assert.ok(general.includes('Follow https://docs.peppermessenger.com/bots/v1/start.md'));
  assert.ok(general.includes('PEPPER_NODE_ID=' + nodeId));
  assert.doesNotMatch(general, /group|direct messages|destination|cng_|Team|Untrusted|cn_do_not_copy|PEPPER_BOT_TOKEN=/i);
  await click('Edit access');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/Direct messages/).uncheck();
  await dialog.getByLabel(/Selected groups/).check();
  assert.equal(await dialog.getByText('Save access').isDisabled(), true);
  await dialog.getByLabel(/Future/).check();
  await confirm('Save access');
  await page.getByText('Blocked by bot access').waitFor();
  const writes = () => calls.filter(c => c.action === 'set-bot-access').map(c => c.body);
  assert.deepEqual(writes(), [{ id: bot.id, revision: 0, ownerVoice: false, directMessages: false, ownerAlerts: true, personalApps: false,
    groupMode: 'selected', groups: ['future'] }]);
  assert.equal(await page.getByText('Copy destination ID').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Allow updates' }).count(), 0);
  assert.ok(!(await page.locator('body').textContent()).includes(destinationId));
  await click('Copy instructions');
  assert.equal(await clipboard(), general);
  await page.getByText('Share contact link').click();
  await page.getByText(/block direct messages and groups on other nodes/).waitFor();

  await click('Edit access');
  await dialog.getByLabel(/Owner alerts/).uncheck();
  await dialog.getByLabel(/No groups/).check();
  await confirm('Save access');
  await page.getByText(/Group access is off/).waitFor();
  assert.deepEqual(writes()[1], { id: bot.id, revision: 1, ownerVoice: false, directMessages: false, ownerAlerts: false, personalApps: false,
    groupMode: 'none', groups: [] });
  assert.equal(calls.some(c => ['group-posting', 'add-group-bot', 'assign'].includes(c.action)), false);

  // Another administrator changes the policy after the form opens.
  await click('Edit access');
  await dialog.getByLabel(/All groups/).check();
  Object.assign(policy, { revision: 3, ownerAlerts: true });
  await confirm('Save access');
  await page.getByText(/Access changed elsewhere/).waitFor();
  await click('Edit access');
  assert.ok(await dialog.getByLabel(/Owner alerts/).isChecked());
  assert.ok(await dialog.getByLabel(/No groups/).isChecked());
  assert.equal(writes().length, 3);
  assert.equal(calls.filter(c => c.action === 'detail').length, 1);
});

test('owner voice is opt-in and turning off direct messages revokes it', async t => {
  const { page, click, confirm, bot, policy } = await admin(t);
  await page.goto('http://localhost/admin#bots/' + bot.id);
  const dialog = page.getByRole('dialog');
  const voice = dialog.getByLabel(/My voice messages/);
  await click('Edit access');
  assert.equal(await voice.isChecked(), false);
  await voice.check();
  await confirm('Save access');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(policy.ownerVoice, true);
  await click('Edit access');
  assert.ok(await voice.isChecked());
  await dialog.getByLabel(/Direct messages/).uncheck();
  assert.ok(await voice.isDisabled());
  assert.equal(await voice.isChecked(), false);
  await confirm('Save access');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(policy.ownerVoice, false);
});

test('personal apps need explicit access and only the chosen local contacts', async t => {
  const { page, click, confirm, bot, calls, policy, people } = await admin(t);
  const guest = { name: 'Aster', owner: false, role: 'member', id: 'd'.repeat(64) };
  people.push(guest, { ...guest, name: 'Vale', id: 'e'.repeat(64) });
  Object.assign(policy, { ownerAlerts: false, groupMode: 'none' });
  await page.goto('http://localhost/admin#bots/' + bot.id);
  const dialog = page.getByRole('dialog');
  const apps = dialog.getByLabel(/Personal apps/);
  await click('Edit access');
  assert.equal(await apps.isChecked(), false);
  await apps.check();
  await confirm('Save access');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(calls.filter(c => c.action === 'set-bot-access').map(c => c.body), [
    { id: bot.id, revision: 0, ownerVoice: false, directMessages: true, personalApps: true, ownerAlerts: false, groupMode: 'none', groups: [] },
  ]);
  assert.equal(calls.some(c => c.action === 'assign'), false);
  await click('Add to contacts');
  await dialog.getByLabel(/Aster/).check();
  await confirm('Add');
  await click('Remove from contacts');
  await confirm('Remove');
  await click('Edit access');
  assert.deepEqual(calls.filter(c => c.action === 'assign').map(c => c.body), [
    { id: bot.id, people: [guest.id], assigned: true },
    { id: bot.id, people: [guest.id], assigned: false },
  ]);
  assert.ok(await apps.isChecked());
  await dialog.getByLabel(/Direct messages/).uncheck();
  assert.ok(await apps.isDisabled());
  await confirm('Save access');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(policy.personalApps, false);
});

test('set up a group before the first connection and copy only public configuration', async t => {
  const { page, click, confirm, clipboard, nodeId, bot, destinationId, relays, groups, calls } = await admin(t);
  await page.goto('http://localhost/admin#bots/' + bot.id);
  await click('Add to my contacts');
  await page.getByRole('dialog').getByText(/private alerts/).waitFor();
  await confirm('Add');
  await click('New private group');
  await page.getByLabel('Group name').fill('Untrusted group');
  await confirm('Create group');
  await confirm('Add bot');
  await page.getByText('Mentions, replies and reactions').waitFor();
  await click('Allow updates');
  await confirm('Cancel');
  assert.equal(calls.some(c => c.action === 'group-posting'), false);
  const detailCount = () => calls.filter(c => c.action === 'detail').length;
  const reads = detailCount();
  await click('Allow updates');
  await confirm('Allow updates');
  await click('Copy setup for coding agent');
  const prompt = await clipboard();
  assert.ok(prompt.includes('PEPPER_NODE_ID=' + nodeId));
  assert.ok(prompt.includes('PEPPER_DESTINATION_ID=' + destinationId));
  assert.ok(prompt.includes('event.destinationId exactly matches PEPPER_DESTINATION_ID'));
  assert.ok(prompt.includes('PEPPER_RELAY_URLS=' + relays[0]));
  assert.doesNotMatch(prompt, /Untrusted|cn_do_not_copy|membership|PEPPER_BOT_TOKEN=/);
  await click('Copy destination ID');
  assert.equal(await clipboard(), destinationId);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  await click('Stop updates');
  await confirm('Stop updates');
  await page.getByText('Mentions, replies and reactions').waitFor();
  assert.equal(await page.getByText('Copy destination ID').count(), 0);
  assert.deepEqual(calls.filter(c => c.action === 'group-posting').map(c => c.body), [
    { id: bot.id, group: 'private', grant: 'membership', enabled: true, previousDestinationId: null },
    { id: bot.id, group: 'private', grant: 'membership', enabled: false, previousDestinationId: destinationId },
  ]);
  // Another paired device enables posting while this confirmation is open.
  await click('Allow updates');
  groups[0].destinationId = 'cng_' + 'f'.repeat(32);
  await confirm('Allow updates');
  await click('Copy destination ID');
  assert.equal(await clipboard(), groups[0].destinationId);
  assert.equal(detailCount(), reads);
  groups.push({ group: 'group:abcdef12', name: groups[0].name, grant: null, destinationId: null });
  relays[0] = 'https://relay.example.org/secret-path';
  await page.reload();
  await click('Copy setup for coding agent');
  assert.doesNotMatch(await clipboard(), /secret-path|PEPPER_RELAY_URLS=/);
  await page.getByText('Add to an existing group').click();
  await click('Untrusted group · abcdef12');
  await page.getByRole('dialog', { name: /abcdef12/ }).waitFor();
  await confirm('Cancel');
});

test('cancel only the pending invitation the owner confirmed', async t => {
  const { page, click, confirm, clipboard, bot, destinationId, groups, calls } = await admin(t);
  const group = 'private';
  const expiresAt = Date.now() + 86400000;
  const first = { name: 'Robin', requestId: 'first', contactId: 'private-id', expiresAt };
  groups.push({ group, name: 'Sales', grant: 'membership', destinationId, pendingInvitation: first });
  await page.goto('http://localhost/admin#bots/' + bot.id);
  await page.getByText('Pending invitation for Robin').waitFor();
  await page.getByText(/once their node confirms support/).waitFor();
  assert.equal(await page.locator('time').getAttribute('datetime'), new Date(expiresAt).toISOString());
  await click('Copy setup for coding agent');
  assert.doesNotMatch(await clipboard(), /Robin|private-id|first/);
  await click('Cancel invitation');
  await confirm('Keep waiting');
  const cancellations = () => calls.filter(c => c.action === 'cancel-group-contact').map(c => c.body);
  assert.deepEqual(cancellations(), []);

  await click('Cancel invitation');
  groups[0].pendingInvitation = { ...first, name: 'Lee', contactId: 'other-id', requestId: 'replacement', status: 'legacy' };
  await confirm('Cancel invitation');
  await page.getByText('Pending invitation for Lee').waitFor();
  await page.getByText(/Their node supports group bots/).waitFor();
  assert.deepEqual(cancellations(), [{ id: bot.id, group, requestId: 'first' }]);
  await click('Cancel invitation');
  await confirm('Cancel invitation');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.getByText(/Pending invitation/).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Cancel invitation' }).count(), 0);
  assert.deepEqual(cancellations().at(-1), { id: bot.id, group, requestId: 'replacement' });
  assert.equal(calls.filter(c => c.action === 'detail').length, 1);
});
