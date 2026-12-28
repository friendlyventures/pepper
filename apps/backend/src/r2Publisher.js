import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const bucket = 'pepper-ota';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function createR2Publisher(env = process.env) {
  const account = env.PEPPER_R2_ACCOUNT_ID;
  const accessKeyId = env.PEPPER_R2_ACCESS_KEY_ID;
  const secretAccessKey = env.PEPPER_R2_SECRET_ACCESS_KEY;
  if (!/^[a-f0-9]{32}$/.test(account ?? '') || !accessKeyId || !secretAccessKey) {
    throw Error('Missing bucket-scoped pepper-ota S3 credentials or Cloudflare account ID');
  }
  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });
  return { putVerified: (key, bytes, contentType) => putVerified(client, key, bytes, contentType),
    close: () => client.destroy() };
}

export async function putVerified(client, key, bytes, contentType) {
  if (!/^[a-zA-Z0-9_./-]+$/.test(key) || key.startsWith('/') || key.includes('..') ||
      !contentType || !Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw Error('Invalid R2 object key, content type or bytes');
  }
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }));
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const saved = Buffer.from(await object.Body?.transformToByteArray() ?? []);
  if (object.ContentType !== contentType || digest(saved) !== digest(bytes)) {
    throw Error(`R2 readback mismatch for ${key}`);
  }
}

// No runtime pointer or index becomes visible until every asset is stored and
// read back. A failed upload leaves the previous signed update in place.
export async function publishAssetsThenPointers(assets, pointers, put) {
  for (const [key, { file, contentType }] of assets) {
    await put(key, readFileSync(file), contentType);
  }
  for (const { pointer, file, contentType = 'application/json' } of pointers) {
    await put(pointer, readFileSync(file), contentType);
  }
}
