const { AndroidConfig, withAndroidManifest, withMainActivity } = require('expo/config-plugins');

// A manifest portrait lock can letterbox tablets on Android 15 and earlier.
// Only request portrait on a phone, and release it when the same activity
// moves to a larger display, unfolds or enters multi-window mode.
const orientation = `
  private fun updatePepperOrientation() {
    val portrait = !isInMultiWindowMode && resources.configuration.smallestScreenWidthDp < 600
    val target = if (portrait) android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                 else android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    if (requestedOrientation != target) requestedOrientation = target
  }

  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    updatePepperOrientation()
  }
`;

module.exports = config => {
  config = withAndroidManifest(config, mod => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    activity.$['android:screenOrientation'] = 'unspecified';
    activity.$['android:resizeableActivity'] = 'true';
    return mod;
  });
  return withMainActivity(config, mod => {
    const source = mod.modResults.contents;
    if (source.includes('private fun updatePepperOrientation()')) return mod;
    const start = '  override fun onCreate(';
    const created = 'super.onCreate(null)';
    if (mod.modResults.language !== 'kt' || !source.includes(start) || !source.includes(created) ||
        source.includes('override fun onConfigurationChanged(')) {
      throw new Error('Review MainActivity lifecycle hooks for tablet rotation');
    }
    mod.modResults.contents = source.replace(start, orientation + '\n' + start)
      .replace(created, created + '\n    updatePepperOrientation()');
    return mod;
  });
};
