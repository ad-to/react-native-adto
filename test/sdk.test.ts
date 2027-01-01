import { createHash, createHmac } from 'crypto';
import type { AdtoSdk } from '../src/Adto';
import { AdtoError } from '../src/errors';
import type { AdtoGender, AdtoSignInMethod } from '../src/index';
import type { AdtoLinkClick } from '../src/models/click';
import type { AdtoAppInstallResponse } from '../src/models/install';
import { INSTALL_FILE } from '../src/internal/installState';
import { setNativeModuleForTest } from '../src/internal/native';
import { SDK_VERSION } from '../src/version';
import { config, Harness, wire } from './harness';

let h: Harness;
let sdk: AdtoSdk;

beforeEach(() => {
  h = new Harness();
  sdk = h.sdk();
});
afterEach(async () => {
  await sdk.dispose().catch(() => undefined);
  setNativeModuleForTest(null);
});

describe('the first launch', () => {
  it('registers the install once, signed and identified, and emits the verdict', async () => {
    const verdicts: AdtoAppInstallResponse[] = [];
    sdk.onAppInstalled((v) => verdicts.push(v));
    await sdk.initialize(config);
    await h.settle();
    const installs = h.requests.filter((r) => r.path === '/api/v1/app-installs');
    expect(installs).toHaveLength(1);
    const r = installs[0];
    expect(r.headers['x-adto-sdk']).toBe(`react-native-adto/${SDK_VERSION}`);
    expect(r.headers.authorization).toBe(`Bearer ${config.apiKey}`);
    // The signature verifies like the worker's verifySdkSignature.
    const ts = r.headers['x-adto-timestamp'];
    const mac = createHmac('sha256', config.apiKey)
      .update(`${ts}.${createHash('sha256').update(r.body).digest('hex')}`)
      .digest('hex');
    expect(r.headers['x-adto-signature']).toBe(`v1=${mac}`);
    const body = JSON.parse(r.body);
    expect(body).toMatchObject({
      app_platform: 'react_native',
      app_version: '1.0.0',
      os: 'android',
      os_version: '16',
      language: 'en_US',
      device_id: 'android-id-1',
      device_model: 'Pixel 9',
      screen_width: '1080',
      screen_height: '2424',
      screen_density: '2.625',
      connectivity_type: 'wifi',
      package_name: 'app.adto.harness',
      attempt: 1,
      referrer_status: 'organic',
      install_state: 'install',
    });
    expect(body.install_attempt_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.metadata).toMatchObject({ react_native_adto_version: SDK_VERSION, logged_via: 'react_native_sdk_auto' });
    expect(verdicts).toHaveLength(1);
    expect(sdk.currentAppInstall?.matched).toBe(false);
  });

  it('a later launch does not register again', async () => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.dispose();
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    expect(h.requests.filter((r) => r.path === '/api/v1/app-installs')).toHaveLength(1);
  });

  it('a 503 is retried in the same process with the same attempt id', async () => {
    h.responses['/api/v1/app-installs'] = [
      { status: 503, body: '', headers: { 'retry-after': '0' } },
      { body: wire('install-verdict-matched') },
    ];
    await sdk.initialize(config);
    await h.settle();
    const bodies = h.bodies('/api/v1/app-installs');
    expect(bodies).toHaveLength(2);
    expect(bodies[0].install_attempt_id).toBe(bodies[1].install_attempt_id);
    expect(sdk.currentAppInstall?.matched).toBe(true);
  });

  it('a 400 waits for the next launch, which retries with the same attempt id', async () => {
    h.responses['/api/v1/app-installs'] = { status: 400, body: '{"error":{"code":"invalid_request","message":"bad","request_id":"r"}}' };
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/app-installs')).toHaveLength(1);
    await sdk.dispose();
    h.responses['/api/v1/app-installs'] = { body: wire('install-verdict-organic') };
    // Past the pending-claim window of the first launch.
    const later = Date.now() + 10 * 60_000;
    const spy = jest.spyOn(Date, 'now').mockReturnValue(later);
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    spy.mockRestore();
    const bodies = h.bodies('/api/v1/app-installs');
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ attempt: 2, install_attempt_id: bodies[0].install_attempt_id });
  });
});

describe('links that open the app', () => {
  it('a tapped link is reported as a click and an open, with its adto_* and utm_* values only', async () => {
    h.initialLink = 'https://demo.adto.app/spring?adto_campaign=chat&utm_source=mail&email=ana%40example.com#top';
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    await sdk.initialize(config);
    await h.settle();
    expect(h.paths).toEqual(expect.arrayContaining(['POST /api/v1/clicks', 'POST /api/v1/app-opens', 'GET /api/v1/resolve/demo/spring']));
    const click = h.requests.find((r) => r.path === '/api/v1/clicks')!;
    const body = JSON.parse(click.body);
    expect(body).toMatchObject({
      slug: 'spring',
      is_mobile_app: true,
      platform: 'android',
      link_params: { adto_campaign: 'chat' },
      utm_source: 'mail',
      language: 'en_US',
    });
    expect(click.body).not.toContain('email');
    expect(click.body).not.toContain('example.com');
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({ slug: 'spring', username: 'demo', inApp: false });
    expect(clicks[0].clickParams?.campaign).toBe('chat');
    expect(clicks[0].queryParameters.email).toBe('ana@example.com');
    expect(clicks[0].linkResolution?.slug).toBe('spring');
  });

  it('a cold-start link the url event delivers before getInitialURL answers is one open', async () => {
    const link = 'https://demo.adto.app/spring';
    h.initialLink = link;
    let delivered = false;
    // The url listener is attached; the initial URL has not been read yet.
    h.native.getLaunchInfo = async () => {
      if (!delivered) {
        delivered = true;
        h.open(link);
      }
      return { fromHistory: false, hasIntentData: true };
    };
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/clicks')).toHaveLength(1);
    expect(h.bodies('/api/v1/app-opens')).toHaveLength(1);
    expect(clicks).toHaveLength(1);
    expect(await sdk.getInitialLink()).toBe(clicks[0]);
  });

  it('the cold-start link is processed once, however often it arrives', async () => {
    h.initialLink = 'https://demo.adto.app/spring';
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    await sdk.initialize(config);
    h.open('https://demo.adto.app/spring');
    const initial = await sdk.getInitialLink();
    await h.settle();
    expect(initial?.slug).toBe('spring');
    expect(clicks).toHaveLength(1);
    expect(h.paths.filter((p) => p === 'POST /api/v1/clicks')).toHaveLength(1);
  });

  it('a relaunch from recents replays nothing (Android)', async () => {
    h.initialLink = 'https://demo.adto.app/spring';
    h.native.getLaunchInfo = async () => ({ fromHistory: true, hasIntentData: true });
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    await sdk.initialize(config);
    await h.settle();
    expect(clicks).toHaveLength(0);
    expect(await sdk.getInitialLink()).toBeNull();
    expect(h.paths).not.toContain('POST /api/v1/clicks');
  });

  it('an auth callback is neither reported nor emitted', async () => {
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    await sdk.initialize(config);
    h.open('fb1234567890://authorize/#access_token=secret');
    await h.settle();
    expect(clicks).toHaveLength(0);
    expect(h.requests.some((r) => r.body.includes('secret'))).toBe(false);
  });

  it('a custom-scheme link is named by adto_l; an app route is not a link', async () => {
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    await sdk.initialize(config);
    h.open('myapp://products/42?adto_click=abc12345&adto_l=demo/welcome');
    await h.settle();
    expect(clicks[0]).toMatchObject({ slug: 'welcome', username: 'demo' });
    expect(JSON.parse(h.requests.find((r) => r.path === '/api/v1/clicks')!.body).click_id).toBe('abc12345');
    h.open('myapp://products/43');
    await h.settle();
    expect(clicks[1]).toMatchObject({ slug: 'unknown', error: expect.objectContaining({ type: 'linkResolution' }) });
  });

  it('a custom-domain link before the server named the account still counts', async () => {
    h.initialLink = 'https://go.acme.app/spring';
    await sdk.initialize({ ...config, linkDomains: ['go.acme.app'] });
    await h.settle();
    expect(h.paths).toEqual(expect.arrayContaining(['POST /api/v1/clicks', 'POST /api/v1/app-opens']));
    expect(h.paths.some((p) => p.includes('/resolve/'))).toBe(false);
  });

  it('with the server settings, a custom-domain link resolves on the account', async () => {
    h.responses['/api/v1/sdk-config'] = { body: wire('sdk-config') };
    h.initialLink = 'https://go.acme.app/spring';
    await sdk.initialize(config);
    await h.settle();
    expect(h.paths).toContain('GET /api/v1/resolve/acme/spring');
  });

  it('handleUrl routes an in-app link once, as an open and not a click', async () => {
    await sdk.initialize(config);
    await h.settle();
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    const click = await sdk.handleUrl('https://demo.adto.app/spring?utm_source=chat');
    const again = await sdk.handleUrl('https://demo.adto.app/spring?utm_source=chat');
    await h.settle();
    expect(click).toMatchObject({ slug: 'spring', inApp: true });
    expect(again?.slug).toBe('spring');
    expect(clicks).toHaveLength(1);
    expect(h.paths).toContain('POST /api/v1/app-opens');
    expect(h.paths).not.toContain('POST /api/v1/clicks');
    expect(await sdk.handleUrl('https://example.com/article')).toBeNull();
    expect(await sdk.handleUrl('not a url')).toBeNull();
  });

  it('an in-app link on a later launch sends the device id with the open', async () => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.dispose();
    h.requests = [];
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    // No click is logged for an in-app link, so nothing else reads the id first.
    await sdk.handleUrl('https://demo.adto.app/spring');
    await h.settle();
    expect(h.paths).not.toContain('POST /api/v1/app-installs');
    const opens = h.bodies('/api/v1/app-opens');
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({ device_id: 'android-id-1', install_id: '00000002-0000-4000-8000-000000000000' });
  });

  it('an open on a later launch carries no device id when the device tier is off', async () => {
    await sdk.initialize({ ...config, collect: [] });
    await h.settle();
    await sdk.dispose();
    h.requests = [];
    sdk = h.sdk();
    await sdk.initialize({ ...config, collect: [] });
    await h.settle();
    await sdk.handleUrl('https://demo.adto.app/spring');
    await h.settle();
    const opens = h.bodies('/api/v1/app-opens');
    expect(opens).toHaveLength(1);
    expect(opens[0]).not.toHaveProperty('device_id');
  });
});

describe('events', () => {
  it('ride the queue with the customer, the session and the open that preceded them', async () => {
    h.initialLink = 'https://demo.adto.app/spring';
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', email: 'a@b.c' });
    await sdk.identify({ customerId: 'u-1', email: 'a@b.c' }); // unchanged: skipped
    await sdk.trackEvent('cart_viewed', { items: 2 });
    await sdk.trackConversion({
      revenue: 4.99,
      currency: 'EUR',
      transactionId: 'T1',
      originalTransactionId: 'T0',
      store: 'app_store',
      purchaseType: 'subscription',
      transactionType: 'refund',
    });
    await sdk.flush();
    await h.settle();
    const events = h.events();
    expect(events.map((e) => e.type)).toEqual(['identify', 'custom', 'conversion']);
    for (const e of events) {
      expect(e).toMatchObject({ customer_id: 'u-1', open_slug: 'spring', session_id: events[0].session_id });
      expect(String(e.client_timestamp)).toMatch(/Z$/);
      expect(String(e.client_event_id)).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(events[2]).toMatchObject({
      event_name: 'refund',
      revenue: 4.99,
      transaction_id: 'T1',
      original_transaction_id: 'T0',
      store: 'app_store',
      purchase_type: 'subscription',
      transaction_type: 'refund',
    });
    const batch = h.bodies('/api/v1/events')[0];
    expect(batch).toMatchObject({ device_id: 'android-id-1' });
    expect(batch.install_id).toBeTruthy();
  });

  it('an identify carries the gender as "f" or "m", and none without a valid one', async () => {
    await sdk.initialize(config);
    await h.settle();
    const gender: AdtoGender = 'female';
    await sdk.identify({ customerId: 'u-1', name: 'Ana', gender });
    await sdk.identify({ customerId: 'u-1', name: 'Bob', gender: 'male' });
    await sdk.identify({ customerId: 'u-1', name: 'Cleo' });
    // What a caller without TypeScript may pass: left out, like an absent one.
    await sdk.identify({ customerId: 'u-1', name: 'Dee', gender: 'other' as unknown as AdtoGender });
    await sdk.identify({ customerId: 'u-1', name: 'Eli', gender: 'F' as unknown as AdtoGender });
    await sdk.identify({ customerId: 'u-1', name: 'Fay', gender: null as unknown as AdtoGender });
    await sdk.flush();
    await h.settle();
    const events = h.events();
    expect(events.map((e) => e.name)).toEqual(['Ana', 'Bob', 'Cleo', 'Dee', 'Eli', 'Fay']);
    expect(events[0]).toMatchObject({ type: 'identify', customer_id: 'u-1', name: 'Ana', gender: 'f' });
    expect(events[1]).toMatchObject({ name: 'Bob', gender: 'm' });
    for (const e of events.slice(2)) expect(e).not.toHaveProperty('gender');
  });

  it('the gender is kept with the last identify: a relaunch skips the same one, sends another gender, and logout forgets it', async () => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', gender: 'female' });
    await sdk.dispose(); // flushes
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', gender: 'female' }); // the same as the last one: skipped
    await sdk.identify({ customerId: 'u-1', gender: 'male' });
    await sdk.logout();
    await sdk.identify({ customerId: 'u-1', gender: 'male' }); // the same as before logout: sent, since logout forgot it
    await sdk.flush();
    await h.settle();
    expect(h.events().map((e) => e.gender)).toEqual(['f', 'm', 'm']);
  });

  it('an identify stored before gender existed still matches the same call without one', async () => {
    // How 1.1.0 stored the last identify: four fields, no gender.
    h.files.files.set(
      '.adto_sdk_state.json',
      JSON.stringify({ customer_id: 'u-1', last_identify: JSON.stringify(['u-1', 'Ana', 'ana@example.com', null]) }),
    );
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', name: 'Ana', email: 'ana@example.com' }); // unchanged after the upgrade: skipped
    await sdk.identify({ customerId: 'u-1', name: 'Ana', email: 'ana@example.com', gender: 'female' });
    await sdk.flush();
    await h.settle();
    const identifies = h.events().filter((e) => e.type === 'identify');
    expect(identifies).toHaveLength(1);
    expect(identifies[0]).toMatchObject({ name: 'Ana', gender: 'f' });
  });

  it('an identify carries every sign-in method, and an unknown one is not sent', async () => {
    const methods: AdtoSignInMethod[] = ['email', 'google', 'apple', 'facebook', 'github', 'phone', 'guest', 'other'];
    await sdk.initialize(config);
    await h.settle();
    for (const signInMethod of methods) await sdk.identify({ customerId: 'u-1', signInMethod });
    await sdk.identify({ customerId: 'u-1', signInMethod: 'unknown' });
    await sdk.flush();
    await h.settle();
    const events = h.events();
    expect(events.map((e) => e.sign_in_method)).toEqual([...methods, undefined]);
    expect(events[methods.length]).not.toHaveProperty('sign_in_method');
  });

  it('a sign-in method outside the list is unknown: logged in debug, never thrown, not sent', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await sdk.initialize({ ...config, enableDebugLogging: true });
      await h.settle();
      const lines = () => log.mock.calls.filter(([m]) => String(m).includes('signInMethod')).length;
      // What a caller without TypeScript may pass, a value String() throws on included.
      const wrong: unknown[] = ['Google', 'twitter', '', 7, {}, ['google'], Object.create(null), Symbol('google')];
      for (const [i, value] of wrong.entries()) {
        await sdk.identify({ customerId: 'u-1', name: `n${i}`, signInMethod: value as AdtoSignInMethod });
        expect(lines()).toBe(i + 1);
      }
      // Absent and unknown are no mistakes: not logged.
      await sdk.identify({ customerId: 'u-1', name: 'null', signInMethod: null as unknown as AdtoSignInMethod });
      await sdk.identify({ customerId: 'u-1', name: 'unknown', signInMethod: 'unknown' });
      await sdk.identify({ customerId: 'u-1', name: 'absent' });
      expect(lines()).toBe(wrong.length);
      await sdk.flush();
      await h.settle();
      expect(h.events()).toHaveLength(wrong.length + 3);
      for (const e of h.events()) expect(e).not.toHaveProperty('sign_in_method');
    } finally {
      log.mockRestore();
    }
  });

  it('an identify without a sign-in method stores the key earlier versions stored', async () => {
    const stored = () => JSON.parse(h.files.files.get('.adto_sdk_state.json')!).last_identify;
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', name: 'Ana' });
    expect(stored()).toBe('["u-1","Ana",null,null]');
    await sdk.identify({ customerId: 'u-1', name: 'Ana', signInMethod: 'unknown' }); // the same call: skipped
    await sdk.identify({ customerId: 'u-1', name: 'Ana', gender: 'female' });
    expect(stored()).toBe('["u-1","Ana",null,null,"female"]');
    await sdk.flush();
    await h.settle();
    expect(h.events()).toHaveLength(2);
  });

  it.each([
    ['without a gender', ['u-1', 'Ana', null, null], undefined],
    ['with a gender', ['u-1', 'Ana', null, null, 'female'], 'female' as const],
  ])('an identify stored before sign-in methods, %s, is not sent again; one with a method is', async (_, key, gender) => {
    h.files.files.set('.adto_sdk_state.json', JSON.stringify({ customer_id: 'u-1', last_identify: JSON.stringify(key) }));
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', name: 'Ana', gender });
    await sdk.flush();
    await h.settle();
    expect(h.events()).toEqual([]);
    await sdk.identify({ customerId: 'u-1', name: 'Ana', gender, signInMethod: 'apple' });
    await sdk.flush();
    await h.settle();
    expect(h.events().map((e) => e.sign_in_method)).toEqual(['apple']);
  });

  it('a changed sign-in method is sent, a repeated one is skipped, over a relaunch too, and logout forgets it', async () => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', signInMethod: 'google' });
    await sdk.identify({ customerId: 'u-1', signInMethod: 'google' }); // skipped
    await sdk.identify({ customerId: 'u-1', signInMethod: 'apple' });
    await sdk.identify({ customerId: 'u-1', signInMethod: 'google' });
    await sdk.identify({ customerId: 'u-1', signInMethod: 'google', gender: 'male' });
    await sdk.dispose(); // flushes
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', signInMethod: 'google', gender: 'male' }); // skipped
    await sdk.logout();
    await sdk.identify({ customerId: 'u-1', signInMethod: 'google', gender: 'male' });
    await sdk.flush();
    await h.settle();
    expect(h.events().map((e) => [e.sign_in_method, e.gender])).toEqual([
      ['google', undefined],
      ['apple', undefined],
      ['google', undefined],
      ['google', 'm'],
      ['google', 'm'],
    ]);
  });

  it('an identify that failed to send keeps its sign-in method over a restart', async () => {
    h.responses['/api/v1/events'] = { status: 503, body: '{}' };
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'u-1', signInMethod: 'phone' });
    await sdk.flush();
    await h.settle();
    const [refused] = h.events();
    expect(refused.sign_in_method).toBe('phone');
    await sdk.dispose();

    delete h.responses['/api/v1/events'];
    h.requests = [];
    sdk = h.sdk();
    await sdk.initialize(config);
    await sdk.flush();
    await h.settle();
    expect(h.events()).toHaveLength(1);
    expect(h.events()[0]).toMatchObject({ sign_in_method: 'phone', client_event_id: refused.client_event_id });
  });

  it('screen views carry the previous screen and only primitive params', async () => {
    await sdk.initialize(config);
    await sdk.trackScreenView('home');
    await sdk.trackScreenView('  ');
    await sdk.trackScreenView('product', { id: 42, promo: true, label: 'x'.repeat(300), nested: { a: 1 }, nil: null, ratio: Number.NaN });
    await sdk.flush();
    await h.settle();
    const events = h.events();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'screen_view', event_name: 'home' });
    expect(events[0].metadata).toBeUndefined();
    expect(events[1]).toMatchObject({
      event_name: 'product',
      metadata: { previous_screen: 'home', params: { id: 42, promo: true, label: 'x'.repeat(256) } },
    });
  });

  it('a link with a malformed adto_click opens the app without it, and later events still go', async () => {
    h.initialLink = 'https://demo.adto.app/spring?adto_click=bad';
    await sdk.initialize(config);
    await h.settle();
    await sdk.trackEvent('checkout');
    await sdk.flush();
    await h.settle();
    expect(h.bodies('/api/v1/app-opens').at(-1)).not.toHaveProperty('click_id');
    const [event] = h.events();
    expect(event).toMatchObject({ open_slug: 'spring' });
    expect(event).not.toHaveProperty('open_click_id');
  });

  it('an open the server refused leaves the earlier open on later events', async () => {
    h.initialLink = 'https://demo.adto.app/spring';
    h.answer = async (sent) =>
      sent.path === '/api/v1/app-opens' && JSON.parse(sent.body).slug === 'paused'
        ? { status: 410, body: '{"error":{"code":"link_paused","message":"This link is paused","request_id":"r"}}' }
        : undefined;
    await sdk.initialize(config);
    await h.settle();
    await sdk.handleUrl('https://demo.adto.app/paused');
    await h.settle();
    await sdk.trackEvent('checkout');
    await sdk.flush();
    await h.settle();
    expect(h.events().at(-1)).toMatchObject({ open_slug: 'spring' });
  });

  it('an install the server lost is registered again with recovered_from', async () => {
    await sdk.initialize(config);
    await h.settle();
    const lost = sdk.currentAppInstall!.installId;
    h.responses['/api/v1/events'] = {
      body: JSON.stringify({ accepted: 1, duplicates: 0, rejected: [], code: 'install_not_found', action: 'reregister' }),
    };
    await sdk.trackEvent('after_restore');
    await sdk.flush();
    await h.settle(40);
    const installs = h.bodies('/api/v1/app-installs');
    expect(installs).toHaveLength(2);
    expect(installs[1]).toMatchObject({ recovered_from: lost, install_state: 'reinstall' });
    expect(installs[1].install_attempt_id).not.toBe(installs[0].install_attempt_id);
  });

  it('a failed send is not followed by a request for every new event', async () => {
    await sdk.initialize(config);
    await h.settle();
    h.responses['/api/v1/events'] = { status: 503, body: '' };
    const requests = () => h.bodies('/api/v1/events').length;
    const before = requests();
    for (let i = 0; i < 60; i++) {
      await sdk.trackEvent('opened_cart');
      await h.settle();
    }
    expect(requests() - before).toBe(1);

    delete h.responses['/api/v1/events'];
    await sdk.flush();
    expect(requests() - before).toBe(2);
  });

  it.each([200, 403, 422])("an answer %i that is not AdTo's, such as a sign-in page, takes no event and drops none", async (status) => {
    await sdk.initialize(config);
    await h.settle();
    h.responses['/api/v1/events'] = { status, body: '<html>Sign in</html>', elsewhere: true };
    await sdk.trackEvent('opened_cart');
    await sdk.flush();
    await h.settle();
    expect(h.bodies('/api/v1/events')).toHaveLength(1);

    delete h.responses['/api/v1/events'];
    await sdk.flush();
    await h.settle();
    expect(h.events().map((e) => e.event_name)).toEqual(['opened_cart', 'opened_cart']);
    await sdk.flush();
    expect(h.bodies('/api/v1/events')).toHaveLength(2); // AdTo has it now
  });

  it('a malformed batch is dropped, a 503 kept', async () => {
    await sdk.initialize(config);
    await h.settle();
    h.responses['/api/v1/events'] = { status: 503, body: '' };
    await sdk.trackEvent('a');
    await sdk.flush();
    h.responses['/api/v1/events'] = { status: 422, body: '{"error":{"code":"invalid_request","message":"bad","request_id":"r"}}' };
    await sdk.flush();
    h.responses['/api/v1/events'] = { body: '{"accepted":1}' };
    const before = h.bodies('/api/v1/events').length;
    await sdk.flush();
    expect(h.bodies('/api/v1/events')).toHaveLength(before); // nothing left to send
  });
});

describe('a link nobody was listening for yet', () => {
  const launch = 'https://demo.adto.app/spring';
  const later = 'https://demo.adto.app/summer';
  let now: number;
  let clicks: AdtoLinkClick[];
  const record = (into: AdtoLinkClick[] = clicks) => sdk.onLinkClick((c) => into.push(c));
  const slugs = (of: AdtoLinkClick[] = clicks) => of.map((c) => c.slug);
  /** Opened by [launch], initialized, with no listener. */
  const launched = async () => {
    h.initialLink = launch;
    await sdk.initialize(config);
    await h.settle();
  };

  /** Delay only the first resolution, so another tap can finish before it. */
  const delaySpring = () => {
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    h.answer = async (sent) => {
      if (sent.path === '/api/v1/resolve/demo/spring') {
        h.answer = null;
        await slow;
      }
      return undefined;
    };
    return answer;
  };

  const delayLaunchRead = async () => {
    const env = h.environment();
    sdk = h.sdk({ environment: () => env });
    let finish!: (url: string) => void;
    env.linking!.getInitialURL = () => new Promise((resolve) => (finish = resolve));
    const initialized = sdk.initialize(config);
    await h.settle();
    return { finish, initialized };
  };

  beforeEach(() => {
    now = Date.now();
    h.clock = () => now;
    clicks = [];
  });

  it('the first listener gets the launch link once, after onLinkClick returns', async () => {
    await launched();
    record();
    expect(clicks).toHaveLength(0);
    await h.settle();
    expect(slugs()).toEqual(['spring']);
    expect(h.bodies('/api/v1/clicks')).toHaveLength(1);
  });

  it('a second listener does not get it, added with the first or after it', async () => {
    await launched();
    record();
    const second: AdtoLinkClick[] = [];
    record(second);
    await h.settle();
    const third: AdtoLinkClick[] = [];
    record(third);
    await h.settle();
    expect(slugs()).toEqual(['spring']);
    expect(second).toHaveLength(0);
    expect(third).toHaveLength(0);
  });

  it('a listener subscribed before initialize gets it once, and nothing is kept', async () => {
    const early = record();
    await launched();
    early.remove();
    const second: AdtoLinkClick[] = [];
    record(second);
    await h.settle();
    expect(slugs()).toEqual(['spring']);
    expect(second).toHaveLength(0);
  });

  it('can be delivered just before 60 seconds from when it was held', async () => {
    const answer = delaySpring();
    h.initialLink = launch;
    const initialized = sdk.initialize(config);
    await h.settle();
    now += 5_000;
    answer();
    await initialized;
    now += 59_999;
    record();
    await h.settle();
    expect(slugs()).toEqual(['spring']);
  });

  it('expires at exactly 60 seconds', async () => {
    await launched();
    now += 60_000;
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('checks expiry again when the delivery microtask runs', async () => {
    await launched();
    now += 59_999;
    record();
    now++;
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('is dropped after 60 seconds', async () => {
    await launched();
    now += 60_001;
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('is not delivered again after getInitialLink returned it', async () => {
    await launched();
    expect((await sdk.getInitialLink())?.slug).toBe('spring');
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('a later link replaces it', async () => {
    await launched();
    h.open(later);
    await h.settle();
    expect((await sdk.getInitialLink())?.slug).toBe('spring');
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
  });

  it('a later link stays when the launch link finishes resolving after it', async () => {
    const answer = delaySpring();
    h.initialLink = launch;
    const initialized = sdk.initialize(config);
    await h.settle();
    h.open(later);
    await h.settle();
    answer();
    await initialized;
    await h.settle();
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
  });

  it('orders the launch before a tap that arrives while the platform is reading the launch URL', async () => {
    const { finish, initialized } = await delayLaunchRead();
    h.open(later);
    await h.settle();
    finish(launch);
    await initialized;
    await h.settle();
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
  });

  it('keeps the newer of two taps for a listener that comes after both', async () => {
    await sdk.initialize(config);
    const answer = delaySpring();
    const early = record();
    h.open(launch);
    h.open(later);
    await h.settle();
    early.remove();
    answer();
    await h.settle();
    expect(clicks).toHaveLength(0);
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
  });

  it('gives a listener both taps in the order they arrived, though the first resolves last', async () => {
    record();
    await sdk.initialize(config);
    const answer = delaySpring();
    h.open(launch);
    h.open(later);
    await h.settle();
    expect(clicks).toHaveLength(0);
    answer();
    await h.settle();
    expect(slugs()).toEqual(['spring', 'summer']);
  });

  it('gives an in-app tap to listeners after a slower link that arrived before it', async () => {
    record();
    await sdk.initialize(config);
    const answer = delaySpring();
    h.open(launch);
    expect((await sdk.handleUrl(later))?.slug).toBe('summer');
    expect(clicks).toHaveLength(0);
    answer();
    await h.settle();
    expect(slugs()).toEqual(['spring', 'summer']);
  });

  /** A launch URL read that answers only after the SDK stopped waiting for it. */
  const lateLaunchRead = async (listen = () => {}) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    const { finish, initialized } = await delayLaunchRead();
    listen();
    h.open(later);
    await jest.advanceTimersByTimeAsync(1500);
    await initialized;
    await h.settle();
    return async () => {
      finish(launch);
      await h.settle();
    };
  };

  it('a launch URL read that does not answer holds back neither the start nor other links', async () => {
    const answer = await lateLaunchRead(() => record());
    expect(slugs()).toEqual(['summer']);
    await answer();
    expect(slugs()).toEqual(['summer', 'spring']);
    jest.useRealTimers();
  });

  it('a launch link read too late does not replace a newer tap that is held', async () => {
    const answer = await lateLaunchRead();
    await answer();
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
    jest.useRealTimers();
  });

  it('does not hold a late launch link after the newer held tap was consumed', async () => {
    const answer = await lateLaunchRead();
    const first = record();
    await h.settle();
    first.remove();
    await answer();
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
    jest.useRealTimers();
  });

  it('a pending launch read cannot consume a newer tap on the same URL', async () => {
    const answer = delaySpring();
    h.initialLink = launch;
    const initialized = sdk.initialize(config);
    await h.settle();
    const read = sdk.getInitialLink();
    await h.settle();
    now += 11_000;
    h.open(launch);
    await h.settle();
    answer();
    await initialized;
    const initial = await read;
    expect(initial?.receivedAt.getTime()).toBe(now - 11_000);
    record();
    await h.settle();
    expect(slugs()).toEqual(['spring']);
    expect(clicks[0].receivedAt.getTime()).toBe(now);
    expect(await sdk.getInitialLink()).toBe(clicks[0]);
  });

  it('getInitialLink consumes the latest tap on the launch URL when it returns that tap', async () => {
    await launched();
    now += 11_000;
    h.open(launch);
    await h.settle();
    expect((await sdk.getInitialLink())?.receivedAt.getTime()).toBe(now);
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('handleUrl returns the click without holding it and clears an older held link', async () => {
    await launched();
    expect((await sdk.handleUrl(later))?.slug).toBe('summer');
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('a tap that resolves after a newer handleUrl return is not held', async () => {
    await sdk.initialize(config);
    const answer = delaySpring();
    h.open(launch);
    await sdk.handleUrl(later);
    answer();
    await h.settle();
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('a slow handleUrl leaves a newer held tap alone', async () => {
    await sdk.initialize(config);
    const answer = delaySpring();
    const inApp = sdk.handleUrl(launch);
    h.open(later);
    await h.settle();
    answer();
    expect((await inApp)?.slug).toBe('spring');
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
  });

  it('handleUrl returning an already held click consumes that click', async () => {
    await launched();
    expect((await sdk.handleUrl(launch))?.slug).toBe('spring');
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('removing and re-adding the same callback cannot reclaim its cancelled replay', async () => {
    await launched();
    const a = jest.fn();
    sdk.onLinkClick(a).remove();
    record();
    sdk.onLinkClick(a);
    await h.settle();
    expect(a).not.toHaveBeenCalled();
    expect(slugs()).toEqual(['spring']);
  });

  it('a listener removed before delivery leaves it for the next one, still for 60 seconds', async () => {
    await launched();
    record().remove();
    await h.settle();
    expect(clicks).toHaveLength(0);
    const next: AdtoLinkClick[] = [];
    record(next);
    await h.settle();
    expect(slugs(next)).toEqual(['spring']);
  });

  it('a listener removed before delivery does not restart the 60 seconds', async () => {
    await launched();
    now += 40_000;
    record().remove();
    await h.settle();
    now += 20_001;
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('is dropped once a newer link reached a listener', async () => {
    await launched();
    const removed = record();
    const second: AdtoLinkClick[] = [];
    const listening = record(second);
    removed.remove();
    await h.settle();
    h.open(later);
    await h.settle();
    listening.remove();
    record();
    await h.settle();
    expect(slugs(second)).toEqual(['summer']);
    expect(clicks).toHaveLength(0);
  });

  it('a skipped repeat is not kept', async () => {
    const early = record();
    await launched();
    early.remove();
    h.open(launch);
    await h.settle();
    const second: AdtoLinkClick[] = [];
    record(second);
    await h.settle();
    expect(second).toHaveLength(0);
  });

  it('an error is not kept and does not replace a link', async () => {
    await launched();
    h.open('myapp://products/43');
    await h.settle();
    record();
    await h.settle();
    expect(slugs()).toEqual(['spring']);
  });

  it('a sensitive URL cannot replace a held link', async () => {
    await launched();
    h.open('fb1234567890://authorize/#access_token=secret');
    await h.settle();
    record();
    await h.settle();
    expect(slugs()).toEqual(['spring']);
  });

  it('does not hold an Android launch from history', async () => {
    h.native.getLaunchInfo = async () => ({ fromHistory: true, hasIntentData: true });
    await launched();
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('replaying parked reports does not replace a newer held click', async () => {
    h.initialLink = launch;
    await sdk.initialize({ ...config, enabled: false });
    h.open(later);
    await h.settle();
    await sdk.setEnabled(true);
    await h.settle(40);
    record();
    await h.settle();
    expect(slugs()).toEqual(['summer']);
    expect(h.bodies('/api/v1/clicks')).toHaveLength(2);
  });

  it('with collection off it is kept the same way, and setEnabled(true) does not deliver it again', async () => {
    h.initialLink = launch;
    await sdk.initialize({ ...config, enabled: false });
    record();
    await h.settle();
    await sdk.setEnabled(true);
    await h.settle(40);
    expect(slugs()).toEqual(['spring']);
  });

  it('dispose clears the held click itself', async () => {
    await launched();
    expect(sdk).toHaveProperty('heldClick.click.slug', 'spring');
    await sdk.dispose();
    expect(sdk).toHaveProperty('heldClick', null);
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('a link still resolving at dispose cannot reach a new listener', async () => {
    await sdk.initialize(config);
    const answer = delaySpring();
    h.open(launch);
    await h.settle();
    await sdk.dispose();
    record();
    answer();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('disposal during the platform launch read invalidates the pending link', async () => {
    const { finish, initialized } = await delayLaunchRead();
    await sdk.dispose();
    record();
    finish(launch);
    await initialized;
    await h.settle();
    expect(clicks).toHaveLength(0);
  });

  it('dispose cancels an in-flight handleUrl return and emission', async () => {
    await sdk.initialize(config);
    const answer = delaySpring();
    const inApp = sdk.handleUrl(launch);
    await sdk.dispose();
    record();
    answer();
    expect(await inApp).toBeNull();
    expect(clicks).toHaveLength(0);
  });

  it('dispose cancels a launch read sharing a pending resolution', async () => {
    const answer = delaySpring();
    h.initialLink = launch;
    const initialized = sdk.initialize(config);
    await h.settle();
    const read = sdk.getInitialLink();
    await h.settle();
    await sdk.dispose();
    answer();
    await initialized;
    expect(await read).toBeNull();
  });

  it('a link still resolving at dispose is not kept', async () => {
    await sdk.initialize(config);
    const answer = delaySpring();
    h.open(launch);
    await h.settle();
    await sdk.dispose();
    answer();
    await h.settle();
    record();
    await h.settle();
    expect(clicks).toHaveLength(0);
  });
});

describe('consent mode', () => {
  const waiting = { ...config, enabled: false };

  it('an identify with a gender made while collection is off goes with the held events once it is on', async () => {
    await sdk.initialize(waiting);
    await sdk.identify({ customerId: 'u-1', gender: 'male' });
    await h.settle();
    expect(h.paths).toEqual([]);
    await sdk.setEnabled(true);
    await sdk.flush();
    await h.settle(40);
    const identifies = h.events().filter((e) => e.type === 'identify');
    expect(identifies).toHaveLength(1);
    expect(identifies[0]).toMatchObject({ customer_id: 'u-1', gender: 'm' });
  });

  it('identifies with a sign-in method made while collection is off wait over a restart, in order', async () => {
    await sdk.initialize(waiting);
    await sdk.identify({ customerId: 'u-1', signInMethod: 'google' });
    await sdk.identify({ customerId: 'u-1', signInMethod: 'apple' });
    await h.settle();
    await sdk.dispose();
    expect(h.paths).toEqual([]);
    sdk = h.sdk();
    await sdk.initialize(waiting);
    await sdk.setEnabled(true);
    await sdk.flush();
    await h.settle(40);
    const identifies = h.events().filter((e) => e.type === 'identify');
    expect(identifies.map((e) => e.sign_in_method)).toEqual(['google', 'apple']);
  });

  it('sends nothing until setEnabled(true), then the install, the held events and the link report', async () => {
    h.initialLink = 'https://demo.adto.app/spring';
    const clicks: AdtoLinkClick[] = [];
    sdk.onLinkClick((c) => clicks.push(c));
    await sdk.initialize(waiting);
    await sdk.trackEvent('opened_cart');
    await h.settle();
    expect(h.paths).toEqual([]);
    expect(clicks[0]).toMatchObject({ slug: 'spring', linkResolution: null });
    expect(await sdk.isEnabled()).toBe(false);

    await sdk.setEnabled(true);
    await sdk.flush();
    await h.settle(40);
    expect(h.paths).toEqual(
      expect.arrayContaining(['POST /api/v1/app-installs', 'POST /api/v1/clicks', 'POST /api/v1/app-opens', 'POST /api/v1/events']),
    );
    expect(h.events().map((e) => e.event_name)).toContain('opened_cart');
  });

  it('a revoke drops the held link report and the held events', async () => {
    h.initialLink = 'https://demo.adto.app/spring';
    await sdk.initialize(waiting);
    await sdk.trackEvent('before_revoke');
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await sdk.flush();
    await h.settle(40);
    expect(h.paths).not.toContain('POST /api/v1/clicks');
    expect(h.paths).not.toContain('POST /api/v1/app-opens');
    expect(h.paths).not.toContain('POST /api/v1/events');
  });

  it('the stored choice wins over the config on later launches', async () => {
    await sdk.initialize(waiting);
    await sdk.setEnabled(true);
    await h.settle();
    await sdk.dispose();
    sdk = h.sdk();
    await sdk.initialize(waiting);
    expect(await sdk.isEnabled()).toBe(true);
  });
});

describe('settings, diagnostics and identity', () => {
  /** What a link made in the app names on the harness, an Android phone. */
  const thisApp = { package_name: 'app.adto.harness', platform: 'android' };

  it('the first launch reads the app settings before registering', async () => {
    h.responses['/api/v1/sdk-config'] = { body: wire('sdk-config') };
    await sdk.initialize(config);
    await h.settle();
    const cfg = h.paths.indexOf('GET /api/v1/sdk-config');
    expect(cfg).toBeGreaterThanOrEqual(0);
    expect(cfg).toBeLessThan(h.paths.indexOf('POST /api/v1/app-installs'));
    expect(h.requests[cfg].query.get('package')).toBe('app.adto.harness');
    const report = await sdk.diagnostics();
    expect(report.serverConfig?.linkHosts).toEqual(['go.acme.app', 'acme.adto.app']); // as in the server's fixture
  });

  it('diagnostics warns about a key from the other environment', async () => {
    h.responses['/api/v1/sdk-config'] = { body: wire('sdk-config') };
    await sdk.initialize({ ...config, environment: 'test' });
    const report = await sdk.diagnostics();
    expect(report.warnings).toContain('This build expects a test key, but its key belongs to the live environment (acme).');
    expect(report.ok).toBe(false);
  });

  it('Android: a link host App Links did not verify', async () => {
    h.responses['/api/v1/sdk-config'] = { body: wire('sdk-config') };
    h.native.getDomainVerification = async () => ({ 'acme.adto.app': 'verified' }); // the fixture's host
    await sdk.initialize(config);
    const report = await sdk.diagnostics();
    expect(report.warnings).toEqual([
      'The dashboard has package com.example.testapp, this build is app.adto.harness.',
      'Android App Links: go.acme.app is not declared in the manifest intent filter.',
    ]);
  });

  it('Android: says where a link host App Links did not verify opens', async () => {
    h.responses['/api/v1/sdk-config'] = { body: wire('sdk-config') };
    h.native.getDomainVerification = async () => ({ 'go.acme.app': 'selected', 'acme.adto.app': 'none' });
    await sdk.initialize(config);
    const report = await sdk.diagnostics();
    expect(report.warnings.filter((w) => w.startsWith('Android App Links'))).toEqual([
      "Android App Links: go.acme.app is not verified. Its links open this app on this phone only because the user chose that in the phone's settings, unless opening supported links is turned off for the app.",
      'Android App Links: acme.adto.app is not verified, so its links open the browser.',
    ]);
  });

  it('the advertising id goes on the install; a limited one only as the flag', async () => {
    await sdk.initialize({ ...config, advertisingIdProvider: async () => ({ id: 'GAID-1' }) });
    await h.settle();
    expect(h.bodies('/api/v1/app-installs')[0]).toMatchObject({ ad_id: 'GAID-1', ad_tracking_limited: false });
  });

  it.each([
    ['of zeros', '00000000-0000-0000-0000-000000000000', undefined, true],
    ['of zeros without dashes', '0'.repeat(32), undefined, true],
    ['of zeros in blanks', ' 00000000-0000-0000-0000-000000000000\n', undefined, true],
    ['that is empty', '', undefined, true],
    ['of blanks', '  ', undefined, true],
    ['in blanks', ' IDFA-1\n', 'IDFA-1', false],
    ['that is missing', null, undefined, false],
  ])("an app's own provider gives an advertising id %s", async (_name, id, sent, limited) => {
    await sdk.initialize({ ...config, advertisingIdProvider: async () => ({ id, limited: false }) });
    await h.settle();
    const body = h.bodies('/api/v1/app-installs')[0];
    expect(body.ad_id).toBe(sent);
    expect(body.ad_tracking_limited).toBe(limited);
  });

  it('an empty collect set sends no device tier and no ping', async () => {
    await sdk.initialize({ ...config, collect: [] });
    await h.settle();
    const body = h.bodies('/api/v1/app-installs')[0];
    expect(body.device_id).toBeUndefined();
    expect(body.device_model).toBeUndefined();
    expect(body.os_version).toBe('16');
    expect(h.paths).not.toContain('POST /api/v1/device-ping');
  });

  it('a new start whose collect set leaves the device tier out sends no device id an earlier start read', async () => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.dispose();
    h.requests = [];
    await sdk.initialize({ ...config, collect: [] });
    await sdk.trackEvent('a');
    h.open('https://demo.adto.app/spring');
    await h.settle();
    await sdk.flush();
    expect(h.paths).toEqual(expect.arrayContaining(['POST /api/v1/events', 'POST /api/v1/clicks', 'POST /api/v1/app-opens']));
    expect(h.requests.filter((r) => /android-id-1/.test(r.body)).map((r) => r.path)).toEqual([]);
  });

  it('the display settings go only with the device tier; the UTC offset goes without it', async () => {
    const spy = jest.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-180);
    const reduceMotion = jest.fn(async () => true);
    h.display.colorScheme = () => 'dark';
    h.display.reduceMotion = reduceMotion;
    await sdk.initialize({ ...config, collect: [] });
    await h.settle();
    spy.mockRestore();
    const body = h.bodies('/api/v1/app-installs')[0];
    expect(body).toMatchObject({ timezone: '3:00:00.000000', utc_offset_min: 180 });
    for (const key of ['text_size', 'dark_mode', 'high_contrast', 'reduce_motion']) expect(body).not.toHaveProperty(key);
    expect(reduceMotion).not.toHaveBeenCalled();
  });

  it('Android: dark mode and Remove animations, but no text size or high contrast', async () => {
    const fontScale = jest.fn(() => 1.353);
    const darker = jest.fn(async () => true);
    h.display.fontScale = fontScale;
    h.display.colorScheme = () => 'dark';
    h.display.darkerSystemColors = darker;
    h.display.reduceMotion = async () => true;
    await sdk.initialize(config);
    await h.settle();
    const body = h.bodies('/api/v1/app-installs')[0];
    expect(body).toMatchObject({ dark_mode: true, reduce_motion: true });
    expect(body).not.toHaveProperty('text_size');
    expect(body).not.toHaveProperty('high_contrast');
    expect(fontScale).not.toHaveBeenCalled();
    expect(darker).not.toHaveBeenCalled();
  });

  it('the defaults send the device ping', async () => {
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/device-ping')[0]).toMatchObject({ device_id: 'android-id-1', os: 'android' });
  });

  it('the device ping goes once a day: not on a second start the same day, again the next day', async () => {
    let t = Date.now();
    h.clock = () => t;
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/device-ping')).toHaveLength(1);
    await sdk.dispose();
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/device-ping')).toHaveLength(1);
    await sdk.dispose();
    t += 24 * 60 * 60 * 1000;
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/device-ping')).toHaveLength(2);
  });

  it('a ping the server did not take is sent again on the next start', async () => {
    h.responses['/api/v1/device-ping'] = { status: 500, body: '{"error":{"code":"internal","message":"down","request_id":"r"}}' };
    await sdk.initialize(config);
    await h.settle();
    await sdk.dispose();
    delete h.responses['/api/v1/device-ping'];
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/device-ping')).toHaveLength(2);
  });

  it('getAttributionData pulls the verdict by device id when the process has none', async () => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.dispose();
    h.responses['/api/v1/attribution'] = { body: wire('attribution') };
    sdk = h.sdk();
    await sdk.initialize(config);
    const verdict = await sdk.getAttributionData();
    expect(verdict?.matched).toBe(true);
    expect(h.requests.find((r) => r.path === '/api/v1/attribution')?.query.get('device_id')).toBe('android-id-1');
  });

  it('getAttributionData without a connection fails with a network error that keeps what fetch rejected with', async () => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.dispose();
    const offline = new TypeError('Network request failed');
    h.answer = async (r) => {
      if (r.path === '/api/v1/attribution') throw offline;
      return undefined;
    };
    sdk = h.sdk();
    await sdk.initialize(config);
    const error = await sdk.getAttributionData().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AdtoError);
    expect((error as AdtoError).type).toBe('network');
    expect((error as AdtoError).message).toBe('Network error: Network request failed');
    expect((error as AdtoError).cause).toBe(offline);
  });

  describe('a link made in the app belongs to that app', () => {
    beforeEach(() => {
      h.responses['/api/v1/links'] = { status: 201, body: wire('link') };
      h.responses['/api/v1/referral-links'] = { status: 201, body: wire('link') };
    });

    for (const os of ['android', 'ios']) {
      it(`createLink and createReferralLink name the app on ${os}`, async () => {
        h.os = os;
        await sdk.initialize(config);
        const app = { package_name: 'app.adto.harness', platform: os };
        await sdk.createLink({ slug: 'spring' });
        // An app id of the caller's own goes beside them; the server takes it first.
        await sdk.createLink({ slug: 'summer', appId: 'app_2' });
        await sdk.createReferralLink({ customerId: 'alice', campaign: 'friends' });
        expect(h.bodies('/api/v1/links')).toEqual([
          { slug: 'spring', ...app },
          { slug: 'summer', app_id: 'app_2', ...app },
        ]);
        expect(h.bodies('/api/v1/referral-links')).toEqual([{ customer_id: 'alice', campaign: 'friends', ...app }]);
      });
    }

    it('an app name the server would refuse the link for is left out', async () => {
      h.native.getAppInfo = async () => ({ packageName: 'a'.repeat(256) });
      await sdk.initialize(config);
      await sdk.createLink({ slug: 'spring' });
      expect(h.bodies('/api/v1/links')).toEqual([{ slug: 'spring' }]);
    });

    for (const [how, getAppInfo] of [
      ['fails', () => Promise.reject(new Error('no package manager'))],
      ['never answers', () => new Promise<never>(() => {})],
    ] as const) {
      it(`a read of the app name that ${how} leaves the link without it`, async () => {
        await sdk.initialize(config);
        await h.settle();
        h.native.getAppInfo = getAppInfo;
        await sdk.createLink({ slug: 'spring' });
        await sdk.createReferralLink({ customerId: 'alice' });
        expect(h.bodies('/api/v1/links')).toEqual([{ slug: 'spring' }]);
        expect(h.bodies('/api/v1/referral-links')).toEqual([{ customer_id: 'alice' }]);
      }, 10_000);
    }

    it('the link goes as it was at the call, whatever the app changes afterwards', async () => {
      await sdk.initialize(config);
      const nested = { colour: 'red' };
      const list: unknown[] = [nested];
      const metadata: Record<string, unknown> = { campaign: 'spring', items: list };
      const input = { slug: 'spring', campaign: 'c1', metadata };
      const created = sdk.createLink(input);
      input.slug = 'summer';
      input.campaign = 'c2';
      metadata.campaign = 'summer';
      nested.colour = 'blue';
      list.push('more');
      const referral = { customerId: 'alice', campaign: 'friends' };
      const referred = sdk.createReferralLink(referral);
      referral.customerId = 'bob';
      referral.campaign = 'others';
      await Promise.all([created, referred]);
      expect(h.bodies('/api/v1/links')).toEqual([
        { slug: 'spring', campaign: 'c1', metadata: { campaign: 'spring', items: [{ colour: 'red' }] }, ...thisApp },
      ]);
      expect(h.bodies('/api/v1/referral-links')).toEqual([{ customer_id: 'alice', campaign: 'friends', ...thisApp }]);
    });

    it('metadata that JSON cannot carry fails the call as it was made', async () => {
      const metadata: Record<string, unknown> = { since: BigInt(1) };
      // Before initialize, that is what the app hears of first.
      await expect(sdk.createLink({ slug: 'spring', metadata })).rejects.toMatchObject({ type: 'configuration' });
      await sdk.initialize(config);
      const created = sdk.createLink({ slug: 'spring', metadata });
      // Too late: the call has read it.
      delete metadata.since;
      await expect(created).rejects.toThrow(TypeError);
      expect(h.paths).not.toContain('POST /api/v1/links');
    });
  });

  describe('the URL without the app per platform', () => {
    beforeEach(() => {
      h.responses['/api/v1/links'] = { status: 201, body: wire('link') };
      h.responses['/api/v1/links/spring'] = { body: wire('link') };
    });

    it('createLink and updateLink send each one the app sets', async () => {
      await sdk.initialize(config);
      await sdk.createLink({
        slug: 'spring',
        iosRedirectUrl: 'https://example.com/ios',
        androidRedirectUrl: 'https://example.com/android',
      });
      expect(h.bodies('/api/v1/links')[0]).toEqual({
        slug: 'spring',
        ios_redirect_url: 'https://example.com/ios',
        android_redirect_url: 'https://example.com/android',
        ...thisApp,
      });
      await sdk.updateLink('spring', { androidRedirectUrl: '' });
      expect(h.bodies('/api/v1/links/spring')[0]).toEqual({ android_redirect_url: '' });
    });

    it('neither is sent when the app sets none', async () => {
      await sdk.initialize(config);
      await sdk.createLink({ slug: 'spring', target: 'https://x.io', iosRedirectUrl: undefined, redirectUrl: undefined });
      // A JavaScript app can pass null; it keeps the value, like a left-out field.
      await sdk.updateLink('spring', {
        campaign: 'c2',
        androidRedirectUrl: null as unknown as string,
        redirectUrl: null as unknown as string,
      });
      for (const body of [h.bodies('/api/v1/links')[0], h.bodies('/api/v1/links/spring')[0]]) {
        expect(body).not.toHaveProperty('ios_redirect_url');
        expect(body).not.toHaveProperty('android_redirect_url');
        expect(body).not.toHaveProperty('redirect_url');
      }
    });

    it('the deprecated redirectUrl still sends redirect_url', async () => {
      await sdk.initialize(config);
      await sdk.createLink({ slug: 'spring', redirectUrl: 'https://example.com/m' });
      expect(h.bodies('/api/v1/links')[0]).toEqual({ slug: 'spring', redirect_url: 'https://example.com/m', ...thisApp });
      await sdk.updateLink('spring', { redirectUrl: 'https://example.com/m', iosRedirectUrl: 'https://example.com/ios' });
      expect(h.bodies('/api/v1/links/spring')[0]).toEqual({
        ios_redirect_url: 'https://example.com/ios',
        redirect_url: 'https://example.com/m',
      });
      // '' goes through for it too: the server clears both platforms.
      await sdk.updateLink('spring', { redirectUrl: '' });
      expect(h.bodies('/api/v1/links/spring')[1]).toEqual({ redirect_url: '' });
    });

    it('a link and its rules read a URL per platform without the app', async () => {
      const json = JSON.parse(wire('link'));
      Object.assign(json, {
        ios_redirect_url: 'https://example.com/ios',
        android_redirect_url: 'https://example.com/android',
        routing_rules: [
          { countries: ['DE'], ios_redirect_url: 'https://example.de/ios' },
          { languages: ['fr'], android_redirect_url: 'https://example.fr/android' },
        ],
      });
      h.responses['/api/v1/links/spring'] = { body: JSON.stringify(json) };
      await sdk.initialize(config);
      const link = await sdk.getLink('spring');
      expect(link).toMatchObject({
        iosRedirectUrl: 'https://example.com/ios',
        androidRedirectUrl: 'https://example.com/android',
        redirectUrl: null,
      });
      expect(link.routingRules).toMatchObject([
        { iosRedirectUrl: 'https://example.de/ios', androidRedirectUrl: null, redirectUrl: null },
        { iosRedirectUrl: null, androidRedirectUrl: 'https://example.fr/android' },
      ]);
    });

    it('an older server that answers the shared redirect_url still reads it', async () => {
      const json = JSON.parse(wire('link'));
      delete json.ios_redirect_url;
      delete json.android_redirect_url;
      json.redirect_url = 'https://example.com/m';
      h.responses['/api/v1/links/spring'] = { body: JSON.stringify(json) };
      await sdk.initialize(config);
      const link = await sdk.getLink('spring');
      expect(link).toMatchObject({ redirectUrl: 'https://example.com/m', iosRedirectUrl: null, androidRedirectUrl: null });
    });
  });

  it('createReferralLink accepts the existing link (200)', async () => {
    h.responses['/api/v1/referral-links'] = { body: wire('link') };
    await sdk.initialize(config);
    const link = await sdk.createReferralLink({ customerId: 'alice' });
    expect(h.bodies('/api/v1/referral-links')[0]).toEqual({ customer_id: 'alice', ...thisApp });
    expect(link.slug).toBe('spring');
  });

  it('API errors carry the server envelope', async () => {
    h.responses['/api/v1/links'] = { status: 409, body: wire('error'), headers: { 'x-request-id': 'hdr' } };
    await sdk.initialize(config);
    await expect(sdk.createLink({ slug: 'spring' })).rejects.toMatchObject({
      type: 'api',
      statusCode: 409,
      code: JSON.parse(wire('error')).error.code,
    });
  });

  it('refuses calls before initialize, and a second initialize', async () => {
    await expect(sdk.flush()).rejects.toMatchObject({ type: 'configuration' });
    await sdk.initialize(config);
    await expect(sdk.initialize(config)).rejects.toMatchObject({ type: 'configuration' });
  });
});

describe('iOS', () => {
  beforeEach(() => {
    h.os = 'ios';
    h.native.getInstallDates = async () => ({
      documentsCtime: 1_700_000_000_000,
      libraryCtime: 1_700_000_000_000,
      executableCtime: 1_700_000_000_500,
    });
  });

  it('reads the pasteboard only when it holds a URL, sends only a link that names a click, and clears it after the credit', async () => {
    let changeCount = 7;
    let cleared = 0;
    h.native.pasteboardHasUrl = async () => true;
    h.native.readPasteboardUrl = async () => 'https://demo.adto.app/spring?adto_click=abc12345';
    h.native.pasteboardChangeCount = async () => changeCount;
    h.native.clearPasteboard = async () => (cleared++, true);
    h.responses['/api/v1/app-installs'] = {
      body: JSON.stringify({ ...JSON.parse(wire('install-verdict-matched')), match_source: 'clipboard' }),
    };
    await sdk.initialize(config);
    await h.settle();
    const body = h.bodies('/api/v1/app-installs')[0];
    expect(body).toMatchObject({ clipboard_url: 'https://demo.adto.app/spring?adto_click=abc12345', os: 'ios', install_state: 'install' });
    expect(body.referrer_status).toBe('not_android');
    expect(cleared).toBe(1);
    void changeCount;
  });

  describe('a copied link on a replayed registration', () => {
    const link = 'https://demo.adto.app/spring?adto_click=abc12345';
    let cleared: number;

    /** Launch with [link] copied, against a server that answers the install with [verdict]. */
    const launch = async (verdict: Record<string, unknown>) => {
      cleared = 0;
      h.native.pasteboardHasUrl = async () => true;
      h.native.readPasteboardUrl = async () => link;
      h.native.pasteboardChangeCount = async () => 7;
      h.native.clearPasteboard = async () => (cleared++, true);
      h.answer = async (r) => {
        if (r.path === '/api/v1/app-installs') return { body: JSON.stringify(verdict) };
        if (!r.path.endsWith('/claim')) return undefined;
        return { body: JSON.stringify({ ...JSON.parse(wire('install-verdict-matched')), claim: 'upgraded', match_source: 'clipboard' }) };
      };
      await sdk.initialize(config);
      await h.settle();
      return h.requests.filter((r) => r.path.endsWith('/claim')).map((r) => JSON.parse(r.body));
    };
    const organic = () => JSON.parse(wire('install-verdict-organic'));

    it('is claimed, and cleared once credited: the server did not read it', async () => {
      expect(await launch({ ...organic(), replayed: true })).toEqual([{ claim_source: 'clipboard', clipboard_url: link }]);
      expect(cleared).toBe(1);
    });

    it('is not claimed when the server read it with the registration', async () => {
      expect(await launch(organic())).toEqual([]);
      expect(cleared).toBe(0);
    });

    it('is not claimed when the replayed verdict is already credited to it', async () => {
      const matched = JSON.parse(wire('install-verdict-matched'));
      expect(await launch({ ...matched, match_source: 'clipboard', replayed: true })).toEqual([]);
      expect(cleared).toBe(1);
    });
  });

  it('the text size in points, light mode, and Increase Contrast for high contrast', async () => {
    h.display.fontScale = () => 2.143;
    h.display.darkerSystemColors = async () => true;
    h.display.reduceMotion = async () => true;
    await sdk.initialize(config);
    await h.settle();
    const body = h.bodies('/api/v1/app-installs')[0];
    expect(body).toMatchObject({ text_size: 33, dark_mode: false, high_contrast: true, reduce_motion: true });
  });

  it('a display setting that cannot be read is left out, and the install still goes', async () => {
    h.display.fontScale = () => {
      throw new Error('no window');
    };
    h.display.colorScheme = () => null;
    h.display.darkerSystemColors = async () => {
      throw new Error('no module');
    };
    h.display.reduceMotion = async () => true;
    await sdk.initialize(config);
    await h.settle();
    const body = h.bodies('/api/v1/app-installs')[0];
    expect(body.reduce_motion).toBe(true);
    for (const key of ['text_size', 'dark_mode', 'high_contrast']) expect(body).not.toHaveProperty(key);
    expect(body.device_model).toBe('Pixel 9');
  });

  it('a recovery registration never reads the pasteboard; the first launch does', async () => {
    let reads = 0;
    h.native.pasteboardHasUrl = async () => true;
    h.native.readPasteboardUrl = async () => (reads++, 'https://demo.adto.app/spring?adto_click=abc12345');
    await sdk.initialize(config);
    await h.settle();
    expect(reads).toBe(1);
    h.responses['/api/v1/events'] = {
      body: JSON.stringify({ accepted: 1, duplicates: 0, rejected: [], code: 'install_not_found', action: 'reregister' }),
    };
    await sdk.trackEvent('after_restore');
    await sdk.flush();
    await h.settle(40);
    const installs = h.bodies('/api/v1/app-installs');
    expect(installs).toHaveLength(2);
    expect(installs[1].recovered_from).toBeTruthy();
    expect(installs[1]).not.toHaveProperty('clipboard_url');
    expect(reads).toBe(1);
  });

  it('a bare share link on the pasteboard is never sent', async () => {
    h.native.pasteboardHasUrl = async () => true;
    h.native.readPasteboardUrl = async () => 'https://demo.adto.app/spring';
    await sdk.initialize(config);
    await h.settle();
    expect(h.bodies('/api/v1/app-installs')[0].clipboard_url).toBeUndefined();
  });

  it('willShowPasteboardPrompt: iOS 16+, before the install is registered, with a URL on the pasteboard', async () => {
    h.native.pasteboardHasUrl = async () => true;
    h.native.getDeviceInfo = async () => ({ osVersion: '17.5', locale: 'en_US' });
    expect(await sdk.willShowPasteboardPrompt()).toBe(true);
    expect(await sdk.willShowPasteboardPrompt({ collect: ['deviceTier'] })).toBe(false);
    h.native.getDeviceInfo = async () => ({ osVersion: '15.8', locale: 'en_US' });
    expect(await sdk.willShowPasteboardPrompt()).toBe(false);
  });

  it('the paste button sends a copied link as a paste_control claim', async () => {
    await sdk.initialize(config);
    await h.settle();
    sdk.handlePastedUrl('https://demo.adto.app/spring?adto_click=abc12345');
    sdk.handlePastedUrl('https://demo.adto.app/spring'); // names no click: not sent
    await h.settle();
    const claims = h.requests.filter((r) => r.path.endsWith('/claim')).map((r) => JSON.parse(r.body));
    expect(claims).toEqual([{ claim_source: 'paste_control', clipboard_url: 'https://demo.adto.app/spring?adto_click=abc12345' }]);
  });

  describe('each pasteboard read keeps its own mark', () => {
    const link = 'https://demo.adto.app/spring?adto_click=abc12345';
    const other = 'https://demo.adto.app/autumn?adto_click=def67890';
    const verdict = (claim: string) => ({ body: JSON.stringify({ ...JSON.parse(wire('install-verdict-matched')), claim }) });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let count: number;
    let cleared: number;
    beforeEach(() => {
      count = 7;
      cleared = 0;
      h.native.pasteboardChangeCount = async () => count;
      h.native.clearPasteboard = async () => (cleared++, count++, true);
    });

    it('an answer without an install id clears nothing', async () => {
      h.answer = async (r) => (r.path.endsWith('/claim') ? { body: '{"claim":"upgraded"}' } : undefined);
      const heard: (string | null)[] = [];
      sdk.onAppInstalled((i) => heard.push(i.claim));
      await sdk.initialize(config);
      await h.settle();
      sdk.handlePastedUrl(link);
      await h.settle();
      expect(h.requests.filter((r) => r.path.endsWith('/claim'))).toHaveLength(1);
      expect(cleared).toBe(0);
      expect(heard).not.toContain('upgraded');
    });

    it('a second paste answered first, not credited, leaves the first its clear', async () => {
      let claims = 0;
      h.answer = async (r) => {
        if (!r.path.endsWith('/claim')) return undefined;
        if (++claims === 1) {
          await wait(100);
          return verdict('upgraded');
        }
        return verdict('unchanged');
      };
      await sdk.initialize(config);
      await h.settle();
      sdk.handlePastedUrl(link);
      await h.settle();
      sdk.handlePastedUrl(link); // a second tap on the same link
      await wait(300);
      expect(claims).toBe(2);
      expect(cleared).toBe(1);
    });

    it("a link copied after a read is not cleared by that read's credit", async () => {
      h.answer = async (r) => {
        if (!r.path.endsWith('/claim')) return undefined;
        const first = JSON.parse(r.body).clipboard_url === link;
        await wait(first ? 50 : 150);
        return verdict(first ? 'upgraded' : 'rejected');
      };
      await sdk.initialize(config);
      await h.settle();
      sdk.handlePastedUrl(link); // read at 7
      await h.settle();
      count = 8; // the user copies another link
      sdk.handlePastedUrl(other); // read at 8
      await wait(300);
      expect(cleared).toBe(0);
    });

    it('the first-launch read and a paste during the POST each clear against their own read', async () => {
      // The launch read finds /spring at 7, and the verdict does not credit it.
      h.native.pasteboardHasUrl = async () => true;
      h.native.readPasteboardUrl = async () => link;
      h.answer = async (r) => {
        if (r.path === '/api/v1/app-installs') await wait(100); // still in flight below
        return r.path.endsWith('/claim') ? verdict('upgraded') : undefined;
      };
      const init = sdk.initialize(config);
      await wait(30);
      count = 8; // the user copies /autumn and taps the paste button
      sdk.handlePastedUrl(other);
      await init;
      await wait(300);
      expect(h.bodies('/api/v1/app-installs')[0].clipboard_url).toBe(link);
      expect(h.bodies('/api/v1/app-installs/00000002-0000-4000-8000-000000000000/claim')).toEqual([
        { claim_source: 'paste_control', clipboard_url: other },
      ]);
      expect(cleared).toBe(1);
    });
  });
});

describe('without the native module (Expo Go, the web)', () => {
  it('delivers links but registers no install', async () => {
    // The real lookup: Jest has no native module, as Expo Go has none of this SDK's.
    setNativeModuleForTest(null);
    const { hasNativeModule } = require('../src/internal/native') as typeof import('../src/internal/native');
    expect(hasNativeModule()).toBe(false);
    const { AdtoSdk: Sdk } = require('../src/Adto') as typeof import('../src/Adto');
    const lone = new Sdk({ fetch: h.fetch, environment: h.environment });
    const clicks: AdtoLinkClick[] = [];
    lone.onLinkClick((c) => clicks.push(c));
    h.initialLink = 'https://demo.adto.app/spring';
    await lone.initialize(config);
    await h.settle();
    expect(h.paths).not.toContain('POST /api/v1/app-installs');
    expect(clicks[0]?.slug).toBe('spring');
    await lone.dispose();
  });
});

// The install goes out at the app's first launch; a launch without a
// connection used to leave it for the next launch while identify, which
// rides the event queue, went through: a customer with no install. Now the
// SDK tries again in the same session.
describe('install retries in the same session', () => {
  const INSTALLS = '/api/v1/app-installs';
  const installs = () => h.bodies(INSTALLS);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Real time passes until [done] holds; settle() lets none pass. */
  const until = async (done: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!done()) {
      if (Date.now() > end) throw new Error('the condition never held');
      await wait(10);
    }
  };
  // Retry-After 0 keeps the try's own second post from waiting a back-off.
  const busy = { status: 503, body: '<html>busy</html>', headers: { 'retry-after': '0' } };
  const ATTEMPT_ID = '8b1e2b0a-7c1d-4f3e-9a2b-1c2d3e4f5a6b';
  /** A sentinel as an earlier launch left it. */
  const sentinel = (fields: Record<string, unknown>) =>
    h.files.files.set(
      INSTALL_FILE,
      JSON.stringify({
        v: 2,
        install_attempt_id: ATTEMPT_ID,
        referrer_claimed: false,
        referrer_launches: 0,
        asa_claimed: false,
        plugin_version: SDK_VERSION,
        ...fields,
      }),
    );

  it('an install that failed at launch is retried a little later, and says why the first try failed', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [50] });
    let offline = true;
    h.answer = async (r) => {
      // React Native's fetch names no cause: a failed request is all it says.
      if (offline && r.path === INSTALLS) throw new TypeError('Network request failed');
      return undefined;
    };
    await sdk.initialize(config);
    expect(installs()).toHaveLength(2); // the launch's try posts twice
    expect(sdk.currentAppInstall).toBeNull();

    offline = false;
    await until(() => sdk.currentAppInstall != null);
    expect(installs()).toHaveLength(3);
    expect(installs()[0]).not.toHaveProperty('previous_error');
    expect(installs()[2]).toMatchObject({ attempt: 2, previous_error: 'connection', install_attempt_id: installs()[0].install_attempt_id });
  });

  it('a timed retry goes when its timer fires, whatever the device clock says', async () => {
    // The clock stands still (or was set back): the timer's own time counts.
    const frozen = Date.now();
    h.clock = () => frozen;
    sdk = h.sdk({ installRetryWaitsMs: [50] });
    let down = true;
    h.answer = async (r) => (down && r.path === INSTALLS ? busy : undefined);
    await sdk.initialize(config);
    expect(installs()).toHaveLength(2);
    down = false;
    await until(() => sdk.currentAppInstall != null);
    expect(installs()).toHaveLength(3);
  });

  it('dispose cancels the retries and stops watching the app come back', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [20], installRetrySpacingMs: 0 });
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    h.answer = async (r) => {
      if (r.path !== INSTALLS) return undefined;
      await released;
      return busy;
    };
    const initialized = sdk.initialize(config);
    await until(() => installs().length === 1);
    expect(h.appStateListeners).toBe(1);
    await sdk.dispose();
    expect(h.appStateListeners).toBe(0);
    release(); // the try still running fails after dispose
    await initialized.catch(() => undefined);
    await wait(150);
    expect(installs().filter((b) => b.attempt !== 1)).toEqual([]);
  });

  it('a refusal the same request would meet again waits for the next launch', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [20], installRetrySpacingMs: 0 });
    h.responses[INSTALLS] = { status: 400, body: '{"error":{"code":"invalid_request","message":"no","request_id":"r"}}' };
    await sdk.initialize(config);
    await sdk.identify({ customerId: 'refused-1' });
    await sdk.flush();
    h.appStateChange('background');
    h.appStateChange('active');
    await wait(100); // five times the retry wait
    await h.settle();
    expect(installs()).toHaveLength(1);
    expect(h.paths).toContain('POST /api/v1/events');
  });

  it('an event batch with no install id waits for the install try in flight, and carries its id', async () => {
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    h.answer = async (r) => {
      if (r.path === INSTALLS) await answered;
      return undefined;
    };
    const initialized = sdk.initialize(config);
    await until(() => installs().length === 1); // the try is in flight
    await sdk.identify({ customerId: 'waits-1' });
    const flushed = sdk.flush();
    await wait(100);
    expect(h.paths).not.toContain('POST /api/v1/events');

    answer();
    await initialized;
    await flushed;
    expect(h.bodies('/api/v1/events')[0].install_id).toBe(sdk.currentAppInstall!.installId);
  });

  it('an event batch that goes through starts an install that had no connection again at once', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [3_600_000], installRetrySpacingMs: 0 });
    let offline = true;
    h.answer = async (r) => {
      if (offline && r.path === INSTALLS) throw new TypeError('Network request failed');
      return undefined;
    };
    await sdk.initialize(config);
    expect(installs()).toHaveLength(2);

    offline = false;
    await sdk.identify({ customerId: 'back-1' });
    await sdk.flush();
    await until(() => sdk.currentAppInstall != null);
    expect(installs()).toHaveLength(3);
    expect(installs()[2]).toMatchObject({ attempt: 2, previous_error: 'connection' });
  });

  // A delivered batch or the app's return shows the connection works, not
  // that the install endpoint recovered: every waiting phone would retry a
  // failing server every 30 seconds.
  it('an install the server refused keeps its back-off when a batch goes through or the app comes back', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [3_600_000], installRetrySpacingMs: 0 });
    h.answer = async (r) => (r.path === INSTALLS ? busy : undefined);
    await sdk.initialize(config);
    expect(installs()).toHaveLength(2);

    await sdk.identify({ customerId: 'busy-1' });
    await sdk.flush();
    h.appStateChange('background');
    h.appStateChange('active');
    await wait(50);
    await h.settle();
    expect(h.paths).toContain('POST /api/v1/events');
    expect(installs()).toHaveLength(2);
  });

  it('a Retry-After longer than the next wait is honoured', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [10] });
    let limited = true;
    h.answer = async (r) =>
      limited && r.path === INSTALLS
        ? {
            status: 429,
            body: '{"error":{"code":"rate_limited","message":"slow down","request_id":"r"}}',
            headers: { 'retry-after': '1' },
          }
        : undefined;
    await sdk.initialize(config);
    expect(installs()).toHaveLength(2);
    limited = false;
    const ended = Date.now();
    await wait(500);
    expect(installs()).toHaveLength(2); // the server asked for a second
    await until(() => installs().length === 3);
    expect(Date.now() - ended).toBeGreaterThanOrEqual(900);
    expect(installs()[2]).toMatchObject({ attempt: 2, previous_error: 'http_429:rate_limited' });
  });

  it('coming back to the app starts an install that had no connection again, once 30 seconds have passed since the last try', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [3_600_000] });
    let offline = true;
    h.answer = async (r) => {
      if (offline && r.path === INSTALLS) throw new TypeError('Network request failed');
      return undefined;
    };
    await sdk.initialize(config);
    expect(installs()).toHaveLength(2);

    offline = false;
    h.appStateChange('background');
    h.appStateChange('active'); // right after the try: too soon
    await wait(50);
    await h.settle();
    expect(installs()).toHaveLength(2);

    const later = Date.now() + 31_000;
    h.clock = () => later;
    h.appStateChange('background');
    h.appStateChange('active');
    await until(() => sdk.currentAppInstall != null);
    expect(installs()).toHaveLength(3);
    expect(installs()[2]).toMatchObject({ attempt: 2, previous_error: 'connection' });
  });

  it('turning collection off cancels the retry', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [50] });
    h.answer = async (r) => (r.path === INSTALLS ? busy : undefined);
    await sdk.initialize(config);
    expect(installs()).toHaveLength(2);
    await sdk.setEnabled(false);
    await wait(200);
    expect(installs()).toHaveLength(2);
  });

  it('a retry in the same session sends the link the launch read from the pasteboard, without reading again', async () => {
    h.os = 'ios';
    h.native.getInstallDates = async () => ({
      documentsCtime: 1_700_000_000_000,
      libraryCtime: 1_700_000_000_000,
      executableCtime: 1_700_000_000_500,
    });
    let reads = 0;
    h.native.pasteboardHasUrl = async () => true;
    h.native.readPasteboardUrl = async () => (reads++, 'https://demo.adto.app/spring?adto_click=abc12345');
    sdk = h.sdk({ installRetryWaitsMs: [50] });
    let down = true;
    h.answer = async (r) => (down && r.path === INSTALLS ? busy : undefined);
    await sdk.initialize(config);
    down = false;
    await until(() => sdk.currentAppInstall != null);
    expect(reads).toBe(1);
    expect(installs().map((b) => b.clipboard_url)).toEqual(Array(3).fill('https://demo.adto.app/spring?adto_click=abc12345'));
  });

  it('a try the app was closed during is reported as interrupted at the next launch', async () => {
    const began = new Date(Date.now() - 2 * 60_000).toISOString();
    sentinel({ status: 'pending', attempt: 1, created_at: began, attempted_at: began });
    await sdk.initialize(config);
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).toMatchObject({ attempt: 2, previous_error: 'interrupted', install_attempt_id: ATTEMPT_ID });
  });

  it("another try's claim is looked at again when it runs out", async () => {
    // Another process claimed the try; its claim holds for half a second more.
    const began = new Date(Date.now() - 89_500).toISOString();
    sentinel({ status: 'pending', attempt: 1, created_at: began, attempted_at: began });
    await sdk.initialize(config);
    expect(installs()).toHaveLength(0);
    await until(() => sdk.currentAppInstall != null);
    expect(installs()[0]).toMatchObject({ attempt: 2, previous_error: 'interrupted', install_attempt_id: ATTEMPT_ID });
  });

  it('an install the previous SDK gave up on is registered again while it is younger than 14 days', async () => {
    sentinel({
      status: 'abandoned',
      attempt: 10,
      created_at: new Date(Date.now() - 2 * 24 * 3_600_000).toISOString(),
      last_error: 'AdtoError: Network error: Network request failed',
    });
    await sdk.initialize(config);
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).toMatchObject({ attempt: 11, previous_error: 'connection', install_attempt_id: ATTEMPT_ID });
    expect(sdk.currentAppInstall).not.toBeNull();
  });
});

describe('an answer whose body never arrives', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  const stalled = { body: '', stalledBody: true };
  /** How [promise] stands once [ms] of the timers' time have passed. */
  const after = async (ms: number, promise: Promise<unknown>) => {
    let state: unknown = 'pending';
    promise.then(
      () => (state = 'resolved'),
      (e: unknown) => (state = e),
    );
    await jest.advanceTimersByTimeAsync(ms);
    return state;
  };

  it('times out a call as one that got no answer, and aborts the request', async () => {
    expect(await after(1000, sdk.initialize(config))).toBe('resolved');
    h.answer = async (r) => (r.path === '/api/v1/links' ? stalled : undefined);
    expect(await after(30_000, sdk.getLinks())).toMatchObject({ type: 'network', message: expect.stringContaining('timed out') });
    expect(h.requests.find((r) => r.path === '/api/v1/links')!.signal?.aborted).toBe(true);
  });

  it('does not hold initialize open, and the install is tried again with the same id', async () => {
    h.answer = async (r) => (r.path === '/api/v1/app-installs' ? stalled : undefined);
    expect(await after(60_000, sdk.initialize(config))).toBe('resolved');
    const installs = h.bodies('/api/v1/app-installs');
    expect(installs).toHaveLength(2);
    expect(installs[1].install_attempt_id).toBe(installs[0].install_attempt_id);
  });

  it('keeps the event batch queued, and flush and logout return', async () => {
    expect(await after(1000, sdk.initialize(config))).toBe('resolved');
    h.answer = async (r) => (r.path === '/api/v1/events' ? stalled : undefined);
    await sdk.trackEvent('held');
    expect(await after(30_000, sdk.flush())).toBe('resolved');
    expect(await after(30_000, sdk.logout())).toBe('resolved');
    h.answer = null;
    expect(await after(1000, sdk.flush())).toBe('resolved');
    expect(h.events().map((e) => e.client_event_id)).toHaveLength(3);
    expect(new Set(h.events().map((e) => e.client_event_id)).size).toBe(1);
  });
});

// The server has the install from a try whose answer was lost, and answers that
// verdict again without reading this request.
describe('what only a replayed registration carried', () => {
  const click = 'adto_click=store-click-1&adto_l=demo/welcome';
  const link = 'https://demo.adto.app/spring?adto_click=copied-click-1';
  const meta = 'adto_click=meta-click-1&adto_l=demo/welcome';
  const byReferrer = { claim_source: 'late_referrer', install_referrer: click, referrer_store: 'google_play', referrer_status: 'ok' };
  const byMeta = { meta_referrer: meta, meta_referrer_ts: 1_700_000_000_000, meta_referrer_is_ct: true };

  let verdict: Record<string, unknown>;
  let cleared: number;
  /** How the server answers each claim; a test replaces it. */
  let answerClaim: (body: Record<string, unknown>) => Promise<{ claim: string; match_source: string }>;
  /** When set, the registration is answered only once this completes. */
  let held: Promise<void> | null;

  beforeEach(() => {
    cleared = 0;
    held = null;
    verdict = { ...JSON.parse(wire('install-verdict-organic')), replayed: true };
    answerClaim = async () => ({ claim: 'upgraded', match_source: 'referrer' });
    h.native.getInstallReferrers = async () => ({ google_play: { status: 'ok', referrer: click, attempts: 1, waitMs: 5 } });
    h.native.pasteboardHasUrl = async () => true;
    h.native.readPasteboardUrl = async () => link;
    h.native.pasteboardChangeCount = async () => 7;
    h.native.clearPasteboard = async () => (cleared++, true);
    h.native.getMetaReferrer = async () => ({ referrer: meta, ts: 1_700_000_000_000, isCt: true });
    h.answer = async (r) => {
      if (r.path === '/api/v1/app-installs') {
        await held;
        return { body: JSON.stringify(verdict) };
      }
      if (!r.path.endsWith('/claim')) return undefined;
      const answer = await answerClaim(JSON.parse(r.body));
      return { body: JSON.stringify({ ...JSON.parse(wire('install-verdict-matched')), ...answer }) };
    };
  });

  const claims = () => h.requests.filter((r) => r.path.endsWith('/claim')).map((r) => JSON.parse(r.body));
  const all = { ...config, collect: ['pasteboard' as const], fbAppId: '1234' };
  const launch = async () => {
    await sdk.initialize(all);
    await h.settle(40);
  };
  /** A launch whose registration is not answered until `release` is called;
   *  `initialize` waits for it. */
  const launchUnanswered = async () => {
    let release!: () => void;
    held = new Promise((resolve) => (release = resolve));
    const initialized = sdk.initialize(all);
    await h.settle(40);
    expect(h.bodies('/api/v1/app-installs')).toHaveLength(1);
    return async () => {
      release();
      await initialized;
      await h.settle(40);
    };
  };
  const relaunch = async () => {
    await sdk.dispose();
    sdk = h.sdk();
    h.requests.length = 0;
    await launch();
  };

  it('goes in one claim, so the server picks as it does for a registration', async () => {
    await launch();
    expect(claims()).toEqual([expect.objectContaining({ ...byReferrer, clipboard_url: link, ...byMeta })]);
  });

  it('a copied link that upgrades the install is cleared from the pasteboard', async () => {
    answerClaim = async () => ({ claim: 'upgraded', match_source: 'clipboard' });
    await launch();
    expect(cleared).toBe(1);
  });

  it('the copied link stays on the pasteboard when the referrer upgrades the install', async () => {
    await launch();
    expect(cleared).toBe(0);
  });

  it('the copied link stays on the pasteboard when a claim changes nothing, whatever the install was matched by', async () => {
    answerClaim = async () => ({ claim: 'unchanged', match_source: 'clipboard' });
    await launch();
    expect(claims()).toHaveLength(1);
    expect(cleared).toBe(0);
  });

  it('a claim that fails leaves the install to the referrer the next launch reads', async () => {
    answerClaim = async () => {
      throw new TypeError('Network request failed');
    };
    await launch();
    expect(claims()).toEqual([expect.objectContaining(byReferrer)]);

    answerClaim = async () => ({ claim: 'upgraded', match_source: 'referrer' });
    await relaunch();
    expect(claims()).toEqual([expect.objectContaining(byReferrer)]);
    expect(claims()[0]).not.toHaveProperty('clipboard_url');
    expect(claims()[0]).not.toHaveProperty('meta_referrer');

    await relaunch();
    expect(claims()).toEqual([]);
  });

  it('a referrer that is not final goes beside the other signals, and the stores are asked again', async () => {
    const ad = 'utm_source=apps.facebook.com&utm_content=x';
    const play = { status: 'ok', referrer: ad, attempts: 1, waitMs: 5 };
    h.native.getInstallReferrers = async () => ({ google_play: play, samsung: { status: 'error', installer: true } });
    await launch();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: ad, referrer_status: 'error', clipboard_url: link, ...byMeta })]);

    h.native.getInstallReferrers = async () => ({ google_play: play, samsung: { status: 'ok', referrer: click, installer: true } });
    await relaunch();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: click, referrer_status: 'ok' })]);
  });

  it('nothing is claimed for a consent withdrawn while the registration was out, even once given again', async () => {
    const release = await launchUnanswered();
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await release();
    expect(claims()).toEqual([]);
  });

  it('a referrer the stores answer with late is not claimed once consent was withdrawn, even given again', async () => {
    verdict = JSON.parse(wire('install-verdict-organic'));
    h.native.pasteboardHasUrl = async () => false;
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    h.native.getInstallReferrers = async () => {
      await answered;
      return { google_play: { status: 'ok', referrer: click, attempts: 1, waitMs: 5 } };
    };
    // The registration leaves without the referrer.
    await sdk.initialize({ ...all, installReferrerTimeoutMs: 1 });
    expect(h.bodies('/api/v1/app-installs')[0]).not.toHaveProperty('install_referrer');
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    answer();
    await h.settle(40);
    expect(claims()).toEqual([]);
  });

  it('a link pasted after consent was given again is claimed, though the registration was sent before', async () => {
    verdict = JSON.parse(wire('install-verdict-organic'));
    h.native.pasteboardHasUrl = async () => false;
    const release = await launchUnanswered();
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    sdk.handlePastedUrl(link);
    await h.settle();
    await release();
    expect(claims()).toEqual([{ claim_source: 'paste_control', clipboard_url: link }]);
  });

  it("Meta's referrer is left out once the verdict is credited to it", async () => {
    h.native.getInstallReferrers = async () => ({ google_play: { status: 'organic', attempts: 1, waitMs: 5 } });
    h.native.pasteboardHasUrl = async () => false;
    verdict = { ...JSON.parse(wire('install-verdict-matched')), match_source: 'referrer', referrer_source: 'meta', replayed: true };
    await launch();
    expect(claims()).toEqual([]);
  });

  it('nothing is claimed when the server read the registration', async () => {
    verdict = JSON.parse(wire('install-verdict-organic'));
    await launch();
    expect(claims()).toEqual([]);
  });
});

describe('the store that installed the app has not answered', () => {
  const ad = 'utm_source=apps.facebook.com&utm_content=x';
  const click = 'adto_click=samsung-click-1&adto_l=demo/welcome';
  const play = { status: 'ok', referrer: ad };
  const samsungFailed = { status: 'error', installer: true };
  const samsungClick = { status: 'ok', referrer: click, installer: true };

  let answer: Record<string, unknown>;
  let reads: number;
  /** When set, the native read answers only once this completes. */
  let held: Promise<void> | null;

  beforeEach(() => {
    answer = { google_play: play, samsung: samsungFailed };
    reads = 0;
    held = null;
    h.native.getInstallReferrers = async () => {
      reads++;
      await held;
      return answer;
    };
    h.answer = async (r) => {
      if (!r.path.endsWith('/claim')) return undefined;
      const claim = r.body.includes('adto_click') ? 'upgraded' : 'rejected';
      return { body: JSON.stringify({ ...JSON.parse(wire('install-verdict-matched')), claim }) };
    };
  });

  const installs = () => h.bodies('/api/v1/app-installs');
  const claims = () => h.requests.filter((r) => r.path.endsWith('/claim')).map((r) => JSON.parse(r.body));

  const launch = async (with_ = {}) => {
    await sdk.initialize({ ...config, ...with_ });
    await h.settle();
  };
  const relaunch = async () => {
    await sdk.dispose();
    sdk = h.sdk();
    h.requests.length = 0;
    await launch();
  };

  it("the registration carries another store's referrer, and the installer's click still upgrades it, once", async () => {
    await launch();
    expect(installs()).toEqual([
      expect.objectContaining({ install_referrer: ad, referrer_store: 'google_play', referrer_status: 'error' }),
    ]);

    await relaunch();
    expect(claims()).toEqual([]);

    answer = { google_play: play, samsung: samsungClick };
    await relaunch();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: click, referrer_store: 'samsung', referrer_status: 'ok' })]);

    await relaunch();
    expect(claims()).toEqual([]);
    expect(reads).toBe(3);
  });

  it('a store that never answers is read on five later launches', async () => {
    await launch();
    expect(installs()[0].install_referrer).toBe(ad);
    for (let i = 0; i < 7; i++) {
      await relaunch();
      expect(claims()).toEqual([]);
    }
    expect(reads).toBe(6);
  });

  it('a referrer read after the registration left is sent, and the store is still asked again', async () => {
    let release!: () => void;
    held = new Promise<void>((resolve) => (release = resolve));
    await launch({ installReferrerTimeoutMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('install_referrer');

    release();
    held = null;
    await h.settle();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: ad, referrer_status: 'error' })]);

    answer = { google_play: play, samsung: samsungClick };
    await relaunch();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: click })]);
  });

  const playFailed = { status: 'error' };

  /** Relaunch `times` times and return every claim those launches sent. */
  const claimsOver = async (times: number) => {
    const all: Record<string, unknown>[] = [];
    for (let i = 0; i < times; i++) {
      await relaunch();
      all.push(...claims());
    }
    return all;
  };

  it('a referrer Play answers with only on later launches is claimed once, while the store keeps failing', async () => {
    answer = { google_play: playFailed, samsung: samsungFailed };
    await launch();
    expect(installs()[0]).not.toHaveProperty('install_referrer');

    answer = { google_play: play, samsung: samsungFailed };
    expect(await claimsOver(6)).toEqual([
      expect.objectContaining({ install_referrer: ad, referrer_store: 'google_play', referrer_status: 'error' }),
    ]);
    expect(reads).toBe(6);
  });

  it("after a claim under the store's status, its click is still claimed", async () => {
    answer = { google_play: playFailed, samsung: samsungFailed };
    await launch();
    answer = { google_play: play, samsung: samsungFailed };
    expect(await claimsOver(2)).toEqual([expect.objectContaining({ install_referrer: ad })]);

    answer = { google_play: play, samsung: samsungClick };
    expect(await claimsOver(2)).toEqual([expect.objectContaining({ install_referrer: click, referrer_status: 'ok' })]);
  });

  it('a late claim that fails on the network is sent by the next launch, once', async () => {
    const server = h.answer!;
    let offline = true;
    h.answer = async (r) => {
      if (offline && r.path.endsWith('/claim')) throw new TypeError('Network request failed');
      return server(r);
    };
    let release!: () => void;
    held = new Promise<void>((resolve) => (release = resolve));
    await launch({ installReferrerTimeoutMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    release();
    held = null;
    await h.settle();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: ad })]);

    offline = false;
    expect(await claimsOver(3)).toEqual([expect.objectContaining({ install_referrer: ad })]);
  });

  it('a late claim answered without an install id is sent again by the next launch', async () => {
    answer = { google_play: playFailed, samsung: samsungFailed };
    await launch();
    const server = h.answer!;
    h.answer = async (r) => (r.path.endsWith('/claim') ? { body: '{"ok":true}' } : server(r));
    // One that leaves the question open, and one that settles it.
    answer = { google_play: play, samsung: samsungFailed };
    expect(await claimsOver(1)).toEqual([expect.objectContaining({ install_referrer: ad })]);
    expect(await claimsOver(1)).toEqual([expect.objectContaining({ install_referrer: ad })]);
    answer = { google_play: play, samsung: samsungClick };
    expect(await claimsOver(1)).toEqual([expect.objectContaining({ install_referrer: click })]);

    h.answer = server;
    expect(await claimsOver(3)).toEqual([expect.objectContaining({ install_referrer: click })]);
  });

  it('a late claim that never gets an answer with an install id is sent on five launches', async () => {
    answer = { google_play: playFailed, samsung: samsungFailed };
    await launch();
    const server = h.answer!;
    h.answer = async (r) => (r.path.endsWith('/claim') ? { body: '{"ok":true}' } : server(r));
    answer = { google_play: play, samsung: samsungClick };
    expect(await claimsOver(7)).toHaveLength(5);
  });

  it('a referrer on a registration the server replayed is claimed once: the server kept the first try, which may have had none', async () => {
    const server = h.answer!;
    h.answer = async (r) => {
      if (r.path !== '/api/v1/app-installs') return server(r);
      return { body: JSON.stringify({ ...JSON.parse(wire('install-verdict-organic')), replayed: true }) };
    };
    await launch();
    expect(installs()[0].install_referrer).toBe(ad);
    expect(await claimsOver(3)).toEqual([expect.objectContaining({ install_referrer: ad })]);
  });

  /** The server has the install from a try whose answer was lost: it answers
   *  that verdict again, without reading this request. */
  const replayInstalls = () => {
    const server = h.answer!;
    h.answer = async (r) => {
      if (r.path !== '/api/v1/app-installs') return server(r);
      return { body: JSON.stringify({ ...JSON.parse(wire('install-verdict-organic')), replayed: true }) };
    };
  };

  it('a click read only after the first answer was lost is claimed at once, once', async () => {
    const server = h.answer!;
    h.answer = async (r) => {
      if (r.path === '/api/v1/app-installs') throw new TypeError('Network request failed');
      return server(r);
    };
    answer = { google_play: playFailed };
    await launch();
    expect(installs()[0]).not.toHaveProperty('install_referrer');

    h.answer = server;
    replayInstalls();
    answer = { google_play: { status: 'ok', referrer: click } };
    await relaunch();
    expect(installs()).toEqual([expect.objectContaining({ install_referrer: click })]);
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: click, referrer_status: 'ok' })]);

    expect(await claimsOver(2)).toEqual([]);
  }, 20_000);

  it('a claim for a replayed registration that fails on the network is sent by the next launch', async () => {
    replayInstalls();
    const replaying = h.answer!;
    let offline = true;
    h.answer = async (r) => {
      if (offline && r.path.endsWith('/claim')) throw new TypeError('Network request failed');
      return replaying(r);
    };
    answer = { google_play: { status: 'ok', referrer: click } };
    await launch();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: click })]);

    offline = false;
    expect(await claimsOver(3)).toEqual([expect.objectContaining({ install_referrer: click })]);
  });

  it('a sentinel written without referrer_sent counts as nothing sent', async () => {
    h.files.files.set(
      INSTALL_FILE,
      JSON.stringify({
        v: 2,
        status: 'tracked',
        install_attempt_id: '8b1e2b0a-7c1d-4f3e-9a2b-1c2d3e4f5a6b',
        install_id: 'ins_1',
        attempt: 1,
        created_at: new Date().toISOString(),
        referrer_claimed: false,
        referrer_status: 'error',
        referrer_launches: 1,
        asa_claimed: false,
      }),
    );
    await launch();
    expect(installs()).toEqual([]);
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: ad })]);
    expect(await claimsOver(2)).toEqual([]);
  });
});
