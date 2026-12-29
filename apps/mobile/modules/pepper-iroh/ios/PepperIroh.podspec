Pod::Spec.new do |s|
  s.name = 'PepperIroh'
  s.version = '0.1.0'
  s.summary = 'Authenticated Iroh transport for Pepper devices.'
  s.license = 'Apache-2.0'
  s.author = 'Friendly Ventures LLC'
  s.homepage = 'https://github.com/friendlyventures/pepper'
  s.source = { :git => 'https://github.com/friendlyventures/pepper.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{swift,h,c}', 'Video/*.swift'
  s.resources = 'LICENSE-VOICE.txt', 'CallTones/*.wav'
  s.vendored_frameworks = 'PepperIrohNative.xcframework'
  s.frameworks = 'Security', 'SystemConfiguration', 'CoreFoundation', 'Network', 'AudioToolbox', 'AVFoundation', 'UserNotifications', 'VideoToolbox', 'PushKit', 'CallKit', 'DeviceCheck'
  s.weak_frameworks = 'ScreenCaptureKit'
  s.libraries = 'iconv', 'resolv'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
