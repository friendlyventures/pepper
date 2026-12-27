const { withInfoPlist } = require('expo/config-plugins');

module.exports = config => withInfoPlist(config, mod => {
  mod.modResults.NSPhotoLibraryAddUsageDescription = 'Save photos you choose from your chats to your photo library.';
  return mod;
});
