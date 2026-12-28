import assert from 'node:assert/strict';
import test from 'node:test';
import { publicSourceRepository } from './public-source-repository.mjs';

const repo = (id, name, visibility = 'public', owner = 159575147) => ({
  id, full_name: `friendlyventures/${name}`, visibility,
  owner: { id: owner }, archived: false, default_branch: 'main',
});

test('selects only the clean public source ID before and after rename', () => {
  const oldPrivate = repo(1511855758, 'pepper', 'private');
  const temporary = repo(1514285265, 'pepper-source');
  const canonical = repo(1514285265, 'pepper');
  assert.equal(publicSourceRepository([oldPrivate, temporary]), temporary);
  assert.equal(publicSourceRepository([canonical]), canonical);
  assert.equal(publicSourceRepository([oldPrivate]), undefined);
  assert.equal(publicSourceRepository([repo(1514285265, 'pepper', 'private')]), undefined);
  assert.equal(publicSourceRepository([repo(1514285265, 'pepper', 'public', 7)]), undefined);
});
