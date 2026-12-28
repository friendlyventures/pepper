// Run with Google Chrome and playwright-core on NODE_PATH. No live admin requests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function open(t, hash = '') {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(4000);
  await page.clock.install();
  const calls = [];
  let signedIn = false;
  const owner = { id: 'a'.repeat(64), name: 'Rae', owner: true, role: 'owner' };
  const other = { id: 'b'.repeat(64), name: 'Maya Chen', owner: false, role: 'member' };
  const state = { actor: owner, people: [owner, other], log: [] };
  await page.route('**/*', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      if (!['/admin', '/style.css', '/admin.css', '/admin.js', '/mark.svg', '/wordmark.svg'].includes(path)) return route.abort();
      return route.fulfill({ path: __dirname + (path === '/admin' ? '/admin.html' : path) });
    }
    const body = request.postDataJSON();
    calls.push([path, body]);
    if (path === '/admin/request-code') return route.fulfill({ json: { expiresIn: 300, retryAfter: 60 } });
    if (path === '/admin/login') {
      if (body.code === '00000000') return route.fulfill({ status: 429, json: { error: 'try_later', retryAfter: 90 } });
      signedIn = ['01234567', 'cli_code'].includes(body.code);
      if (signedIn) return route.fulfill({ json: {} });
    }
    if (signedIn && path === '/admin/list') {
      if (state.actor.role === 'member') return route.fulfill({ status: 401, json: {} });
      return route.fulfill({ json: {
        ...(state.actor === owner ? { name: 'Home', bots: [], assignments: [] } : {}),
        role: state.actor.role, actorId: state.actor.id, people: state.people, version: '1.0.0', expiresIn: 28800,
      } });
    }
    if (signedIn && path === '/admin/updates') {
      return route.fulfill({ json: { current: '1.0.0', available: '1.1.0', phase: 'idle', automatic: true, hour: 3 } });
    }
    if (signedIn && state.actor === owner) {
      if (path === '/admin/registration') return route.fulfill({ json: {
        id: owner.id, code: 'x'.repeat(43), qr: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>',
      } });
      if (path === '/admin/set-role') {
        other.role = body.role;
        state.log.unshift({ action: body.role === 'admin' ? 'grant' : 'revoke', actorId: owner.id, targetId: body.id, at: Date.now() });
        return route.fulfill({ json: { ok: true } });
      }
      if (path === '/admin/access-log') return route.fulfill({ json: { entries: state.log } });
    }
    return route.fulfill({ status: 401, json: { error: 'sign_in_required' } });
  });
  await page.goto('http://localhost/admin' + hash);
  const send = page.locator('#send-code');
  await send.waitFor();
  assert.deepEqual(calls, [['/admin/list', {}]]);
  return { page, send, calls, state, other, pin: page.getByLabel('Sign-in code', { exact: true }) };
}

test('owner confirms a grant, revokes it, and sees the audit history. Registration stays private until opened', async t => {
  const { page, calls, pin, other } = await open(t);
  await pin.fill('01234567');
  await pin.press('Enter');
  await page.getByText('Rae · Owner').waitFor();
  assert.equal(await page.getByRole('button', { name: /Make admin/ }).count(), 1);
  const make = page.getByRole('button', { name: /Make admin.*Maya/ });
  const dialog = page.getByRole('dialog');
  await make.click();
  await dialog.getByText(/install signed updates/).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(calls.some(([path]) => path === '/admin/set-role'), false);
  await make.click();
  await dialog.getByRole('button', { name: 'Make admin' }).click();
  await page.getByRole('button', { name: /Remove admin.*Maya/ }).click();
  await dialog.getByText(/signed out.*immediately/).waitFor();
  await dialog.getByRole('button', { name: 'Remove admin' }).click();
  await make.waitFor();
  assert.deepEqual(calls.filter(([path]) => path === '/admin/set-role').map(([, body]) => body),
    [{ id: other.id, role: 'admin' }, { id: other.id, role: 'member' }]);
  assert.equal(calls.some(([path]) => path === '/admin/registration'), false);
  await page.getByText('Registration link', { exact: true }).click();
  await page.getByAltText('Pepper registration QR code').waitFor();
  await page.getByText('Registration link', { exact: true }).click();
  await page.getByAltText('Pepper registration QR code').waitFor({ state: 'detached' });
  assert.equal((await page.locator('body').textContent()).includes('x'.repeat(43)), false);
  await page.getByRole('link', { name: 'Access log' }).click();
  await page.getByText(/Rae removed Maya Chen as admin/).waitFor();
  await page.getByText(/Rae made Maya Chen an admin/).waitFor();
});

test('named admin gets a read-only roster even from owner bookmarks and can confirm an install, then loses access', async t => {
  const { page, calls, state, other, pin } = await open(t, '#bots/secret');
  state.actor = other;
  other.role = 'admin';
  await page.getByLabel('Pepper account name').fill(' Maya Chen ');
  await page.getByLabel('Pepper account name').press('Enter');
  await page.getByText(/Open the sign-in notice/).waitFor();
  assert.deepEqual(calls[1], ['/admin/request-code', { name: other.name }]);
  await pin.fill('01234567');
  await pin.press('Enter');
  for (const hash of ['#bots/secret', '#new', '#import', '#access-log', '#people/' + other.id]) {
    if (!page.url().endsWith(hash)) {
      await Promise.all([page.waitForResponse('**/admin/list'), page.goto('http://localhost/admin' + hash)]);
    }
    await page.getByRole('heading', { name: 'People' }).waitFor();
    assert.equal(await page.locator('#bots').isVisible(), false);
    assert.equal(await page.locator('main button, main a, main input, main details').count(), 0);
  }
  assert.deepEqual([...new Set(calls.map(([path]) => path))], ['/admin/list', '/admin/request-code', '/admin/login']);
  await page.getByRole('link', { name: 'Updates' }).click();
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await page.getByRole('dialog').getByText(/briefly disconnect/).waitFor();
  assert.equal(await page.getByText('Automatic updates').count(), 0);
  assert.equal(calls.some(([, body]) => body.action === 'install'), false);
  await Promise.all([page.waitForResponse('**/admin/updates'), page.getByRole('button', { name: 'Install update' }).click()]);
  assert.ok(calls.some(([, body]) => body.action === 'install' && body.version === '1.1.0'));
  await page.getByRole('link', { name: 'People' }).click();
  await page.getByRole('heading', { name: 'People' }).waitFor();
  other.role = 'member';
  await page.clock.fastForward(31000);
  await page.getByText(/Your session ended/).waitFor();
  assert.equal(await page.locator('#workspace').isVisible(), false);
  assert.equal((await page.locator('body').textContent()).includes(other.name), false);
});

test('an unscoped older node session cannot enable owner actions', async t => {
  const { page, state, pin, calls } = await open(t, '#bots/secret');
  delete state.actor.role;
  await pin.fill('01234567');
  await pin.press('Enter');
  await page.getByText(/Update Pepper Node/).waitFor();
  assert.equal(await page.locator('#workspace').isVisible(), false);
  assert.deepEqual(calls.map(([path]) => path), ['/admin/list', '/admin/login', '/admin/list']);
});

test('request explicitly, retry an invalid code and keep the session past PIN expiry', async t => {
  const { page, send, calls, pin } = await open(t);
  await send.click();
  await pin.waitFor();
  assert.equal(await send.isDisabled(), true);
  await pin.fill('87654321');
  await pin.press('Enter');
  await page.getByText(/code didn’t work/).waitFor();
  await pin.fill('0123 4567');
  await pin.press('Enter');
  await page.locator('#workspace').waitFor();
  await page.clock.fastForward(301000);
  assert.equal(await page.locator('#workspace').isVisible(), true);
  assert.equal(await pin.inputValue(), '');
  await page.reload();
  await page.locator('#workspace').waitFor();
  assert.deepEqual(calls.slice(1), [
    ['/admin/request-code', {}],
    ['/admin/login', { code: '87654321' }],
    ['/admin/login', { code: '01234567' }],
    ['/admin/list', {}], ['/admin/list', {}],
  ]);
});

test('an existing browser code can be pasted without requesting a replacement', async t => {
  const { page, pin, calls } = await open(t);
  await pin.fill('0123 4567');
  await pin.press('Enter');
  await page.locator('#workspace').waitFor();
  assert.deepEqual(calls.slice(1), [['/admin/login', { code: '01234567' }], ['/admin/list', {}]]);
});

test('expiration clears the code and server throttling leaves console recovery available', async t => {
  const { page, send, pin } = await open(t);
  await send.click();
  await pin.fill('1234');
  await page.clock.fastForward(301000);
  await page.getByText(/code expired/).waitFor();
  assert.equal(await pin.inputValue(), '');
  await send.click();
  await pin.fill('00000000');
  await pin.press('Enter');
  await page.getByText(/Too many attempts/).waitFor();
  await page.clock.fastForward(61000);
  assert.equal(await send.isDisabled(), true);
  await page.getByText('Use the node console').click();
  assert.equal(await send.isVisible(), false);
  await page.getByText('Back to Pepper sign-in').click();
  assert.equal(await send.isDisabled(), true);
  await page.getByText('Use the node console').click();
  const fallback = page.getByLabel('Console code');
  await fallback.fill('cli_code');
  await fallback.press('Enter');
  await page.locator('#workspace').waitFor();
});
