const assert = require('node:assert/strict');
const test = require('node:test');
const cases = require('../../../../packages/relay-routing/src/social-cases.json');

test('Windows selects the same social posts as the native preview fetcher', async () => {
  const { isSocialPost } = await import('../../../mobile/links/socialPreview.ts');
  for (const [url, lookup] of Object.entries(cases)) {
    assert.equal(isSocialPost(url), lookup !== null, url);
  }
});
