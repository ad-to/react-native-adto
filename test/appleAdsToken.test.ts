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
/** Settings an earlier launch saved. */
const cached = (fields: Record<string, unknown>) => {
  h.files.files.set(
    SETTINGS_FILE,
    JSON.stringify({ fetched_at: new Date().toISOString(), config: { app_id: 'app-1', cache_seconds: 3600, ...fields } }),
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
      created_at: new Date(Date.now() - 86_400_000).toISOString(),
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

describe('a registration the server had already', () => {
  it('that an older version sent owes no token', async () => {
    saved('failed');
    replayed();
    await launch();
    expect(installs()[0].asa_token).toBe(TOKEN);
    await close();
    await launch();
    expect(claims()).toEqual([]);
  });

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

  it.each([['16.1'], ['16.5.1'], [null]])('a later launch on %s does not, until iOS is updated', async (version) => {
    osVersion = version;
    saved('tracked', { asa_owed: true });
    await launch();
    expect(reads).toBe(0);
    expect(claims()).toEqual([]);
    osVersion = '16.6';
    await close();
    await launch();
    expect(claims()).toHaveLength(1);
  });

  it('a later try does not, and the token stays owed', async () => {
    saved('failed');
    await launch();
    expect(installs()[0]).not.toHaveProperty('asa_token');
    expect(reads).toBe(0);
    expect(savedInstall().asa_owed).toBe(true);
  });

  it('an app that was there before it had this SDK does not', async () => {
    const day = 86_400_000;
    const made = Date.now() - 30 * day;
    h.native.getInstallDates = async () => ({ documentsCtime: made, libraryCtime: made, executableCtime: made + 29 * day });
    await launch();
    expect(installs()[0].install_state).toBe('update');
    expect(reads).toBe(0);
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
