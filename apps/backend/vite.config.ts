import { cloudflare } from '@cloudflare/vite-plugin';
import { readdirSync, statSync } from 'node:fs';
import { defineConfig } from 'vite';

const media = new URL('./site-media/', import.meta.url);
const sizes = readdirSync(media).filter(name => name.endsWith('.mp4'))
  .map(name => [name, statSync(new URL(name, media)).size]);

export default defineConfig({
  publicDir: 'site-media',
  define: {
    __PEPPER_TOUR_BYTES__: JSON.stringify(Object.fromEntries(sizes)),
  },
  plugins: [cloudflare()],
});
