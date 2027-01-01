import type { AdtoSdk } from '../src/Adto';
import type { AdtoCollection } from '../src/config';
import { INSTALL_FILE } from '../src/internal/installState';
import { SDK_VERSION } from '../src/version';
import { config, Harness, wire } from './harness';

// The Apple Ads token: on by default on iPhone, off when the dashboard says
// so, and exactly as `collect` says when the app passes one.
const SETTINGS = '/api/v1/sdk-config';
const SETTINGS_FILE = '.adto_sdk_config.json';
const INSTALLS = '/api/v1/app-installs';
const TOKEN = 'apple-ads-token';

let h: Harness;
let sdk: AdtoSdk;
let reads: number;
/** What the phone answers, and when set, what the answer waits for. */
let token: string | null;
let hold: Promise<void> | null;
let osVersion: string | null;

// An app from the store: its build is a little older than its folders.
const DAY = 86_400_000;
const made = Date.now() - 60_000;
const dates = ({ builtDaysLater = -3, firstSeen = made } = {}) => ({
  executableCtime: made + builtDaysLater * DAY,
  libraryCtime: made,
  documentsCtime: made,
  keychainFirstInstall: firstSeen,
});
let installDates: Partial<ReturnType<typeof dates>> | null;

beforeEach(() => {
  h = new Harness();
  h.os = 'ios';
  reads = 0;
  token = TOKEN;
  hold = null;
  osVersion = '17.5.1';
  h.native.getAttributionToken = async () => {
    reads++;
    await hold;
    return token;
  };
  h.native.getDeviceInfo = async () => ({ model: 'iPhone16,1', manufacturer: 'Apple', ...(osVersion ? { osVersion } : {}) });
  installDates = dates();
  h.native.getInstallDates = async () => installDates as ReturnType<typeof dates>;
  sdk = h.sdk();
});
afterEach(async () => {
  await sdk.dispose();
});

const collecting = (...collect: AdtoCollection[]) => ({ ...config, collect });
const named = collecting('appleSearchAdsToken');

async function launch(with_: Parameters<AdtoSdk['initialize']>[0] = config) {
  await sdk.initialize(with_);
  await h.settle();
}
/** The app is closed; the next launch starts from the files. */
async function close() {
  await sdk.dispose();
  h.requests = [];
  sdk = h.sdk();
}
const installs = () => h.bodies(INSTALLS);
const claims = () => h.requests.filter((r) => r.path.endsWith('/claim')).map((r) => JSON.parse(r.body));
const savedInstall = () => JSON.parse(h.files.files.get(INSTALL_FILE)!);

/** The dashboard's switch as the server answers it. */
const dashboard = (fields: Record<string, unknown>) => {
  h.responses[SETTINGS] = { body: JSON.stringify({ app_id: 'app-1', ...fields }) };
};
/** Settings an earlier launch saved, [ageMs] ago. */
const cached = (fields: Record<string, unknown>, ageMs = 0) => {
  h.files.files.set(
    SETTINGS_FILE,
    JSON.stringify({ fetched_at: new Date(Date.now() - ageMs).toISOString(), config: { app_id: 'app-1', cache_seconds: 3600, ...fields } }),
  );
};
/** The install as an earlier launch saved it. Without more it is what a
 *  version without the switch writes. */
const saved = (status: string, fields: Record<string, unknown> = {}) => {
  h.files.files.set(
    INSTALL_FILE,
    JSON.stringify({
      v: 2,
      status,
      install_attempt_id: '8b1e2b0a-7c1d-4f3e-9a2b-1c2d3e4f5a6b',
      attempt: 1,
      created_at: new Date(Date.now() - DAY).toISOString(),
      attempted_at: new Date(Date.now() - DAY).toISOString(),
      ...(status === 'tracked' ? { install_id: 'ins_1' } : {}),
      referrer_claimed: true,
      referrer_status: 'not_android',
      referrer_launches: 0,
      referrer_sent: false,
      asa_claimed: false,
      plugin_version: SDK_VERSION,
      ...fields,
    }),
  );
};
const replayed = () => {
  h.responses[INSTALLS] = { body: JSON.stringify({ ...JSON.parse(wire('install-verdict-organic')), replayed: true }) };
};
const gate = () => {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
};
/** Wait for [done], at most 5 seconds. */
const until = async (done: () => boolean) => {
  const start = Date.now();
  while (!done() && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 5));
};
/** The server no longer knows the install, which an event batch tells. */
const lose = async () => {
  h.responses['/api/v1/events'] = {
    body: JSON.stringify({ accepted: 1, duplicates: 0, rejected: [], code: 'install_not_found', action: 'reregister' }),
  };
  await sdk.trackEvent('after_restore');
  await sdk.flush();
  await h.settle(40);
};

describe('who decides on the first launch', () => {
  it.each([
    ['has no such setting', {}, true],
    ['says null', { apple_ads_token: null }, true],
    ['has it on', { apple_ads_token: true }, true],
    ['has it off', { apple_ads_token: false }, false],
  ])('the dashboard %s', async (_, fields, sends) => {
    dashboard(fields);
    await launch();
    expect(installs()).toHaveLength(1);
    expect(installs()[0].asa_token).toBe(sends ? TOKEN : undefined);
    expect(reads).toBe(sends ? 1 : 0);
  });

  it.each([
    ['saved by an older version', {}, true],
    ['with the switch off', { apple_ads_token: false }, false],
  ])('settings %s count before the server answers', async (_, fields, sends) => {
    cached(fields);
    await launch();
    expect(h.paths).not.toContain(`GET ${SETTINGS}`);
    expect(installs()[0].asa_token).toBe(sends ? TOKEN : undefined);
  });

  it('without settings it is read: the server drops it if it must', async () => {
    h.responses[SETTINGS] = { status: 503, body: '{}' };
    await launch();
    expect(installs()[0].asa_token).toBe(TOKEN);
  });

  it('a collect set that names it wins over the switch', async () => {
    dashboard({ apple_ads_token: false });
    await launch(named);
    expect(installs()[0].asa_token).toBe(TOKEN);
  });

  it('a collect set without it wins over the switch', async () => {
    dashboard({ apple_ads_token: true });
    await launch(collecting('deviceTier'));
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(reads).toBe(0);
  });

  it('Android never reads it, and saves nothing about it', async () => {
    h.os = 'android';
    dashboard({ apple_ads_token: true });
    await launch();
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    await close();
    await launch();
    expect(reads).toBe(0);
    expect(claims()).toEqual([]);
  });
});

describe('a later launch', () => {
  it('an install an older version registered sends no token', async () => {
    saved('tracked');
    for (let i = 0; i < 2; i++) {
      await launch();
      expect(reads).toBe(0);
      expect(claims()).toEqual([]);
      await close();
    }
  });

  it('nor does one whose token went with the registration', async () => {
    await launch();
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    await close();
    await launch();
    expect(reads).toBe(1);
    expect(claims()).toEqual([]);
  });

  it('a token that was not ready is claimed once', async () => {
    token = null;
    await launch();
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(savedInstall().asa_owed).toBe(true);

    token = TOKEN;
    await close();
    await launch();
    expect(claims()).toEqual([{ claim_source: 'late_referrer', asa_token: TOKEN }]);
    expect(savedInstall().asa_claimed).toBe(true);
    expect(savedInstall()).not.toHaveProperty('asa_owed');

    await close();
    await launch();
    expect(claims()).toEqual([]);
    expect(reads).toBe(2);
  });

  it('a claim that failed goes again at the next launch', async () => {
    saved('tracked', { asa_owed: true });
    let down = true;
    h.answer = async (r) => (down && r.path.endsWith('/claim') ? { status: 503, body: '{}' } : undefined);
    await launch();
    expect(claims()).toHaveLength(1);
    expect(savedInstall().asa_owed).toBe(true);
    down = false;
    await close();
    await launch();
    expect(claims()).toHaveLength(1);
    expect(savedInstall()).not.toHaveProperty('asa_owed');
  });

  it('the switch counts for a late token too', async () => {
    saved('tracked', { asa_owed: true });
    cached({ apple_ads_token: false });
    await launch();
    expect(reads).toBe(0);
    expect(claims()).toEqual([]);
  });

  it('an install made with the switch off sends none after it is on', async () => {
    dashboard({ apple_ads_token: false });
    await launch();
    await close();
    cached({ apple_ads_token: true });
    await launch();
    expect(reads).toBe(0);
    expect(claims()).toEqual([]);
  });

  it('a collect set that names it claims for an older install, as before', async () => {
    saved('tracked');
    cached({ apple_ads_token: false });
    await launch(named);
    expect(claims()).toEqual([{ claim_source: 'late_referrer', asa_token: TOKEN }]);
    await close();
    await launch(named);
    expect(claims()).toEqual([]);
  });

  it('a collect set without it claims nothing', async () => {
    saved('tracked', { asa_owed: true });
    await launch(collecting('deviceTier'));
    expect(reads).toBe(0);
    expect(claims()).toEqual([]);
  });
});

describe('a phone that had the app before', () => {
  const cases: [string, () => void][] = [
    ['a registration that failed', () => saved('failed')],
    ['one that the end of the app cut short', () => saved('pending')],
    ['one that an older version gave up', () => saved('abandoned')],
    ['a file that cannot be read', () => h.files.files.set(INSTALL_FILE, '{"v":2')],
    ['a file of a version that wrote another one', () => h.files.files.set(INSTALL_FILE, '{"v":1}')],
    ['an update that brings the SDK', () => (installDates = dates({ builtDaysLater: 2 }))],
    ['such an update after a reinstall', () => (installDates = dates({ builtDaysLater: 2, firstSeen: made - 90 * DAY }))],
    ['no install dates', () => (installDates = null)],
    ['no date of the build', () => (installDates = { ...dates(), executableCtime: undefined })],
    ['a Documents folder from long before the build', () => (installDates = { ...dates(), documentsCtime: made - 90 * DAY })],
  ];

  it.each(cases)('%s: no token by default, now or later', async (_, arrange) => {
    arrange();
    await launch();
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(savedInstall().status).toBe('tracked');
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    await close();
    await launch();
    expect(claims()).toEqual([]);
    expect(reads).toBe(0);
  });

  it.each(cases)('%s: the token when collect names it', async (_, arrange) => {
    arrange();
    await launch(named);
    expect(installs()).toHaveLength(1);
    expect(installs()[0].asa_token).toBe(TOKEN);
    expect(savedInstall().asa_claimed).toBe(true);
  });

  it('a try that fails creates no claim for a later launch', async () => {
    saved('failed');
    token = null;
    h.responses[INSTALLS] = { status: 400, body: '{}' };
    await launch();
    expect(savedInstall().status).toBe('failed');
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    token = TOKEN;
    replayed();
    await close();
    await launch();
    await close();
    await launch();
    expect(claims()).toEqual([]);
    expect(reads).toBe(0);
  });

  it('an install the server lost sends none by default', async () => {
    await launch();
    h.requests = [];
    await lose();
    expect(installs()).toHaveLength(1);
    expect(installs()[0].recovered_from).toBeTruthy();
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(reads).toBe(1);
    expect(savedInstall()).not.toHaveProperty('asa_owed');
  });

  it('and the token when collect names it', async () => {
    await launch(named);
    h.requests = [];
    await lose();
    expect(installs()[0].recovered_from).toBeTruthy();
    expect(installs()[0].asa_token).toBe(TOKEN);
  });

  it('a reinstall counts as new', async () => {
    installDates = dates({ firstSeen: made - 90 * DAY });
    await launch();
    expect(installs()[0].install_state).toBe('reinstall');
    expect(installs()[0].asa_token).toBe(TOKEN);
  });
});

describe('the mark of a new install', () => {
  it('is saved before the request, and a crash keeps it', async () => {
    const answer = gate();
    h.answer = async (r) => {
      if (r.path === INSTALLS) await answer.wait;
      return undefined;
    };
    const done = sdk.initialize(config);
    await until(() => installs().length === 1);
    expect(savedInstall().status).toBe('pending');
    expect(savedInstall().asa_owed).toBe(true);
    answer.open();
    await done;
    // The app is closed there, and opened a day later.
    h.answer = null;
    await close();
    saved('pending', { asa_owed: true });
    await launch();
    expect(installs()[0].asa_token).toBe(TOKEN);
    expect(installs()[0].attempt).toBe(2);
  });

  it('goes with the token, in the write that says tracked', async () => {
    await launch();
    expect(savedInstall().asa_claimed).toBe(true);
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    // So a collect set that names it later has nothing to send.
    await close();
    await launch(named);
    expect(claims()).toEqual([]);
  });

  it('goes with it also when a no came before the answer', async () => {
    const answer = gate();
    h.answer = async (r) => {
      if (r.path === INSTALLS) await answer.wait;
      return undefined;
    };
    const done = sdk.initialize(config);
    await until(() => installs().length === 1);
    await sdk.setEnabled(false);
    answer.open();
    await done;
    await h.settle();
    expect(savedInstall().status).toBe('tracked');
    expect(savedInstall().asa_claimed).toBe(true);
    expect(savedInstall()).not.toHaveProperty('asa_owed');
  });

  it('goes when the install is accepted with the switch off', async () => {
    saved('failed', { asa_owed: true });
    cached({ apple_ads_token: false });
    await launch();
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    cached({ apple_ads_token: true });
    await close();
    await launch();
    expect(claims()).toEqual([]);
    expect(reads).toBe(0);
  });

  it.each([
    ['without its token', null],
    ['with its token', TOKEN],
  ])('stays when a second request %s is answered with the verdict on the first', async (_, first) => {
    token = first;
    let posts = 0;
    h.answer = async (r) => {
      if (r.path === INSTALLS && ++posts === 1) throw new Error('gone');
      return undefined;
    };
    replayed();
    await launch();
    expect(posts).toBe(2);
    expect(savedInstall()).toMatchObject({ status: 'tracked', asa_owed: true, asa_claimed: false });
    token = TOKEN;
    await close();
    await launch();
    expect(claims()).toEqual([{ claim_source: 'late_referrer', asa_token: TOKEN }]);
    await close();
    await launch();
    expect(claims()).toEqual([]);
  });

  it('an answer about the install before it does not touch it', async () => {
    saved('tracked', { asa_owed: true });
    const answer = gate();
    h.answer = async (r) => {
      if (r.path.endsWith('/claim')) await answer.wait;
      return undefined;
    };
    await launch(named);
    expect(claims()).toHaveLength(1);
    token = null;
    await lose();
    expect(savedInstall().recovered_from).toBeTruthy();
    answer.open();
    await h.settle();
    expect(savedInstall().asa_claimed).toBe(false);
  });

  it('and a token that was read for it is not claimed for the new one', async () => {
    saved('tracked');
    const first = gate();
    hold = first.wait;
    await sdk.initialize(named);
    await until(() => reads === 1);
    // The new registration has no token of its own, so it still wants one.
    token = null;
    hold = null;
    await lose();
    expect(savedInstall().recovered_from).toBeTruthy();
    token = TOKEN;
    first.open();
    await h.settle();
    expect(claims()).toEqual([]);
    expect(savedInstall().asa_claimed).toBe(false);
  });

  it('without the date of Documents the other two decide', async () => {
    installDates = { ...dates(), documentsCtime: undefined };
    await launch();
    expect(installs()[0].asa_token).toBe(TOKEN);
  });
});

describe('when the start of the first try cannot be saved', () => {
  let write: Harness['files']['write'];
  beforeEach(() => {
    osVersion = '16.5';
    write = h.files.write;
    h.files.write = async (name, contents) => (name === INSTALL_FILE ? false : write(name, contents));
  });

  it('that try does not read the token, and still registers', async () => {
    await launch();
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(reads).toBe(0);
    // Nothing was read, so the launch after it is the first to do so.
    h.files.write = write;
    await close();
    await launch();
    expect(installs()[0].asa_token).toBe(TOKEN);
    expect(reads).toBe(1);
  });

  it('a retry in the same process is the next try of the same install', async () => {
    sdk = h.sdk({ installRetryWaitsMs: [60] });
    let posts = 0;
    h.answer = async (r) => (r.path === INSTALLS && ++posts <= 2 ? { status: 503, body: '{}' } : undefined);
    await launch();
    await until(() => installs().length === 3);
    expect(installs().map((b) => b.attempt)).toEqual([1, 1, 2]);
    expect(new Set(installs().map((b) => b.install_attempt_id)).size).toBe(1);
    expect(reads).toBe(0);
  });

  it('a collect set that names it reads it as before', async () => {
    await launch(named);
    expect(installs()[0].asa_token).toBe(TOKEN);
  });
});

describe('an answer from something in between', () => {
  it('without an install id is no registration', async () => {
    h.answer = async (r) => (r.path === INSTALLS ? { status: 200, body: '{"ok":true}' } : undefined);
    await launch();
    await until(() => savedInstall().status === 'failed');
    expect(savedInstall().last_error).toBe('connection');
    expect(savedInstall().asa_claimed).toBe(false);
    expect(savedInstall().asa_owed).toBe(true);
    h.answer = null;
    await close();
    await launch();
    expect(installs()[0].asa_token).toBe(TOKEN);
    expect(savedInstall().asa_claimed).toBe(true);
  });

  it.each(['{"ok":true}', '{"install_id":" "}'])('%s does not settle a late token', async (body) => {
    saved('tracked', { asa_owed: true });
    h.answer = async (r) => (r.path.endsWith('/claim') ? { body, headers: { 'x-request-id': 'r' } } : undefined);
    await launch();
    expect(claims()).toHaveLength(1);
    expect(savedInstall().asa_owed).toBe(true);
    expect(savedInstall().asa_claimed).toBe(false);
    h.answer = null;
    await close();
    await launch();
    expect(claims()).toHaveLength(1);
    expect(savedInstall()).not.toHaveProperty('asa_owed');
  });

  it('a 404 settles a late token only when the server sent it', async () => {
    saved('tracked', { asa_owed: true });
    let headers = { 'x-request-id': '' };
    h.answer = async (r) => (r.path.endsWith('/claim') ? { status: 404, body: 'not here', headers } : undefined);
    await launch();
    expect(claims()).toHaveLength(1);
    expect(savedInstall().asa_owed).toBe(true);
    expect(savedInstall().asa_claimed).toBe(false);
    headers = { 'x-request-id': 'r' };
    await close();
    await launch();
    expect(claims()).toHaveLength(1);
    expect(savedInstall()).not.toHaveProperty('asa_owed');
  });
});

describe('the switch changes during a try', () => {
  let refresh: ReturnType<typeof gate>;
  /** Saved with the switch at [from]; the server says the other thing once
   *  flip() is called. */
  const start = (from: boolean) => {
    cached({ apple_ads_token: from }, DAY);
    dashboard({ apple_ads_token: !from });
    refresh = gate();
    const before = h.answer;
    h.answer = async (r) => {
      if (r.path === SETTINGS) await refresh.wait;
      return before?.(r);
    };
  };
  const flip = async (to: boolean) => {
    refresh.open();
    await until(() => h.files.files.get(SETTINGS_FILE)!.includes(`"apple_ads_token":${to}`));
  };
  /** Holds the other reads of the try. */
  const holdDeviceId = () => {
    const id = gate();
    h.native.getDeviceId = async () => (await id.wait, 'id');
    return id;
  };

  it('off to on: not read, and not claimed later', async () => {
    start(false);
    const id = holdDeviceId();
    const done = sdk.initialize(config);
    await until(() => h.paths.includes(`GET ${SETTINGS}`));
    await h.settle();
    await flip(true);
    id.open();
    await done;
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    await close();
    await launch();
    expect(claims()).toEqual([]);
    expect(reads).toBe(0);
  });

  it('on to off: read, and then not sent', async () => {
    start(true);
    const id = holdDeviceId();
    const done = sdk.initialize(config);
    await until(() => reads === 1);
    await flip(false);
    id.open();
    await done;
    expect(installs()).toHaveLength(1);
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(savedInstall()).not.toHaveProperty('asa_owed');
    expect(savedInstall().asa_claimed).toBe(false);
    cached({ apple_ads_token: true });
    await close();
    await launch();
    expect(claims()).toEqual([]);
  });

  it.each([
    ['a busy server', { status: 503, body: 'busy' }],
    [
      'a refusal of the clock',
      {
        status: 401,
        body: '{"error":{"code":"stale_timestamp"}}',
        headers: { date: new Date(Date.now() + 3_600_000).toUTCString(), 'x-request-id': 'r' },
      },
    ],
  ])('on to off after %s: the second request has none', async (_, refusal) => {
    let posts = 0;
    h.answer = async (r) => {
      if (r.path !== INSTALLS || ++posts > 1) return undefined;
      await flip(false);
      return refusal;
    };
    start(true);
    await launch();
    expect(installs().map((b) => b.asa_token)).toEqual([TOKEN, undefined]);
    expect(savedInstall()).toMatchObject({ status: 'tracked', asa_claimed: false });
    expect(savedInstall()).not.toHaveProperty('asa_owed');
  });

  it('on to off while a late token is read: no claim', async () => {
    saved('tracked', { asa_owed: true });
    start(true);
    const read = gate();
    hold = read.wait;
    await sdk.initialize(config);
    await until(() => reads === 1);
    await flip(false);
    read.open();
    await h.settle();
    expect(claims()).toEqual([]);
    expect(savedInstall().asa_owed).toBe(true);
  });
});

describe('a registration the server had already', () => {
  it('that this version sent without its token still owes it', async () => {
    token = null;
    h.responses[INSTALLS] = { status: 400, body: '{}' };
    await launch();
    expect(savedInstall().status).toBe('failed');

    token = TOKEN;
    replayed();
    await close();
    await launch();
    expect(installs()).toHaveLength(1);
    await close();
    await launch();
    expect(claims()).toEqual([{ claim_source: 'late_referrer', asa_token: TOKEN }]);
  });
});

describe('iOS 16.1 to 16.5, where the read resets conversion values', () => {
  beforeEach(() => {
    osVersion = '16.5.1';
  });

  it('the first try of a new install reads it', async () => {
    await launch();
    expect(installs()[0].asa_token).toBe(TOKEN);
  });

  it('without install dates nothing says that it is new', async () => {
    installDates = null;
    await launch();
    expect(reads).toBe(0);
    expect(installs()[0]).not.toHaveProperty('asa_token');
  });

  it.each([['16.1'], ['16.5.1'], [null], ['unknown'], ['16'], ['16.x'], ['17.x']])(
    'a later launch on %s does not, until iOS is updated',
    async (version) => {
      osVersion = version;
      saved('tracked', { asa_owed: true });
      await launch();
      expect(reads).toBe(0);
      expect(claims()).toEqual([]);
      osVersion = '16.6';
      await close();
      await launch();
      expect(claims()).toHaveLength(1);
    },
  );

  it('a later try does not, and the token stays owed', async () => {
    saved('failed', { asa_owed: true });
    await launch();
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(reads).toBe(0);
    expect(savedInstall().asa_owed).toBe(true);
  });

  it('a collect set that names it reads it as before', async () => {
    saved('tracked');
    await launch(named);
    expect(claims()).toHaveLength(1);
  });
});

it('a read that never ends holds the first registration for half a second, not on top of the other reads', async () => {
  dashboard({ apple_ads_token: true });
  hold = new Promise(() => {});
  h.native.getDeviceId = () => new Promise(() => {});
  const started = Date.now();
  await sdk.initialize(config);
  // The device id has 1.5 s. One after the other would be 2 s.
  expect(Date.now() - started).toBeGreaterThanOrEqual(1400);
  expect(Date.now() - started).toBeLessThan(1950);
  expect(installs()).toHaveLength(1);
  expect(savedInstall().asa_owed).toBe(true);
});

describe('consent', () => {
  it('enabled: false reads and sends nothing until a yes', async () => {
    await launch({ ...config, enabled: false });
    expect(reads).toBe(0);
    expect(h.requests).toEqual([]);
    await sdk.setEnabled(true);
    await h.settle();
    expect(installs()[0].asa_token).toBe(TOKEN);
  });

  it('a saved no holds a late token back until a yes', async () => {
    saved('tracked', { asa_owed: true });
    await launch({ ...config, enabled: false });
    await sdk.setEnabled(false);
    await close();
    await launch();
    expect(reads).toBe(0);
    expect(h.requests).toEqual([]);
    await sdk.setEnabled(true);
    await close();
    await launch();
    expect(claims()).toHaveLength(1);
  });

  it('a no while the token is read sends none', async () => {
    saved('tracked', { asa_owed: true });
    let release = () => {};
    hold = new Promise((r) => (release = r));
    await launch();
    expect(reads).toBe(1);
    await sdk.setEnabled(false);
    release();
    await h.settle();
    expect(claims()).toEqual([]);
    expect(savedInstall().asa_owed).toBe(true);
  });
});
