import { decode, decodeFirst } from 'cborg';
import { Certificate, CertificateChainValidationEngine } from 'pkijs';
import { hash, hex, utf8 } from './route.js';

// https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem
// Public DER trust anchor. No request or deployment binding can replace it.
const root = 'MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYwJAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwKQXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNaFw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlvbiBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9ybmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdhNbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9auYen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYwCgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijVoyFraWVIyd/dganmrduC1bmTBGwD';
const options = { useMaps: true, rejectDuplicateMapKeys: true, allowIndefinite: false, rejectInvalidUtf8: true };
const sha = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', data));
const decode64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const binary = data => data instanceof Uint8Array && data.length > 0;

export function appId(env) {
  const prefix = env.PEPPER_CALL_APP_ID_PREFIX;
  if (env.PEPPER_CALL_APP_ATTEST === '1' && typeof prefix === 'string' && /^[A-Z0-9]{10}$/.test(prefix)) {
    return prefix + '.com.friendlyventures.pepper';
  }
}

export function boundedProof({ keyId, attestation }) {
  return typeof keyId === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(keyId) &&
    typeof attestation === 'string' && attestation.length <= 16384 &&
    attestation.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(attestation);
}

async function certificate(x5c) {
  if (!Array.isArray(x5c) || x5c.length !== 2 || !x5c.every(binary)) return;
  const anchor = Certificate.fromBER(decode64(root));
  const [leaf, ca] = x5c.map(bytes => Certificate.fromBER(bytes));
  if (!ca.issuer.isEqual(anchor.subject) || !leaf.issuer.isEqual(ca.subject) ||
      ca.subject.isEqual(leaf.subject) || leaf.subject.isEqual(anchor.subject)) return;
  const engine = new CertificateChainValidationEngine({ trustedCerts: [anchor], certs: [ca, leaf] });
  const { result, certificatePath: path } = await engine.verify();
  if (!result || path.length !== 3 || path[0] !== leaf || path[1] !== ca || path[2] !== anchor) return;
  if (leaf.extensions.some(e => e.extnID === '2.5.29.19' && e.parsedValue.cA)) return;
  const extensions = leaf.extensions.filter(e => e.extnID === '1.2.840.113635.100.8.2');
  if (extensions.length !== 1) return;
  return {
    point: leaf.subjectPublicKeyInfo.subjectPublicKey.valueBlock.valueHexView,
    extension: extensions[0].extnValue.valueBlock.valueHexView,
  };
}

// Older production clients have no additional map. Apple's validation guide
// shows a little-endian UInt32 and a version after the COSE key on newer OSes.
function distribution(rest) {
  if (!rest.length) return true;
  const extensions = decode(rest, options);
  const value = extensions.get('apple_validation_category_01');
  const version = extensions.get('apple_bundle_version_01');
  const category = value instanceof Uint8Array && value.length === 4
    ? new DataView(value.buffer, value.byteOffset, 4).getUint32(0, true) : value;
  return (category === 2 || category === 4) && typeof version === 'string' &&
    /^[0-9]{1,18}(?:\.[0-9]{1,18}){0,2}$/.test(version);
}

// One operation per attestation. The installation consumes the challenge before
// this check. No reusable assertion key or fraud receipt is stored here.
export async function verifyApp(env, request, nonce) {
  try {
    const expected = appId(env);
    if (!expected || !boundedProof(request)) return false;
    const { route, voip, proof, keyId, attestation } = request;
    const object = decode(decode64(attestation), options);
    const statement = object.get('attStmt');
    const data = object.get('authData');
    if (object.get('fmt') !== 'apple-appattest' || !binary(statement.get('receipt')) ||
        !binary(data) || data.length < 88 || !(data[32] & 0x40) ||
        hex(data.slice(0, 32)) !== await hash(expected) ||
        hex(data.slice(33, 37)) !== '00000000' ||
        hex(data.slice(37, 53)) !== hex(utf8('appattest' + '\0'.repeat(7))) ||
        data[53] !== 0 || data[54] !== 32 ||
        btoa(String.fromCharCode(...data.slice(55, 87))) !== keyId) return false;

    const [key, rest] = decodeFirst(data.slice(87), options);
    if (key.get(1) !== 2 || key.get(3) !== -7 || key.get(-1) !== 1 ||
        !binary(key.get(-2)) || key.get(-2).length !== 32 ||
        !binary(key.get(-3)) || key.get(-3).length !== 32 ||
        (!rest.length && (data[32] & 0x80)) || !distribution(rest)) return false;
    const cert = await certificate(statement.get('x5c'));
    if (!cert || hex(cert.point) !== '04' + hex(key.get(-2)) + hex(key.get(-3)) ||
        hex(await sha(cert.point)) !== hex(data.slice(55, 87))) return false;
    const client = await sha(utf8('pepper/call-attest/1:' + route + ':' + nonce + ':' + voip + ':' + proof));
    const digest = await sha(new Uint8Array([...data, ...client]));
    // Exact DER SEQUENCE { [1] EXPLICIT OCTET STRING (SIZE(32)) }.
    return hex(cert.extension) === '3024a1220420' + hex(digest);
  } catch {
    return false;
  }
}
