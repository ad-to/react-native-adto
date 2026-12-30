import { deviceReadTimeoutMs } from '../src/internal/deviceReads';
import { deviceLanguage, iosTextSize, reactNativeEnvironment, timezoneOffset, utcOffsetMinutes } from '../src/internal/environment';
import { classifyInstallState, isNewIosInstall } from '../src/internal/installClassifier';
import { LinkDeduper } from '../src/internal/linkDeduper';
import { isSensitiveUrl } from '../src/internal/linkFilter';
import { PasteboardGate } from '../src/internal/pasteboardGate';
import { isDefinitiveStatus, noReferrer, pickWinner, readInstallReferrer, storeReferrerFrom } from '../src/internal/referrers';
import { backoffDelayMs, installRetryDecision, parseRetryAfterMs, shouldDropEventBatch } from '../src/internal/retryPolicy';
import { screenParams } from '../src/internal/screenParams';
import { parseUri } from '../src/internal/uri';
import { clickParamsFromUri, makeLinkClick, parseClickParams } from '../src/models/click';
import { installResponseToJson, parseInstallResponse } from '../src/models/install';

const uri = (s: string) => parseUri(s)!;

describe('parseUri', () => {
  it('lowercases scheme and host, splits off the port, decodes path and query', () => {
    const u = uri('HTTPS://Demo.AdTo.App:8443/a%20b/c?x=1&y=a+b&y=2&e=%41&flag#frag');
    expect(u).toMatchObject({ scheme: 'https', host: 'demo.adto.app', port: 8443, fragment: 'frag' });
    expect(u.pathSegments).toEqual(['a b', 'c']);
    expect(u.queryParameters).toEqual({ x: '1', y: '2', e: 'A', flag: '' });
    expect(u.queryParametersAll.y).toEqual(['a b', '2']);
  });

  it('reads a query right after the authority, and a bare trailing slash as no segment', () => {
    expect(uri('https://localhost:3000?user=demo/welcome').queryParameters.user).toBe('demo/welcome');
    expect(uri('https://go.brand.app/').pathSegments).toEqual([]);
    expect(uri('https://x.com/welcome/').pathSegments).toEqual(['welcome', '']);
  });

  it('survives a stray percent sign', () => {
    expect(uri('https://x.com/?q=100%&r=%41').queryParameters).toEqual({ q: '100%', r: 'A' });
  });
});

describe('sensitive URLs (auth callbacks) are never links', () => {
  it.each([
    'fb1234567890://authorize#access_token=x',
    'com.googleusercontent.apps.123-abc:/oauth2redirect?code=1',
    'myapp://cb?id_token=abc',
    'https://demo.adto.app/x#access_token=abc',
    'twitterkit-abc://callback',
  ])('%s', (s) => expect(isSensitiveUrl(uri(s))).toBe(true));

  it('an AdTo link is not', () => expect(isSensitiveUrl(uri('https://demo.adto.app/spring?utm_source=x'))).toBe(false));
});

describe('the link deduper', () => {
  it('consumes the cold-start URL once per process and folds echoes inside 10 s', () => {
    const d = new LinkDeduper();
    expect(d.shouldProcess('a', true, 0)).toBe(true);
    expect(d.shouldProcess('a', false, 5_000)).toBe(false);
    expect(d.shouldProcess('a', true, 60_000)).toBe(false);
    expect(d.shouldProcess('b', false, 0)).toBe(true);
    expect(d.shouldProcess('b', false, 9_000)).toBe(false);
    expect(d.shouldProcess('b', false, 20_000)).toBe(true);
  });

  it('a cold-start URL the url event delivered first is the same open', () => {
    const d = new LinkDeduper();
    expect(d.shouldProcess('a', false, 0)).toBe(true);
    expect(d.shouldProcess('a', true, 500)).toBe(false);
    expect(d.wasConsumedInitial('a')).toBe(true);
    // Asked for on a later screen, long after the window.
    expect(d.shouldProcess('b', false, 0)).toBe(true);
    expect(d.shouldProcess('b', true, 60_000)).toBe(false);
    // A new tap on it is still a new open.
    expect(d.shouldProcess('a', false, 60_000)).toBe(true);
  });
});

describe('the retry policy', () => {
  it('retries network errors, 408, 429 and 5xx now; other 4xx next launch', () => {
    expect([null, 408, 429, 500, 503].map(installRetryDecision)).toEqual(['retryNow', 'retryNow', 'retryNow', 'retryNow', 'retryNow']);
    expect([400, 401, 404, 413].map(installRetryDecision)).toEqual(['retryLater', 'retryLater', 'retryLater', 'retryLater']);
    expect(installRetryDecision(201)).toBe('done');
  });

  it('drops event batches on a 4xx other than 401, 408 and 429', () => {
    expect([400, 404, 413, 422].every(shouldDropEventBatch)).toBe(true);
    expect([401, 408, 429, 500, 200].some(shouldDropEventBatch)).toBe(false);
  });

  it('backs off exponentially with jitter, capped', () => {
    expect(backoffDelayMs(1, 1000, 60_000, () => 0)).toBe(500);
    expect(backoffDelayMs(3, 1000, 60_000, () => 0.999)).toBeLessThan(4000);
    expect(backoffDelayMs(30, 1000, 60_000, () => 0.999)).toBe(60_000);
  });

  it('reads Retry-After as seconds or an HTTP date', () => {
    const now = Date.UTC(2026, 9, 15, 8, 0, 0);
    expect(parseRetryAfterMs('7', now)).toBe(7000);
    expect(parseRetryAfterMs('Thu, 15 Oct 2026 08:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfterMs('Thu, 15 Oct 2026 07:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfterMs('soon', now)).toBeNull();
    expect(parseRetryAfterMs(null, now)).toBeNull();
  });
});

describe('install classification', () => {
  const day = 86_400_000;
  it('Android: an update a day after the first install', () => {
    expect(classifyInstallState({ isAndroid: true, firstInstallTs: 0, lastUpdateTs: 2 * day })).toBe('update');
    expect(classifyInstallState({ isAndroid: true, firstInstallTs: 0, lastUpdateTs: 1000 })).toBe('install');
    expect(classifyInstallState({ isAndroid: true, firstInstallTs: null, lastUpdateTs: 1000 })).toBeNull();
  });
  it('iOS: a Keychain date older than the container is a reinstall; a newer binary an update', () => {
    expect(classifyInstallState({ isAndroid: false, keychainFirstInstallTs: 0, documentsCtimeTs: 3 * day })).toBe('reinstall');
    expect(classifyInstallState({ isAndroid: false, executableCtimeTs: 5 * day, libraryCtimeTs: 0 })).toBe('update');
    expect(classifyInstallState({ isAndroid: false, executableCtimeTs: 1000, libraryCtimeTs: 0 })).toBe('install');
    expect(classifyInstallState({ isAndroid: false, documentsCtimeTs: 5 })).toBe('install');
    expect(classifyInstallState({ isAndroid: false })).toBeNull();
  });
  it('a new iOS install needs the dates of the build and Library, and a build that is not newer than either folder by more than a day', () => {
    const t0 = 1_700_000_000_000;
    expect(isNewIosInstall({ executableCtime: t0 - 30 * day, libraryCtime: t0 })).toBe(true);
    expect(isNewIosInstall({ executableCtime: t0 + day, libraryCtime: t0 })).toBe(true);
    expect(isNewIosInstall({ executableCtime: t0 + day + 1, libraryCtime: t0 })).toBe(false);
    expect(isNewIosInstall({ executableCtime: null, libraryCtime: t0 })).toBe(false);
    expect(isNewIosInstall({ executableCtime: t0, libraryCtime: null })).toBe(false);
    expect(isNewIosInstall(null)).toBe(false);
    // Documents is from before the build: the app was here, whatever Library says.
    expect(isNewIosInstall({ executableCtime: t0, libraryCtime: t0, documentsCtime: t0 - day })).toBe(true);
    expect(isNewIosInstall({ executableCtime: t0, libraryCtime: t0, documentsCtime: t0 - day - 1 })).toBe(false);
    expect(isNewIosInstall({ executableCtime: t0 + day + 1, libraryCtime: t0, documentsCtime: t0 + day })).toBe(false);
    expect(isNewIosInstall({ executableCtime: t0, libraryCtime: t0, documentsCtime: null })).toBe(true);
    expect(isNewIosInstall({ executableCtime: t0, libraryCtime: null, documentsCtime: t0 })).toBe(false);
  });
});

describe('how long the device id and hardware reads may take', () => {
  it('Android: as long as the install referrer is waited for, never less than the usual budget', () => {
    expect(deviceReadTimeoutMs(true, 1500, 5000)).toBe(5000);
    expect(deviceReadTimeoutMs(true, 1500, 500)).toBe(1500);
  });

  it('iOS has no referrer to wait for and keeps the usual budget', () => {
    expect(deviceReadTimeoutMs(false, 1500, 5000)).toBe(1500);
  });
});

describe('the pasteboard gate', () => {
  it('sends only links that name a click or a link', () => {
    expect(PasteboardGate.carriesClickTag('https://demo.adto.app/x?adto_click=abc')).toBe(true);
    expect(PasteboardGate.carriesClickTag('myapp://p?a=1&adto_l=demo/x')).toBe(true);
    expect(PasteboardGate.carriesClickTag('https://demo.adto.app/x')).toBe(false);
    expect(PasteboardGate.carriesClickTag('https://demo.adto.app/x?adto_click=')).toBe(false);
  });

  it('clears only what it read, after the credit', async () => {
    let count = 5;
    let cleared = 0;
    const gate = new PasteboardGate(
      async () => count,
      async () => (cleared++, count++, true), // clearing is a change, as on the real pasteboards
    );
    const before = await gate.remember();
    count = 6; // the user copied something since
    expect(await gate.clearIfUnchanged(before)).toBe(false);
    const mark = await gate.remember();
    expect(await gate.clearIfUnchanged(mark)).toBe(true);
    expect(await gate.clearIfUnchanged(mark)).toBe(false); // once
    expect(await gate.clearIfUnchanged(null)).toBe(false); // nothing read
    expect(cleared).toBe(1);
  });

  it('two reads keep their own marks', async () => {
    let count = 7;
    let cleared = 0;
    const gate = new PasteboardGate(
      async () => count,
      async () => (cleared++, count++, true),
    );
    const first = await gate.remember();
    count = 8; // another link copied, and read too
    const second = await gate.remember();
    expect(await gate.clearIfUnchanged(first)).toBe(false); // first credited: copied over since
    expect(await gate.clearIfUnchanged(second)).toBe(true);
    expect(cleared).toBe(1);
  });

  it('a counter that throws means no clearing', async () => {
    const gate = new PasteboardGate(
      async () => {
        throw new Error('no pasteboard');
      },
      async () => true,
    );
    expect(await gate.remember()).toBeNull();
    expect(await gate.clearIfUnchanged(7)).toBe(false);
  });
});

describe('screen view params', () => {
  it('keeps strings (cut to 256), finite numbers and booleans', () => {
    expect(screenParams({ id: 42, ok: true, s: 'x'.repeat(300), nested: { a: 1 }, nil: null, inf: Infinity, arr: [1] })).toEqual({
      id: 42,
      ok: true,
      s: 'x'.repeat(256),
    });
    expect(screenParams({ email: 'a@b.c', id: 1 }, ['id'])).toEqual({ id: 1 });
    expect(screenParams({ email: 'a@b.c' }, ['id'])).toBeNull();
    expect(screenParams(undefined)).toBeNull();
  });
});

describe('the iOS text size', () => {
  it.each([
    ['extra small', 0.823, 14],
    ['small', 0.882, 15],
    ['medium', 0.941, 16],
    ['large, the default', 1.0, 17],
    ['extra large', 1.118, 19],
    ['extra extra large', 1.235, 21],
    ['extra extra extra large', 1.353, 23],
    ['accessibility medium', 1.786, 28],
    ['accessibility large', 2.143, 33],
    ['accessibility extra large', 2.643, 40],
    ['accessibility extra extra large', 3.143, 47],
    ['accessibility extra extra extra large', 3.571, 53],
  ])('%s: React Native scale %d is %d points', (_, scale, points) => expect(iosTextSize(scale)).toBe(points));

  it('a scale between two categories takes the nearer one', () => {
    expect(iosTextSize(1.05)).toBe(17);
    expect(iosTextSize(1.07)).toBe(19);
    expect(iosTextSize(1.5)).toBe(23);
    expect(iosTextSize(1.6)).toBe(28);
    expect(iosTextSize(0.5)).toBe(14);
    expect(iosTextSize(4)).toBe(53);
  });

  it('no scale is no text size', () => {
    for (const scale of [null, undefined, 0, -1, NaN, Infinity]) expect(iosTextSize(scale)).toBeNull();
  });
});

describe('the UTC offset', () => {
  it('in minutes east of UTC, and in the Flutter format', () => {
    const at = (offset: number) => Object.assign(new Date(0), { getTimezoneOffset: () => offset });
    expect(utcOffsetMinutes(at(-180))).toBe(180);
    expect(utcOffsetMinutes(at(270))).toBe(-270);
    expect(utcOffsetMinutes(at(-345))).toBe(345);
    expect(timezoneOffset(at(-180))).toBe('3:00:00.000000');
    expect(timezoneOffset(at(270))).toBe('-4:30:00.000000');
  });
});

describe('the React Native display reads', () => {
  const environment = (rn: Record<string, unknown>) => {
    jest.resetModules();
    jest.doMock('react-native', () => ({
      Platform: { OS: 'ios', constants: {} },
      Linking: null,
      Dimensions: { get: () => ({ width: 393, height: 852, scale: 3 }) },
      PixelRatio: { get: () => 3, getFontScale: () => 3 },
      Appearance: { getColorScheme: () => null },
      AccessibilityInfo: {},
      ...rn,
    }));
    return reactNativeEnvironment();
  };
  afterEach(() => jest.dontMock('react-native'));

  it("the window's font scale, never the pixel ratio in its place", () => {
    expect(environment({ Dimensions: { get: () => ({ fontScale: 2.143 }) } }).fontScale()).toBe(2.143);
    expect(environment({}).fontScale()).toBeNull();
    expect(environment({ Dimensions: { get: () => ({ fontScale: 0 }) } }).fontScale()).toBeNull();
  });

  it('the color scheme only when it is light or dark', () => {
    expect(environment({ Appearance: { getColorScheme: () => 'dark' } }).colorScheme()).toBe('dark');
    expect(environment({ Appearance: { getColorScheme: () => 'light' } }).colorScheme()).toBe('light');
    expect(environment({ Appearance: { getColorScheme: () => 'unspecified' } }).colorScheme()).toBeNull();
    expect(environment({ Appearance: { getColorScheme: () => undefined } }).colorScheme()).toBeNull();
  });

  it("the app's foreground state from AppState, none without it", () => {
    const appState = { addEventListener: () => ({ remove: () => undefined }) };
    expect(environment({ AppState: appState }).appState).toBe(appState);
    expect(environment({}).appState).toBeNull();
  });

  it("each accessibility setting from AccessibilityInfo's own query", async () => {
    const env = environment({
      AccessibilityInfo: { isReduceMotionEnabled: async () => true, isDarkerSystemColorsEnabled: async () => false },
    });
    await expect(env.reduceMotion()).resolves.toBe(true);
    await expect(env.darkerSystemColors()).resolves.toBe(false);
    const odd = environment({
      AccessibilityInfo: { isReduceMotionEnabled: async () => 'yes', isDarkerSystemColorsEnabled: async () => 1 },
    });
    await expect(odd.reduceMotion()).resolves.toBeNull();
    await expect(odd.darkerSystemColors()).resolves.toBeNull();
  });
});

describe('click params of an opened URL', () => {
  it('reads the adto_* values and keeps every query parameter for the app', () => {
    const click = makeLinkClick({
      originalUrl: 'https://demo.adto.app/s?adto_deeplink=products%2F42&adto_campaign=+spring+&productId=7',
      slug: 's',
      username: 'demo',
    });
    expect(click.clickParams).toMatchObject({ deepLink: 'products/42', campaign: 'spring', label: null });
    expect(click.queryParameters.productId).toBe('7');
    expect(click.clickParams?.query).toEqual({ productId: '7' });
    expect(clickParamsFromUri(uri('https://demo.adto.app/s?utm_source=x&_ch=1&_ref=y'))).toBeNull();
    expect(clickParamsFromUri(uri('https://demo.adto.app/s'))).toBeNull();
  });

  it("the URL's own parameters alone make click params", () => {
    const p = clickParamsFromUri(uri('https://demo.adto.app/shop?product=camera&color=red'));
    expect(p?.deepLink).toBeNull();
    expect(p?.query).toEqual({ product: 'camera', color: 'red' });
  });

  it("keeps the query within the server's limits", () => {
    const many = Array.from({ length: 25 }, (_, i) => `k${i}=v${i}`).join('&');
    const p = clickParamsFromUri(uri(`https://demo.adto.app/shop?${many}&${'x'.repeat(65)}=long_key&big=${'v'.repeat(257)}`));
    expect(Object.keys(p!.query!)).toHaveLength(20);
    expect(Object.keys(p!.query!)[0]).toBe('k0');
    expect(clickParamsFromUri(uri('https://demo.adto.app/shop?a=1&a=2&empty=&Adto_x=1&UTM_y=2'))?.query).toEqual({ a: '1', empty: '' });
  });
});

describe("an opened URL's own parameters, read as the server reads a tap", () => {
  const v = 'v'.repeat(257);

  it('a repeated key takes its first valid value', () => {
    expect(clickParamsFromUri(uri(`https://demo.adto.app/shop?ref=${v}&ref=good&tab=%01&tab=ok`))?.query).toEqual({
      ref: 'good',
      tab: 'ok',
    });
  });

  it('applies the key limit in URL order, numeric keys included', () => {
    const middle = Array.from({ length: 19 }, (_, i) => `k${i}=v${i}`).join('&');
    const q = clickParamsFromUri(uri(`https://demo.adto.app/shop?a=${v}&${middle}&a=ok&last=1&7=x`))!.query!;
    expect(Object.keys(q)).toHaveLength(20);
    expect(q.a).toBe('ok');
    expect(q).not.toHaveProperty('last');
    expect(q).not.toHaveProperty('7');
  });

  it('a numeric key at the end never displaces an earlier one', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `k${i}=v${i}`).join('&');
    const q = clickParamsFromUri(uri(`https://demo.adto.app/shop?${twenty}&7=x`))!.query!;
    expect(q).toHaveProperty('k19');
    expect(q).not.toHaveProperty('7');
  });

  it('decodes like URLSearchParams: plus is a space, a bad escape stays', () => {
    expect(clickParamsFromUri(uri('https://demo.adto.app/shop?q=a+b%20c&flag&&pct=100%25&raw=%zz'))?.query).toEqual({
      q: 'a b c',
      flag: '',
      pct: '100%',
      raw: '%zz',
    });
  });
});

describe('click params on the install verdict', () => {
  it('reads click_params.query on the verdict and its routing, and caches both', () => {
    const verdict = parseInstallResponse({
      matched: true,
      type: 'non-organic',
      slug: 'shop',
      click_params: { deep_link: 'products/camera', query: { product: 'camera', color: 'red', n: 3 } },
      routing: {
        username: 'demo',
        slug: 'shop',
        deep_link: 'products/camera',
        click_params: { deep_link: 'products/camera', query: { product: 'camera' } },
        confidence: 'high',
        clicked_at: '2026-11-20T09:00:00.000Z',
      },
    });
    // A value that is not a string is not one the server sends; it is dropped.
    expect(verdict.clickParams?.query).toEqual({ product: 'camera', color: 'red' });
    expect(verdict.routing?.clickParams?.query).toEqual({ product: 'camera' });
    const again = parseInstallResponse(installResponseToJson(verdict));
    expect(again.clickParams?.query).toEqual({ product: 'camera', color: 'red' });
    expect(again.routing?.clickParams?.query).toEqual({ product: 'camera' });
  });

  it('click_params without query (an older server) has a null query', () => {
    expect(parseClickParams({ deep_link: 'x', query: null }).query).toBeNull();
    expect(parseClickParams({ deep_link: 'x' }).query).toBeNull();
    expect(parseClickParams({ query: {} }).query).toBeNull();
  });
});

describe('install referrers', () => {
  const entry = (store: string, m: Record<string, unknown>) => storeReferrerFrom(store, { attempts: 1, waitMs: 10, ...m });

  it('the latest install-begin wins; Play wins ties; organic markers never win', () => {
    const r = pickWinner({
      google_play: entry('google_play', { status: 'ok', referrer: 'adto_click=a', installBeginTs: 100 }),
      huawei: entry('huawei', { status: 'ok', referrer: 'adto_click=b', installBeginTs: 200 }),
      samsung: entry('samsung', { status: 'ok', referrer: 'utm_source=google-play&utm_medium=organic', installBeginTs: 900 }),
    });
    expect(r).toMatchObject({ status: 'ok', store: 'huawei', referrer: 'adto_click=b', attempts: 3 });
    const tie = pickWinner({
      huawei: entry('huawei', { status: 'ok', referrer: 'x', installBeginTs: 5 }),
      google_play: entry('google_play', { status: 'ok', referrer: 'y', installBeginTs: 5 }),
    });
    expect(tie.store).toBe('google_play');
  });

  const oemStores = ['huawei', 'samsung', 'xiaomi', 'vivo'];
  const transient = ['timeout', 'service_unavailable', 'error'];
  const playOrganic = 'utm_source=google-play&utm_medium=organic';

  it('a referrer that names the click beats a later one that does not, from either side', () => {
    for (const oem of oemStores) {
      for (const [clicked, other] of [
        ['google_play', oem],
        [oem, 'google_play'],
      ]) {
        const r = pickWinner({
          [other]: entry(other, { status: 'ok', referrer: 'utm_source=(not set)', installBeginTs: 2000 }),
          [clicked]: entry(clicked, { status: 'ok', referrer: 'adto_click=p', installBeginTs: 1000 }),
        });
        expect([clicked, r.store, r.referrer]).toEqual([clicked, clicked, 'adto_click=p']);
      }
    }
  });

  it('where no referrer names a click, the latest still wins', () => {
    const r = pickWinner({
      google_play: entry('google_play', { status: 'ok', referrer: 'utm_source=a', installBeginTs: 1000 }),
      samsung: entry('samsung', { status: 'ok', referrer: 'utm_source=b', installBeginTs: 2000 }),
    });
    expect(r.store).toBe('samsung');
  });

  it('the store that installed the app keeps the read open until it answers', () => {
    for (const oem of oemStores) {
      for (const status of transient) {
        // Play has nothing, or something that names no click.
        for (const play of [playOrganic, 'utm_source=(not set)']) {
          const r = pickWinner({
            google_play: entry('google_play', { status: 'ok', referrer: play }),
            [oem]: entry(oem, { status, installer: true }),
          });
          const organic = play === playOrganic;
          expect([oem, r.status, r.store, r.referrer]).toEqual([oem, status, organic ? oem : 'google_play', organic ? null : play]);
          expect(isDefinitiveStatus(r.status)).toBe(false);
        }
      }
    }
  });

  it("another store's ad referrer is kept while the installer has not answered", () => {
    const ad = 'utm_source=apps.facebook.com&utm_content=x';
    const r = pickWinner({
      google_play: entry('google_play', { status: 'ok', referrer: ad, installBeginTs: 1000 }),
      samsung: entry('samsung', { status: 'error', installer: true }),
    });
    expect(r).toMatchObject({ referrer: ad, store: 'google_play', installBeginTs: 1000, status: 'error' });
    expect(isDefinitiveStatus(r.status)).toBe(false);
  });

  it('a referrer that names the click settles it all the same', () => {
    const r = pickWinner({
      google_play: entry('google_play', { status: 'ok', referrer: 'adto_click=p' }),
      samsung: entry('samsung', { status: 'timeout', installer: true }),
    });
    expect(r).toMatchObject({ status: 'ok', referrer: 'adto_click=p' });
  });

  it('only the store that installed the app can keep a read open', () => {
    for (const oem of oemStores) {
      for (const status of transient) {
        const r = pickWinner({
          google_play: entry('google_play', { status: 'organic', referrer: playOrganic, installer: true }),
          [oem]: entry(oem, { status }),
        });
        expect([oem, status, r.status]).toEqual([oem, status, 'organic']);
      }
    }
  });

  it('an installer store that answered, or never can, is settled', () => {
    for (const status of ['organic', 'not_available', 'feature_not_supported']) {
      const r = pickWinner({
        google_play: entry('google_play', { status: 'organic', referrer: playOrganic }),
        samsung: entry('samsung', { status, installer: true }),
      });
      expect([status, isDefinitiveStatus(r.status)]).toEqual([status, true]);
    }
  });

  it('takes from the native map which store installed the app', async () => {
    const read = await readInstallReferrer({
      isAndroid: true,
      timeoutMs: 100,
      oemStores: true,
      native: async () => ({ google_play: { status: 'organic' }, samsung: { status: 'timeout', installer: true } }),
    });
    expect(read.result.status).toBe('timeout');
  });

  it('no referrer anywhere: Play describes the read, an ok read without one is organic', () => {
    expect(pickWinner({ google_play: entry('google_play', { status: 'ok', referrer: '' }) }).status).toBe('organic');
    expect(pickWinner({ google_play: entry('google_play', { status: 'service_unavailable' }) }).status).toBe('service_unavailable');
    expect(pickWinner({}).status).toBe('not_available');
  });

  it('not Android: not_android', async () => {
    const r = await readInstallReferrer({ isAndroid: false, timeoutMs: 100, oemStores: true, native: async () => null });
    expect(r.result).toEqual(noReferrer('not_android'));
  });

  it('a native read that outlives the wait comes back as a late answer', async () => {
    let finish!: (v: Record<string, unknown>) => void;
    const pending = new Promise<Record<string, unknown>>((resolve) => (finish = resolve));
    const read = await readInstallReferrer({ isAndroid: true, timeoutMs: 10, oemStores: false, native: () => pending });
    expect(read.result.status).toBe('timeout');
    finish({ google_play: { status: 'ok', referrer: 'adto_click=late', attempts: 2 } });
    expect((await read.late!).referrer).toBe('adto_click=late');
  });

  it('asks only Play without the OEM stores', async () => {
    let asked: readonly string[] = [];
    await readInstallReferrer({ isAndroid: true, timeoutMs: 100, oemStores: false, native: async (_, stores) => ((asked = stores), {}) });
    expect(asked).toEqual(['google_play']);
  });

  it('a host provider: its string, or organic', async () => {
    const ok = await readInstallReferrer({
      isAndroid: true,
      timeoutMs: 100,
      oemStores: true,
      provider: async () => 'adto_click=p',
      native: async () => null,
    });
    expect(ok.result).toMatchObject({ status: 'ok', store: 'google_play', referrer: 'adto_click=p' });
    const organic = await readInstallReferrer({
      isAndroid: true,
      timeoutMs: 100,
      oemStores: true,
      provider: async () => null,
      native: async () => null,
    });
    expect(organic.result.status).toBe('organic');
  });
});

// The server compares an install's language with the tap's browser language,
// so it is written as the Flutter SDK writes it: `language_Script_REGION`.
describe('deviceLanguage', () => {
  it.each([
    ['en-US', 'en_US'],
    ['ar', 'ar'],
    ['es-419', 'es_419'],
    ['zh-Hans-CN', 'zh_Hans_CN'],
    ['sr-Latn', 'sr_Latn'],
    ['ca-ES-valencia', 'ca_ES'],
    ['th-TH-u-nu-thai', 'th_TH'],
    ['en-u-ca-buddhist', 'en'],
    ['en-SA@rg=sazzzz', 'en_SA'],
    // The codes Java kept after the standard renamed them.
    ['iw-IL', 'he_IL'],
    ['in-ID', 'id_ID'],
    ['ji', 'yi'],
    ['iw_IL', 'he_IL'],
  ])('%s is %s', (tag, expected) => {
    expect(deviceLanguage(tag)).toBe(expected);
  });

  it('answers null without a language', () => {
    expect(deviceLanguage(null)).toBeNull();
    expect(deviceLanguage('')).toBeNull();
  });
});
