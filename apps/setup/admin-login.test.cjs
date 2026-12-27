// Run with Google Chrome and playwright-core on NODE_PATH. No live admin requests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function open(t) {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(4000);
  await page.clock.install();
  const calls = [];
  let signedIn = false;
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
      return route.fulfill({ json: { name: 'Test', people: [], bots: [], assignments: [], expiresIn: 28800 } });
    }
    return route.fulfill({ status: 401, json: { error: 'sign_in_required' } });
  });
  await page.goto('http://localhost/admin');
  const send = page.locator('#send-code');
  await send.waitFor();
  assert.deepEqual(calls, [['/admin/list', {}]]);
  return { page, send, calls, pin: page.getByLabel('Sign-in code', { exact: true }) };
}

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
