const { withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins');

const addExtension = require('../addExtension');

module.exports = config => {
  config = withEntitlementsPlist(config, mod => {
    mod.modResults['com.apple.developer.usernotifications.communication'] = true;
    return mod;
  });
  config = withInfoPlist(config, mod => {
    const info = mod.modResults;
    info.UIBackgroundModes = [...new Set([...(info.UIBackgroundModes ?? []), 'remote-notification'])];
    info.NSUserActivityTypes = [...new Set([...(info.NSUserActivityTypes ?? []), 'INSendMessageIntent'])];
    return mod;
  });
  return withXcodeProject(config, mod => addExtension(mod, {
    name: 'NotificationPreview', root: '../modules/pepper-preview', suffix: '.preview',
    entitlements: 'Preview.entitlements',
    sources: [
      'ios/PreviewKey.swift', 'ios/NotificationInbox.swift',
      'extension/Preview.swift', 'extension/Communication.swift', 'extension/NotificationService.swift',
    ],
    settings: { SWIFT_ACTIVE_COMPILATION_CONDITIONS: '"$(inherited) PEPPER_COMMUNICATION"' },
  }));
};
