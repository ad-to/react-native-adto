import type { AdtoSdk } from '../src/Adto';
import { INSTALL_FILE } from '../src/internal/installState';
import { setNativeModuleForTest } from '../src/internal/native';
import { config, Harness } from './harness';

/**
 * A yes that starts collection waits for the dashboard's settings as the first
 * launch does, so a switch that is off there counts for the first pasteboard
 * read and the first Apple Ads token too.
 */
const SETTINGS = '/api/v1/sdk-config';
const INSTALLS = '/api/v1/app-installs';
const EVENTS = 'POST /api/v1/events';
const SETTINGS_FILE = '.adto_sdk_config.json';
const copied = 'https://demo.adto.app/spring?adto_click=abcdefgh1234';
const waiting = { ...config, enabled: false };

type Answer = { body: string };

let h: Harness;
let sdk: AdtoSdk;
/** The settings requests that wait for their answer, in order. */
let asked: ((answer: Answer) => void)[];
let pasteboardReads: number;
let tokenReads: number;

const dashboard = (reads: boolean): Answer => ({
  body: JSON.stringify({ app_id: 'app-1', read_clipboard_on_install: reads, apple_ads_token: reads, cache_seconds: 3600 }),
});
const installs = () => h.bodies(INSTALLS);
const pass = async (ms: number) => {
  await h.settle();
  await jest.advanceTimersByTimeAsync(ms);
  await h.settle();
};
const nothingRead = () => {
  expect(pasteboardReads).toBe(0);
  expect(tokenReads).toBe(0);
  expect(installs()).toEqual([]);
  expect(h.files.files.has(INSTALL_FILE)).toBe(false);
};

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  h = new Harness();
  h.os = 'ios';
  asked = [];
  pasteboardReads = 0;
  tokenReads = 0;
  const now = Date.now();
  Object.assign(h.native, {
    getInstallDates: async () => ({ executableCtime: now, libraryCtime: now, documentsCtime: now, keychainFirstInstall: now }),
    getDeviceInfo: async () => ({ model: 'iPhone16,1', manufacturer: 'Apple', osVersion: '17.5.1' }),
    getAttributionToken: async () => (tokenReads++, 'apple-ads-token'),
    pasteboardHasUrl: async () => true,
    readPasteboardUrl: async () => (pasteboardReads++, copied),
  });
  h.answer = async (r) => (r.path === SETTINGS ? new Promise<Answer>((resolve) => asked.push(resolve)) : undefined);
  sdk = h.sdk();
});
afterEach(async () => {
  for (const answer of asked) answer(dashboard(false));
  await sdk.dispose().catch(() => undefined);
  jest.useRealTimers();
  setNativeModuleForTest(null);
});

/** A start that waits for consent, then the first yes, whose settings request
 *  is on its way. */
async function sayYes() {
  await sdk.initialize(waiting);
  await sdk.setEnabled(true);
  await pass(1000);
  expect(asked).toHaveLength(1);
}

it('a switch that is off counts for the first read after a yes', async () => {
  await sayYes();
  nothingRead();
  asked[0](dashboard(false));
  await pass(0);
  expect(installs()).toHaveLength(1);
  expect(installs()[0]).not.toHaveProperty('clipboard_url');
  expect(installs()[0]).not.toHaveProperty('asa_token');
  expect([pasteboardReads, tokenReads]).toEqual([0, 0]);
});

it('a switch that is on lets it read, once', async () => {
  await sayYes();
  nothingRead();
  asked[0](dashboard(true));
  await pass(0);
  expect(installs()).toEqual([expect.objectContaining({ clipboard_url: copied, asa_token: 'apple-ads-token' })]);
  expect([pasteboardReads, tokenReads]).toEqual([1, 1]);
});

it('what needs no settings starts at once, and the events wait for the install', async () => {
  h.initialLink = 'https://demo.adto.app/summer';
  await sdk.initialize(waiting);
  await sdk.trackEvent('before');
  expect(h.paths).toEqual([]);
  await sdk.setEnabled(true);
  await pass(0);
  expect(h.paths).toEqual(expect.arrayContaining(['POST /api/v1/clicks', 'POST /api/v1/app-opens', 'POST /api/v1/device-ping']));
  // Neither a flush nor the app coming back starts the install early.
  h.appStateChange('background');
  h.appStateChange('active');
  const flushed = sdk.flush();
  await pass(1000);
  expect(h.paths).not.toContain(EVENTS);
  nothingRead();
  asked[0](dashboard(false));
  await pass(0);
  await flushed;
  expect(installs()).toHaveLength(1);
  expect(h.bodies('/api/v1/events')).toEqual([expect.objectContaining({ install_id: expect.any(String) })]);
});

it('without an answer it registers after 2.5 seconds, and the late answer is kept', async () => {
  await sdk.initialize(waiting);
  await sdk.setEnabled(true);
  await pass(2400);
  nothingRead();
  await pass(100);
  expect(installs()).toEqual([expect.objectContaining({ clipboard_url: copied })]);
  asked[0](dashboard(false));
  await pass(0);
  expect(JSON.parse(h.files.files.get(SETTINGS_FILE)!).config).toMatchObject({ read_clipboard_on_install: false });
  expect(installs()).toHaveLength(1);
});

it('without a connection it does not wait', async () => {
  h.answer = async (r) => {
    if (r.path === SETTINGS) throw new TypeError('Network request failed');
    return undefined;
  };
  await sdk.initialize(waiting);
  await sdk.setEnabled(true);
  await pass(0);
  expect(installs()).toHaveLength(1);
});

it('saved settings count at once, also old ones', async () => {
  h.files.files.set(
    SETTINGS_FILE,
    JSON.stringify({ fetched_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), config: JSON.parse(dashboard(false).body) }),
  );
  await sdk.initialize(waiting);
  await sdk.setEnabled(true);
  await pass(0);
  // Asked again, but not waited for.
  expect(asked).toHaveLength(1);
  expect(installs()).toHaveLength(1);
  expect([pasteboardReads, tokenReads]).toEqual([0, 0]);
});

it('a no while it waits: nothing is read, sent, saved or used up', async () => {
  await sayYes();
  await sdk.setEnabled(false);
  asked[0](dashboard(true));
  await pass(5 * 60_000);
  nothingRead();
  expect(h.files.files.has(SETTINGS_FILE)).toBe(false);

  // The next yes asks again, and its answer counts.
  await sdk.setEnabled(true);
  await pass(1000);
  expect(asked).toHaveLength(2);
  nothingRead();
  asked[1](dashboard(true));
  await pass(0);
  expect(installs()).toEqual([expect.objectContaining({ attempt: 1, clipboard_url: copied, asa_token: 'apple-ads-token' })]);
});

it.each([
  ['the first launch', config],
  ['an earlier yes', waiting],
])('a no and a yes while %s waits: the last yes counts', async (_name, start) => {
  const started = sdk.initialize(start);
  if (start === waiting) {
    await started;
    await sdk.setEnabled(true);
  }
  await pass(0);
  expect(asked).toHaveLength(1);
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  await pass(0);
  expect(asked).toHaveLength(2);
  // The answer to the first question is not used, and starts nothing.
  asked[0](dashboard(true));
  await pass(1000);
  nothingRead();
  asked[1](dashboard(false));
  await pass(0);
  await started;
  await pass(5 * 60_000);
  expect(installs()).toHaveLength(1);
  expect([pasteboardReads, tokenReads]).toEqual([0, 0]);
});

it('a dispose while it waits, with an event held: the dispose waits for the install, which registers once', async () => {
  await sdk.initialize(waiting);
  await sdk.trackEvent('before');
  await sdk.setEnabled(true);
  await pass(1000);
  let done = false;
  const disposed = sdk.dispose().then(() => (done = true));
  await pass(1000);
  expect(done).toBe(false);
  expect(pasteboardReads).toBe(0);
  expect(installs()).toEqual([]);
  await pass(600);
  await disposed;
  expect(installs()).toEqual([expect.objectContaining({ attempt: 1 })]);
  expect(h.bodies('/api/v1/events')).toEqual([expect.objectContaining({ install_id: expect.any(String) })]);
});

it('a dispose while it waits, with nothing queued: the install is left to the next start, which waits for its own answer', async () => {
  await sayYes();
  await sdk.dispose();
  const second = sdk.initialize(waiting);
  await pass(0);
  expect(asked).toHaveLength(2);
  // The first start's wait ends 2.5 seconds after the yes, the second's later.
  await pass(1600);
  nothingRead();
  asked[1](dashboard(false));
  await second;
  await pass(5 * 60_000);
  expect(installs()).toEqual([expect.objectContaining({ attempt: 1 })]);
  expect([pasteboardReads, tokenReads]).toEqual([0, 0]);
});
