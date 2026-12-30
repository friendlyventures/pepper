const { withXcodeProject } = require('expo/config-plugins');

// App shortcuts must be visible to the main app's Xcode metadata extractor.
module.exports = config => withXcodeProject(config, mod => {
  const project = mod.modResults;
  const source = '../modules/pepper-actions/PepperShortcuts.swift';
  if (!project.hasFile(source)) {
    const { uuid: target } = project.getTarget('com.apple.product-type.application');
    project.addSourceFile(source, { target }, project.getFirstProject().firstProject.mainGroup);
  }
  return mod;
});
