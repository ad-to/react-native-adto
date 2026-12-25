/**
 * What the SDK needs from React Native, behind one seam so the SDK core runs
 * (and is tested) without it: links (`Linking`), the app coming to the
 * foreground (`AppState`), the platform, the screen and the clock-free bits
 * of the device. `reactNativeEnvironment()` reads them from 'react-native'
 * at initialize time.
 */
export type LinkingLike = {
  /** No link is `null`; React Native 0.88's types allow `undefined` too. */
  getInitialURL(): Promise<string | null | undefined>;
  addEventListener(type: 'url', handler: (event: { url: string }) => void): { remove(): void };
};

/** React Native's AppState: 'change' passes 'active' when the app comes to
 *  the foreground, 'background' or 'inactive' when it leaves. */
export type AppStateLike = {
  addEventListener(type: 'change', handler: (state: string) => void): { remove(): void };
};

export type HostEnvironment = {
  /** 'ios' | 'android' | 'web' | … */
  os: string;
  /** Whether this is a development build (`__DEV__`). */
  isDev: boolean;
  linking: LinkingLike | null;
  /** Null where React Native has none. */
  appState: AppStateLike | null;
  /** The display in physical pixels, and the pixel ratio, as strings. */
  screen(): { width: string | null; height: string | null; density: string | null };
  /** The text scale React Native applies for the user's text-size setting
   *  (the window's `fontScale`); null when it has none. */
  fontScale(): number | null;
  /** The appearance React Native reports: 'light', 'dark', or null. */
  colorScheme(): string | null;
  /** Reduce Motion (iOS), Remove animations (Android). */
  reduceMotion(): Promise<boolean | null>;
  /** Increase Contrast (iOS only). */
  darkerSystemColors(): Promise<boolean | null>;
  /** The JS engine's React Native version, e.g. `0.86.3`. */
  reactNativeVersion: string | null;
};

export function reactNativeEnvironment(): HostEnvironment {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rn = require('react-native') as typeof import('react-native');
  const v = (rn.Platform.constants as { reactNativeVersion?: { major: number; minor: number; patch: number } } | undefined)
    ?.reactNativeVersion;
  return {
    os: rn.Platform.OS,
    isDev: typeof __DEV__ !== 'undefined' ? __DEV__ : false,
    linking: rn.Linking,
    appState: rn.AppState ?? null,
    screen: () => {
      try {
        const { width, height } = rn.Dimensions.get('screen');
        const ratio = rn.PixelRatio.get();
        if (!width || !height || !ratio) return { width: null, height: null, density: null };
        return { width: String(Math.round(width * ratio)), height: String(Math.round(height * ratio)), density: ratio.toFixed(3) };
      } catch {
        return { width: null, height: null, density: null };
      }
    },
    // The window's own value: PixelRatio.getFontScale() falls back to the
    // pixel ratio when it is missing.
    fontScale: () => {
      const scale: unknown = rn.Dimensions.get('window').fontScale;
      return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : null;
    },
    colorScheme: () => {
      const scheme = rn.Appearance.getColorScheme();
      return scheme === 'dark' || scheme === 'light' ? scheme : null;
    },
    reduceMotion: async () => bool(await rn.AccessibilityInfo.isReduceMotionEnabled()),
    darkerSystemColors: async () => bool(await rn.AccessibilityInfo.isDarkerSystemColorsEnabled()),
    reactNativeVersion: v ? `${v.major}.${v.minor}.${v.patch}` : null,
  };
}

const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/**
 * React Native's iOS text scale for each content size category
 * (RCTAccessibilityManager), and the body text size in points Apple sets for
 * it, smallest first. The accessibility sizes are not body / 17, so the
 * table maps them.
 */
const IOS_TEXT_SIZES: ReadonlyArray<readonly [scale: number, points: number]> = [
  [0.823, 14], // extra small
  [0.882, 15], // small
  [0.941, 16], // medium
  [1.0, 17], // large, the default
  [1.118, 19], // extra large
  [1.235, 21], // extra extra large
  [1.353, 23], // extra extra extra large
  [1.786, 28], // accessibility medium
  [2.143, 33], // accessibility large
  [2.643, 40], // accessibility extra large
  [3.143, 47], // accessibility extra extra large
  [3.571, 53], // accessibility extra extra extra large
];

/** The iOS body text size in points for React Native's font scale: the
 *  nearest category's; null without a positive scale. */
export function iosTextSize(fontScale: number | null | undefined): number | null {
  if (typeof fontScale !== 'number' || !Number.isFinite(fontScale) || fontScale <= 0) return null;
  let best = IOS_TEXT_SIZES[0];
  for (const entry of IOS_TEXT_SIZES) if (Math.abs(entry[0] - fontScale) < Math.abs(best[0] - fontScale)) best = entry;
  return best[1];
}

/** The device's UTC offset in minutes, east positive (UTC+3 is 180). */
export function utcOffsetMinutes(date: Date = new Date()): number {
  return -date.getTimezoneOffset();
}

/** The device's UTC offset in the Flutter SDK's format (Dart's Duration):
 *  `3:00:00.000000`, `-4:30:00.000000`. */
export function timezoneOffset(date: Date = new Date()): string {
  const minutes = utcOffsetMinutes(date);
  const sign = minutes < 0 ? '-' : '';
  const abs = Math.abs(minutes);
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}:00.000000`;
}

/** The codes Java, and so Android, kept after the standard renamed them. */
const OLD_LANGUAGE_CODES: Record<string, string> = { iw: 'he', in: 'id', ji: 'yi' };

/**
 * A platform language tag (`zh-Hans-CN`) as the Flutter SDK writes it,
 * `language_Script_REGION` (`zh_Hans_CN`): the server compares it with the
 * language of the browser the link was tapped in. Variants and extensions
 * are left out. Null without a language.
 */
export function deviceLanguage(tag: string | null): string | null {
  const [language, ...rest] = (tag ?? '').split('@')[0].split(/[-_]/);
  if (!language) return null;
  const script = /^[A-Za-z]{4}$/.test(rest[0] ?? '') ? rest.shift() : undefined;
  const region = /^([A-Za-z]{2}|[0-9]{3})$/.test(rest[0] ?? '') ? rest[0] : undefined;
  return [OLD_LANGUAGE_CODES[language] ?? language, script, region].filter(Boolean).join('_');
}

declare const __DEV__: boolean;
