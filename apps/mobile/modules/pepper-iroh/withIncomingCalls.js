const { withInfoPlist } = require('expo/config-plugins');

// Native host only. Neither an OTA nor a server response can enable this.
module.exports = config => {
  if (process.env.PEPPER_IOS_CALL_RINGING !== '1') return config;
  // TestFlight and App Store builds use production App Attest automatically.
  // Keep the existing distribution entitlements and provisioning intact.
  return withInfoPlist(config, mod => {
    const info = mod.modResults;
    info.PepperIncomingCalls = true;
    info.UIBackgroundModes = [...new Set([...(info.UIBackgroundModes ?? []), 'audio', 'voip'])];
    return mod;
  });
};
