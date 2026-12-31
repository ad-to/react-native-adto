import type { AdtoSdk } from '../src/Adto';
import { INSTALL_FILE, MAX_REFERRER_LAUNCHES } from '../src/internal/installState';
import { setNativeModuleForTest } from '../src/internal/native';
import { config, Harness, wire } from './harness';

/**
 * Where the start, the late claims, the Apple Ads token, consent and the event
 * queue meet: cases that each of them passes alone.
 */
const SETTINGS = '/api/v1/sdk-config';
const INSTALLS = '/api/v1/app-installs';
const EVENTS = '/api/v1/events';
const TOKEN = 'apple-ads-token';
const click = 'adto_click=store-click-1&adto_l=demo/welcome';
const copied = 'https://demo.adto.app/spring?adto_click=copied-click-1';
const organic = JSON.parse(wire('install-verdict-organic'));

type Answer = Awaited<ReturnType<NonNullable<Harness['answer']>>>;

let h: Harness;
let sdk: AdtoSdk;
/** How the server answers one path, asked at each request. */
let server: Record<string, () => Answer | Promise<Answer>>;
let tokenReads: number;
let token: () => Promise<string | null>;

/** Jest's clock and timers; turns of the event loop stay real. */
const fakeTime = () => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
const pass = async (ms: number) => {
  await h.settle();
  await jest.advanceTimersByTimeAsync(ms);
  await h.settle();
};
const after = (ms: number, answer: Answer) => () => new Promise<Answer>((resolve) => setTimeout(() => resolve(answer), ms));
const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
};

const installs = () => h.bodies(INSTALLS);
const claims = () => h.requests.filter((r) => r.path.endsWith('/claim')).map((r) => JSON.parse(r.body));
const names = () => h.bodies(EVENTS).map((b) => (b.events as { event_name?: string }[]).map((e) => e.event_name));
const savedInstall = () => JSON.parse(h.files.files.get(INSTALL_FILE)!);
const replayed: Answer = { body: JSON.stringify({ ...organic, replayed: true }) };
/** A 2xx of something on the way, in JSON and without an install id. */
const fromGateway: Answer = { body: '{"status":"ok"}', elsewhere: true };
const settings = (appleAdsToken: boolean): Answer => ({
  body: JSON.stringify({ app_id: 'app-1', apple_ads_token: appleAdsToken, cache_seconds: 3600 }),
});

/** The app is closed; the next launch starts from the files. */
async function relaunch() {
  await sdk.dispose();
  h.requests = [];
  sdk = h.sdk();
  await sdk.initialize(config);
  await h.settle(40);
}

function iPhone(osVersion: string) {
  h.os = 'ios';
  const now = Date.now();
  h.native.getInstallDates = async () => ({
    executableCtime: now,
    libraryCtime: now,
    documentsCtime: now,
    keychainFirstInstall: now,
  });
  h.native.getDeviceInfo = async () => ({ model: 'iPhone16,1', manufacturer: 'Apple', osVersion });
}

beforeEach(() => {
  h = new Harness();
  server = {};
  tokenReads = 0;
  token = async () => TOKEN;
  h.native.getAttributionToken = () => {
    tokenReads++;
    return token();
  };
  h.answer = async (r) => server[r.path.endsWith('/claim') ? 'claim' : r.path]?.();
  sdk = h.sdk();
});
afterEach(async () => {
  await sdk.dispose().catch(() => undefined);
  jest.useRealTimers();
  setNativeModuleForTest(null);
});

describe('the Apple Ads token and slow settings, on a first launch', () => {
  beforeEach(() => {
    iPhone('17.5.1');
    fakeTime();
  });

  it('a switch that is off counts when the settings answer after two seconds', async () => {
    server[SETTINGS] = after(2000, settings(false));
    const initialized = sdk.initialize(config);
    await pass(2000);
    await initialized;
    expect(tokenReads).toBe(0);
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('asa_token');
  });

  it('an answer after the wait, with the switch off, takes the token out of a registration that has not left', async () => {
    server[SETTINGS] = after(3000, settings(false));
    // The device id holds the registration for its 1.5 seconds.
    h.native.getDeviceId = () => new Promise(() => {});
    const initialized = sdk.initialize(config);
    await pass(2500);
    expect(tokenReads).toBe(1);
    expect(installs()).toEqual([]);
    await pass(1500);
    await initialized;
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(savedInstall()).not.toHaveProperty('asa_owed');
  });

  it.each([
    ['off: it is not claimed later', false, []],
    ['on: the next launch claims it, once', true, [{ claim_source: 'late_referrer', asa_token: TOKEN }]],
  ])('a token that was not ready, and settings that then say %s', async (_name, on, expected) => {
    server[SETTINGS] = after(9000, settings(on));
    token = () => new Promise(() => {});
    const initialized = sdk.initialize(config);
    await pass(2500);
    // The token holds the registration for half a second, no longer.
    expect(installs()).toEqual([]);
    await pass(500);
    await initialized;
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('asa_token');
    await pass(9000);

    token = async () => TOKEN;
    await relaunch();
    expect(claims()).toEqual(expected);
    await relaunch();
    expect(claims()).toEqual([]);
  });
});

describe('a first answer that was lost', () => {
  /** The server has the install, but its first answer does not arrive. */
  const loseFirstAnswer = (lost: () => Answer) => {
    let answers = 0;
    server[INSTALLS] = () => (answers++ === 0 ? lost() : replayed);
  };
  const offline = (): Answer => {
    throw new TypeError('Network request failed');
  };
  const launch = async (with_ = config) => {
    const initialized = sdk.initialize(with_);
    await pass(1000);
    await initialized;
    await h.settle(40);
  };

  beforeEach(() => {
    fakeTime();
    h.native.getInstallReferrers = async () => ({ google_play: { status: 'ok', referrer: click, attempts: 1, waitMs: 5 } });
  });

  it.each([
    ['is a failed connection', offline],
    ['is replaced by one that names no install', () => fromGateway],
  ])('%s: the store referrer is claimed once, and not again', async (_name, lost) => {
    loseFirstAnswer(lost);
    await launch();
    expect(installs()).toHaveLength(2);
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: click })]);
    await relaunch();
    expect(claims()).toEqual([]);
  });

  it.each([
    ['a 2xx that names no install', fromGateway],
    ["a 404 that is not AdTo's", { status: 404, body: '<html></html>', elsewhere: true }],
  ])('and %s for its claim: once per launch, five launches at most', async (_name, answer) => {
    loseFirstAnswer(offline);
    server.claim = () => answer;
    await launch();
    expect(claims()).toHaveLength(1);
    const perLaunch: number[] = [];
    for (let i = 0; i < MAX_REFERRER_LAUNCHES + 1; i++) {
      await relaunch();
      perLaunch.push(claims().length);
    }
    expect(perLaunch).toEqual([1, 1, 1, 1, 1, 0]);
  });

  it('and a no while the next launch reads the referrer again: no claim, and the launch after a yes sends it', async () => {
    loseFirstAnswer(offline);
    server.claim = () => fromGateway;
    await launch();
    delete server.claim;
    const { wait, open } = gate();
    const read = h.native.getInstallReferrers!;
    h.native.getInstallReferrers = async (...args) => (await wait, read(...args));
    await relaunch();
    await sdk.setEnabled(false);
    open();
    await h.settle(40);
    await sdk.setEnabled(true);
    await h.settle(40);
    expect(claims()).toEqual([]);
    await relaunch();
    expect(claims()).toEqual([expect.objectContaining({ install_referrer: click })]);
  });

  describe('on iOS 16.4, where reading the token again would reset conversion values', () => {
    beforeEach(() => {
      iPhone('16.4');
      h.native.pasteboardHasUrl = async () => true;
      h.native.readPasteboardUrl = async () => copied;
      loseFirstAnswer(offline);
    });

    it('both tries carry the token of one read, the copied link is claimed once, and no later launch reads the token', async () => {
      await launch();
      expect(installs().map((b) => b.asa_token)).toEqual([TOKEN, TOKEN]);
      expect(claims()).toEqual([{ claim_source: 'clipboard', clipboard_url: copied }]);
      await relaunch();
      expect(claims()).toEqual([]);
      expect(tokenReads).toBe(1);
    });

    it('an app that names the token claims it at the next launch, once', async () => {
      const named = { ...config, collect: ['appleSearchAdsToken' as const] };
      const again = async () => {
        await sdk.dispose();
        h.requests = [];
        sdk = h.sdk();
        await sdk.initialize(named);
        await h.settle(40);
      };
      await launch(named);
      expect(claims()).toEqual([]);
      await again();
      expect(claims()).toEqual([{ claim_source: 'late_referrer', asa_token: TOKEN }]);
      await again();
      expect(claims()).toEqual([]);
    });
  });
});

describe('a dispose and a second initialize in one launch', () => {
  /** An install whose token and referrer an earlier launch still owes. */
  const owed = (os: 'ios' | 'android') => {
    if (os === 'ios') iPhone('17.5.1');
    h.native.getInstallReferrers = async () => ({ google_play: { status: 'ok', referrer: click, attempts: 1, waitMs: 5 } });
    const at = new Date(Date.now() - 86_400_000).toISOString();
    h.files.files.set(
      INSTALL_FILE,
      JSON.stringify({
        v: 2,
        status: 'tracked',
        install_attempt_id: '8b1e2b0a-7c1d-4f3e-9a2b-1c2d3e4f5a6b',
        attempt: 1,
        created_at: at,
        attempted_at: at,
        install_id: 'ins_1',
        referrer_claimed: os === 'ios',
        referrer_status: 'timeout',
        referrer_launches: 0,
        asa_claimed: false,
        asa_owed: os === 'ios',
      }),
    );
  };

  // What React's StrictMode does to an effect that starts the SDK and
  // disposes it in its cleanup.
  it.each([
    ['ios', false],
    ['ios', true],
    ['android', false],
    ['android', true],
  ] as const)('claims once when the first start had not finished (%s, slow files %s)', async (os, slow) => {
    owed(os);
    const { read } = h.files;
    // A phone reads a file more slowly than the fake: the second start is on
    // its way when the first one's read answers.
    h.files.read = async (name) => (await h.settle(slow ? 5 : 0), read(name));
    const first = sdk.initialize(config);
    const disposed = sdk.dispose();
    const second = sdk.initialize(config);
    await Promise.all([first, disposed, second]);
    await h.settle(60);
    expect(claims()).toHaveLength(1);
    // The first start ended before its settings request.
    expect(h.paths.filter((p) => p === `GET ${SETTINGS}`)).toHaveLength(1);
    expect(await sdk.isEnabled()).toBe(true);
  });

  it.each(['ios', 'android'] as const)('claims once when the first claim is still on its way (%s)', async (os) => {
    owed(os);
    const { wait, open } = gate();
    server.claim = async () => (await wait, undefined);
    await sdk.initialize(config);
    await h.settle(40);
    await sdk.dispose();
    await sdk.initialize(config);
    await h.settle(40);
    open();
    await h.settle(40);
    expect(claims()).toHaveLength(1);
  });

  it('leaves a start that was disposed off, whatever it was waiting for', async () => {
    fakeTime();
    const { wait, open } = gate();
    server[SETTINGS] = async () => (await wait, undefined);
    const first = sdk.initialize(config);
    await h.settle();
    await sdk.dispose();
    open();
    await first;
    await h.settle();
    expect(h.paths).toEqual([`GET ${SETTINGS}`]);
    // Nothing is left that would run later, such as the queue's 30 seconds.
    expect(jest.getTimerCount()).toBe(0);
    expect(h.appStateListeners).toBe(0);
    await expect(sdk.isEnabled()).rejects.toMatchObject({ type: 'configuration' });
  });

  describe('while the first start clears what a saved opt-out left', () => {
    /** The first write of the event queue waits, then answers [saved]. */
    const holdClearing = (saved: boolean) => {
      h.files.files.set('.adto_sdk_state.json', JSON.stringify({ enabled: false, customer_id: 'c1' }));
      const { wait, open } = gate();
      const { write } = h.files;
      let clearings = 0;
      h.files.write = async (name, text) => {
        if (name !== '.adto_event_queue.jsonl' || clearings++ > 0) return write(name, text);
        await wait;
        return saved && write(name, text);
      };
      return open;
    };

    it('stays off after a dispose, and watches nothing', async () => {
      const open = holdClearing(true);
      const first = sdk.initialize(config);
      await h.settle();
      const disposed = sdk.dispose();
      open();
      await Promise.all([first, disposed]);
      await h.settle(40);
      expect(h.appStateListeners).toBe(0);
      await expect(sdk.isEnabled()).rejects.toMatchObject({ type: 'configuration' });
    });

    it('a clearing that fails after the dispose rejects nothing, and the second start keeps its links', async () => {
      const open = holdClearing(false);
      const got: string[] = [];
      const first = sdk.initialize(config);
      await h.settle();
      const disposed = sdk.dispose();
      sdk.onLinkClick((click) => got.push(click.slug));
      const second = sdk.initialize(config);
      await h.settle();
      open();
      await Promise.all([first, disposed, second]);
      await h.settle(40);
      expect(await sdk.isEnabled()).toBe(false);
      expect(h.appStateListeners).toBe(1);
      h.open('https://demo.adto.app/spring');
      await h.settle(40);
      expect(got).toEqual(['spring']);
    });
  });

  it('keeps a held link behind the launch link when the first start gives up on its own read', async () => {
    fakeTime();
    const reads: ((url: string) => void)[] = [];
    const environment = h.environment;
    h.environment = () => {
      const env = environment();
      return { ...env, linking: { ...env.linking!, getInitialURL: () => new Promise<string>((resolve) => reads.push(resolve)) } };
    };
    sdk = h.sdk();
    const got: string[] = [];
    const first = sdk.initialize(config);
    await pass(1000);
    await sdk.dispose();
    sdk.onLinkClick((click) => got.push(click.slug));
    const second = sdk.initialize(config);
    await pass(100);
    expect(reads).toHaveLength(2);
    h.open('https://demo.adto.app/summer');
    // The first start's read has 1.5 seconds; the second one's still has time.
    await pass(600);
    expect(got).toEqual([]);
    reads[1]('https://demo.adto.app/spring');
    await pass(10);
    await Promise.all([first, second]);
    expect(got).toEqual(['spring', 'summer']);
  });
});

describe("a batch of events answered by something that is not AdTo's", () => {
  /** An event 'a' on its way, whose answer waits until released. */
  const onItsWay = async (answer: Answer) => {
    await sdk.initialize(config);
    await h.settle();
    await sdk.identify({ customerId: 'c1' });
    const { wait, open } = gate();
    let answers = 0;
    server[EVENTS] = async () => {
      if (answers++ > 0) return undefined;
      await wait;
      return answer;
    };
    await sdk.trackEvent('a');
    const flushed = sdk.flush();
    await h.settle();
    return async () => {
      open();
      await flushed;
      await h.settle();
    };
  };
  const signInPage: Answer = { body: '{"action":"reregister"}', elsewhere: true };

  it('after a no and a yes: what was tracked since goes at once, and the install stays', async () => {
    const release = await onItsWay(signInPage);
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await sdk.trackEvent('b');
    await release();
    expect(names()).toEqual([[undefined, 'a'], ['b']]);
    expect(installs()).toHaveLength(1);
  });

  it('after a no: nothing goes, and nothing is kept', async () => {
    const release = await onItsWay(signInPage);
    await sdk.setEnabled(false);
    await release();
    expect(names()).toHaveLength(1);
    expect(h.files.files.get('.adto_event_queue.jsonl')).toBe('');
  });

  it('during a logout: the events stay with their customer, and later ones have none', async () => {
    const release = await onItsWay(signInPage);
    const loggedOut = sdk.logout();
    await sdk.trackEvent('b');
    await release();
    await loggedOut;
    expect(names()).toHaveLength(1);
    await sdk.flush();
    expect(h.events().slice(2)).toMatchObject([
      { type: 'identify', customer_id: 'c1' },
      { event_name: 'a', customer_id: 'c1' },
      { event_name: 'b' },
    ]);
    expect(h.events().at(-1)).not.toHaveProperty('customer_id');
    await sdk.flush();
    expect(names()).toHaveLength(2);
  });
});
