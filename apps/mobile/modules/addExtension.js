module.exports = function addExtension(mod, { name, root, suffix, entitlements, sources, settings }) {
  const project = mod.modResults;
  const objects = project.hash.project.objects;
  let id = project.findTargetKey(name) || project.findTargetKey('"' + name + '"');
  if (!id) {
    // The xcode package adds the embed phase and dependency when both
    // dependency sections already exist, even on a single-target project.
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    id = project.addTarget(name, 'app_extension', name, mod.ios.bundleIdentifier + suffix).uuid;
    const group = project.addPbxGroup([], name, root);
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', id);
  }
  const group = project.findPBXGroupKey({ name }) || project.findPBXGroupKey({ name: '"' + name + '"' });
  if (!group) throw new Error('Missing extension group');
  for (const source of sources) {
    if (!project.hasFile(source)) project.addSourceFile(source, { target: id }, group);
  }

  const list = objects.PBXNativeTarget[id].buildConfigurationList;
  for (const { value } of objects.XCConfigurationList[list].buildConfigurations) {
    Object.assign(objects.XCBuildConfiguration[value].buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES',
      CODE_SIGN_ENTITLEMENTS: root + '/extension/' + entitlements,
      CURRENT_PROJECT_VERSION: mod.ios.buildNumber || '1',
      DEVELOPMENT_TEAM: mod.ios.appleTeamId,
      INFOPLIST_FILE: root + '/extension/Info.plist',
      IPHONEOS_DEPLOYMENT_TARGET: '16.4',
      MARKETING_VERSION: mod.version,
      ...settings,
      SWIFT_VERSION: '5.0',
      TARGETED_DEVICE_FAMILY: '"1,2"',
    });
  }
  return mod;
};
