'use strict';

// Use only tools in the shared Electron client's npm lock. Its only runtime
// package, electron-updater, is lazy-loaded by the Windows-only updater.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const client = path.resolve(__dirname, '../windows');
const fromClient = createRequire(path.join(client, 'package.json'));
const asar = fromClient('@electron/asar');
const { flipFuses, getCurrentFuseWire, FuseV1Options: fuse, FuseVersion } = fromClient('@electron/fuses');

async function stage(root) {
  const source = path.join(root, 'app');
  const install = path.join(root, 'deb/opt/Pepper');
  const resources = path.join(install, 'resources');
  const executable = path.join(install, 'pepper');
  // Requiring Electron installs the matching binary using the checksums
  // bundled with the pinned npm package. Never patch the shared download.
  const electron = fromClient('electron');
  if (process.platform !== 'linux' || electron !== path.join(client, 'node_modules/electron/dist/electron')) {
    throw new Error('Build natively using the locked Linux Electron distribution');
  }
  await fs.cp(path.dirname(electron), install, { recursive: true });
  await fs.rename(path.join(install, 'electron'), executable);
  await fs.rm(path.join(resources, 'default_app.asar'));

  // Linux has no embedded ASAR integrity resource. Verify the whole package
  // at distribution time, including the helper outside the ASAR.
  const policy = {
    [fuse.RunAsNode]: false,
    [fuse.EnableNodeOptionsEnvironmentVariable]: false,
    [fuse.EnableNodeCliInspectArguments]: false,
    [fuse.OnlyLoadAppFromAsar]: true,
  };
  await flipFuses(executable, { version: FuseVersion.V1, ...policy });
  const wire = await getCurrentFuseWire(executable);
  for (const [index, enabled] of Object.entries(policy)) {
    if (wire[index] !== (enabled ? 0x31 : 0x30)) throw new Error('Failed to set ' + fuse[index]);
  }

  // The desktop icon already includes a transparent 256 px PNG. In an ICO
  // directory a zero width or height denotes 256 pixels.
  const ico = await fs.readFile(path.join(client, 'assets/pepper.ico'));
  const assets = path.join(resources, 'assets');
  await fs.mkdir(assets, { recursive: true });
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    if (ico.readUInt16LE(entry) !== 0) continue;
    const offset = ico.readUInt32LE(entry + 12);
    const png = ico.subarray(offset, offset + ico.readUInt32LE(entry + 8));
    if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('Expected PNG icon');
    await fs.writeFile(path.join(assets, 'pepper.png'), png);
    break;
  }

  for (const file of ['dist', 'dist-preload/preload.cjs', 'electron/menu', 'electron/statements.json']) {
    await fs.cp(path.join(client, file), path.join(source, file), { recursive: true });
  }
  for (const name of await fs.readdir(path.join(client, 'electron'))) {
    if (name.endsWith('.cjs')) {
      await fs.copyFile(path.join(client, 'electron', name), path.join(source, 'electron', name));
    }
  }
  await fs.copyFile(path.resolve(client, '../../../packages/brand/pepper.json'), path.join(source, 'electron/pepper.json'));
  await fs.copyFile(path.join(__dirname, 'package.json'), path.join(source, 'package.json'));
  const archive = path.join(resources, 'app.asar');
  // Avoid globbing the absolute build path. Glob metacharacters and hidden
  // directories in a checkout must not produce a silent empty archive.
  const entries = await fs.readdir(source, { recursive: true, withFileTypes: true });
  const files = entries.map(entry => {
    if (!entry.isDirectory() && !entry.isFile()) throw new Error('Unexpected ASAR entry ' + entry.name);
    return path.join(entry.parentPath, entry.name);
  });
  await asar.createPackageFromFiles(source, archive, files.sort());
  for (const entry of ['dist/index.html', 'dist-preload/preload.cjs', 'electron/main.cjs', 'electron/pepper.json',
    'dist/call.html', 'electron/call-preload.cjs', 'electron/call-window.cjs',
    'dist/map.html', 'electron/map-preload.cjs', 'electron/map-window.cjs',
    'electron/linux-share.cjs', 'electron/statements.json']) {
    if (!asar.statFile(archive, entry).size) throw new Error('Invalid app archive entry ' + entry);
  }
}

stage(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
