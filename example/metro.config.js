// The example runs the SDK from the parent folder (../src through ../build).
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

// npm installs the parent's dev copies of react and react-native too; bundle
// only the example's own.
config.resolver.blockList = [
  ...Array.from(config.resolver.blockList ?? []),
  new RegExp(path.resolve('..', 'node_modules', 'react').replace(/\\/g, '\\\\')),
  new RegExp(path.resolve('..', 'node_modules', 'react-native').replace(/\\/g, '\\\\')),
];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, './node_modules'), path.resolve(__dirname, '../node_modules')];
config.resolver.extraNodeModules = { 'react-native-dectog': '..' };
config.watchFolders = [path.resolve(__dirname, '..')];

module.exports = config;
