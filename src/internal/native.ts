/**
 * The SDK's native module (`Adto`, an Expo module in ios/ and android/):
 * the device reads, the install-referrer readers, the pasteboard, the launch
 * intent and the SDK's backup-excluded files. The reads themselves live in
 * framework-free files shared as source with the Flutter SDK.
 * Every call here degrades to null/false on failure, a missing
 * method, or a missing module (Expo Go, web, tests): enrichment must never
 * break install tracking. Except `readState`, which rejects on a read error:
 * a saved opt-out that cannot be read is not the same as none.
 */
export type NativeAdto = {
  getDeviceId(persist: boolean): Promise<string | null>;
  getCarrierInfo(): Promise<{ mcc?: string; mnc?: string } | null>;
  getWebViewUserAgent(): Promise<string | null>;
  getMetaReferrer(fbAppId: string): Promise<{ referrer?: string; ts?: number; isCt?: boolean } | null>;
  getInstallReferrers(timeoutMs: number, stores: string[]): Promise<Record<string, unknown> | null>;
  getPackageInstallInfo(): Promise<{ firstInstallTime?: number; lastUpdateTime?: number; installer?: string; versionCode?: number } | null>;
  getLaunchInfo(): Promise<{ referrer?: string; fromHistory?: boolean; hasIntentData?: boolean } | null>;
  getInstallDates(): Promise<Record<string, number> | null>;
  getAttributionToken(): Promise<string | null>;
  pasteboardHasUrl(): Promise<boolean>;
  readPasteboardUrl(): Promise<string | null>;
  clearPasteboard(): Promise<boolean>;
  pasteboardChangeCount(): Promise<number | null>;
  getUrlSchemes(): Promise<string[]>;
  getAdReportEndpoints(): Promise<Record<string, string> | null>;
  getDomainVerification(): Promise<Record<string, string> | null>;
  getAppInfo(): Promise<AppInfo | null>;
  getDeviceInfo(): Promise<DeviceInfo | null>;
  getConnectivityType(): Promise<string | null>;
  readState(name: string): Promise<string | null>;
  writeState(name: string, contents: string): Promise<boolean>;
  deleteState(name: string): Promise<boolean>;
  randomUUID(): string;
};

/** The app package as the platform reports it. Epochs are milliseconds. */
export type AppInfo = {
  packageName?: string;
  appName?: string;
  version?: string;
  buildNumber?: string;
  /** Android: the installing store's package. */
  installerStore?: string;
  installTime?: number;
  updateTime?: number;
  /** Android: the hex SHA-256 of the signing certificate. */
  buildSignature?: string;
};

/** The device tier's hardware fields. */
export type DeviceInfo = {
  model?: string;
  manufacturer?: string;
  /** 'phone' | 'tablet' */
  kind?: string;
  cpuType?: string;
  osBuild?: string;
  osVersion?: string;
  isPhysicalDevice?: boolean;
  /** The phone's first language, or the app's own language setting, as a tag: `en-US`. */
  locale?: string;
};

let override: Partial<NativeAdto> | null = null;
let loaded: Partial<NativeAdto> | null | undefined;

function module(): Partial<NativeAdto> | null {
  if (override) return override;
  if (loaded === undefined) {
    try {
      // `expo` re-exports expo-modules-core; it is the peer every Expo module names.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const expo = require('expo') as { requireOptionalNativeModule?: (name: string) => unknown };
      loaded = (expo.requireOptionalNativeModule?.('Adto') as Partial<NativeAdto> | null) ?? null;
    } catch {
      loaded = null;
    }
  }
  return loaded;
}

/** Tests: replace the native module (null restores the real one). */
export function setNativeModuleForTest(fake: Partial<NativeAdto> | null): void {
  override = fake;
  loaded = undefined;
}

/** Whether the native module is present (false in Expo Go, on the web, in tests). */
export function hasNativeModule(): boolean {
  return module() != null;
}

async function call<K extends keyof NativeAdto>(
  name: K,
  fallback: Awaited<ReturnType<NativeAdto[K]>>,
  ...args: Parameters<NativeAdto[K]>
): Promise<Awaited<ReturnType<NativeAdto[K]>>> {
  const fn = module()?.[name] as ((...a: unknown[]) => unknown) | undefined;
  if (typeof fn !== 'function') return fallback;
  try {
    const value = await fn(...args);
    return (value ?? fallback) as Awaited<ReturnType<NativeAdto[K]>>;
  } catch {
    return fallback;
  }
}

const clean = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s === '' ? null : s;
};

export const native = {
  deviceId: async (persist: boolean) => clean(await call('getDeviceId', null, persist)),
  carrierInfo: async () => {
    const raw = await call('getCarrierInfo', null);
    const mcc = clean(raw?.mcc);
    return mcc ? { mcc, mnc: clean(raw?.mnc) } : null;
  },
  webViewUserAgent: async () => clean(await call('getWebViewUserAgent', null)),
  metaReferrer: async (fbAppId: string) => {
    if (!fbAppId.trim()) return null;
    const raw = await call('getMetaReferrer', null, fbAppId.trim());
    const referrer = clean(raw?.referrer);
    if (!referrer) return null;
    return {
      referrer,
      ts: typeof raw?.ts === 'number' ? Math.trunc(raw.ts) : null,
      isCt: typeof raw?.isCt === 'boolean' ? raw.isCt : null,
    };
  },
  installReferrers: (timeoutMs: number, stores: readonly string[]) => call('getInstallReferrers', null, timeoutMs, [...stores]),
  packageInstallInfo: async () => {
    const raw = await call('getPackageInstallInfo', null);
    if (!raw) return null;
    const pos = (v: unknown) => (typeof v === 'number' && v > 0 ? Math.trunc(v) : null);
    return {
      firstInstallTime: pos(raw.firstInstallTime),
      lastUpdateTime: pos(raw.lastUpdateTime),
      installer: clean(raw.installer),
      versionCode: typeof raw.versionCode === 'number' ? raw.versionCode : null,
    };
  },
  launchInfo: async () => {
    const raw = await call('getLaunchInfo', null);
    return raw ? { referrer: clean(raw.referrer), fromHistory: raw.fromHistory === true, hasIntentData: raw.hasIntentData === true } : null;
  },
  installDates: async () => {
    const raw = await call('getInstallDates', null);
    if (!raw) return null;
    const pos = (v: unknown) => (typeof v === 'number' && v > 0 ? Math.trunc(v) : null);
    return {
      executableCtime: pos(raw.executableCtime),
      libraryCtime: pos(raw.libraryCtime),
      documentsCtime: pos(raw.documentsCtime),
      keychainFirstInstall: pos(raw.keychainFirstInstall),
      keychainLatestInstall: pos(raw.keychainLatestInstall),
    };
  },
  attributionToken: async () => clean(await call('getAttributionToken', null)),
  pasteboardHasUrl: () => call('pasteboardHasUrl', false),
  readPasteboardUrl: async () => clean(await call('readPasteboardUrl', null)),
  clearPasteboard: () => call('clearPasteboard', false),
  pasteboardChangeCount: async () => {
    const v = await call('pasteboardChangeCount', null);
    return typeof v === 'number' ? v : null;
  },
  urlSchemes: async () => ((await call('getUrlSchemes', [])) ?? []).filter((s): s is string => typeof s === 'string'),
  /** iOS: the texts under Apple's two Info.plist keys for copies of ad
   *  reports. Null when they could not be read. */
  adReportEndpoints: async () => {
    const raw = await call('getAdReportEndpoints', null);
    return raw && Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string'));
  },
  domainVerification: () => call('getDomainVerification', null),
  appInfo: () => call('getAppInfo', null),
  deviceInfo: () => call('getDeviceInfo', null),
  connectivityType: async () => clean(await call('getConnectivityType', null)),
  /** Null when there is no such file (or no module); rejects when it cannot be read. */
  readState: async (name: string) => (await module()?.readState?.(name)) ?? null,
  writeState: (name: string, contents: string) => call('writeState', false, name, contents),
  deleteState: (name: string) => call('deleteState', false, name),
  randomUUID: (): string | null => {
    const fn = module()?.randomUUID;
    try {
      return typeof fn === 'function' ? fn() : null;
    } catch {
      return null;
    }
  },
};
