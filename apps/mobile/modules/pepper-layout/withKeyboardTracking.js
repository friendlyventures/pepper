const { withPodfile } = require('expo/config-plugins');

// Isolate the workaround to iOS builds. The source inside node_modules
// remains shared, including with the desktop and Android workspaces.
module.exports = config => withPodfile(config, mod => {
  const hook = 'post_install do |installer|';
  const line = "require_relative '../modules/pepper-layout/keyboard_tracking'";
  const podfile = mod.modResults.contents;
  if (!podfile.includes(hook)) throw new Error('Missing CocoaPods post_install hook');
  if (!podfile.includes(line)) {
    mod.modResults.contents = podfile.replace(hook, `${hook}\n    ${line}\n    track_keyboard(installer)`);
  }
  return mod;
});
