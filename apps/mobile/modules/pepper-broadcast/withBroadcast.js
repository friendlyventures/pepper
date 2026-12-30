const { withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');
const addExtension = require('../addExtension');

// Keep screen frames and the in-call handoff away from the file share inbox.
module.exports = config => {
  config = withEntitlementsPlist(config, mod => {
    const groups = 'com.apple.security.application-groups';
    mod.modResults[groups] = [...new Set([...(mod.modResults[groups] ?? []), 'group.com.friendlyventures.pepper.broadcast'])];
    return mod;
  });
  return withXcodeProject(config, mod => addExtension(mod, {
    name: 'PepperBroadcast', root: '../modules/pepper-broadcast', suffix: '.broadcast',
    entitlements: 'Broadcast.entitlements',
    sources: [
      'extension/SampleHandler.swift', 'extension/BroadcastSender.swift', '../pepper-iroh/ios/BroadcastPipe.swift',
      '../pepper-iroh/ios/ScreenFrames.swift', '../pepper-iroh/ios/Video/AppleVideoCodec.swift',
      '../pepper-iroh/ios/Video/VideoAnnexB.swift',
    ],
  }));
};
