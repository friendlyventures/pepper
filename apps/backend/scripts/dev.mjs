import { spawnSync } from 'node:child_process';
import { cfCli } from './cf-cli.mjs';
import { bindingNames } from './deploy-bindings.mjs';

// Local simulation needs a numeric repository ID but no production app links.
const env = { ...process.env };
env.PEPPER_REPOSITORY_ID ??= '1';
for (const name of bindingNames.slice(1)) env[name] ??= '';

// Invoke the package's JS entry point with Node on both Unix and Windows.
const result = spawnSync(process.execPath, [cfCli, 'dev', ...process.argv.slice(2)], { env, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
