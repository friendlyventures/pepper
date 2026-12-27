import { readFileSync } from 'node:fs';

// Keep the retired tile provider out of packaged JavaScript and Hermes bytecode.
export function checkMobileBundle(bytes) {
  if (!bytes.length) throw Error('Empty JavaScript bundle');
  const host = 'tile.openstreetmap.org';
  if (bytes.includes(host) || bytes.includes(Buffer.from(host, 'utf16le'))) {
    throw Error(`Bundle contains the retired map tile host ${host}`);
  }
}

if (import.meta.main) checkMobileBundle(readFileSync(process.argv[2]));
