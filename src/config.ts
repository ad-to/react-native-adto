import type { DectogEnvironment } from './models/sdkConfig';

/** What the SDK may collect. A set in `DectogConfig.collect` is exact:
 *  what it leaves out is never collected, whatever the dashboard says. */
export type DectogCollection =
  /** Device id (IDFV / ANDROID_ID), model, manufacturer, CPU, OS build,
   *  screen, connectivity, carrier; the text size and Increase Contrast
   *  settings (iOS only), dark mode and reduce motion (both platforms).
   *  Apple: Device ID, Product Interaction. Play: Device or other IDs, App
   *  activity. */
  | 'deviceTier'
  /** The first-launch pasteboard read for a copied DecTog link (iOS 16+
   *  shows the paste alert; Android 12+ the clipboard notice). */
  | 'pasteboard'
  /** The Huawei, Samsung, Xiaomi and vivo store referrers (Android). */
  | 'oemReferrers'
  /** The Apple Search Ads attribution token (AdServices, iOS 14.3+). */
  | 'appleSearchAdsToken'
  /** The advertising id, through `DectogConfig.advertisingIdProvider`. */
  | 'adId';

/** An advertising id as the app's provider read it. */
export type DectogAdvertisingId = {
  /** The IDFA or GAID; null when limited. */
  id: string | null;
  /** The user limited ad tracking: only the flag is sent, never an id. */
  limited?: boolean;
};

/** Configuration for `Dectog.initialize`. */
export type DectogConfig = {
  /** An SDK key (`dtg_pub_…`, dashboard Settings → SDK keys). It reports
   *  installs, clicks and events, reads links and makes temporary links;
   *  changing links needs a key with links:write. Never ship the account
   *  key (`dtg_…`): it can delete links. */
  apiKey: string;
  /** A self-hosted backend, e.g. `https://links.yourdomain.com`; default
   *  the hosted service, https://app.dectog.com. */
  baseUrl?: string;
  /** The root tenant link hosts hang off (`{username}.<root>/{slug}`).
   *  Defaults to `dectog.com` without `baseUrl`, else to its host. */
  linkRootDomain?: string;
  /** The account's custom link domains (`go.yourbrand.com`). The SDK
   *  also learns the active one from the server. */
  linkDomains?: string[];
  /** Log what the SDK does with `console.log`. */
  enableDebugLogging?: boolean;
  /** Android: a custom source for the Play install referrer, instead of the
   *  SDK's own native readers. Return null when there is none. */
  installReferrerProvider?: () => Promise<string | null>;
  /** How long the first-launch registration waits for the install referrer
   *  (Android), in milliseconds; default 5000. A later answer is sent as a
   *  late claim. */
  installReferrerTimeoutMs?: number;
  /** What this build collects; see DectogCollection. Unset: the device tier,
   *  the pasteboard and OEM referrers as set on the dashboard (else the
   *  pasteboard on iOS only, OEM referrers on), no Apple Search Ads token,
   *  the advertising id only with a provider. */
  collect?: DectogCollection[];
  /** Reads the advertising id (IDFA after ATT, GAID), for apps that want it
   *  attributed; the SDK itself never reads it. */
  advertisingIdProvider?: () => Promise<DectogAdvertisingId | null>;
  /** Facebook App ID for Meta's on-device install referrer (Android); unset
   *  takes the one saved for the app on the dashboard. */
  fbAppId?: string;
  /** iOS: keep the IDFV in the Keychain so a reinstall keeps its device id
   *  (default true). */
  persistDeviceId?: boolean;
  /** Whether collection is on before the app calls `setEnabled`
   *  (default true). Pass false to wait for consent: no request of the SDK's
   *  own and no pasteboard read until `setEnabled(true)`; events wait on the
   *  device and the link that opened the app is reported on consent. */
  enabled?: boolean;
  /** A check, not a switch: `apiKey` alone decides which account (live or
   *  test) gets the data, and this changes nothing at runtime. The
   *  environment this build's key should belong to; when the app calls
   *  `diagnostics()`, it warns about a key from the other one. Unset: no
   *  check, except that a release build with a test key warns. */
  environment?: DectogEnvironment;
};

export const DEFAULT_BASE_URL = 'https://app.dectog.com';
export const DEFAULT_LINK_ROOT_DOMAIN = 'dectog.com';

/** The resolved configuration the SDK works with. */
export type ResolvedConfig = Required<Pick<DectogConfig, 'apiKey'>> & {
  baseUrl: string;
  /** Null: the API host. */
  linkRootDomain: string | null;
  linkDomains: string[];
  debug: boolean;
  installReferrerProvider: (() => Promise<string | null>) | null;
  installReferrerTimeoutMs: number;
  collect: ReadonlySet<DectogCollection> | null;
  advertisingIdProvider: (() => Promise<DectogAdvertisingId | null>) | null;
  fbAppId: string | null;
  persistDeviceId: boolean;
  enabled: boolean;
  environment: DectogEnvironment | null;
};

export function resolveConfig(config: DectogConfig): ResolvedConfig {
  const base = config.baseUrl?.trim().replace(/\/+$/, '') ?? '';
  const root = config.linkRootDomain?.trim().replace(/[.]+$/, '') ?? '';
  return {
    apiKey: config.apiKey,
    baseUrl: base || DEFAULT_BASE_URL,
    linkRootDomain: root || (base ? null : DEFAULT_LINK_ROOT_DOMAIN),
    linkDomains: config.linkDomains ?? [],
    debug: config.enableDebugLogging ?? false,
    installReferrerProvider: config.installReferrerProvider ?? null,
    installReferrerTimeoutMs: config.installReferrerTimeoutMs ?? 5000,
    collect: config.collect ? new Set(config.collect) : null,
    advertisingIdProvider: config.advertisingIdProvider ?? null,
    fbAppId: config.fbAppId?.trim() || null,
    persistDeviceId: config.persistDeviceId ?? true,
    enabled: config.enabled ?? true,
    environment: config.environment ?? null,
  };
}

const has = (c: ResolvedConfig, value: DectogCollection, fallback: boolean) => (c.collect == null ? fallback : c.collect.has(value));

export const collectsDeviceTier = (c: ResolvedConfig) => has(c, 'deviceTier', true);
export const collectsAppleSearchAdsToken = (c: ResolvedConfig) => has(c, 'appleSearchAdsToken', false);
export const collectsAdId = (c: ResolvedConfig) => c.advertisingIdProvider != null && has(c, 'adId', true);
/** The pasteboard read as this build sets it; null leaves it to the dashboard. */
export const pasteboardSetting = (c: ResolvedConfig): boolean | null => (c.collect == null ? null : c.collect.has('pasteboard'));
/** The OEM store referrers as this build sets them; null leaves them to the dashboard. */
export const oemReferrersSetting = (c: ResolvedConfig): boolean | null => (c.collect == null ? null : c.collect.has('oemReferrers'));
/** The first-launch pasteboard read: [value] when set, else on for iOS only. */
export const resolveReadClipboard = (value: boolean | null | undefined, isIOS: boolean): boolean => value ?? isIOS;
