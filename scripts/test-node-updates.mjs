// node scripts/test-node-updates.mjs pepper-update-test:0.63.0 /tmp/fixture.pem 0.63.1-linux-node
// Compile the test image with PEPPER_TEST_UPDATE_BASE=http://host.docker.internal:18765
// and that temporary fixture key's public half. No external services or user archives.
// Use native Linux binaries matching the image architecture. Allow ~3 minutes
// for actual probation and automatic update intervals. On macOS use Apple clang.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createPublicKey, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  appendFileSync, copyFileSync, cpSync, createReadStream, mkdirSync, mkdtempSync,
  readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const [image, key, next] = process.argv.slice(2);
assert.match(image, /^pepper-update-test:[\w.-]+$/);
// The compiler can inline the health endpoint version independently from
// --version. Only a separately built candidate exercises a healthy upgrade.
assert.ok(next, 'Provide a 0.63.1 Linux node binary matching the fixture architecture');
const pub = createPublicKey(readFileSync(key)).export({ format: 'jwk' }).x;
assert.notEqual(pub, readFileSync('apps/node/src/bin/launcher/public.key', 'utf8').trim(),
  'Use an ephemeral signing key only');
const tmp = mkdtempSync(join(tmpdir(), 'pepper-update-'));
const name = 'node-update-' + randomUUID();
const relay = name + '-relay';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
process.once('exit', () => {
  for (const container of [name, relay]) {
    try { docker('rm', '-fv', container); } catch {}
  }
  rmSync(tmp, { recursive: true, force: true });
});
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => process.exit(1));

// Use the real signing tool with a private test trust root.
const signer = join(tmp, 'scripts/node-release/sign.mjs');
const trust = join(tmp, 'apps/node/src/bin/launcher');
mkdirSync(join(tmp, 'scripts/node-release'), { recursive: true });
mkdirSync(trust, { recursive: true });
copyFileSync('scripts/node-release/sign.mjs', signer);
writeFileSync(join(trust, 'public.key'), pub);
const channel = join(tmp, 'channel');
writeFileSync(channel, '0.63.1');
const feed = createServer((req, res) => {
  const url = req.url.replace('/releases/latest/download/', '/releases/download/v' + readFileSync(channel, 'utf8') + '/');
  if (!/^\/releases\/download\/v0\.63\.[123]\/node-(?:update\.json|(?:amd64|arm64)\.bin)$/.test(url)) {
    res.writeHead(404).end();
    return;
  }
  const path = join(tmp, url);
  res.writeHead(200, { 'Content-Length': statSync(path).size });
  createReadStream(path).pipe(res);
});

// Only change literals in disposable test binaries. Later releases fail
// during actual setup initialization because a required asset is missing.
function fixture(version) {
  const out = join(tmp, 'releases/download/v' + version);
  const setup = join(out, 'setup');
  mkdirSync(out, { recursive: true });
  cpSync('apps/setup', setup, { recursive: true });
  appendFileSync(join(setup, 'admin.js'), '\n// test release ' + version + '\n');
  const binary = join(out, 'node');
  const bytes = readFileSync(next);
  function substitute(from, to) {
    assert.equal(from.length, to.length);
    let i = bytes.indexOf(from);
    assert.ok(i >= 0, 'missing fixture literal ' + from);
    while (i >= 0) {
      bytes.write(to, i);
      i = bytes.indexOf(from, i + from.length);
    }
  }
  if (version !== '0.63.1') {
    substitute('0.63.1', version);
    substitute('admin.html', 'absent.htm');
  }
  writeFileSync(binary, bytes);
  execFileSync(process.execPath, [signer, version, '0.63.0', key, out, binary, binary, setup]);
}

const options = ['--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pull=never'];
// The test relay only binds to loopback. Forward the published port to it
// inside the shared namespace, leaving the real node image untouched.
docker('run', '-d', '--name', relay, ...options, '-p', '127.0.0.1::8783',
  '-p', '127.0.0.1::8782', image, 'relay', '--bind', '127.0.0.1:8780');
docker('exec', '-d', relay, 'perl', '-MIO::Socket::INET', '-e', `
  $SIG{CHLD} = 'IGNORE';
  my $listener = IO::Socket::INET->new(LocalPort=>8783, Listen=>32) or die;
  while (my $c = $listener->accept) {
    next if fork;
    my $p = IO::Socket::INET->new(PeerAddr=>'127.0.0.1:8780') or die;
    my ($src,$dst) = fork ? ($c,$p) : ($p,$c);
    while (sysread($src,my $buf,65536)) {
      while (length($buf)) { my $n=syswrite($dst,$buf) or die; substr($buf,0,$n,''); }
    }
    shutdown($dst,1);
    exit;
  }`);
fixture('0.63.1');
fixture('0.63.2');
fixture('0.63.3');
await once(feed.listen(18765, '0.0.0.0'), 'listening');
docker('run', '-d', '--name', name, ...options, '--network', 'container:' + relay,
  // The disposable Rust phones register with the web origin and recover
  // with test_android_origin() from apps/node/tests/node.rs.
  '-e', 'PEPPER_ANDROID_ORIGINS=android:apk-key-hash:' + Buffer.alloc(32, 0x42).toString('base64url'),
  '-e', 'PEPPER_REGISTRATION_PASSWORD=node pass', image,
  'serve', '--data', '/data', '--iroh-devices', '--relay', 'http://127.0.0.1:8780', '--setup-ui=0.0.0.0:8782');
const port = n => docker('port', relay, n);
const ui = port('8782');
for (let i = 0; i < 60; i++) {
  if (await fetch('http://' + ui + '/admin', { signal: AbortSignal.timeout(1500) }).then(r => r.ok, () => false)) break;
  assert(i < 59, 'node did not start');
  await wait(250);
}

// Use the existing Rust test phones and passkeys in an isolated test target.
const manifest = join(tmp, 'Cargo.toml');
writeFileSync(manifest, readFileSync('apps/node/Cargo.toml', 'utf8')
  .replace(/^default-run = .*$/m, 'autobins = false')
  .replace('../../packages/relay-routing', resolve('packages/relay-routing')) +
  '\n[[test]]\nname="updates"\npath=' + JSON.stringify(resolve('scripts/test-node-updates.rs')) + '\n');
copyFileSync('apps/node/Cargo.lock', join(tmp, 'Cargo.lock'));
const test = spawn('cargo', ['test', '--locked', '--manifest-path', manifest,
  '--target-dir', 'apps/node/target', '--test', 'updates', '--', '--exact', 'container_updates', '--nocapture'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    'CARGO_BIN_EXE_pepper-node': 'unused',
    TEST_CONTAINER: name, TEST_CHANNEL: channel, TEST_SETUP: ui, TEST_RELAY: 'http://' + port('8783'),
  },
});
const [status] = await once(test, 'exit');
feed.close();
assert.equal(status, 0, 'container update test failed');
