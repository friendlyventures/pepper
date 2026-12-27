export const CryptoDigestAlgorithm = { SHA256: 'SHA-256' } as const;

export async function digestStringAsync(algorithm: typeof CryptoDigestAlgorithm.SHA256, text: string) {
  const bytes = await crypto.subtle.digest(algorithm, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function getRandomBytesAsync(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 1024) throw new RangeError('Invalid byte count');
  return crypto.getRandomValues(new Uint8Array(count));
}

export function randomUUID() {
  return crypto.randomUUID();
}
