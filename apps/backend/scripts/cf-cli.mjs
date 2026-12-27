import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const manifest = require.resolve('cf/package.json');
export const cfCli = resolve(dirname(manifest), require(manifest).bin.cf);
