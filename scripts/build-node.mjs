import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

if (!process.env.PEPPER_BIN) {
  const rustup = join(homedir(), '.cargo/bin/cargo');
  const env = { ...process.env };
  // A non-Apple linker on PATH may not see libraries in the Xcode SDK.
  if (process.platform === 'darwin') {
    env.CC ??= '/usr/bin/clang';
    env.CXX ??= '/usr/bin/clang++';
    const arch = process.arch === 'arm64' ? 'AARCH64' : 'X86_64';
    env['CARGO_TARGET_' + arch + '_APPLE_DARWIN_LINKER'] ??= env.CC;
  }
  execFileSync(existsSync(rustup) ? rustup : 'cargo', ['build', '--locked'], {
    cwd: new URL('../apps/node/', import.meta.url), env, stdio: 'inherit',
  });
}
