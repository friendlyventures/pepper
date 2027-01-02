import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

function* runtimeFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isFile()) yield path;
    if (entry.isDirectory() && !entry.name.startsWith('.') &&
        !['test', 'tests', '__tests__', 'dist', 'node_modules', 'android', 'ios', 'target', 'build'].includes(entry.name)) {
      yield* runtimeFiles(path);
    }
  }
}

test('the shared renderer ships no example app catalogs, artwork or reserved action prefixes', () => {
  const violations = [];
  for (const file of runtimeFiles(root)) {
    const name = relative(root, file);
    if (/bushel|groceryCatalog|groceryIllustrations|quickAddInitials|produce(?:-extra|-\d+)?\.webp/i.test(name)) {
      violations.push(name);
      continue;
    }
    if (!['.ts', '.tsx', '.js', '.json', '.mjs'].includes(extname(file))) continue;
    const source = readFileSync(file, 'utf8');
    // A display name in release notes or a domain suffix isn't an app dependency.
    const reserved = /catalog\.grocery\.v1|quantity\.v1\.|move\.v1\.|quickAddInitials|grocery(?:Catalog|Mask|Options|Choices|Illustrations)/i;
    if (reserved.test(source)) violations.push(name);
    // The wire format allows base64 masks, but they belong in the app's data.
    if (/(?:bot|quickAdd|collection|tile)/i.test(name) && /['"][A-Za-z0-9+/]{300,}={0,2}['"]/.test(source)) {
      violations.push(name + ' embeds image data');
    }
  }
  assert.deepEqual(violations, []);
});
