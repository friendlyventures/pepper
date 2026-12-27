import { storage, unwrap } from './secureStore';

export const CryptoDigestAlgorithm = { SHA256: 'SHA-256' } as const;

export async function digestStringAsync(algorithm: typeof CryptoDigestAlgorithm.SHA256, text: string) {
  if (algorithm !== CryptoDigestAlgorithm.SHA256) throw new Error('Unsupported digest');
  return unwrap<string>(storage.sha256(text));
}

export async function getRandomBytesAsync(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 1024) throw new RangeError('Invalid byte count');
  return Uint8Array.from(unwrap<number[]>(storage.randomBytes(count)));
}

export function randomUUID() {
  return unwrap<string>(storage.uuid());
}
