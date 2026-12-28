Pod::Spec.new do |s|
  s.name = 'PepperPreview'
  s.version = '1.0.0'
  s.summary = 'Store a device preview key for the notification service.'
  s.license = 'Apache-2.0'
  s.author = 'Friendly Ventures LLC'
  s.homepage = 'https://github.com/friendlyventures/pepper'
  s.source = { :git => 'https://github.com/friendlyventures/pepper.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'PepperActions'
  s.source_files = '*.swift'
  s.frameworks = 'Security', 'UserNotifications'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
