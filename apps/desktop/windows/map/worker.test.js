import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runnerImport } from 'vite';

test('only the dedicated Pepper frame serves the public Maps token', async () => {
  const { module: { default: worker } } = await runnerImport('./worker.js');
  const token = 'synthetic.viewer-token.fixture';
  const origin = 'https://maps.peppermessenger.com';
  const get = (url, env = { PEPPER_MAPKIT_TOKEN: token }) => worker.fetch(new Request(url), env);

  for (const url of ['https://other.invalid/map.js', 'http://maps.peppermessenger.com/map.js', origin + '/map.js?x']) {
    const response = get(url);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), '');
  }
  for (const env of [{}, { PEPPER_MAPKIT_TOKEN: '-----BEGIN PRIVATE KEY-----' }]) {
    assert.equal(get(origin, env).status, 503);
    assert.equal(get(origin + '/map.js', env).status, 503);
  }
  const viewer = get(origin);
  assert.equal(viewer.status, 200);
  assert.ok(viewer.headers.get('content-security-policy').split('; ').includes('frame-ancestors pepper-app://local'));
  const script = get(origin + '/map.js');
  assert.equal(script.status, 200);
  assert.equal(script.headers.get('cache-control'), 'no-store');
  assert.ok((await script.text()).includes(token));
});
