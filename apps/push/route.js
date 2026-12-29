export const utf8 = value => new TextEncoder().encode(value);
export const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
export const bytes = value => Uint8Array.from(value.match(/../g), b => parseInt(b, 16));
export const hash = async value => hex(await crypto.subtle.digest('SHA-256', utf8(value)));
export const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const valid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function routeKey(env) {
  if (!valid(env.PEPPER_ROUTE_KEY)) throw Error('Route configuration');
  return bytes(env.PEPPER_ROUTE_KEY);
}

async function encryptionKey(env) {
  return crypto.subtle.importKey('raw', routeKey(env), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// Keep provider credentials encrypted and scoped to their purpose.
export async function seal(env, scope, value) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(scope) }, key, utf8(value));
  return { iv, ciphertext };
}

export async function open(env, scope, { iv, ciphertext }) {
  const key = await encryptionKey(env);
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(scope) }, key, ciphertext);
  return new TextDecoder().decode(data);
}
