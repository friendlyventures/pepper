import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './src/index.js' with { type: 'cf-worker' };
import { deployBindings } from './scripts/deploy-bindings.mjs';

const deployment = deployBindings(process.env);

export default defineConfig({
  accountId: '43bb1a2dabe2753e57c828c042d42796',
  worker: {
    name: 'pepper',
    entrypoint,
    compatibilityDate: '2026-12-16',
    env: {
      PEPPER_REPOSITORY_ID: bindings.text(deployment.PEPPER_REPOSITORY_ID),
      PEPPER_TESTFLIGHT_LINK_ID: bindings.text(deployment.PEPPER_TESTFLIGHT_LINK_ID),
      // Optional first-party apps with passkey access only.
      PEPPER_CREDENTIAL_APPLE_ID: bindings.text(deployment.PEPPER_CREDENTIAL_APPLE_ID),
      PEPPER_CREDENTIAL_ANDROID_PACKAGE: bindings.text(deployment.PEPPER_CREDENTIAL_ANDROID_PACKAGE),
      PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE: bindings.text(deployment.PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE),
      PEPPER_CREDENTIAL_ANDROID_CERTS: bindings.text(deployment.PEPPER_CREDENTIAL_ANDROID_CERTS),
      PEPPER_MAC_ASSETS_SOURCE: bindings.text(deployment.PEPPER_MAC_ASSETS_SOURCE),
      // Bind only after the exact Pages artifact has been copied and checked.
      // The default deployment remains on Pages and needs no new R2 bucket.
      ...(deployment.PEPPER_MAC_ASSETS_SOURCE === 'r2' ? {
        MAC_ASSETS: bindings.r2({ name: 'pepper-assets' }),
      } : {}),
      UPDATES: bindings.r2({ name: 'pepper-ota' }),
      GIF_CATALOG: bindings.worker({ worker: 'tenor-api' }),
      GIF_SEARCH: bindings.rateLimit({ namespace: '2026122511', simple: { limit: 60, period: 60 } }),
      GIF_MEDIA: bindings.rateLimit({ namespace: '2026122512', simple: { limit: 360, period: 60 } }),
    },
    observability: { enabled: true, redactQueryString: true, traces: { enabled: true } },
    domains: ['peppermessenger.com', 'updates.peppermessenger.com', 'media.peppermessenger.com', 'docs.peppermessenger.com'],
    workersDev: false,
    previewUrls: false,
  },
});
