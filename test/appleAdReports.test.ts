import type { AdtoSdk } from '../src/Adto';
import { parseSdkConfig, sdkConfigToJson } from '../src/models/sdkConfig';
import { config, Harness } from './harness';

// Apple's copies of ad reports: what the install says about the two lines in
// the Info.plist, and the hint for the developer when they are missing.
const SETTINGS = '/api/v1/sdk-config';
const SETTINGS_FILE = '.adto_sdk_config.json';
const INSTALLS = '/api/v1/app-installs';
const ADTO = { NSAdvertisingAttributionReportEndpoint: 'https://adto.app', AttributionCopyEndpoint: 'https://adto.app' };
const FOREIGN = { NSAdvertisingAttributionReportEndpoint: 'https://tool.example.com' };
const line = (key: string) => `<key>${key}</key>\n<string>https://adto.app</string>`;
const SKAN = 'NSAdvertisingAttributionReportEndpoint';
const AAK = 'AttributionCopyEndpoint';
const LINES = `${line(SKAN)}\n${line(AAK)}`;
const WANTED = { apple_ad_reports: true, apple_ad_reports_endpoint: 'https://adto.app' };

let h: Harness;
let sdk: AdtoSdk;
/** What the native read answers, and when set, what the answer waits for. */
let endpoints: Record<string, string> | null;
let hold: Promise<void> | null;
let reads: number;
let printed: string[];
let spies: jest.SpyInstance[];

beforeEach(() => {
  h = new Harness();
  h.os = 'ios';
  endpoints = {};
  hold = null;
  reads = 0;
  h.native.getAdReportEndpoints = async () => {
    reads++;
    await hold;
    return endpoints;
  };
  printed = [];
  spies = (['log', 'warn', 'info', 'error'] as const).map((m) =>
    jest.spyOn(console, m).mockImplementation((...args: unknown[]) => void printed.push(args.join(' '))),
  );
  sdk = h.sdk();
});
afterEach(async () => {
  await sdk.dispose();
  for (const spy of spies) spy.mockRestore();
});

const debug = { ...config, enableDebugLogging: true };
async function launch(with_: Parameters<AdtoSdk['initialize']>[0] = debug) {
  await sdk.initialize(with_);
  await h.settle();
}
const answer = (fields: Record<string, unknown> = WANTED) =>
  (h.responses[SETTINGS] = { body: JSON.stringify({ app_id: 'app-1', ...fields }) });
/** Settings an earlier launch saved, [ageMs] ago. */
const cached = (fields: Record<string, unknown>, ageMs = 0) =>
  h.files.write(
    SETTINGS_FILE,
    JSON.stringify({ fetched_at: new Date(Date.now() - ageMs).toISOString(), config: { app_id: 'app-1', cache_seconds: 3600, ...fields } }),
  );
const hints = () => printed.filter((line) => line.includes("Apple's ad reports"));
const install = () => {
  expect(h.bodies(INSTALLS)).toHaveLength(1);
  return h.bodies(INSTALLS)[0];
};

describe('the install', () => {
  it.each([
    ['adto', ADTO],
    ['partial', { ...ADTO, ...FOREIGN }],
    ['partial', { [AAK]: 'https://adto.app' }],
    ['other', FOREIGN],
    ['none', {}],
  ])('says "%s"', async (word, keys) => {
    endpoints = keys as Record<string, string>;
    await launch(config);
    expect(install().apple_ad_reports_endpoint).toBe(word);
  });

  it('never names the other address, and no request does', async () => {
    endpoints = FOREIGN;
    answer();
    await launch();
    expect(install().apple_ad_reports_endpoint).toBe('other');
    for (const r of h.requests) expect(`${r.path}?${r.query} ${r.body}`).not.toContain('tool.');
  });

  it.each([
    ['answers nothing', () => (endpoints = null)],
    ['is not in this build', () => delete h.native.getAdReportEndpoints],
    ['fails', () => (h.native.getAdReportEndpoints = () => Promise.reject(new Error('no')))],
  ])('says nothing when the read %s', async (_name, change) => {
    change();
    answer();
    await launch();
    expect(install()).not.toHaveProperty('apple_ad_reports_endpoint');
    expect(hints()).toEqual([]);
    expect((await sdk.diagnostics()).warnings).toEqual([]);
  });

  it('does not wait for a read that hangs', async () => {
    let release = () => {};
    hold = new Promise((r) => (release = r));
    const began = Date.now();
    await sdk.initialize(config);
    // Less than the 1.5 seconds that the other reads have.
    expect(Date.now() - began).toBeLessThan(1400);
    expect(install()).not.toHaveProperty('apple_ad_reports_endpoint');
    release();
  });

  it('says nothing on Android, and nothing is read there', async () => {
    h.os = 'android';
    endpoints = ADTO;
    answer();
    await launch();
    expect(install()).not.toHaveProperty('apple_ad_reports_endpoint');
    expect(reads).toBe(0);
    expect(hints()).toEqual([]);
  });
});

describe('the hint', () => {
  it('has the Expo option, the lines to paste, the file, and the way to turn it off', async () => {
    answer();
    await launch();
    expect(hints()).toHaveLength(1);
    const [hint] = hints();
    expect(hint).toContain('"appleAdReports": true');
    expect(hint).toContain('Info.plist');
    expect(hint).toContain(`\n${LINES}\n`);
    expect(hint).toContain('dashboard');
    expect(hint).not.toContain('another tool');
  });

  it('says what replacing another address does, without naming it', async () => {
    endpoints = FOREIGN;
    answer();
    await launch();
    expect(hints()).toHaveLength(1);
    const [hint] = hints();
    expect(hint).toContain('go to another tool');
    expect(hint).toContain("stops that tool's reports");
    expect(hint).toContain(`\n${LINES}\n`);
    expect(hint).toContain('dashboard');
    // The option leaves another address as it is, so it does not help here.
    expect(hint).not.toContain('appleAdReports');
    expect(printed.join()).not.toContain('tool.example.com');
  });

  it.each([
    [SKAN, { [AAK]: 'https://adto.app' }],
    [AAK, { [SKAN]: 'https://adto.app', [AAK]: ' ' }],
  ])('has only the line that is missing: %s', async (missing, keys) => {
    endpoints = keys as Record<string, string>;
    answer();
    await launch();
    expect(hints()).toHaveLength(1);
    const [hint] = hints();
    expect(hint).toContain('only in part');
    expect(hint).toContain(`\n${line(missing)}\n`);
    expect(hint).not.toContain(missing === SKAN ? AAK : SKAN);
    expect(hint).toContain('"appleAdReports": true');
    expect(hint).toContain("your target's Info.plist");
    expect(hint).toContain('dashboard');
    expect(hint).not.toContain('tool');
    expect((await sdk.diagnostics()).warnings).toHaveLength(1);
  });

  it('says who gets the other part, and how to change that', async () => {
    endpoints = { ...ADTO, ...FOREIGN };
    answer();
    await launch();
    expect(hints()).toHaveLength(1);
    const [hint] = hints();
    expect(hint).toContain('only in part');
    expect(hint).toContain('another tool gets these reports');
    expect(hint).toContain("stops that tool's reports");
    expect(hint).toContain(`\n${line(SKAN)}\n`);
    expect(hint).not.toContain(AAK);
    expect(hint).toContain('dashboard');
    // The option leaves another address as it is, so it does not help here.
    expect(hint).not.toContain('appleAdReports');
    expect(printed.join()).not.toContain('tool.example.com');
  });

  it('is not there when both keys have the address of AdTo', async () => {
    endpoints = { ...ADTO, AttributionCopyEndpoint: 'https://www.adto.app/' };
    answer();
    await launch();
    expect(hints()).toEqual([]);
    expect((await sdk.diagnostics()).warnings).toEqual([]);
  });

  it.each([
    ['does not say that the setup has begun', {}],
    ['says null', { apple_ad_reports_endpoint: null }],
    ['has no address', { apple_ad_reports_endpoint: ' ' }],
    ['has the reports off', { ...WANTED, apple_ad_reports: false }],
  ])('is not there when the server %s', async (_name, fields) => {
    answer(fields);
    await launch();
    expect(hints()).toEqual([]);
    expect((await sdk.diagnostics()).warnings).toEqual([]);
  });

  it('is printed with debug logging only', async () => {
    answer();
    await launch(config);
    const report = await sdk.diagnostics();
    expect(printed).toEqual([]);
    // The app asked, so it gets the answer.
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain(LINES);
  });

  it('is printed once in a launch, also next to diagnostics', async () => {
    answer();
    await launch();
    for (let i = 0; i < 2; i++) expect((await sdk.diagnostics()).warnings[0]).toContain(LINES);
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await h.settle();
    expect(hints()).toHaveLength(1);

    await sdk.dispose();
    sdk = h.sdk();
    await launch();
    expect(hints()).toHaveLength(2);
  });

  it('comes from fresh saved settings, without a request', async () => {
    await cached(WANTED);
    await launch();
    expect(h.paths).not.toContain(`GET ${SETTINGS}`);
    expect(hints()).toHaveLength(1);
  });

  it('follows the new settings, not old ones', async () => {
    await cached(WANTED, 2 * 3_600_000);
    answer({ apple_ad_reports_endpoint: null });
    await launch();
    expect(hints()).toEqual([]);
  });

  it('is not there for an answer that comes after a no', async () => {
    // Old settings: the start does not wait for the new ones.
    await cached({}, 2 * 3_600_000);
    let give = (_: { body: string }) => {};
    h.answer = async (r) => (r.path === SETTINGS ? new Promise<{ body: string }>((resolve) => (give = resolve)) : undefined);
    await launch();
    await sdk.setEnabled(false);
    give({ body: JSON.stringify({ app_id: 'app-1', ...WANTED }) });
    await h.settle();
    expect(hints()).toEqual([]);
  });

  it('does not hold up the start', async () => {
    let release = () => {};
    hold = new Promise((r) => (release = r));
    await cached(WANTED);
    // Collection off: no install waits for its own read.
    const began = Date.now();
    await sdk.initialize({ ...debug, enabled: false });
    expect(Date.now() - began).toBeLessThan(400);
    expect(hints()).toEqual([]);
    release();
    await h.settle();
    expect(hints()).toHaveLength(1);
  });
});

it('the settings: on, and no address, unless the server says so', () => {
  const missing = parseSdkConfig({ app_id: 'a' });
  expect(missing).toMatchObject({ appleAdReports: true, appleAdReportsEndpoint: null });
  const set = parseSdkConfig({ app_id: 'a', apple_ad_reports: false, apple_ad_reports_endpoint: 'https://adto.app' });
  for (const c of [set, parseSdkConfig(sdkConfigToJson(set))])
    expect(c).toMatchObject({ appleAdReports: false, appleAdReportsEndpoint: 'https://adto.app' });
});
