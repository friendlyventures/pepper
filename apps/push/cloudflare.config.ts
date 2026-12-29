import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker.js' with { type: 'cf-worker' };

export default defineConfig(({ mode }) => ({
  accountId: '43bb1a2dabe2753e57c828c042d42796',
  worker: {
    name: 'pepper-push',
    entrypoint,
    compatibilityDate: '2026-12-16',
    exports: { Installation: exports.durableObject({ storage: 'sqlite' }) },
    env: {
      LIMIT: bindings.rateLimit({ namespace: '2026122501', simple: { limit: 120, period: 60 } }),
      ENROLL: bindings.rateLimit({ namespace: '2026122502', simple: { limit: 10, period: 60 } }),
      TICKET: bindings.rateLimit({ namespace: '2026122503', simple: { limit: 10, period: 60 } }),
      PEPPER_FCM_EMAIL: bindings.secret(),
      PEPPER_FCM_KEY: bindings.secret(),
      PEPPER_APNS_KEY: bindings.secret(),
      PEPPER_APNS_KEY_ID: bindings.secret(),
      PEPPER_ROUTE_KEY: bindings.secret(),
      PEPPER_CALL_BUILD: bindings.text(mode === 'ringing' ? 'production' : 'off'),
      // This release mode declares only the production verification path.
      // The owner supplies the values separately. Never ship a device list.
      ...(mode === 'ringing' ? {
        PEPPER_CALL_RINGS: bindings.secret(),
        PEPPER_CALL_APP_ATTEST: bindings.secret(),
        PEPPER_CALL_APP_ID_PREFIX: bindings.secret(),
      } : {}),
    },
    domains: ['push.peppermessenger.com'],
    workersDev: false,
    previewUrls: false,
    observability: { enabled: false, logs: { enabled: false }, traces: { enabled: false } },
  },
}));
