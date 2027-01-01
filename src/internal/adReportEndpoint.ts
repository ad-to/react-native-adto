/**
 * Where the app's Info.plist lets Apple send copies of its ad reports
 * (SKAdNetwork and AdAttributionKit). Only the word leaves the phone or
 * reaches a log, never another address. The words are the server's:
 *
 *  - `adto`: both keys have the address of AdTo;
 *  - `partial`: one key has it, and the other one is missing or has another
 *    address;
 *  - `other`: a key has an address, and none has that of AdTo;
 *  - `none`: neither key has one.
 */
export type AdReportEndpoint = 'adto' | 'partial' | 'other' | 'none';

/** Apple's two keys, at the top level of the Info.plist: the first is for
 *  SKAdNetwork, the second for AdAttributionKit. */
const KEYS = ['NSAdvertisingAttributionReportEndpoint', 'AttributionCopyEndpoint'];
const ADDRESS = 'https://adto.app';
/** Apple uses only the domain of the address. So AdTo's is every https address
 *  on adto.app or a host below it, whatever else is in it. The config plugin
 *  has the same rule (plugin/src/setup.ts). */
const ADTO = /^\s*https:\/\/([a-z0-9_-]+\.)*adto\.app(:\d+)?([/?#].*)?\s*$/i;

const isMissing = (text: string | undefined) => !text?.trim();
const lines = (keys: string[]) => keys.map((key) => `<key>${key}</key>\n<string>${ADDRESS}</string>`).join('\n');

/** What the texts under Apple's keys say. A blank one counts as missing. */
export function adReportEndpoint(infoPlist: Record<string, string>): AdReportEndpoint {
  const adto = KEYS.filter((key) => ADTO.test(infoPlist[key] ?? ''));
  if (adto.length === KEYS.length) return 'adto';
  if (adto.length > 0) return 'partial';
  return KEYS.every((key) => isMissing(infoPlist[key])) ? 'none' : 'other';
}

/** What the developer can do so that AdTo gets the reports. Null when it gets
 *  all of them. */
export function adReportHint(infoPlist: Record<string, string>): string | null {
  switch (adReportEndpoint(infoPlist)) {
    case 'adto':
      return null;
    case 'partial': {
      const key = KEYS.find((k) => !ADTO.test(infoPlist[k] ?? ''))!;
      return isMissing(infoPlist[key])
        ? "Apple's ad reports reach AdTo only in part: one of the two lines is not in the app's Info.plist. " +
            'With Expo prebuild, add "appleAdReports": true to the options of the react-native-adto plugin. ' +
            "Otherwise paste it into your target's Info.plist, at the top level:\n\n" +
            `${lines([key])}\n\n` +
            "Then build the app again. If you don't want these reports, turn them off in the AdTo dashboard."
        : `Apple's ad reports reach AdTo only in part: the app's Info.plist has another address under ${key}, ` +
            'so another tool gets these reports. To send them to AdTo, have this line there instead. With Expo ' +
            "prebuild, set the key under ios.infoPlist in your app config. That stops that tool's reports:\n\n" +
            `${lines([key])}\n\n` +
            'Then build the app again. To keep the other tool, leave its address there. This hint ends when you ' +
            'turn the reports off in the AdTo dashboard.';
    }
    case 'other':
      return (
        "Apple's ad reports go to another tool: the app's Info.plist has another address than AdTo's. " +
        'To send them to AdTo, have these lines there instead, at the top level. With Expo prebuild, set both keys ' +
        "under ios.infoPlist in your app config. That stops that tool's reports:\n\n" +
        `${lines(KEYS)}\n\n` +
        'Then build the app again. To keep the other tool, turn these reports off in the AdTo dashboard.'
      );
    case 'none':
      return (
        "Apple's ad reports do not reach AdTo yet: the app's Info.plist does not name its address. " +
        'With Expo prebuild, add "appleAdReports": true to the options of the react-native-adto plugin. ' +
        "Otherwise paste these lines into your target's Info.plist, at the top level:\n\n" +
        `${lines(KEYS)}\n\n` +
        "Then build the app again. If you don't want these reports, turn them off in the AdTo dashboard."
      );
  }
}
