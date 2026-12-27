import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './worker.js' with { type: 'cf-worker' };

export default defineConfig({
  accountId: '43bb1a2dabe2753e57c828c042d42796',
  worker: {
    name: 'pepper-map',
    entrypoint,
    compatibilityDate: '2026-12-24',
    domains: ['maps.peppermessenger.com'],
    env: { PEPPER_MAPKIT_TOKEN: bindings.secret() },
    workersDev: false,
    previewUrls: false,
    observability: { enabled: false, logs: { enabled: false }, traces: { enabled: false } },
  },
});
