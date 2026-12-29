// Synthetic P-384 issuer, P-256 key, mixed SHA-384/SHA-256 signatures, and
// Apple's sample CBOR layout. The private keys never leave the test process.
import { Integer, Utf8String } from 'asn1js';
import { AttributeTypeAndValue, BasicConstraints, Certificate, Extension } from 'pkijs';
import { createHash } from 'node:crypto';
import { encode } from 'cborg';

const sha = input => createHash('sha256').update(input).digest();
const der = cert => new Uint8Array(cert.toSchema(true).toBER(false));

async function certificate(name, parent, extension) {
  const ca = !extension;
  const keys = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: ca ? 'P-384' : 'P-256' }, true, ['sign', 'verify']);
  const cert = new Certificate();
  cert.version = 2;
  cert.serialNumber = new Integer({ value: name.length });
  cert.subject.typesAndValues.push(new AttributeTypeAndValue({
    type: '2.5.4.3', value: new Utf8String({ value: name }),
  }));
  cert.issuer = parent?.cert.subject ?? cert.subject;
  cert.notBefore.value = new Date(Date.now() - 60000);
  cert.notAfter.value = new Date(Date.now() + 60000);
  const constraints = new BasicConstraints({ cA: ca });
  cert.extensions = [new Extension({
    extnID: '2.5.29.19', critical: true, extnValue: constraints.toSchema().toBER(false),
  })];
  await cert.subjectPublicKeyInfo.importKey(keys.publicKey);
  if (extension) {
    const point = Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey));
    cert.extensions.push(new Extension({
      extnID: '1.2.840.113635.100.8.2',
      extnValue: Buffer.concat([Buffer.from('3024a1220420', 'hex'), extension(point)]),
    }));
  }
  await cert.sign(parent?.key ?? keys.privateKey, ca ? 'SHA-384' : 'SHA-256');
  return { cert, key: keys.privateKey };
}

export async function issuer() {
  const root = await certificate('Test Root');
  const ca = await certificate('Test Issuer', root);
  return {
    anchor: Buffer.from(der(root.cert)).toString('base64'),
    async sign({ route, voip, proof }, nonce, { category = 2, prefix = '1234567890', development = false } = {}) {
      let authData, keyId;
      const leaf = await certificate('Test App', ca, point => {
        const id = sha(point);
        keyId = id.toString('base64');
        const credential = new Map([[1, 2], [3, -7], [-1, 1], [-2, point.slice(1, 33)], [-3, point.slice(33)]]);
        authData = Buffer.concat([
          sha(prefix + '.com.friendlyventures.pepper'), Buffer.from([64, 0, 0, 0, 0]),
          Buffer.from(development ? 'appattestdevelop' : 'appattest'.padEnd(16, '\0')), Buffer.from([0, 32]), id, encode(credential),
          category === null ? Buffer.alloc(0) : encode({
            apple_bundle_version_01: '22', apple_validation_category_01: Uint8Array.of(category, 0, 0, 0),
          }),
        ]);
        const digest = sha('pepper/call-attest/1:' + route + ':' + nonce + ':' + voip + ':' + proof);
        return sha(Buffer.concat([authData, digest]));
      });
      const attestation = encode({
        fmt: 'apple-appattest', authData,
        attStmt: { x5c: [der(leaf.cert), der(ca.cert)], receipt: new Uint8Array(2700) },
      });
      return { keyId, attestation: Buffer.from(attestation).toString('base64') };
    },
  };
}
