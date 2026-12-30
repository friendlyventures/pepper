import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import config from './tsconfig.json' with { type: 'json' };

const aliases = Object.entries(config.compilerOptions.paths)
  .filter(([, [path]]) => path.startsWith('./src/adapters/'))
  .map(([find, [path]]) => ({ find, replacement: fileURLToPath(new URL(path, import.meta.url)) }));

export default defineConfig({
  base: './',
  build: { target: 'chrome140', rolldownOptions: { input: { index: 'index.html', map: 'map.html', call: 'call.html' } } },
  resolve: {
    dedupe: ['react', 'react-dom', 'base64-js'],
    alias: [...aliases, { find: /^\.\/push$/, replacement: fileURLToPath(new URL('./src/notifications.ts', import.meta.url)) }],
  },
});
