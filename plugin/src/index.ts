import { type ConfigPlugin, createRunOncePlugin, withAndroidManifest, withEntitlementsPlist, withInfoPlist } from 'expo/config-plugins';
import { type AdtoPluginProps, resolveProps, withAppLinkFilters, withAssociatedDomains, withUrlScheme } from './setup';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require('../../package.json') as { name: string; version: string };

/**
 * The Expo config plugin: the native setup AdTo links need, written into
 * the projects `expo prebuild` generates (see setup.ts). In app.json:
 *
 *   "plugins": [["react-native-adto", { "username": "acme", "scheme": "acme" }]]
 *
 * The API key is not a plugin option: it goes to `Adto.initialize` in
 * JavaScript, so a build never bakes a credential or a consent default
 * into native metadata.
 */
const withAdto: ConfigPlugin<AdtoPluginProps> = (config, props) => {
  const { hosts, scheme } = resolveProps(props);
  config = withEntitlementsPlist(config, (c) => {
    c.modResults = withAssociatedDomains(c.modResults, hosts);
    return c;
  });
  config = withInfoPlist(config, (c) => {
    c.modResults = withUrlScheme(c.modResults, scheme);
    return c;
  });
  config = withAndroidManifest(config, (c) => {
    c.modResults = withAppLinkFilters(c.modResults as never, hosts, scheme) as never;
    return c;
  });
  return config;
};

export type { AdtoPluginProps };
export default createRunOncePlugin(withAdto, pkg.name, pkg.version);
