import { bool, int, type Json, str, strings } from './json';

/** Which of an account's two environments a key belongs to. */
export type AdtoEnvironment = 'live' | 'test';

/**
 * The app's SDK settings as the server holds them
 * (`GET /api/v1/sdk-config`), cached for `cacheSeconds`; an explicit
 * `AdtoConfig` value wins over each.
 */
export type AdtoSdkConfig = {
  appId: string;
  /** The Facebook App ID for Meta's on-device install referrer (Android). */
  fbAppId: string | null;
  /** Whether to read the Huawei, Samsung, Xiaomi and vivo store referrers. */
  oemStoreReferrers: boolean;
  /** Whether to read the Apple Ads attribution token (iOS): the dashboard's
   *  Apple Ads switch. True when the server does not say. */
  appleAdsToken: boolean;
  /** Whether the account wants Apple's ad reports (iOS). True when the server
   *  does not say. */
  appleAdReports: boolean;
  /** The address that the app's Info.plist should name for Apple's ad reports
   *  (iOS). Null until their setup has begun. Only for the hint to the developer. */
  appleAdReportsEndpoint: string | null;
  /** The first-launch pasteboard read; null leaves it to the platform default. */
  readClipboardOnInstall: boolean | null;
  iosTapToStore: boolean;
  iosAppScheme: string | null;
  androidAppScheme: string | null;
  iosBundleId: string | null;
  androidPackage: string | null;
  /** The hosts this account's links live on: the custom domain first. */
  linkHosts: string[];
  /** The account the key belongs to. */
  username: string | null;
  /** The environment of the key's account. */
  environment: AdtoEnvironment;
  cacheSeconds: number;
};

export function parseSdkConfig(j: Json): AdtoSdkConfig {
  return {
    appId: str(j, 'app_id') ?? '',
    fbAppId: str(j, 'fb_app_id'),
    oemStoreReferrers: bool(j, 'oem_store_referrers') ?? true,
    appleAdsToken: bool(j, 'apple_ads_token') ?? true,
    appleAdReports: bool(j, 'apple_ad_reports') ?? true,
    appleAdReportsEndpoint: str(j, 'apple_ad_reports_endpoint'),
    readClipboardOnInstall: bool(j, 'read_clipboard_on_install'),
    iosTapToStore: bool(j, 'ios_tap_to_store') ?? false,
    iosAppScheme: str(j, 'ios_app_scheme'),
    androidAppScheme: str(j, 'android_app_scheme'),
    iosBundleId: str(j, 'ios_bundle_id'),
    androidPackage: str(j, 'android_package'),
    linkHosts: strings(j, 'link_hosts') ?? [],
    username: str(j, 'username'),
    environment: j.environment === 'test' ? 'test' : 'live',
    cacheSeconds: int(j, 'cache_seconds') ?? 3600,
  };
}

export function sdkConfigToJson(c: AdtoSdkConfig): Json {
  return {
    app_id: c.appId,
    fb_app_id: c.fbAppId,
    oem_store_referrers: c.oemStoreReferrers,
    apple_ads_token: c.appleAdsToken,
    apple_ad_reports: c.appleAdReports,
    apple_ad_reports_endpoint: c.appleAdReportsEndpoint,
    read_clipboard_on_install: c.readClipboardOnInstall,
    ios_tap_to_store: c.iosTapToStore,
    ios_app_scheme: c.iosAppScheme,
    android_app_scheme: c.androidAppScheme,
    ios_bundle_id: c.iosBundleId,
    android_package: c.androidPackage,
    link_hosts: c.linkHosts,
    username: c.username,
    environment: c.environment,
    cache_seconds: c.cacheSeconds,
  };
}

/** What `diagnostics()` found; `warnings` is empty when the app's
 *  setup matches the dashboard's record of it. */
export type AdtoDiagnostics = {
  serverConfig: AdtoSdkConfig | null;
  warnings: string[];
  ok: boolean;
};
