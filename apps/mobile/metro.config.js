const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The Blocks SDK lazily imports Node modules for features the app does not use.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith('node:') && context.originModulePath.includes('@blocks-network')) {
    return { type: 'empty' };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
