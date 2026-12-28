// A deploy must distinguish absent build variables from intentional empty
// values. Otherwise cf would replace the live Worker's text bindings with ''.
export const bindingNames = [
  'PEPPER_REPOSITORY_ID',
  'PEPPER_TESTFLIGHT_LINK_ID',
  'PEPPER_CREDENTIAL_APPLE_ID',
  'PEPPER_CREDENTIAL_ANDROID_PACKAGE',
  'PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE',
  'PEPPER_CREDENTIAL_ANDROID_CERTS',
];

export function deployBindings(env) {
  const missing = bindingNames.filter(name => env[name] === undefined ||
    (name === 'PEPPER_REPOSITORY_ID' && !env[name].trim()));
  if (missing.length) {
    throw new Error('Backend deploy requires configured environment variables: ' + missing.join(', '));
  }
  const source = env.PEPPER_MAC_ASSETS_SOURCE ?? 'pages';
  if (source !== 'pages' && source !== 'r2') {
    throw new Error('PEPPER_MAC_ASSETS_SOURCE must be pages or r2');
  }
  return { ...Object.fromEntries(bindingNames.map(name => [name, env[name]])),
    PEPPER_MAC_ASSETS_SOURCE: source };
}
