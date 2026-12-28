import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { updateKey } from '../apps/backend/src/updateKey.js';

const config = new URL('../apps/mobile/app.json', import.meta.url);

function releaseLine(version) {
  const parts = typeof version === 'string' ? version.split('.') : [];
  if (parts.length !== 3 || !parts.every(part => /^(0|[1-9]\d{0,4})$/.test(part))) return null;
  return parts.slice(0, 2).join('.');
}

export function checkMobileRelease(expo) {
  if (expo.ios?.bundleIdentifier !== 'com.friendlyventures.pepper' ||
      expo.android?.package !== 'com.friendlyventures.pepper' ||
      expo.updates?.enabled !== true ||
      expo.updates.url !== 'https://updates.peppermessenger.com/updates' ||
      expo.updates.codeSigningCertificate !== './certs/pepper.pem' ||
      expo.updates.codeSigningMetadata?.keyid !== 'main' ||
      expo.updates.codeSigningMetadata?.alg !== 'rsa-v1_5-sha256') {
    throw Error('Provision Pepper identities and signed OTA updates before release');
  }
  const line = releaseLine(expo.version);
  if (!line) throw Error('Expected a numeric x.y.z mobile version');
  const runtimes = {
    ios: expo.ios.runtimeVersion ?? expo.runtimeVersion,
    android: expo.android.runtimeVersion,
  };
  for (const [platform, runtime] of Object.entries(runtimes)) {
    if (!updateKey(platform, runtime) || releaseLine(runtime.slice(`pepper-${platform}-`.length)) !== line) {
      throw Error(`Expected ${platform} runtime on the ${line} release line`);
    }
  }
  const pem = readFileSync(new URL(expo.updates.codeSigningCertificate, config));
  const certificate = new X509Certificate(pem);
  const now = Date.now();
  if (certificate.publicKey.asymmetricKeyType !== 'rsa' ||
      !(Date.parse(certificate.validFrom) <= now && Date.parse(certificate.validTo) > now)) {
    throw Error('Expected a valid Pepper OTA signing certificate');
  }
  return pem;
}

if (import.meta.main) checkMobileRelease(JSON.parse(readFileSync(config)).expo);
