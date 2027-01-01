import {
  type ConfigPlugin,
  createRunOncePlugin,
  type InfoPlist,
  WarningAggregator,
  withAndroidManifest,
  withBaseMod,
  withEntitlementsPlist,
  withInfoPlist,
} from 'expo/config-plugins';
import {
  adReportWarnings,
  type AdtoPluginProps,
  resolveProps,
  withAdReportEndpoints,
  withAppLinkFilters,
  withAssociatedDomains,
  withUrlScheme,
} from './setup';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pkg = require('../../package.json') as { name: string; version: string };

/**
 * The two keys for Apple's ad reports, written after every other plugin has
 * changed the Info.plist, wherever AdTo is in the list. Expo runs the plugin
 * listed last first, so with `withInfoPlist` one listed before AdTo would
 * replace the address without a warning.
 */
const withAppleAdReports: ConfigPlugin = (config) =>
  withBaseMod<InfoPlist>(config, {
    platform: 'ios',
    mod: 'infoPlist',
    async action({ modRequest: { nextMod, ...modRequest }, ...c }) {
      const done = await nextMod!({ ...c, modRequest });
      for (const warning of adReportWarnings(done.modResults)) WarningAggregator.addWarningIOS(pkg.name, warning);
      return { ...done, modResults: withAdReportEndpoints(done.modResults) };
    },
  });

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
  const { hosts, scheme, appleAdReports } = resolveProps(props);
  config = withEntitlementsPlist(config, (c) => {
    c.modResults = withAssociatedDomains(c.modResults, hosts);
    return c;
  });
  config = withInfoPlist(config, (c) => {
    c.modResults = withUrlScheme(c.modResults, scheme);
    return c;
  });
  if (appleAdReports) config = withAppleAdReports(config);
  config = withAndroidManifest(config, (c) => {
    c.modResults = withAppLinkFilters(c.modResults as never, hosts, scheme) as never;
    return c;
  });
  return config;
};

export type { AdtoPluginProps };
export default createRunOncePlugin(withAdto, pkg.name, pkg.version);
