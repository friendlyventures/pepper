import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { auditSnapshot } from './check-snapshot.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pepper-source-guard-'));
  function write(path, bytes) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    return target;
  }
  write('README.md', '# Pepper\n\nPublic source: https://github.com/friendlyventures/pepper-source\n');
  write('SECURITY.md', 'https://github.com/friendlyventures/pepper-source/security/advisories/new\n');
  write('CONTRIBUTING.md', 'Public proposals are reviewed before source sync.\n');
  write('.source-export.json', JSON.stringify({
    source: 'friendlyventures/pepper',
    commit: 'a'.repeat(40),
    excluded: ['apps/node/YEET.md'],
    files: 0,
    treeSha256: '0'.repeat(64),
  }));
  return { root, write };
}

test('public mirror guard scans without private origin and checks release manifest', () => {
  const { root } = fixture();
  try {
    assert.equal(auditSnapshot(root).manifestMatches, false);
    assert.throws(() => auditSnapshot(root, true), /differs from the reviewed export manifest/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('public mirror guard rejects excluded, private, credential, and changed binary files', () => {
  const { root, write } = fixture();
  try {
    const guide = write('apps/node/YEET.md', 'deployment');
    assert.throws(() => auditSnapshot(root), /Private deployment guide/);
    rmSync(guide);

    const topology = write('docs/topology.md', 'Node: 192.' + '168.10.20\n');
    assert.throws(() => auditSnapshot(root), /Unreviewed private-network/);
    rmSync(topology);

    const credentials = write('docs/credentials.json', '{}');
    assert.throws(() => auditSnapshot(root), /Private file path/);
    rmSync(credentials);

    const binary = write('docs/image.png', Buffer.from([0, 255]));
    assert.throws(() => auditSnapshot(root), /Unreviewed binary/);
    rmSync(binary);

    write('apps/desktop/windows/scripts/parity/river.jpg', Buffer.from([0, 255]));
    assert.throws(() => auditSnapshot(root), /Reviewed binary changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
