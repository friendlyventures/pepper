Pod::Spec.new do |s|
  s.name = 'PepperHomeWidgets'
  s.version = '1.0.0'
  s.summary = 'Publish a local snapshot of pinned conversations to WidgetKit.'
  s.license = 'Apache-2.0'
  s.author = 'Friendly Ventures LLC'
  s.homepage = 'https://github.com/friendlyventures/pepper'
  s.source = { :git => 'https://github.com/friendlyventures/pepper.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'WidgetKit', 'ImageIO', 'UniformTypeIdentifiers'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
