# Only alter generated Pods sources. Recheck this workaround on library changes.
def track_keyboard(installer)
  name = 'react-native-keyboard-controller'
  pod = installer.pod_targets.find { |target| target.pod_name == name }
  raise 'Review keyboard tracking for updated controller' unless pod&.root_spec&.version.to_s == '1.22.7'

  target = installer.pods_project.targets.find { |entry| entry.name == name }
  sources = target.source_build_phase.files_references
  dir = installer.sandbox.root + 'PepperKeyboard'
  FileUtils.mkdir_p(dir)
  %w[KeyboardMovementObserver KeyboardMovementObserver+Interactive
     KeyboardMovementObserver+Listeners KeyboardMovementObserver+Watcher].each do |part|
    file = "#{part}.swift"
    ref = sources.find { |source| source.real_path.basename.to_s == file }
    FileUtils.cp(ref.real_path, dir + file)
    ref.source_tree = 'SOURCE_ROOT'
    ref.path = "PepperKeyboard/#{file}"
  end
  patch = File.join(__dir__, 'keyboard-1.22.7.patch')
  raise 'Cannot apply keyboard tracking fix' unless system('/usr/bin/patch', '-s', '-p0', '-d', dir.to_s, '-i', patch)
end
