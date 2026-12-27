Pod::Spec.new do |s|
  s.name = 'PepperPreview'
  s.version = '1.0.0'
  s.summary = 'Store a device preview key for the notification service.'
  s.license = 'Proprietary'
  s.author = 'Friendly Ventures LLC'
  s.homepage = 'https://github.com/friendlyventures/pepper-source'
  s.source = { :git => 'https://github.com/friendlyventures/pepper-source.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'Security', 'UserNotifications'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
