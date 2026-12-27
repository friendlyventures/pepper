Pod::Spec.new do |s|
  s.name = 'PepperIroh'
  s.version = '0.1.0'
  s.summary = 'Authenticated Iroh transport for Pepper devices.'
  s.license = 'Proprietary'
  s.author = 'Friendly Ventures LLC'
  s.homepage = 'https://github.com/friendlyventures/pepper-source'
  s.source = { :git => 'https://github.com/friendlyventures/pepper-source.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{swift,h}'
  s.vendored_frameworks = 'PepperIrohNative.xcframework'
  s.frameworks = 'Security', 'SystemConfiguration', 'CoreFoundation', 'Network'
  s.libraries = 'iconv', 'resolv'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
