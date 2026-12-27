// Check the actual PKCS#8 key before accepting a registration. Import once
// per Worker environment, keeping private keys non-extractable.
export function providerKey(read, algorithm) {
  const keys = new WeakMap();
  return async env => {
    if (keys.has(env)) return keys.get(env);
    const pem = read(env);
    const body = typeof pem === 'string' && /^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/.exec(pem);
    if (!body) throw Error('Missing provider credentials');
    const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(body[1]), c => c.charCodeAt(0)),
      algorithm, false, ['sign']);
    keys.set(env, key);
    return key;
  };
}
