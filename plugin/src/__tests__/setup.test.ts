import { adReportWarnings, resolveProps, withAdReportEndpoints, withAppLinkFilters, withAssociatedDomains, withUrlScheme } from '../setup';
import { ADTO_ADDRESSES, OTHER_ADDRESSES } from '../../../test/adReportAddresses';

const manifest = () => ({
  manifest: {
    $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
    application: [
      {
        $: { 'android:name': '.MainApplication' },
        activity: [
          {
            $: { 'android:name': '.MainActivity' },
            'intent-filter': [
              {
                action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
                category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
              },
              {
                action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
                category: [
                  { $: { 'android:name': 'android.intent.category.DEFAULT' } },
                  { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
                ],
                data: [{ $: { 'android:scheme': 'exp+example' } }],
              },
            ],
          },
        ],
      },
    ],
  },
});

describe('the plugin options', () => {
  it('give the tenant host, the test host and the custom domains, deduplicated', () => {
    expect(resolveProps({ username: 'acme', scheme: 'acme' })).toEqual({ hosts: ['acme.adto.app'], scheme: 'acme', appleAdReports: false });
    expect(
      resolveProps({
        username: 'acme',
        rootDomain: 'Links.Example.com.',
        linkDomains: ['go.brand.app', 'https://GO.brand.app/'],
        testEnvironment: true,
      }),
    ).toEqual({
      hosts: ['acme.links.example.com', 't-acme.links.example.com', 'go.brand.app'],
      scheme: null,
      appleAdReports: false,
    });
    expect(resolveProps({ username: 'acme', scheme: 'MyApp://' }).scheme).toBe('myapp');
    expect(resolveProps({ username: 'acme', appleAdReports: true }).appleAdReports).toBe(true);
    expect(resolveProps({ username: 'acme', appleAdReports: false }).appleAdReports).toBe(false);
  });

  it.each([
    [undefined, 'needs options'],
    [{}, '"username" must be'],
    [{ username: 'Acme Inc' }, '"username" must be'],
    [{ username: 'acme', rootDomain: 'localhost' }, '"rootDomain" must be a host name'],
    [{ username: 'acme', linkDomains: 'go.brand.app' }, '"linkDomains" must be a list'],
    [{ username: 'acme', linkDomains: ['not a host'] }, '"linkDomains" must be a host name'],
    [{ username: 'acme', scheme: 'https' }, '"scheme" must be a URL scheme'],
    [{ username: 'acme', scheme: '1app' }, '"scheme" must be a URL scheme'],
    [{ username: 'acme', testEnvironment: 'yes' }, '"testEnvironment" must be true or false'],
    [{ username: 'acme', appleAdReports: 'yes' }, '"appleAdReports" must be true or false'],
    [{ username: 'acme', appleAdReports: 1 }, '"appleAdReports" must be true or false'],
    [{ username: 'acme', apiKey: 'adto_pub_x' }, 'unknown option "apiKey"'],
  ])('refuse %j', (props, message) => {
    expect(() => resolveProps(props)).toThrow(message);
  });
});

describe('iOS', () => {
  it('adds applinks entries and keeps the existing ones, idempotently', () => {
    const once = withAssociatedDomains({ 'com.apple.developer.associated-domains': ['webcredentials:example.com'] }, [
      'acme.adto.app',
      'go.brand.app',
    ]);
    expect(once['com.apple.developer.associated-domains']).toEqual([
      'webcredentials:example.com',
      'applinks:acme.adto.app',
      'applinks:go.brand.app',
    ]);
    expect(withAssociatedDomains(once, ['acme.adto.app', 'go.brand.app'])).toEqual(once);
  });

  it('adds the URL scheme once', () => {
    const plist = { CFBundleURLTypes: [{ CFBundleURLSchemes: ['exp+example'] }] };
    const once = withUrlScheme(plist, 'acme');
    expect(once.CFBundleURLTypes).toEqual([{ CFBundleURLSchemes: ['exp+example'] }, { CFBundleURLSchemes: ['acme'] }]);
    expect(withUrlScheme(once, 'acme')).toEqual(once);
    expect(withUrlScheme(plist, null)).toBe(plist);
  });
});

describe("the lines for Apple's ad reports", () => {
  const SKAN = 'NSAdvertisingAttributionReportEndpoint';
  const AAK = 'AttributionCopyEndpoint';
  const ADTO = 'https://adto.app';
  const OTHER = 'https://tool.example.com';

  it('adds both keys once and keeps the rest', () => {
    const plist = { CFBundleName: 'App' };
    const once = withAdReportEndpoints(plist);
    expect(once).toEqual({ CFBundleName: 'App', [SKAN]: ADTO, [AAK]: ADTO });
    expect(withAdReportEndpoints(once)).toEqual(once);
    expect(plist).toEqual({ CFBundleName: 'App' });
    expect(adReportWarnings(plist)).toEqual([]);
    expect(adReportWarnings(once)).toEqual([]);
  });

  it.each(ADTO_ADDRESSES)('leaves %j as it is, without a warning', (address) => {
    const plist = { [SKAN]: address, [AAK]: address };
    expect(withAdReportEndpoints(plist)).toEqual(plist);
    expect(adReportWarnings(plist)).toEqual([]);
  });

  it.each([...OTHER_ADDRESSES, 7, true, ['https://adto.app'], { a: 'https://adto.app' }])(
    'leaves another value as it is, and warns for each key: %j',
    (value) => {
      const plist = { [SKAN]: value, [AAK]: value };
      expect(withAdReportEndpoints(plist)).toEqual(plist);
      const warnings = adReportWarnings(plist);
      expect(warnings).toHaveLength(2);
      for (const [i, key] of [SKAN, AAK].entries()) {
        expect(warnings[i]).toContain(`already has another address in ${key}`);
        expect(warnings[i]).toContain('cannot know which tool');
        expect(warnings[i]).toContain(`set "${key}": "https://adto.app" under ios.infoPlist`);
        expect(warnings[i]).toContain('stops the reports to the other tool');
      }
    },
  );

  // Each key is for one of Apple's two frameworks, so the empty one takes
  // nothing from the tool in the other.
  it.each([
    [SKAN, AAK],
    [AAK, SKAN],
  ])('with another address in %s it still fills %s', (foreign, empty) => {
    const plist = { [foreign]: OTHER };
    expect(withAdReportEndpoints(plist)).toEqual({ [foreign]: OTHER, [empty]: ADTO });
    expect(adReportWarnings(plist)).toHaveLength(1);
    expect(adReportWarnings(plist)[0]).toContain(foreign);
    expect(adReportWarnings(plist)[0]).not.toContain(empty);
  });

  it.each(['', ' '])('fills a key that is there with nothing in it: %j', (blank) => {
    expect(withAdReportEndpoints({ [SKAN]: blank, [AAK]: ADTO })).toEqual({ [SKAN]: ADTO, [AAK]: ADTO });
    expect(adReportWarnings({ [SKAN]: blank })).toEqual([]);
  });
});

describe('Android', () => {
  it('adds one autoVerify https filter for the hosts and one for the scheme, idempotently', () => {
    const once = withAppLinkFilters(manifest(), ['acme.adto.app', 'go.brand.app'], 'acme');
    const filters = once.manifest.application![0].activity as Record<string, unknown>[];
    const added = (filters[0]['intent-filter'] as Record<string, unknown>[]).slice(2);
    expect(added).toEqual([
      {
        $: { 'android:autoVerify': 'true' },
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        category: [
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
          { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
        ],
        data: [{ $: { 'android:scheme': 'https' } }, { $: { 'android:host': 'acme.adto.app' } }, { $: { 'android:host': 'go.brand.app' } }],
      },
      {
        $: {},
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        category: [
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
          { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
        ],
        data: [{ $: { 'android:scheme': 'acme' } }],
      },
    ]);
    expect(withAppLinkFilters(once, ['acme.adto.app', 'go.brand.app'], 'acme')).toEqual(once);
  });

  it('declares only the hosts no filter has yet, and never touches the input', () => {
    const input = manifest();
    const before = JSON.stringify(input);
    const first = withAppLinkFilters(input, ['acme.adto.app'], null);
    const second = withAppLinkFilters(first, ['acme.adto.app', 'go.brand.app'], null);
    const filters = (second.manifest.application![0].activity as Record<string, unknown>[])[0]['intent-filter'] as {
      data: { $: Record<string, string> }[];
    }[];
    expect(filters.slice(2).map((f) => f.data.map((d) => d.$['android:host'] ?? d.$['android:scheme']))).toEqual([
      ['https', 'acme.adto.app'],
      ['https', 'go.brand.app'],
    ]);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('needs a main activity', () => {
    expect(() => withAppLinkFilters({ manifest: { application: [{}] } }, ['acme.adto.app'], null)).toThrow('no main activity');
  });
});
