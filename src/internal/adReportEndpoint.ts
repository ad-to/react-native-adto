/**
 * Where the app's Info.plist lets Apple send copies of its ad reports
 * (SKAdNetwork and AdAttributionKit). Only the word leaves the phone or
 * reaches a log, never another address. The words are the server's:
 *
 *  - `adto`: at least one key has the address of AdTo;
 *  - `other`: a key has an address, and none has that of AdTo;
 *  - `none`: neither key has one.
 */
export type AdReportEndpoint = 'adto' | 'other' | 'none';

/** Apple's two keys, at the top level of the Info.plist: the first is for
 *  SKAdNetwork, the second for AdAttributionKit. */
const KEYS = ['NSAdvertisingAttributionReportEndpoint', 'AttributionCopyEndpoint'];
const ADDRESS = 'https://adto.app';
const LINES = KEYS.map((key) => `<key>${key}</key>\n<string>${ADDRESS}</string>`).join('\n');

/** Also with a slash at the end or capital letters. Nothing else may differ.
 *  The config plugin has the same rule (plugin/src/setup.ts). */
const isAdto = (text: string) => [ADDRESS, `${ADDRESS}/`].includes(text.toLowerCase());

/** What the texts under Apple's keys say. A blank one counts as missing. */
export function adReportEndpoint(infoPlist: Record<string, string>): AdReportEndpoint {
  const found = KEYS.map((key) => infoPlist[key] ?? '').filter((text) => text.trim() !== '');
  if (!found.length) return 'none';
  return found.some(isAdto) ? 'adto' : 'other';
}

/** What the developer can do so that AdTo gets the reports. Null when it does. */
export function adReportHint(endpoint: AdReportEndpoint): string | null {
  switch (endpoint) {
    case 'adto':
      return null;
    case 'none':
      return (
        "Apple's ad reports do not reach AdTo yet: the app's Info.plist does not name its address. " +
        'With Expo prebuild, add "appleAdReports": true to the options of the react-native-adto plugin. ' +
        "Otherwise paste these lines into your target's Info.plist, at the top level:\n\n" +
        `${LINES}\n\n` +
        "Then build the app again. If you don't want these reports, turn them off in the AdTo dashboard."
      );
    case 'other':
      return (
        "Apple's ad reports go to another tool: the app's Info.plist has another address than AdTo's. " +
        'To send them to AdTo, have these lines there instead, at the top level. With Expo prebuild, set both keys ' +
        "under ios.infoPlist in your app config. That stops that tool's reports:\n\n" +
        `${LINES}\n\n` +
        'Then build the app again. To keep the other tool, turn these reports off in the AdTo dashboard.'
      );
  }
}
