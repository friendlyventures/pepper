const path = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const { paths } = require('./tsconfig.json').compilerOptions;

const sharedSources = ['../../mobile', '../shared', '../../../packages/brand']
  .map(folder => path.resolve(__dirname, folder));
const aliases = Object.fromEntries(
  Object.entries(paths)
    .filter(([key]) => key.startsWith('expo'))
    .map(([key, [file]]) => [key, path.resolve(__dirname, file)]),
);

// Shared sources also import Babel helpers generated during bundling.
// Resolve them against this client's dependencies, even in a standalone build.
module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: sharedSources,
  resolver: {
    platforms: ['macos'],
    // The shared emoji search uses the reaction picker's data, without
    // importing any mobile native module on macOS.
    blockList: [
      /\/apps\/mobile\/(?:ios|android|node_modules)\//,
      /\/apps\/mobile\/modules\/(?!pepper-actions(?:\/ios(?:\/resources(?:\/reactions\.json)?)?)?\/?$)/,
      /\/desktop\/macos\/(?:macos|build)\//,
    ],
    resolveRequest(context, name, platform) {
      if (name === 'react-native' || name.startsWith('react-native/')) {
        name = name.replace('react-native', 'react-native-macos');
      }
      if (sharedSources.some(folder => context.originModulePath.startsWith(folder + path.sep))) {
        if (name === '../mobileBrowser') {
          name = path.resolve(__dirname, 'src/mobileBrowser.ts');
        }
        if (name === './push' || name === './pushProvider') {
          name = path.resolve(__dirname, 'src', name + '.ts');
        }
        // Preserve relative imports, but never walk up into mobile's dependencies.
        context = {
          ...context,
          disableHierarchicalLookup: true,
          nodeModulesPaths: [path.join(__dirname, 'node_modules')],
        };
      }
      return context.resolveRequest(context, aliases[name] ?? name, platform);
    },
  },
  serializer: {
    getModulesRunBeforeMainModule: () => [
      require.resolve('react-native-macos/Libraries/Core/InitializeCore'),
    ],
  },
  transformer: { assetRegistryPath: 'react-native-macos/Libraries/Image/AssetRegistry' },
});
