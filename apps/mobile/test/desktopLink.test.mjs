import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { before, beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import ts from 'typescript';

const endpoint = 'e'.repeat(64);
const account = { id: 'a'.repeat(64), name: 'Alex' };
const device = { account, token: 'T'.repeat(43), url: 'iroh://' + account.id };
const hello = { platform: 'windows', code: '000012', verifier: 'f'.repeat(64) };
const grant = 'G'.repeat(42) + 'A', secret = 'b'.repeat(64);
const credential = { response: { userHandle: 'x'.repeat(86) } };
const approval = { state: 'approved', accountId: account.id, grant, secret };
let calls, responses, passkeyAccount;
export const requireOptionalNativeModule = () => ({
  get: async () => credential,
  accountId: () => passkeyAccount,
});
export const requireNativeModule = () => ({
  async request(id, json) {
    const request = JSON.parse(json);
    calls.push({ id, ...request });
    const body = await responses[request.path]();
    return JSON.stringify({ status: 200, body });
  },
});

// Use the real device protocol, replacing only the two native modules.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'expo') return { url: import.meta.url, shortCircuit: true };
    return next(name.startsWith('./') && !name.endsWith('.ts') ? name + '.ts' : name, context);
  },
  load(url, context, next) {
    if (!url.endsWith('/nodeApi.ts') && !url.endsWith('/passkeys.ts')) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    });
    return { shortCircuit: true, format: 'module', source: outputText };
  },
});
let desktopLink, parseDesktopLink, inspectDesktop, approveDesktop, watchDesktopLink;
before(async () => {
  try {
    ({ desktopLink, parseDesktopLink, inspectDesktop, approveDesktop, watchDesktopLink } = await import('../desktopLink.ts'));
  } finally { hooks.deregister(); }
});

beforeEach(() => {
  passkeyAccount = account.id;
  calls = [];
  responses = {
    '/v1/link/hello': () => hello,
    '/v1/link/start': () => ({ session: 'session', nodeId: 'c'.repeat(64), options: {} }),
    '/v1/link/finish': () => ({ grant }),
    '/v1/link/approve': () => ({ ok: true }),
    '/local/link/begin': () => ({ endpoint }),
    '/local/link/cancel': () => ({ ok: true }),
    '/local/link/poll': () => approval,
    '/v1/link/redeem': () => ({ account, token: 'D'.repeat(43) }),
    '/v1/logout': () => ({ ok: true }),
  };
});

test('only exact desktop links may reach a peer, never the local control channel', async () => {
  const url = 'https://peppermessenger.com/pair#link=' + endpoint;
  assert.equal(desktopLink(endpoint), url);
  assert.equal(parseDesktopLink(url), endpoint);
  assert.equal(parseDesktopLink('pepper://pair?link=' + endpoint), endpoint);
  for (const invalid of [url + '&token=x', url + '\n', url.replace('#', '?'), url.replace('.com', '.com.example'),
    url.replace(endpoint, endpoint.toUpperCase()), 'pepper://pair?link=desktop-link']) {
    assert.equal(parseDesktopLink(invalid), null);
  }
  await assert.rejects(inspectDesktop('desktop-link'));
  assert.deepEqual(calls, []);
});

test('a scan only inspects the desktop, approval keeps the phone token and passkey on the account connection', async () => {
  const displayed = await inspectDesktop(endpoint);
  assert.deepEqual(calls, [{ id: endpoint, path: '/v1/link/hello', body: {} }]);
  await approveDesktop(device, endpoint, displayed);
  assert.deepEqual(calls.slice(1), [
    { id: endpoint, path: '/v1/link/hello', body: {} },
    { id: account.id, path: '/v1/link/start', token: device.token, body: { verifier: hello.verifier, platform: hello.platform } },
    { id: account.id, path: '/v1/link/finish', token: device.token, body: { session: 'session', credential } },
    { id: endpoint, path: '/v1/link/approve', body: { accountId: account.id, grant } },
  ]);
});

test('Linux sign-in confirms the exact platform shown on the phone', async () => {
  const linux = { ...hello, platform: 'linux' };
  responses['/v1/link/hello'] = () => linux;
  const displayed = await inspectDesktop(endpoint);
  assert.deepEqual(displayed, linux);
  await assert.rejects(approveDesktop(device, endpoint, hello));
  assert.equal(calls.at(-1).path, '/v1/link/hello');
  await approveDesktop(device, endpoint, displayed);
  assert.equal(calls.find(call => call.path === '/v1/link/start').body.platform, 'linux');
  responses['/v1/link/hello'] = () => ({ ...hello, platform: 'other' });
  await assert.rejects(inspectDesktop(endpoint));
});

test('a changed comparison, a different passkey account or a reflected phone token blocks approval', async () => {
  await assert.rejects(approveDesktop(device, endpoint, { ...hello, verifier: '0'.repeat(64) }));
  assert.equal(calls.at(-1).path, '/v1/link/hello');
  passkeyAccount = 'd'.repeat(64);
  await assert.rejects(approveDesktop(device, endpoint, hello), { reason: 'wrongAccount' });
  assert.equal(calls.at(-1).path, '/v1/link/start');
  passkeyAccount = account.id;
  responses['/v1/link/finish'] = () => ({ grant: device.token });
  await assert.rejects(approveDesktop(device, endpoint, hello));
  assert.equal(calls.at(-1).path, '/v1/link/finish');
});

test('closing approval before the grant arrives prevents forwarding it', async () => {
  const controller = new AbortController();
  responses['/v1/link/finish'] = () => {
    controller.abort();
    return { grant };
  };
  await assert.rejects(approveDesktop(device, endpoint, hello, controller.signal), { reason: 'cancelled' });
  assert.equal(calls.at(-1).path, '/v1/link/finish');
});

function desktop(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const states = [], devices = [];
  const stop = watchDesktopLink('windows', state => states.push(state), async device => devices.push(device));
  t.after(stop);
  async function tick() {
    await setImmediate();
    t.mock.timers.tick(600);
    await setImmediate();
  }
  return { states, devices, stop, tick };
}

test('desktop shows only the QR and comparison, redeeming directly at the approved account', async t => {
  const { states, devices, tick } = desktop(t);
  responses['/local/link/poll'] = () => ({ state: 'scanned', code: hello.code });
  await tick();
  responses['/local/link/poll'] = () => approval;
  await tick();
  assert.deepEqual(states, [{ url: desktopLink(endpoint), busy: false }, { code: hello.code, busy: false }, { busy: true }]);
  assert.deepEqual(calls.filter(call => call.id !== 'desktop-link'),
    [{ id: account.id, path: '/v1/link/redeem', body: { grant, secret } }]);
  assert.deepEqual(devices, [{ ...device, token: 'D'.repeat(43) }]);
});

test('only unscanned codes rotate automatically', async t => {
  const { states, tick } = desktop(t);
  responses['/local/link/poll'] = () => ({ state: 'expired' });
  const fresh = '3'.repeat(64);
  await setImmediate();
  responses['/local/link/begin'] = () => ({ endpoint: fresh });
  await tick();
  assert.equal(states.at(-2).url, undefined);
  assert.equal(states.at(-1).url, desktopLink(fresh));
  responses['/local/link/poll'] = () => ({ state: 'scanned', code: hello.code });
  await tick();
  responses['/local/link/poll'] = () => ({ state: 'expired' });
  await tick();
  assert.ok(states.at(-1).error);
  assert.equal(calls.filter(call => call.path === '/local/link/begin').length, 2);
});

test('canceling during redemption revokes a late session instead of signing in', async t => {
  const { stop, devices, tick } = desktop(t);
  const pending = Promise.withResolvers();
  responses['/v1/link/redeem'] = () => pending.promise;
  await tick();
  stop();
  pending.resolve({ account, token: 'D'.repeat(43) });
  await setImmediate();
  assert.deepEqual(devices, []);
  assert.deepEqual(calls.at(-1), { id: account.id, path: '/v1/logout', token: 'D'.repeat(43), body: {} });
});
