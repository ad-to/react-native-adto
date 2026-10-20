import { resolveProps, withAppLinkFilters, withAssociatedDomains, withUrlScheme } from '../setup';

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
    expect(resolveProps({ username: 'acme', scheme: 'acme' })).toEqual({ hosts: ['acme.dectog.com'], scheme: 'acme' });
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
    });
    expect(resolveProps({ username: 'acme', scheme: 'MyApp://' }).scheme).toBe('myapp');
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
    [{ username: 'acme', apiKey: 'dtg_pub_x' }, 'unknown option "apiKey"'],
  ])('refuse %j', (props, message) => {
    expect(() => resolveProps(props)).toThrow(message);
  });
});

describe('iOS', () => {
  it('adds applinks entries and keeps the existing ones, idempotently', () => {
    const once = withAssociatedDomains({ 'com.apple.developer.associated-domains': ['webcredentials:example.com'] }, [
      'acme.dectog.com',
      'go.brand.app',
    ]);
    expect(once['com.apple.developer.associated-domains']).toEqual([
      'webcredentials:example.com',
      'applinks:acme.dectog.com',
      'applinks:go.brand.app',
    ]);
    expect(withAssociatedDomains(once, ['acme.dectog.com', 'go.brand.app'])).toEqual(once);
  });

  it('adds the URL scheme once', () => {
    const plist = { CFBundleURLTypes: [{ CFBundleURLSchemes: ['exp+example'] }] };
    const once = withUrlScheme(plist, 'acme');
    expect(once.CFBundleURLTypes).toEqual([{ CFBundleURLSchemes: ['exp+example'] }, { CFBundleURLSchemes: ['acme'] }]);
    expect(withUrlScheme(once, 'acme')).toEqual(once);
    expect(withUrlScheme(plist, null)).toBe(plist);
  });
});

describe('Android', () => {
  it('adds one autoVerify https filter for the hosts and one for the scheme, idempotently', () => {
    const once = withAppLinkFilters(manifest(), ['acme.dectog.com', 'go.brand.app'], 'acme');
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
        data: [
          { $: { 'android:scheme': 'https' } },
          { $: { 'android:host': 'acme.dectog.com' } },
          { $: { 'android:host': 'go.brand.app' } },
        ],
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
    expect(withAppLinkFilters(once, ['acme.dectog.com', 'go.brand.app'], 'acme')).toEqual(once);
  });

  it('declares only the hosts no filter has yet, and never touches the input', () => {
    const input = manifest();
    const before = JSON.stringify(input);
    const first = withAppLinkFilters(input, ['acme.dectog.com'], null);
    const second = withAppLinkFilters(first, ['acme.dectog.com', 'go.brand.app'], null);
    const filters = (second.manifest.application![0].activity as Record<string, unknown>[])[0]['intent-filter'] as {
      data: { $: Record<string, string> }[];
    }[];
    expect(filters.slice(2).map((f) => f.data.map((d) => d.$['android:host'] ?? d.$['android:scheme']))).toEqual([
      ['https', 'acme.dectog.com'],
      ['https', 'go.brand.app'],
    ]);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('needs a main activity', () => {
    expect(() => withAppLinkFilters({ manifest: { application: [{}] } }, ['acme.dectog.com'], null)).toThrow('no main activity');
  });
});
