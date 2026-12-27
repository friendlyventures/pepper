const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

module.exports = config => withAndroidManifest(config, mod => {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
  const metadata = activity['meta-data'] ??= [];
  for (const [name, attr, value] of [
    ['android.app.shortcuts', 'android:resource', '@xml/pepper_sharing'],
    ['android.service.chooser.chooser_target_service', 'android:value', 'androidx.sharetarget.ChooserTargetServiceCompat'],
  ]) {
    if (!metadata.some(item => item.$['android:name'] === name)) {
      metadata.push({ $: { 'android:name': name, [attr]: value } });
    }
  }
  const filters = activity['intent-filter'] ??= [];
  for (const action of ['android.intent.action.SEND', 'android.intent.action.SEND_MULTIPLE']) {
    if (filters.some(filter => filter.action?.some(item => item.$['android:name'] === action))) continue;
    const types = ['image/*', 'video/*'];
    if (action === 'android.intent.action.SEND') types.push('text/plain', 'text/html');
    filters.push({
      action: [{ $: { 'android:name': action } }],
      category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
      data: types.map(type => ({ $: { 'android:mimeType': type } })),
    });
  }
  return mod;
});
