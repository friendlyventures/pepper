import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./bot-guide.mjs', import.meta.url));

function render(markdown) {
  return spawnSync(process.execPath, [script, 'start'], { input: markdown, encoding: 'utf8' });
}

test('bot guide escapes heading text in the contents navigation', () => {
  const result = render('## A & B\n\n## Next step\n');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /<a href="#a-b">A &amp; B<\/a>/);
});

test('bot guide rejects raw HTML in committed Markdown', () => {
  const result = render('## Safe\n\n## <img src=x onerror=alert(1)>\n');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Raw HTML is not allowed in bot guides/);
});
