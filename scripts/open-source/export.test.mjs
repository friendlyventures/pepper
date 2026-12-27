import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { exportTree, scanBlob } from './export.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const remote = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
const privateSource = /friendlyventures\/pepper(?:\.git)?$/.test(remote);

test('public source export omits private deployment and keeps executable source', { skip: !privateSource }, () => {
  const output = mkdtempSync(join(tmpdir(), 'pepper-public-source-'));
  try {
    const result = exportTree(output);
    assert.equal(result.commit, execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
    assert.deepEqual(result.excluded, ['apps/node/YEET.md']);
    assert.deepEqual(result.transformed, [
      'apps/mobile/modules/pepper-actions/ios/PepperActions.podspec',
      'apps/mobile/modules/pepper-iroh/ios/PepperIroh.podspec',
      'apps/mobile/modules/pepper-layout/ios/PepperLayout.podspec',
      'apps/mobile/modules/pepper-location/ios/PepperLocation.podspec',
      'apps/mobile/modules/pepper-passkeys/ios/PepperPasskeys.podspec',
      'apps/mobile/modules/pepper-preview/ios/PepperPreview.podspec',
      'apps/mobile/modules/pepper-updates/ios/PepperUpdates.podspec',
    ]);
    assert.equal(existsSync(join(output, 'apps/node/YEET.md')), false);
    for (const path of ['README.md', 'LICENSE', 'ASSETS.md', 'CONTRIBUTING.md', 'PUSH.md', 'apps/desktop/windows/electron/menu/LICENSE', 'apps/node/src/setup.rs', '.github/workflows/security-ci.yml']) {
      assert.deepEqual(readFileSync(join(output, path)), readFileSync(join(root, path)));
    }
    assert.match(readFileSync(join(output, 'README.md'), 'utf8'), /Public source and contributions/);
    assert.doesNotMatch(readFileSync(join(output, 'README.md'), 'utf8'), /apps\/node\/YEET\.md/);
    assert.match(readFileSync(join(output, 'SECURITY.md'), 'utf8'), /pepper-source\/security\/advisories\/new/);
    assert.doesNotMatch(readFileSync(join(output, 'SECURITY.md'), 'utf8'), /friendlyventures\/pepper\/security\/advisories\/new/);
    for (const path of result.transformed.filter(path => path.endsWith('.podspec'))) {
      const text = readFileSync(join(output, path), 'utf8');
      assert.match(text, /github\.com\/friendlyventures\/pepper-source\.git/);
      assert.doesNotMatch(text, /github\.com\/friendlyventures\/pepper\.git/);
    }
    assert.equal(JSON.parse(readFileSync(join(output, '.source-export.json'), 'utf8')).treeSha256, result.treeSha256);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('public source export rejects a new private host or credential file', () => {
  assert.throws(() => scanBlob('docs/new.md', Buffer.from('Deploy to 192.168.10.20\n')), /Unreviewed private-network/);
  assert.throws(() => scanBlob('docs/new.md', Buffer.from('Use m5studio for signing\n')), /Unreviewed private-network/);
  assert.throws(() => scanBlob('docs/new.md', Buffer.from(['Route through 100.', '93.14.22\n'].join(''))), /Unreviewed private-network/);
  assert.throws(() => scanBlob('docs/new.md', Buffer.from(['Route through fd7a:', '115c:a1e0::1\n'].join(''))), /Unreviewed private-network/);
  assert.throws(() => scanBlob('private/secret.pem', Buffer.from('test')), /Private file path/);
  assert.throws(() => scanBlob('docs/publisher.pem', Buffer.from('test')), /Private file path/);
  assert.throws(() => scanBlob('docs/.env.production', Buffer.from('test')), /Private file path/);
  assert.throws(() => scanBlob('docs/credentials.json', Buffer.from('{}')), /Private file path/);
  assert.throws(() => scanBlob('docs/service-account.json', Buffer.from('{}')), /Private file path/);
  assert.throws(() => scanBlob('docs/new.png', Buffer.from([0, 255])), /Unreviewed binary/);
  assert.throws(() => scanBlob('apps/desktop/windows/scripts/parity/river.jpg', Buffer.from([0, 255])), /Reviewed binary changed/);
});
