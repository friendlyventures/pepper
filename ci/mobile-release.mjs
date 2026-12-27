import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { updateKey } from '../apps/backend/src/updateKey.js';

const config = new URL('../apps/mobile/app.json', import.meta.url);
export function checkMobileRelease(expo) {
  if (expo.ios?.bundleIdentifier !== 'com.friendlyventures.pepper' ||
      expo.android?.package !== 'com.friendlyventures.pepper' ||
      !updateKey('ios', expo.ios.runtimeVersion ?? expo.runtimeVersion) ||
      !updateKey('android', expo.android.runtimeVersion) ||
      expo.updates?.enabled !== true ||
      expo.updates.url !== 'https://updates.peppermessenger.com/updates' ||
      expo.updates.codeSigningCertificate !== './certs/pepper.pem' ||
      expo.updates.codeSigningMetadata?.keyid !== 'main' ||
      expo.updates.codeSigningMetadata?.alg !== 'rsa-v1_5-sha256') {
    throw Error('Provision Pepper identities, runtimes and signed OTA updates before release');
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
