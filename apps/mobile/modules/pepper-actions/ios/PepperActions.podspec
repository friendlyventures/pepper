Pod::Spec.new do |s|
  s.name = 'PepperActions'
  s.version = '1.0.0'
  s.summary = 'Native message context menus and reactions.'
  s.license = 'Proprietary'
  s.author = 'Friendly Ventures LLC'
  s.homepage = 'https://github.com/friendlyventures/pepper-source'
  s.source = { :git => 'https://github.com/friendlyventures/pepper-source.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.resource_bundles = { 'PepperReactions' => ['resources/*'] }
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
