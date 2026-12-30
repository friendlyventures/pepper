const { withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');
const addExtension = require('../addExtension');

module.exports = config => {
  config = withEntitlementsPlist(config, mod => {
    const groups = 'com.apple.security.application-groups';
    mod.modResults[groups] = [...new Set([...(mod.modResults[groups] ?? []), 'group.com.friendlyventures.pepper.widgets'])];
    return mod;
  });
  return withXcodeProject(config, mod => addExtension(mod, {
    name: 'PepperWidgets', root: '../modules/pepper-widgets', suffix: '.widgets',
    entitlements: 'Widgets.entitlements',
    sources: ['ios/WidgetPin.swift', 'extension/PepperWidgetView.swift', 'extension/PepperWidgets.swift'],
  }));
};
