import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { auditPublicSource, scanBlob } from './check-public-source.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pepper-public-source-'));
  const write = (path, bytes) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    return target;
  };
  write('README.md', '# Pepper\n');
  write('SECURITY.md', 'https://github.com/friendlyventures/pepper/security/advisories/new\n');
  write('CONTRIBUTING.md', 'Contributions are welcome.\n');
  write('ASSETS.md', 'Friendly Ventures owns the media.\n');
  write('LICENSE', readFileSync(new URL('../LICENSE', import.meta.url)));
  return { root, write };
}

test('canonical source guard accepts direct edits without a mirror manifest', () => {
  const { root } = fixture();
  try {
    assert.equal(auditPublicSource(root, 'friendlyventures/pepper').files, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('canonical source guard requires Apache 2.0 and this repository’s advisory form', () => {
  const { root, write } = fixture();
  try {
    write('LICENSE', 'MIT License\n');
    assert.throws(() => auditPublicSource(root, 'friendlyventures/pepper'), /Apache 2.0/);
    write('LICENSE', readFileSync(new URL('../LICENSE', import.meta.url)));
    write('SECURITY.md', 'https://github.com/friendlyventures/pepper-source/security/advisories/new\n');
    assert.throws(() => auditPublicSource(root, 'friendlyventures/pepper'), /advisory form/);
    assert.equal(auditPublicSource(root, 'friendlyventures/pepper-source').files, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('canonical source guard rejects private files and changed reviewed media', () => {
  const { root, write } = fixture();
  try {
    const manifest = write('.source-export.json', '{}');
    assert.throws(() => auditPublicSource(root, 'friendlyventures/pepper'), /Obsolete private export manifest/);
    rmSync(manifest);
    const topology = write('docs/topology.md', 'Node: 192.' + '168.10.20\n');
    assert.throws(() => auditPublicSource(root, 'friendlyventures/pepper'), /Unreviewed private-network/);
    rmSync(topology);
    write('apps/node/YEET.md', 'deployment');
    assert.throws(() => auditPublicSource(root, 'friendlyventures/pepper'), /Private deployment guide/);
    assert.throws(() => scanBlob('apps/desktop/windows/scripts/parity/river.jpg', Buffer.from([0, 255])), /Reviewed binary changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('canonical source guard accepts reviewed CI but rejects publisher and new workflows', () => {
  const { root, write } = fixture();
  try {
    write('.github/workflows/security-ci.yml', 'name: Security CI\n');
    assert.equal(auditPublicSource(root, 'friendlyventures/pepper').files, 6);
    const publisher = write('.github/workflows/transfer-ops-secrets.yml', 'name: Transfer secrets\n');
    assert.throws(() => auditPublicSource(root, 'friendlyventures/pepper'), /Unreviewed public workflow/);
    rmSync(publisher);
    write('.github/workflows/new-publisher.yml', 'name: New publisher\n');
    assert.throws(() => auditPublicSource(root, 'friendlyventures/pepper'), /Unreviewed public workflow/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
