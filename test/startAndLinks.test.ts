import type { AdtoSdk } from '../src/Adto';
import { setNativeModuleForTest } from '../src/internal/native';
import type { AdtoLinkClick } from '../src/models/click';
import { config, Harness, wire } from './harness';

/**
 * What the start and the links do beyond the cases every SDK shares
 * (behaviour/): consent, listeners and timing around the same paths.
 */
const launch = 'https://demo.adto.app/spring';
const later = 'https://demo.adto.app/summer';
const settings = JSON.stringify({ app_id: 'app-1', username: 'demo', link_hosts: ['demo.adto.app'], cache_seconds: 3600 });
const SETTINGS_FILE = '.adto_sdk_config.json';
const reports = /clicks|app-opens|resolve/;

let h: Harness;
let sdk: AdtoSdk;
let clicks: AdtoLinkClick[];
/** The handlers subscribed to 'url' events now. */
let urlHandlers: Set<(e: { url: string }) => void>;
const listen = () => sdk.onLinkClick((c) => clicks.push(c));
const slugs = () => clicks.map((c) => c.slug);
const open = (url: string) => urlHandlers.forEach((handler) => handler({ url }));
const sent = (path: string) => h.requests.filter((r) => r.path === path);

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
}

/** Answers to requests for [path] wait until released. */
function hold(path: string, reply?: { status?: number; body: string }) {
  const { wait, release } = gate();
  h.answer = async (r) => {
    if (r.path !== path) return undefined;
    await wait;
    return reply;
  };
  return release;
}

/** The clock and timers are Jest's; turns of the event loop stay real. */
const fakeTime = () => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
const pass = async (ms: number) => {
  await h.settle();
  await jest.advanceTimersByTimeAsync(ms);
  await h.settle();
};

beforeEach(() => {
  h = new Harness();
  clicks = [];
  urlHandlers = new Set();
  const { environment } = h;
  h.environment = () => {
    const env = environment();
    return {
      ...env,
      linking: {
        ...env.linking!,
        addEventListener: (_type, handler) => {
          urlHandlers.add(handler);
          return { remove: () => urlHandlers.delete(handler) };
        },
      },
    };
  };
  sdk = h.sdk();
});

afterEach(async () => {
  await sdk.dispose().catch(() => undefined);
  jest.useRealTimers();
  setNativeModuleForTest(null);
});

describe('a link that arrives while the SDK starts', () => {
  it('keeps the time it arrived, and the launch link keeps its own', async () => {
    let now = Date.now();
    const started = now;
    h.clock = () => now;
    h.initialLink = launch;
    listen();
    const release = hold('/api/v1/sdk-config');
    const initialized = sdk.initialize(config);
    await h.settle();
    now += 1000;
    open(later);
    now += 1000;
    release();
    await initialized;
    await h.settle();
    expect(slugs()).toEqual(['spring', 'summer']);
    expect(clicks.map((c) => c.receivedAt.getTime() - started)).toEqual([0, 1000]);
  });

  it('reaches the app, and is not reported, when the app opted out meanwhile', async () => {
    listen();
    const release = hold('/api/v1/sdk-config');
    const initialized = sdk.initialize(config);
    await h.settle();
    open(launch);
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    release();
    await initialized;
    await h.settle();
    expect(slugs()).toEqual(['spring']);
    expect(h.paths.filter((p) => reports.test(p))).toEqual([]);
  });

  it('is reported only after a yes, when the app has not answered yet', async () => {
    listen();
    const initialized = sdk.initialize({ ...config, enabled: false });
    open(launch);
    await initialized;
    await h.settle();
    expect(slugs()).toEqual(['spring']);
    expect(h.paths).toEqual([]);
    await sdk.setEnabled(true);
    await h.settle();
    expect(sent('/api/v1/clicks')).toHaveLength(1);
    expect(sent('/api/v1/app-opens')).toHaveLength(1);
  });
});

describe('a launch link that can only be read later', () => {
  // React Native on Android holds the read until the app has a screen.
  it('gets the time it was read, not the time the app started', async () => {
    fakeTime();
    const { wait, release } = gate();
    const { environment } = h;
    h.environment = () => {
      const env = environment();
      return { ...env, linking: { ...env.linking!, getInitialURL: () => wait.then(() => launch) } };
    };
    sdk = h.sdk();
    listen();
    const initialized = sdk.initialize(config);
    await pass(2000);
    await initialized;
    expect(slugs()).toEqual([]);
    await pass(2 * 3_600_000);
    const opened = Date.now();
    release();
    await pass(0);
    expect(slugs()).toEqual(['spring']);
    expect(clicks[0].receivedAt.getTime()).toBe(opened);
    expect(h.bodies('/api/v1/app-opens')).toHaveLength(1);
    await sdk.trackEvent('cart');
    await sdk.flush();
    expect(Date.parse(h.events()[0].open_at as string)).toBe(opened);
  });
});

it('does not give a link replayed from recents to an app that asks for it during the start', async () => {
  h.initialLink = launch;
  h.native.getLaunchInfo = async () => ({ fromHistory: true, hasIntentData: true });
  listen();
  const release = hold('/api/v1/sdk-config');
  const initialized = sdk.initialize(config);
  await h.settle();
  const initial = sdk.getInitialLink();
  release();
  await initialized;
  expect(await initial).toBeNull();
  await h.settle();
  expect(slugs()).toEqual([]);
  expect(h.paths.filter((p) => reports.test(p))).toEqual([]);
});

it('starts again after a dispose that still waits for a send', async () => {
  await sdk.initialize(config);
  await h.settle();
  const release = hold('/api/v1/events', { status: 202, body: '{"accepted":1,"duplicates":0,"rejected":[]}' });
  await sdk.trackEvent('a');
  const disposed = sdk.dispose();
  const again = sdk.initialize(config);
  listen();
  release();
  await Promise.all([disposed, again]);
  open(launch);
  await h.settle();
  expect(slugs()).toEqual(['spring']);
  expect(urlHandlers.size).toBe(1);
});

it('stays off when it is disposed again before that start', async () => {
  await sdk.initialize(config);
  await h.settle();
  const disposed = sdk.dispose();
  const again = sdk.initialize(config);
  const last = sdk.dispose();
  await expect(again).rejects.toMatchObject({ type: 'configuration' });
  await Promise.all([disposed, last]);
  await h.settle();
  expect(urlHandlers.size).toBe(0);
  await expect(sdk.isEnabled()).rejects.toMatchObject({ type: 'configuration' });
});

it('starts when the last call of several is initialize', async () => {
  await sdk.initialize(config);
  await h.settle();
  const calls = [sdk.dispose(), sdk.initialize(config), sdk.dispose(), sdk.initialize(config)];
  const results = await Promise.allSettled(calls);
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  expect(urlHandlers.size).toBe(1);
  expect(await sdk.isEnabled()).toBe(true);
});

describe('attribution data asked for before a no and a yes', () => {
  it.each([
    ['a lost install', { status: 404, body: '{"error":{"code":"install_not_found","message":"","request_id":"r"}}' }],
    ['an install', undefined],
  ])('changes nothing when the answer is %s', async (_name, reply) => {
    await sdk.initialize(config);
    await h.settle();
    // The next launch holds no verdict, so it asks the server.
    await sdk.dispose();
    sdk = h.sdk();
    await sdk.initialize(config);
    await h.settle();
    const installs = sent('/api/v1/app-installs').length;
    const release = hold('/api/v1/attribution', reply);
    const asked = sdk.getAttributionData();
    await h.settle();
    await sdk.setEnabled(false);
    const state = h.files.files.get('.adto_sdk_state.json');
    if (reply) await sdk.setEnabled(true);
    release();
    await asked;
    await h.settle();
    expect(sent('/api/v1/app-installs')).toHaveLength(installs);
    if (!reply) expect(h.files.files.get('.adto_sdk_state.json')).toBe(state);
  });
});

describe('the listeners for url events', () => {
  it('are one, also after a second initialize', async () => {
    const first = sdk.initialize(config);
    const second = sdk.initialize(config);
    await Promise.all([first, second]);
    await expect(sdk.initialize(config)).rejects.toMatchObject({ type: 'configuration' });
    expect(urlHandlers.size).toBe(1);
  });

  it('are removed by dispose, also during a start, which drops what it held', async () => {
    listen();
    const release = hold('/api/v1/sdk-config');
    const initialized = sdk.initialize(config);
    await h.settle();
    open(launch);
    const read = sdk.getInitialLink();
    await sdk.dispose();
    expect(urlHandlers.size).toBe(0);
    release();
    await initialized;
    expect(await read).toBeNull();
    await h.settle();
    expect(clicks).toEqual([]);
    expect(h.paths.filter((p) => reports.test(p))).toEqual([]);
  });

  it('are removed by a start that fails, and added again by the next', async () => {
    h.files.files.set('.adto_sdk_state.json', '{"enabled":false}');
    const write = h.files.write;
    h.files.write = async () => false;
    await expect(sdk.initialize(config)).rejects.toMatchObject({ type: 'configuration' });
    expect(urlHandlers.size).toBe(0);
    h.files.write = write;
    await sdk.initialize(config);
    expect(urlHandlers.size).toBe(1);
  });
});

it('gives a launch link to the listeners once, though the app reads it early and the system sends it too', async () => {
  h.initialLink = launch;
  listen();
  const release = hold('/api/v1/sdk-config');
  const initialized = sdk.initialize(config);
  await h.settle();
  open(launch);
  const read = sdk.getInitialLink();
  release();
  await initialized;
  expect((await read)?.slug).toBe('spring');
  open(launch);
  await h.settle();
  expect(slugs()).toEqual(['spring']);
  expect(sent('/api/v1/clicks')).toHaveLength(1);
});

it('gives the listeners a launch link that only getInitialLink could read', async () => {
  const env = h.environment();
  let reads = 0;
  env.linking!.getInitialURL = async () => {
    if (reads++ === 0) throw new Error('no activity yet');
    return launch;
  };
  sdk = h.sdk({ environment: () => env });
  listen();
  await sdk.initialize(config);
  expect((await sdk.getInitialLink())?.slug).toBe('spring');
  await h.settle();
  expect(slugs()).toEqual(['spring']);
});

it('counts the wait for the account of a custom-domain link towards its 4 seconds', async () => {
  fakeTime();
  listen();
  h.responses['/api/v1/sdk-config'] = { status: 500, body: '{}' };
  await sdk.initialize({ ...config, linkDomains: ['go.shop.com'] });
  h.answer = async (r) => {
    if (r.path === '/api/v1/sdk-config') {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { body: settings };
    }
    if (r.path.startsWith('/api/v1/resolve/')) await new Promise(() => {});
    return undefined;
  };
  open('https://go.shop.com/spring');
  await pass(3999);
  expect(clicks).toEqual([]);
  await pass(1);
  expect(clicks).toMatchObject([{ slug: 'spring', username: 'demo', linkResolution: null }]);
});

it('saves no settings answer that lands after an opt-out', async () => {
  const release = hold('/api/v1/sdk-config', { body: settings });
  fakeTime();
  const initialized = sdk.initialize(config);
  await pass(2500);
  await initialized;
  await sdk.setEnabled(false);
  release();
  await h.settle();
  expect(h.files.files.has(SETTINGS_FILE)).toBe(false);
});

it('saves a settings answer that lands after the start stopped waiting, and uses it', async () => {
  const release = hold('/api/v1/sdk-config', { body: settings });
  fakeTime();
  const initialized = sdk.initialize(config);
  await pass(2500);
  await initialized;
  release();
  await h.settle();
  expect(JSON.parse(h.files.files.get(SETTINGS_FILE)!).config.username).toBe('demo');
  h.answer = null;
  listen();
  open('https://demo.adto.app/summer');
  await h.settle();
  expect(slugs()).toEqual(['summer']);
});

describe('a send on its way', () => {
  const installed = async () => {
    await sdk.initialize(config);
    await h.settle();
  };
  const names = () => sent('/api/v1/events').map((r) => JSON.parse(r.body).events.map((e: { event_name?: string }) => e.event_name));
  /** An event 'a' whose send waits until released. */
  const onItsWay = async () => {
    await installed();
    const release = hold('/api/v1/events');
    await sdk.trackEvent('a');
    const flushed = sdk.flush();
    await h.settle();
    expect(names()).toEqual([['a']]);
    return { release, flushed };
  };

  it.each(['flush', 'logout'] as const)('is waited for by %s()', async (call) => {
    const { release } = await onItsWay();
    let done = false;
    const second = sdk[call]().then(() => (done = true));
    await h.settle();
    expect(done).toBe(false);
    release();
    await second;
    expect(names()).toEqual([['a']]);
  });

  it('is not followed by another when the app opted out again', async () => {
    const { release, flushed } = await onItsWay();
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await sdk.trackEvent('b');
    await sdk.setEnabled(false);
    release();
    await flushed;
    await h.settle();
    expect(names()).toEqual([['a']]);
  });

  it('is followed by what was tracked since a no and a yes, which flush() then waits for', async () => {
    const { release, flushed } = await onItsWay();
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await sdk.trackEvent('b');
    release();
    await flushed;
    expect(names()).toEqual([['a'], ['b']]);
  });
});

it('forgets the customer for what is tracked right after a logout that is not awaited', async () => {
  await sdk.initialize(config);
  await h.settle();
  await sdk.identify({ customerId: 'c1' });
  await sdk.trackEvent('before');
  const loggedOut = sdk.logout();
  const tracked = sdk.trackEvent('after');
  await Promise.all([loggedOut, tracked]);
  await sdk.flush();
  const customers = Object.fromEntries(h.events().map((e) => [e.event_name ?? e.type, e.customer_id]));
  expect(customers).toEqual({ identify: 'c1', before: 'c1', after: undefined });
});

it('keeps the customer named right after a logout that is not awaited', async () => {
  await sdk.initialize(config);
  await h.settle();
  await sdk.identify({ customerId: 'c1' });
  const loggedOut = sdk.logout();
  const named = sdk.identify({ customerId: 'c2' });
  await Promise.all([loggedOut, named]);
  await sdk.trackEvent('after');
  await sdk.flush();
  expect(h.events().at(-1)).toMatchObject({ event_name: 'after', customer_id: 'c2' });
});

describe('a revenue', () => {
  it.each([NaN, Infinity, -Infinity])('of %s tracks nothing and warns', async (revenue) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await sdk.initialize({ ...config, enableDebugLogging: true });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    await sdk.trackConversion({ revenue });
    await sdk.flush();
    expect(h.events()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a number'));
    jest.restoreAllMocks();
  });

  it('given as a numeric string by an app without types is still sent', async () => {
    await sdk.initialize(config);
    await sdk.trackConversion({ revenue: '9.99' as unknown as number });
    await sdk.flush();
    expect(h.events()).toMatchObject([{ type: 'conversion', revenue: '9.99' }]);
  });
});

it('asks the lost install of an answer from before an opt-out nothing, and of the next one', async () => {
  await sdk.initialize(config);
  await h.settle();
  const release = hold('/api/v1/events', { body: '{"action":"reregister"}' });
  await sdk.trackEvent('a');
  const flushed = sdk.flush();
  await h.settle();
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  release();
  await flushed;
  await h.settle();
  expect(sent('/api/v1/app-installs')).toHaveLength(1);
  h.answer = null;
  h.responses['/api/v1/events'] = { body: '{"action":"reregister"}' };
  h.responses['/api/v1/app-installs'] = { body: wire('install-verdict-organic') };
  await sdk.trackEvent('b');
  await sdk.flush();
  await h.settle();
  expect(sent('/api/v1/app-installs')).toHaveLength(2);
});
