import { readFileSync, writeFileSync } from 'node:fs';
import { themeCSS } from '../packages/brand/theme.mjs';

for (const app of ['setup', 'web']) {
  const file = new URL(`../apps/${app}/style.css`, import.meta.url);
  const rules = readFileSync(file, 'utf8').split('/* End theme */\n').at(-1);
  writeFileSync(file, themeCSS + rules);
}
