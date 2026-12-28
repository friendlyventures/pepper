import assert from 'node:assert/strict';
import test from 'node:test';
import { publicSourceRepository } from './public-source-repository.mjs';

const repo = (id, name, visibility = 'public', owner = 159575147) => ({
  id, full_name: `friendlyventures/${name}`, visibility,
  owner: { id: owner }, archived: false, default_branch: 'main',
});

test('requires the canonical name, public ID, owner and visibility', () => {
  const oldPrivate = repo(1511855758, 'pepper', 'private');
  const renamed = repo(1514285265, 'other');
  const canonical = repo(1514285265, 'pepper');
  assert.equal(publicSourceRepository([oldPrivate, renamed]), undefined);
  assert.equal(publicSourceRepository([canonical]), canonical);
  assert.equal(publicSourceRepository([oldPrivate]), undefined);
  assert.equal(publicSourceRepository([repo(1514285265, 'pepper', 'private')]), undefined);
  assert.equal(publicSourceRepository([repo(1514285265, 'pepper', 'public', 7)]), undefined);
});
