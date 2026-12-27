Pod::Spec.new do |s|
  s.name = 'PepperPasskeys'
  s.version = '1.0.0'
  s.summary = 'Register and recover Pepper accounts with iOS passkeys.'
  s.license = 'Proprietary'
  s.author = 'Friendly Ventures LLC'
  s.homepage = 'https://github.com/friendlyventures/pepper-source'
  s.source = { :git => 'https://github.com/friendlyventures/pepper-source.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AuthenticationServices'
  s.source_files = '*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
