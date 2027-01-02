// Reviewed destinations only. Mobile availability comes from the store checks.
// Never derive download URLs from a request or an update payload.
const resume = 'After installing, reopen your original link. You can also sign in with your node ID and passkey.';
export const downloads = {
  // Populate only from a verified pepper-linux release. See the backend guide.
  linux: {
    version: '1.1.35',
    glibc: '2.34',
    debSha256: 'd6428c4ae70dd7eed5685a8cefcacc2a5936ad671330f4dbc9d1f65946f59f85',
    appImageSha256: '95f77fcd6a5bd3b4cb39a597e5aeaed9374d20abc306f158eff1ae5d2ede9339',
    aptKeySha256: 'b7446b2f7c22ab16d570794ac4c3622747702836706285707011328f034f33d6',
    nix: true,
  },
  android: {
    version: '1.1.24',
    url: 'https://play.google.com/apps/internaltest/4700506029455054493',
    requirements: resume,
  },
  mac: {
    version: '1.1.65',
    url: 'https://updates.peppermessenger.com/macos/Pepper-1.1.65-20270102054954-universal.zip',
    requirements: 'Apple silicon and Intel',
  },
  windows: {
    version: '1.1.58',
    url: 'https://github.com/friendlyventures/pepper-windows/releases/download/v1.1.58/Pepper-Setup-1.1.58-x64.exe',
    requirements: '64-bit Windows on Intel or AMD',
  },
};

export function availableDownloads(releases, testFlightGroup) {
  const { mac, windows, android } = downloads;
  const available = { mac, windows };
  const linux = downloads.linux;
  if (typeof linux?.version === 'string' && /^\d+\.\d+\.\d+$/.test(linux.version)
      && typeof linux.glibc === 'string' && /^\d+\.\d+$/.test(linux.glibc)
      && digest(linux.appImageSha256) && digest(linux.debSha256)) {
    available.linux = {
      version: linux.version,
      glibc: linux.glibc,
      appImageSha256: linux.appImageSha256,
      debSha256: linux.debSha256,
      aptKeySha256: digest(linux.aptKeySha256) ? linux.aptKeySha256 : undefined,
      nix: linux.nix === true,
    };
  }
  if (releases?.android) available.android = android;
  // Only the external release field proves public testing eligibility.
  if (releases?.ios && /^[a-zA-Z0-9]{8}$/.test(testFlightGroup ?? '')) {
    available.iphone = {
      version: String(releases.ios),
      url: 'https://testflight.apple.com/join/' + testFlightGroup,
      requirements: resume,
    };
  }
  return available;
}

function digest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export const composeRevision = '2ca92fd5e4534b3ff2bdbd1299233e0e5bba1d43';
// Google Play deployment key, then both hybrid app signing certificates.
export const androidFingerprints = [
  '5E:72:63:F1:CE:67:0D:F5:96:9C:DB:4F:76:57:50:B8:EC:45:7A:F0:EE:36:60:40:1E:18:08:61:19:2C:3D:25',
  'B5:E9:37:10:21:3C:8D:E3:3C:0F:DF:0A:8A:2C:48:9D:DE:F0:1F:2A:AD:10:CA:A3:9A:0E:92:64:AE:77:06:BD',
  'B8:4F:6E:EB:1E:B7:F6:14:8E:F5:88:6B:40:3A:DA:A3:96:AE:A3:9A:AE:7A:75:2B:78:8D:EE:0E:F8:7C:D1:F7',
];
