/**
 * The platform setup an AdTo link needs, as pure functions over the native
 * config files, so each is tested alone and the plugin only wires them:
 *
 *  - iOS: `applinks:<host>` in the Associated Domains entitlement for every
 *    link host (Universal Links), and the app's URL scheme in
 *    `CFBundleURLTypes` (scheme links: the interstitial's Open button, the
 *    desktop QR page). With `appleAdReports` also the two keys that let Apple
 *    send copies of its ad reports to AdTo;
 *  - Android: an `android:autoVerify="true"` https intent filter on the main
 *    activity for every link host (App Links), and one for the scheme.
 *
 * Every function is idempotent: running it twice changes nothing more.
 * The `<queries>` block and the permissions the install-referrer readers need
 * come with the library's own manifest, merged by Gradle.
 */

export type AdtoPluginProps = {
  /** Your AdTo username: links are `https://<username>.<rootDomain>/<slug>`. */
  username: string;
  /** The link root domain; default `adto.app`, the hosted service. */
  rootDomain?: string;
  /** Custom link domains the account serves links on, e.g. `go.yourbrand.com`. */
  linkDomains?: string[];
  /** The app's URL scheme, as on the dashboard's Apps page (`myapp`). */
  scheme?: string;
  /** Also the test environment's host, `t-<username>.<rootDomain>`. Default false. */
  testEnvironment?: boolean;
  /** iOS: also have Apple send copies of its ad reports to AdTo, with the two
   *  Info.plist keys for that. Default false. */
  appleAdReports?: boolean;
};

export type ResolvedProps = { hosts: string[]; scheme: string | null; appleAdReports: boolean };

// The server's username rule (apps/worker/src/bootstrap.ts USERNAME_RE).
const USERNAME_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;

/** Check the props and work out the hosts; throws with what to fix. */
export function resolveProps(props: unknown): ResolvedProps {
  if (props == null || typeof props !== 'object') {
    throw new Error('react-native-adto: the plugin needs options, e.g. ["react-native-adto", { "username": "acme", "scheme": "acme" }]');
  }
  const p = props as Record<string, unknown>;
  const known = ['username', 'rootDomain', 'linkDomains', 'scheme', 'testEnvironment', 'appleAdReports'];
  const unknown = Object.keys(p).filter((k) => !known.includes(k));
  if (unknown.length)
    throw new Error(`react-native-adto: unknown option ${unknown.map((k) => `"${k}"`).join(', ')}; the options are ${known.join(', ')}`);
  const username = typeof p.username === 'string' ? p.username.trim() : '';
  if (!USERNAME_RE.test(username)) {
    throw new Error(
      `react-native-adto: "username" must be your AdTo username (3 to 32 lowercase letters, digits and hyphens), got ${JSON.stringify(p.username)}`,
    );
  }
  const root = host(p.rootDomain ?? 'adto.app', 'rootDomain');
  if (p.linkDomains != null && !Array.isArray(p.linkDomains)) throw new Error('react-native-adto: "linkDomains" must be a list of hosts');
  const domains = ((p.linkDomains as unknown[] | undefined) ?? []).map((d) => host(d, 'linkDomains'));
  if (p.testEnvironment != null && typeof p.testEnvironment !== 'boolean')
    throw new Error('react-native-adto: "testEnvironment" must be true or false');
  if (p.appleAdReports != null && typeof p.appleAdReports !== 'boolean')
    throw new Error('react-native-adto: "appleAdReports" must be true or false');
  let scheme: string | null = null;
  if (p.scheme != null) {
    scheme = typeof p.scheme === 'string' ? p.scheme.trim().toLowerCase().replace(/:\/*$/, '') : '';
    if (!SCHEME_RE.test(scheme) || scheme === 'http' || scheme === 'https') {
      throw new Error(
        `react-native-adto: "scheme" must be a URL scheme such as "myapp" (not http or https), got ${JSON.stringify(p.scheme)}`,
      );
    }
  }
  const hosts = [`${username}.${root}`, ...(p.testEnvironment ? [`t-${username}.${root}`] : []), ...domains];
  return { hosts: [...new Set(hosts)], scheme, appleAdReports: p.appleAdReports === true };
}

function host(value: unknown, option: string): string {
  const h =
    typeof value === 'string'
      ? value
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//, '')
          .replace(/[/.]+$/, '')
      : '';
  if (!HOST_RE.test(h))
    throw new Error(`react-native-adto: "${option}" must be a host name such as go.yourbrand.com, got ${JSON.stringify(value)}`);
  return h;
}

// ---- iOS ----

const ASSOCIATED_DOMAINS = 'com.apple.developer.associated-domains';

/** Add `applinks:<host>` for each host, keeping every existing entry. */
export function withAssociatedDomains<T extends Record<string, unknown>>(entitlements: T, hosts: string[]): T {
  const existing = Array.isArray(entitlements[ASSOCIATED_DOMAINS])
    ? (entitlements[ASSOCIATED_DOMAINS] as unknown[]).filter((d): d is string => typeof d === 'string')
    : [];
  const wanted = hosts.map((h) => `applinks:${h}`);
  return { ...entitlements, [ASSOCIATED_DOMAINS]: [...existing, ...wanted.filter((d) => !existing.includes(d))] };
}

type UrlType = { CFBundleURLSchemes?: string[]; CFBundleURLName?: string; [k: string]: unknown };

/** Add the scheme to CFBundleURLTypes unless a URL type already has it. */
export function withUrlScheme<T extends Record<string, unknown>>(infoPlist: T, scheme: string | null): T {
  if (!scheme) return infoPlist;
  const types = Array.isArray(infoPlist.CFBundleURLTypes) ? (infoPlist.CFBundleURLTypes as UrlType[]) : [];
  if (types.some((t) => (t.CFBundleURLSchemes ?? []).some((s) => s.toLowerCase() === scheme))) return infoPlist;
  return { ...infoPlist, CFBundleURLTypes: [...types, { CFBundleURLSchemes: [scheme] }] };
}

const AD_REPORT_ADDRESS = 'https://adto.app';
/** Apple uses only the domain of the address. So AdTo's is every https address
 *  on adto.app or a host below it, whatever else is in it. The SDK has the same
 *  rule (src/internal/adReportEndpoint.ts). */
const ADTO_AD_REPORTS = /^\s*https:\/\/([a-z0-9_-]+\.)*adto\.app(:\d+)?([/?#].*)?\s*$/i;
/** Each key is for one of Apple's two frameworks and takes one address. */
const AD_REPORT_KEYS = { NSAdvertisingAttributionReportEndpoint: 'SKAdNetwork', AttributionCopyEndpoint: 'AdAttributionKit' };

type KeyState = 'empty' | 'adto' | 'other';

/** Whose address is under [key]. A value that is no text is not ours. */
function adReportKeyState(infoPlist: Record<string, unknown>, key: string): KeyState {
  const value = infoPlist[key];
  if (value == null || (typeof value === 'string' && value.trim() === '')) return 'empty';
  return typeof value === 'string' && ADTO_AD_REPORTS.test(value) ? 'adto' : 'other';
}

/**
 * Write AdTo's address under each of the two keys that has none. Another
 * address stays, and the other key is written all the same: the keys belong to
 * two frameworks of Apple, so that takes nothing from the other tool.
 */
export function withAdReportEndpoints<T extends Record<string, unknown>>(infoPlist: T): T {
  const empty = Object.keys(AD_REPORT_KEYS).filter((key) => adReportKeyState(infoPlist, key) === 'empty');
  return { ...infoPlist, ...Object.fromEntries(empty.map((key) => [key, AD_REPORT_ADDRESS])) };
}

/** One warning for each key that [withAdReportEndpoints] leaves to another address. */
export function adReportWarnings(infoPlist: Record<string, unknown>): string[] {
  return Object.entries(AD_REPORT_KEYS)
    .filter(([key]) => adReportKeyState(infoPlist, key) === 'other')
    .map(
      ([key, framework]) =>
        `appleAdReports: Info.plist already has another address in ${key}, so AdTo does not get Apple's ad reports from ${framework}. ` +
        'The plugin left it as it is, and cannot know which tool gets these reports now. ' +
        `To send them to AdTo, set "${key}": "${AD_REPORT_ADDRESS}" under ios.infoPlist in your app config ` +
        '(without Expo prebuild: in Info.plist itself), and remove the setting that writes the other address. ' +
        'That stops the reports to the other tool.',
    );
}

// ---- Android ----

type XmlNode = { $?: Record<string, string>; [child: string]: unknown };
type AndroidManifest = { manifest: XmlNode & { application?: XmlNode[] } };

function mainActivity(manifest: AndroidManifest): XmlNode {
  const activities = (manifest.manifest.application?.[0]?.activity as XmlNode[] | undefined) ?? [];
  const launcher = activities.find((a) =>
    ((a['intent-filter'] as XmlNode[] | undefined) ?? []).some(
      (f) =>
        ((f.action as XmlNode[] | undefined) ?? []).some((x) => x.$?.['android:name'] === 'android.intent.action.MAIN') &&
        ((f.category as XmlNode[] | undefined) ?? []).some((x) => x.$?.['android:name'] === 'android.intent.category.LAUNCHER'),
    ),
  );
  const found = launcher ?? activities.find((a) => a.$?.['android:name'] === '.MainActivity');
  if (!found) throw new Error('react-native-adto: no main activity in AndroidManifest.xml');
  return found;
}

function viewFilter(data: Record<string, string>[], autoVerify: boolean): XmlNode {
  return {
    $: autoVerify ? { 'android:autoVerify': 'true' } : {},
    action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
    category: [
      { $: { 'android:name': 'android.intent.category.DEFAULT' } },
      { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
    ],
    data: data.map((d) => ({ $: d })),
  };
}

function filterData(f: XmlNode): Record<string, string>[] {
  return ((f.data as XmlNode[] | undefined) ?? []).map((d) => d.$ ?? {});
}

/**
 * On the main activity: one `autoVerify` https filter listing the hosts no
 * filter has yet (App Links verify per host, so a host already declared is
 * left as it is), and a filter for the scheme unless one exists.
 */
export function withAppLinkFilters(manifest: AndroidManifest, hosts: string[], scheme: string | null): AndroidManifest {
  const copy = JSON.parse(JSON.stringify(manifest)) as AndroidManifest;
  const activity = mainActivity(copy);
  const filters = ((activity['intent-filter'] as XmlNode[] | undefined) ?? []).slice();
  const declared = new Set(
    filters.flatMap((f) =>
      filterData(f)
        .filter((d) => d['android:host'])
        .map((d) => d['android:host'].toLowerCase()),
    ),
  );
  const missing = hosts.filter((h) => !declared.has(h));
  if (missing.length) {
    filters.push(viewFilter([{ 'android:scheme': 'https' }, ...missing.map((h) => ({ 'android:host': h }))], true));
  }
  if (scheme && !filters.some((f) => filterData(f).some((d) => d['android:scheme']?.toLowerCase() === scheme))) {
    filters.push(viewFilter([{ 'android:scheme': scheme }], false));
  }
  activity['intent-filter'] = filters;
  return copy;
}
