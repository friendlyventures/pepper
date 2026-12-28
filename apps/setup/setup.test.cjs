// Run with Google Chrome and playwright-core on NODE_PATH. Never read a real setup code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

test('private setup never copies a contact link and only registration carries a secret', async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
  });
  const id = 'a'.repeat(64);
  const invite = 'b'.repeat(43);
  const qr = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"></svg>';
  let code = [invite];
  let signInQr;
  await page.route('**/*', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/node' && request.method() === 'POST' && request.headers()['x-pepper-setup'] === '1') {
      return route.fulfill({ json: { id, qr, signInQr, code, password: true } });
    }
    if (!['/', '/style.css', '/app.js', '/mark.svg', '/wordmark.svg'].includes(path)) return route.abort();
    return route.fulfill({ path: __dirname + (path === '/' ? '/index.html' : path) });
  });
  await page.goto('http://localhost/');
  await page.getByText('Node unavailable').waitFor();
  assert.equal(await page.locator('#copy-link').isVisible(), false);

  code = invite;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText(/Password required/).waitFor();
  await page.getByRole('button', { name: 'Copy registration link' }).click();
  assert.equal(await page.evaluate(() => window.copied), 'https://peppermessenger.com/invite#node=' + id + '&invite=' + invite);

  assert.equal(await page.locator('#mode').isVisible(), false);
  assert.equal(await page.locator('#open').isVisible(), false);
  const registerImage = await page.locator('#qr').getAttribute('src');
  const signIn = 'https://peppermessenger.com/connect#node=' + id;
  signInQr = qr.replaceAll('120', '140');
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await page.getByRole('button', { name: 'Copy sign-in link' }).click();
  assert.equal(await page.evaluate(() => window.copied), signIn);
  assert.equal(await page.getByRole('link', { name: 'Open Pepper' }).getAttribute('href'), signIn);
  assert.equal(await page.locator('#create').isVisible(), false);
  const signInImage = await page.locator('#qr').getAttribute('src');
  assert.notEqual(signInImage, registerImage);
  await page.getByRole('button', { name: 'Register' }).click();
  assert.equal(await page.locator('#qr').getAttribute('src'), registerImage);
  assert.equal(await page.locator('#open').getAttribute('href'), null);
  code = 'c'.repeat(43);
  const beforeRefresh = await page.locator('#qr').elementHandle();
  await page.locator('#refresh').click();
  await page.waitForFunction(old => document.getElementById('qr') !== old, beforeRefresh);
  await page.getByRole('button', { name: 'Copy registration link' }).click();
  assert.equal(await page.evaluate(() => window.copied), 'https://peppermessenger.com/invite#node=' + id + '&invite=' + code);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  assert.equal(await page.locator('#qr').getAttribute('src'), signInImage);
  assert.equal(await page.locator('#copy-status').textContent(), '');

  code = signInQr = undefined;
  await page.locator('#refresh').click();
  await page.locator('#mode').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Copy sign-in link' }).click();
  assert.equal(await page.locator('#mode').isVisible(), false);
  assert.equal(await page.evaluate(() => window.copied), 'https://peppermessenger.com/connect#node=' + id);
  assert.equal(await page.getByRole('link', { name: /Manage node → People/ }).getAttribute('href'), './admin#people');
  assert.equal(await page.locator('#create').isVisible(), false);
  code = 'invalid';
  await page.locator('#refresh').click();
  await page.locator('#show').waitFor();
  assert.equal(await page.locator('#qr').getAttribute('src'), null);
  assert.equal(await page.locator('#open').getAttribute('href'), null);
  assert.equal(await page.locator('#remote').isVisible(), false);
});
