// Only run from the trusted release Mac. Its node key is separate from client OTA signing.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const [version, mode, ...extra] = process.argv.slice(2);
if (extra.length || (mode !== undefined && mode !== '--check')) throw Error('Expected VERSION [--check]');
const keyPath = process.env.PEPPER_NODE_KEY_PATH;
if (!keyPath || !process.env.GH_TOKEN) throw Error('Missing Pepper signing key path or release token');
const policy = JSON.parse(readFileSync(new URL('./compatibility.json', import.meta.url)));
if (!version || version !== policy.version) throw Error('Review the compatible upgrade range for this node version');
const repository = 'friendlyventures/pepper-node';
const image = 'ghcr.io/' + repository + ':' + version;
const run = (cmd, ...args) => execFileSync(cmd, args, {maxBuffer: 150 * 1024 * 1024});
const gh = (...args) => run('gh', 'release', ...args, '--repo', repository).toString().trim();
const dir = mkdtempSync(join(tmpdir(), 'node-release-'));
const tag = 'v' + version;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
try {
  const binaries = ['amd64', 'arm64'].map(arch => {
    const docker = (...args) => run('docker','run','--rm','--pull=never','--read-only',
      '--network=none','--platform','linux/'+arch,'--entrypoint',args[0],image,...args.slice(1));
    const path = '/usr/local/lib/pepper/pepper-node';
    if (docker(path,'--version').toString().trim() !== 'pepper-node '+version) throw Error('Wrong node version');
    const file = join(dir, arch);
    writeFileSync(file, docker('cat', path));
    return file;
  });
  run(process.execPath, 'scripts/node-release/sign.mjs', version, policy.minimum,
    keyPath, dir, ...binaries, 'apps/setup');
  const assets = ['node-amd64.bin','node-arm64.bin','node-update.json'];
  const recent = JSON.parse(gh('list', '--json', 'tagName,isLatest'));
  if (recent.length) {
    const latest = recent.find(release => release.isLatest)?.tagName;
    if (!/^v\d+\.\d+\.\d+$/.test(latest) || recent.some(release => release.tagName === tag)) {
      throw Error('Missing latest release or existing release tag');
    }
    const old = latest.slice(1).split('.').map(Number);
    const next = version.split('.').map(Number);
    const i = next.findIndex((v, j) => v !== old[j]);
    if (i === -1 || !(next[i] > old[i])) throw Error('Refusing to overwrite or demote the latest release');
  } else if (policy.minimum !== version) {
    throw Error('Initial release must require its own container version');
  }
  if (mode !== '--check') {
    gh('create', tag, '--draft', '--title', 'Pepper Node '+version, '--notes', policy.notes, ...assets.map(a=>join(dir,a)));
    gh('download', tag, '--dir', join(dir,'verify'));
    for (const name of assets) {
      if (digest(readFileSync(join(dir,name))) !== digest(readFileSync(join(dir,'verify',name)))) throw Error('Upload verification failed');
    }
    gh('edit',tag,'--draft=false','--latest');
    console.log('Published signed node release '+version);
    // The publisher workflow dispatches verification after automatic signing.
    // Manual signing outside Actions dispatches only after this release is public.
    if (!process.env.GITHUB_ACTIONS) {
      console.log(run('gh', 'workflow', 'run', 'release-feed.yml', '-R',
        'friendlyventures/pepper', '--ref', 'main', '-f', 'node_only=true').toString().trim());
    }
  }
} finally {
  rmSync(dir, {recursive:true,force:true});
}
