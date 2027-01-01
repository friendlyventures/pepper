import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';

// Sample the same live visibility signal as the transcript and bot reader.
export const useSyncExternalStore = (_, read) => read();
let launchWebLink, useBrowserOpen;
before(async () => {
  const hook = registerHooks({
    resolve(name, context, next) {
      return name === 'react' ? { url: import.meta.url, shortCircuit: true } : next(name, context);
    },
  });
  try { ({ launchWebLink, useBrowserOpen } = await import('../links/browser.ts')); }
  finally { hook.deregister(); }
});

const article = 'https://news.example.org/news?author=a%40b.c#read';

test('one viewer covers the reader until dismissal, and only unavailability falls back', async () => {
  const { promise, resolve } = Promise.withResolvers();
  let launches = 0, external = 0;
  const present = () => { launches++; return promise; };
  const outside = async () => { external++; };
  const visit = launchWebLink(article, true, present, outside);
  assert.equal(useBrowserOpen(), true);
  await launchWebLink(article, true, present, outside);
  resolve(true);
  await visit;
  assert.equal(useBrowserOpen(), false);
  assert.equal(launches, 1);
  await assert.rejects(launchWebLink(article, true, async () => { throw new Error('Unavailable session'); }, outside));
  assert.equal(useBrowserOpen(), false);
  assert.equal(external, 0);
  await launchWebLink(article, true, async () => false, outside);
  assert.equal(external, 1);
});

test('system preference and direct handoffs stay outside while ordinary web links stay inside', async () => {
  const route = async (url, enabled = true) => {
    const calls = [];
    await launchWebLink(url, enabled, async () => { calls.push('inside'); return true; }, async () => calls.push('system'));
    return calls;
  };
  assert.deepEqual(await route(article, false), ['system']);
  for (const url of ['https://peppermessenger.com/contact#link=demo', 'https://maps.apple.com/?q=example',
    'https://www.openstreetmap.org/node/123', 'https://maps.app.goo.gl/example', 'https://apps.apple.com/app/example', 'https://play.google.com/store']) {
    assert.deepEqual(await route(url), ['system']);
  }
  for (const url of [article, 'http://[::1]:8080/path', 'https://apps.apple.com.example.org/',
    'https://peppermessenger.com/news', 'https://example.org/invite']) {
    assert.deepEqual(await route(url), ['inside']);
  }
});

test('unsafe input reaches neither browser, even with the system preference', async () => {
  let opened = 0;
  const open = async () => { opened++; return true; };
  for (const value of ['file:///etc/example', 'javascript:void(0)', 'pepper://pair', 'https://user:pass@example.org/',
    'https://@example.org', 'https://example.org\\@evil.example', 'https://example.org/\u202ehello',
    'https://example.org/\nhello', 'https:///example.org/', 'https://%61.example.org/', 'https://example.org:99999/']) {
    for (const enabled of [false, true]) await assert.rejects(launchWebLink(value, enabled, open, open));
  }
  assert.equal(opened, 0);
  assert.equal(useBrowserOpen(), false);
});
