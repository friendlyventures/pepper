const { withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');
const addExtension = require('../addExtension');

module.exports = config => {
  config = withEntitlementsPlist(config, mod => {
    const groups = 'com.apple.security.application-groups';
    mod.modResults[groups] = [...new Set([...(mod.modResults[groups] ?? []), 'group.com.friendlyventures.pepper.share'])];
    return mod;
  });
  return withXcodeProject(config, mod => addExtension(mod, {
    name: 'PepperShare', root: '../modules/pepper-share', suffix: '.share',
    entitlements: 'Share.entitlements',
    sources: [
      'extension/ShareViewController.swift', 'extension/ShareInput.swift', '../pepper-preview/ios/ShareInbox.swift',
      '../pepper-actions/ios/ImagePaste.swift', '../pepper-actions/ios/PhotoJPEG.swift',
      '../pepper-actions/ios/MotionAttachment.swift',
    ],
  }));
};
