import { androidFingerprints } from './publicConfig.js';

export const appPaths = ['/contact', '/invite', '/connect', '/pair'];
const packageName = 'com.friendlyventures.pepper';
const appleApp = 'W2M45J7495.' + packageName;
const credentials = 'delegate_permission/common.get_login_creds';

function androidEntry(name, certs, links) {
  if (!certs?.length || !certs.every(cert => /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(cert))) return [];
  return [{
    relation: links ? ['delegate_permission/common.handle_all_urls', credentials] : [credentials],
    target: { namespace: 'android_app', package_name: name, sha256_cert_fingerprints: certs },
  }];
}

export function association(path, env) {
  if (path === '/.well-known/apple-app-site-association') {
    const apps = [appleApp];
    const id = env.PEPPER_CREDENTIAL_APPLE_ID;
    if (/^W2M45J7495\.com\.friendlyventures\.[a-z0-9-]+$/.test(id) && id !== appleApp) apps.push(id);
    return {
      webcredentials: { apps },
      applinks: { details: [{ appIDs: [appleApp], components: appPaths.map(route => ({ '/': route })) }] },
    };
  }
  if (path === '/.well-known/assetlinks.json') {
    const entries = androidEntry(packageName, androidFingerprints, true);
    const name = env.PEPPER_CREDENTIAL_ANDROID_PACKAGE;
    if (/^com\.friendlyventures\.[a-z0-9_]+$/.test(name) && name !== packageName) {
      const certs = env.PEPPER_CREDENTIAL_ANDROID_CERTS?.split(',').map(value => value.trim().toUpperCase());
      if (certs?.length && new Set(certs).size === certs.length &&
          !certs.some(cert => androidFingerprints.includes(cert))) {
        // A new package or a change to any signing key needs separate approval for URL handling.
        const links = env.PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE === name + '@' + [...certs].sort().join(',');
        entries.push(...androidEntry(name, certs, links));
      }
    }
    return entries;
  }
}
