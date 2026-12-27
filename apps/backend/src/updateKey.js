// Include product and platform in the signed runtime as well as the R2 key.
export function updateKey(platform, runtime) {
  if (!['ios', 'android'].includes(platform) || typeof runtime !== 'string' ||
      !runtime.startsWith('pepper-' + platform + '-') ||
      !/^pepper-(ios|android)-\d+\.\d+\.\d+$/.test(runtime)) return null;
  return runtime + '.json';
}
