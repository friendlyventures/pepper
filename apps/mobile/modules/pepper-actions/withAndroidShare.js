const { AndroidConfig, withAndroidManifest, withMainActivity } = require('expo/config-plugins');

const withShareManifest = config => withAndroidManifest(config, mod => {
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
    // Single streams can be sent as original files, just like the file picker.
    // Multiple streams must all belong to one photo/video album.
    const types = action === 'android.intent.action.SEND' ? ['*/*'] : ['image/*', 'video/*'];
    filters.push({
      action: [{ $: { 'android:name': action } }],
      category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
      data: types.map(type => ({ $: { 'android:mimeType': type } })),
    });
  }
  return mod;
});

// Intercept before Expo drops savedInstanceState or forwards to a React
// context that may not yet exist when a singleTask activity is restored.
module.exports = config => withMainActivity(withShareManifest(config), mod => {
  const source = mod.modResults.contents;
  const receive = 'com.friendlyventures.pepper.actions.IncomingShare.receive';
  if (source.includes(receive)) return mod;
  const start = '  override fun onCreate(savedInstanceState: Bundle?) {';
  if (mod.modResults.language !== 'kt' || !source.includes(start) || source.includes('override fun onNewIntent(')) {
    throw new Error('Review MainActivity lifecycle hooks for Android sharing');
  }
  mod.modResults.contents = source.replace(start, `  override fun onNewIntent(intent: android.content.Intent) {
    ${receive}(this, intent, false)
    super.onNewIntent(intent)
  }

${start}
    ${receive}(this, intent, savedInstanceState != null)`);
  return mod;
});
