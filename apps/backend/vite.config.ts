import { cloudflare } from '@cloudflare/vite-plugin';
import { statSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: 'site-media',
  define: {
    __PEPPER_TOUR_BYTES__: String(statSync(new URL('./site-media/overview.mp4', import.meta.url)).size),
  },
  plugins: [cloudflare()],
});
