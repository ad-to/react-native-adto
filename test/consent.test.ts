import type { AdtoSdk } from '../src/Adto';
import { AdtoError } from '../src/errors';
import { setNativeModuleForTest } from '../src/internal/native';
import { memoryFiles, nativeFiles } from '../src/internal/storage';
import { config, Harness, wire } from './harness';

const state = '.adto_sdk_state.json';
const queue = '.adto_event_queue.jsonl';
const waiting = { ...config, enabled: false };
const installs = '/api/v1/app-installs';
const marker = '.adto_logout.json';
const launch = 'https://demo.adto.app/spring';
let h: Harness;
let sdk: AdtoSdk;

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
}

beforeEach(() => {
  h = new Harness();
  sdk = h.sdk();
});

afterEach(async () => {
  await sdk.dispose();
  setNativeModuleForTest(null);
});

it('stops immediately, forgets customer, open and screen, and ignores activity until enabled again', async () => {
  h.initialLink = launch;
  await sdk.initialize(config);
  await h.settle();
  await sdk.identify({ customerId: 'old' });
  await sdk.trackScreenView('old');
  const identifying = sdk.identify({ customerId: 'in-flight' });
  const denial = sdk.setEnabled(false);
  const enabled = sdk.isEnabled();
  await Promise.all([identifying, denial, sdk.trackEvent('same-turn')]);
  await sdk.identify({ customerId: 'hidden' });
  await sdk.trackConversion({ revenue: 2 });
  await sdk.trackScreenView('hidden');
  expect(await enabled).toBe(false);
  expect(h.files.files.get(queue)).toBe('');
  const saved = JSON.parse(h.files.files.get(state)!);
  for (const key of ['customer_id', 'last_identify', 'last_open']) expect(saved).not.toHaveProperty(key);
  await sdk.setEnabled(true);
  await h.settle();
  await sdk.trackScreenView('new');
  await sdk.flush();
  expect(h.events().map((event) => event.event_name)).toEqual(['new']);
  for (const key of ['customer_id', 'open_slug', 'metadata']) expect(h.events()[0]).not.toHaveProperty(key);
});

it('routes links locally during denial without parking them for a later yes', async () => {
  await sdk.initialize(waiting);
  await sdk.setEnabled(false);
  h.open(launch);
  expect(await sdk.handleUrl('https://demo.adto.app/summer')).toMatchObject({ slug: 'summer', linkResolution: null });
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.bodies('/api/v1/clicks')).toEqual([]);
  expect(h.bodies('/api/v1/app-opens')).toEqual([]);
});

it('reports two failed writes of the no, clears the queue all the same and blocks a racing enable', async () => {
  await sdk.initialize(waiting);
  await sdk.trackEvent('pending');
  const write = h.files.write;
  const attempts: string[] = [];
  h.files.write = async (name, contents) => {
    attempts.push(name);
    if (name !== state) return write(name, contents);
    if (attempts.length === 1) throw new Error('disk full');
    return false;
  };
  const results = await Promise.allSettled([sdk.setEnabled(false), sdk.setEnabled(true)]);
  for (const result of results) {
    expect(result).toMatchObject({ status: 'rejected', reason: expect.any(AdtoError) });
    expect(result).toMatchObject({ reason: { type: 'configuration' } });
  }
  await sdk.trackEvent('hidden');
  expect(attempts).toEqual([state, state, marker, queue]);
  expect(h.files.files.get(queue)).toBe('');
  expect(await sdk.isEnabled()).toBe(false);
  h.files.write = write;
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.events()).toEqual([]);
});

it('does not send on the next start what waited under a no that could not be saved', async () => {
  await sdk.initialize(waiting);
  await sdk.trackEvent('pending');
  const write = h.files.write;
  h.files.write = async (name, contents) => (name === state ? false : write(name, contents));
  await expect(sdk.setEnabled(false)).rejects.toMatchObject({ type: 'configuration' });
  h.files.write = write;
  await sdk.dispose();
  // Nothing says no on disk, so the next start collects.
  sdk = h.sdk();
  await sdk.initialize(config);
  expect(await sdk.isEnabled()).toBe(true);
  await sdk.flush();
  await h.settle();
  expect(h.events()).toEqual([]);
});

it('sends the same identify again after a no that could not be saved', async () => {
  await sdk.initialize(config);
  await sdk.identify({ customerId: 'A' });
  const write = h.files.write;
  h.files.write = async (name, contents) => (name === state ? false : write(name, contents));
  await expect(sdk.setEnabled(false)).rejects.toMatchObject({ type: 'configuration' });
  h.files.write = write;
  expect(h.events()).toEqual([]);
  await sdk.dispose();
  sdk = h.sdk();
  await sdk.initialize(config);
  await sdk.identify({ customerId: 'A' });
  await sdk.flush();
  await h.settle();
  expect(h.events()).toMatchObject([{ type: 'identify', customer_id: 'A' }]);
  expect(h.files.files.has(marker)).toBe(false);
});

it('waits for a successful retry before clearing and for the clear before enabling', async () => {
  await sdk.initialize(waiting);
  await sdk.trackEvent('pending');
  const write = h.files.write;
  const retry = gate();
  const clear = gate();
  const attempts: string[] = [];
  h.files.write = async (name, data) => {
    attempts.push(name);
    if (attempts.length === 1) return false;
    if (attempts.length === 2) await retry.wait;
    if (name === queue) await clear.wait;
    return write(name, data);
  };
  const both = Promise.all([sdk.setEnabled(false), sdk.setEnabled(true)]);
  await h.settle();
  const beforeSave = [...attempts];
  retry.release();
  await h.settle();
  const beforeClear = [...attempts];
  clear.release();
  await both;
  await h.settle();
  expect(beforeSave).toEqual([state, state]);
  expect(beforeClear).toEqual([state, state, queue]);
  expect(await sdk.isEnabled()).toBe(true);
  expect(h.events()).toEqual([]);
});

it('restarts from the files just after saving denial and discards the interrupted queue unread', async () => {
  await sdk.initialize(waiting);
  await sdk.identify({ customerId: 'pending' });
  const write = h.files.write;
  let snapshot: Record<string, string> = {};
  h.files.write = async (name, data) => {
    const ok = await write(name, data);
    if (name === state && JSON.parse(data).enabled === false) snapshot = Object.fromEntries(h.files.files);
    return ok;
  };
  await sdk.setEnabled(false);
  await sdk.dispose();
  expect(snapshot[queue]).toContain('pending');
  h.files = memoryFiles(snapshot);
  const read = jest.spyOn(h.files, 'read');
  sdk = h.sdk();
  await sdk.initialize(config);
  expect(await sdk.isEnabled()).toBe(false);
  expect(read).not.toHaveBeenCalledWith(queue);
  await sdk.trackEvent('still-denied');
  expect(h.files.files.get(queue)).toBe('');
  expect(JSON.parse(snapshot[state])).toEqual({ enabled: false });
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.events()).toEqual([]);
});

it('rejects failed cleanup after saving denial, including on startup, then recovers on retry', async () => {
  await sdk.initialize(waiting);
  await sdk.trackEvent('pending');
  const write = h.files.write;
  h.files.write = async (name, data) => (name === queue ? false : write(name, data));
  await expect(sdk.setEnabled(false)).rejects.toMatchObject({ type: 'configuration' });
  expect(JSON.parse(h.files.files.get(state)!)).toEqual({ enabled: false });
  await expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
  expect(await sdk.isEnabled()).toBe(false);
  await sdk.dispose();
  sdk = h.sdk();
  await expect(sdk.initialize(config)).rejects.toMatchObject({ type: 'configuration' });
  expect(h.paths).toEqual([]);
  h.files.write = write;
  await sdk.initialize(config);
  expect(h.files.files.get(queue)).toBe('');
  expect(await sdk.isEnabled()).toBe(false);
});

it('removes context and events an older SDK kept under a saved denial', async () => {
  h.files.files.set(state, JSON.stringify({ enabled: false, customer_id: 'old', last_identify: 'old', install_id: 'keep' }));
  h.files.files.set(queue, '{"type":"custom","event_name":"old"}\n');
  await sdk.initialize(config);
  expect(JSON.parse(h.files.files.get(state)!)).toEqual({ enabled: false, install_id: 'keep' });
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.events()).toEqual([]);
});

it('serializes queue writes so a delayed enqueue cannot overwrite the clear', async () => {
  await sdk.initialize(waiting);
  const write = h.files.write;
  const pending = gate();
  h.files.write = async (name, data) => {
    if (name === queue && data) await pending.wait;
    return write(name, data);
  };
  const tracking = sdk.trackEvent('old');
  await h.settle();
  const denial = sdk.setEnabled(false);
  await h.settle();
  pending.release();
  await Promise.all([tracking, denial]);
  expect(h.files.files.get(queue)).toBe('');
});

it('deduplicates only the latest pending identity and stamps A after switching from A to B and back', async () => {
  await sdk.initialize(waiting);
  for (const customerId of ['A', 'B', 'A', 'A']) await sdk.identify({ customerId });
  await sdk.trackEvent('cart');
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.events().map((e) => e.customer_id)).toEqual(['A', 'B', 'A', 'A']);
  expect(h.events()[3].event_name).toBe('cart');
});

it('a gender changed before the first consent answer is queued and sent, a repeated one is skipped', async () => {
  await sdk.initialize(waiting);
  await sdk.identify({ customerId: 'A', gender: 'female' });
  await sdk.identify({ customerId: 'A', gender: 'male' });
  await sdk.identify({ customerId: 'A', gender: 'male' });
  await sdk.dispose();
  sdk = h.sdk();
  await sdk.initialize(waiting);
  await sdk.identify({ customerId: 'A', gender: 'male' });
  await sdk.identify({ customerId: 'A', gender: 'female' });
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.events().map((e) => e.gender)).toEqual(['f', 'm', 'f']);
});

it('a sign-in method changed before the first consent answer is queued and sent, a repeated one is skipped', async () => {
  await sdk.initialize(waiting);
  await sdk.identify({ customerId: 'A', signInMethod: 'google' });
  await sdk.identify({ customerId: 'A', signInMethod: 'apple' });
  await sdk.identify({ customerId: 'A', signInMethod: 'apple' });
  await sdk.dispose();
  sdk = h.sdk();
  await sdk.initialize(waiting);
  await sdk.identify({ customerId: 'A', signInMethod: 'apple' });
  await sdk.identify({ customerId: 'A', signInMethod: 'google' });
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.events().map((e) => e.sign_in_method)).toEqual(['google', 'apple', 'google']);
});

it('checks the saved queue after a restart, including changes of contact details and logout', async () => {
  const identity = { customerId: 'A', name: 'first' };
  await sdk.initialize(waiting);
  await sdk.identify(identity);
  await sdk.dispose();
  sdk = h.sdk();
  await sdk.initialize(waiting);
  await Promise.all([sdk.identify(identity), sdk.identify(identity)]);
  await sdk.identify({ ...identity, name: 'changed' });
  await sdk.logout();
  await sdk.identify({ ...identity, name: 'changed' });
  await sdk.setEnabled(true);
  await h.settle();
  expect(h.events().map((e) => e.name)).toEqual(['first', 'changed', 'changed']);
});

it('deduplicates simultaneous identical calls when enabled and remembers the identity across launches', async () => {
  await sdk.initialize(config);
  const identity = { customerId: 'A' };
  await Promise.all([sdk.identify(identity), sdk.identify(identity)]);
  await sdk.dispose();
  sdk = h.sdk();
  await sdk.initialize(config);
  await sdk.identify(identity);
  await sdk.flush();
  expect(h.events()).toHaveLength(1);
});

it('drops a batch waiting for the install even when consent returns before the response', async () => {
  const install = gate();
  h.answer = async (r) => {
    if (r.path === installs) await install.wait;
    return undefined;
  };
  const init = sdk.initialize(config);
  await h.settle();
  await sdk.trackEvent('old');
  const flush = sdk.flush();
  await h.settle();
  expect(h.bodies(installs)).toHaveLength(1);
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  install.release();
  await Promise.all([init, flush]);
  await h.settle();
  await sdk.trackEvent('fresh');
  await sdk.flush();
  expect(h.events().map((e) => e.event_name)).toEqual(['fresh']);
});

it('drops a batch taken as an opt-out begins, even when consent returns during the install try', async () => {
  const install = gate();
  h.answer = async (r) => {
    if (r.path === installs) await install.wait;
    return undefined;
  };
  const init = sdk.initialize(config);
  await h.settle();
  await sdk.identify({ customerId: 'old', email: 'old@example.com' });
  await sdk.trackEvent('before');
  const flush = sdk.flush();
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  install.release();
  await Promise.all([init, flush]);
  await h.settle();
  await sdk.trackEvent('fresh');
  await sdk.flush();
  expect(h.events().map((e) => e.event_name)).toEqual(['fresh']);
});

it('drops events held from an earlier launch after a yes, a no and a yes at start-up', async () => {
  await sdk.initialize(waiting);
  await sdk.identify({ customerId: 'old', email: 'old@example.com' });
  await sdk.trackEvent('before');
  await sdk.dispose();
  const install = gate();
  h.answer = async (r) => {
    if (r.path === installs) await install.wait;
    return undefined;
  };
  sdk = h.sdk();
  await sdk.initialize(waiting);
  await sdk.setEnabled(true);
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  install.release();
  await h.settle();
  await sdk.trackEvent('fresh');
  await sdk.flush();
  expect(h.events().map((e) => e.event_name)).toEqual(['fresh']);
});

it('does not send clicks or opens waiting for device reads during link resolution', async () => {
  h.deviceId = null;
  await sdk.initialize(config);
  await h.settle();
  const device = gate();
  h.native.getDeviceId = async () => {
    await device.wait;
    return 'old';
  };
  h.open(launch);
  await h.settle();
  expect(h.paths).toContain('GET /api/v1/resolve/demo/spring');
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  device.release();
  await h.settle();
  expect(h.bodies('/api/v1/clicks')).toEqual([]);
  expect(h.bodies('/api/v1/app-opens')).toEqual([]);
});

it.each([true, false])('cancels custom-domain lookup results after denial (parked %s)', async (parked) => {
  const url = 'https://go.acme.app/spring';
  if (parked) h.initialLink = url;
  await sdk.initialize({ ...config, enabled: !parked, linkDomains: ['go.acme.app'] });
  const account = gate();
  h.answer = async (r) => {
    if (r.path !== '/api/v1/sdk-config') return undefined;
    await account.wait;
    return { body: wire('sdk-config') };
  };
  if (parked) await sdk.setEnabled(true);
  else h.open(url);
  await h.settle();
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  account.release();
  await h.settle();
  expect(h.paths.filter((p) => /clicks|app-opens|resolve/.test(p))).toEqual([]);
});

it.each([401, 503])('does not retry an install refused with %i after denial', async (status) => {
  const reply = gate();
  h.answer = async (r) => {
    if (r.path !== installs) return undefined;
    await reply.wait;
    return { status, body: '{"error":{"code":"stale_timestamp"}}', headers: { 'retry-after': '0' } };
  };
  const init = sdk.initialize(config);
  await h.settle();
  await sdk.setEnabled(false);
  h.serverClock = () => Date.now() + 3600000;
  reply.release();
  await init;
  expect(h.bodies(installs)).toHaveLength(1);
});

it('cancels a retry already sleeping in install backoff', async () => {
  h.responses[installs] = { status: 503, body: 'busy', headers: { 'retry-after': '1' } };
  const init = sdk.initialize(config);
  await h.settle();
  expect(h.bodies(installs)).toHaveLength(1);
  await sdk.setEnabled(false);
  await init;
  expect(h.bodies(installs)).toHaveLength(1);
});

it('registers afresh when consent returns during install reads', async () => {
  const ad = gate();
  let first = true;
  const init = sdk.initialize({
    ...config,
    advertisingIdProvider: async () => {
      if (!first) return { id: 'fresh' };
      first = false;
      await ad.wait;
      return { id: 'old' };
    },
  });
  await h.settle();
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  ad.release();
  await init;
  await h.settle();
  expect(h.bodies(installs).map((body) => body.ad_id)).toEqual(['fresh']);
});

it('ends opted out when the opt-out follows an enable in the same turn', async () => {
  await sdk.initialize(waiting);
  await sdk.trackEvent('old');
  await Promise.all([sdk.setEnabled(true), sdk.setEnabled(false)]);
  await h.settle();
  expect(await sdk.isEnabled()).toBe(false);
  expect(JSON.parse(h.files.files.get(state)!)).toMatchObject({ enabled: false });
  expect(h.files.files.get(queue)).toBe('');
  expect(h.paths).not.toContain('POST /api/v1/events');
});

it('does not report a launch link that was still being read across an opt-out', async () => {
  const read = gate();
  const environment = h.environment;
  h.environment = () => {
    const env = environment();
    return { ...env, linking: { ...env.linking!, getInitialURL: () => read.wait.then(() => launch) } };
  };
  sdk = h.sdk();
  const init = sdk.initialize(config);
  await h.settle();
  await sdk.setEnabled(false);
  await sdk.setEnabled(true);
  read.release();
  await init;
  await h.settle();
  expect(h.paths.filter((p) => /clicks|app-opens|resolve/.test(p))).toEqual([]);
});

it('does not send a claim again after a clock refusal once opted out', async () => {
  await sdk.initialize(config);
  await h.settle();
  const claim = '/api/v1/app-installs/';
  const reply = gate();
  h.answer = async (r) => {
    if (!r.path.startsWith(claim)) return undefined;
    await reply.wait;
    return { status: 401, body: '{"error":{"code":"stale_timestamp"}}' };
  };
  sdk.handlePastedUrl(`${launch}?adto_click=abcdefgh12345678`);
  await h.settle();
  const claims = () => h.paths.filter((p) => p.endsWith('/claim')).length;
  expect(claims()).toBe(1);
  await sdk.setEnabled(false);
  h.serverClock = () => Date.now() + 3600000;
  reply.release();
  await h.settle();
  expect(claims()).toBe(1);
});

describe('a saved choice that cannot be read', () => {
  const denial = JSON.stringify({ enabled: false, customer_id: 'old', install_id: 'keep' });
  const stored = '{"type":"custom","event_name":"old"}\n';
  let disk: Map<string, string>;
  let failing: boolean;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => warn.mockRestore());

  /** The SDK on the native module's state files, as on a phone. */
  function launchOn(os: string, saved: string | null = denial): AdtoSdk {
    h.os = os;
    disk = new Map([[queue, stored], ...(saved == null ? [] : [[state, saved] as const])]);
    failing = false;
    h.native.readState = async (name) => {
      if (failing && name === state) throw new Error('protected data is not available');
      return disk.get(name) ?? null;
    };
    h.native.writeState = async (name, contents) => {
      disk.set(name, contents);
      return true;
    };
    h.native.deleteState = async (name) => disk.delete(name);
    return restart();
  }

  function restart(): AdtoSdk {
    return (sdk = h.sdk({ files: nativeFiles }));
  }

  /** Everything an app does that could send or write. */
  async function use(): Promise<void> {
    await h.settle();
    await sdk.identify({ customerId: 'A' });
    await sdk.trackEvent('hidden');
    await sdk.trackScreenView('hidden');
    await sdk.logout();
    h.open(launch);
    await sdk.flush();
    await h.settle();
    await sdk.dispose();
  }

  async function expectUntouched(saved: string): Promise<void> {
    const clicks: unknown[] = [];
    sdk.onLinkClick((click) => clicks.push(click));
    await sdk.initialize(config);
    expect(await sdk.isEnabled()).toBe(false);
    await use();
    expect(clicks).toMatchObject([{ slug: 'spring', linkResolution: null }]);
    expect(h.paths).toEqual([]);
    expect(disk.get(state)).toBe(saved);
    expect(disk.get(queue)).toBe(stored);
  }

  it.each(['ios', 'android'])('on %s a read error keeps the SDK off and the stored data as it was', async (os) => {
    launchOn(os);
    failing = true;
    await expectUntouched(denial);
  });

  it.each(['', '{"enabled":fal', 'null', '[]', '{"enabled":"false"}'])('treats the malformed state %j the same way', async (saved) => {
    launchOn('ios', saved);
    await expectUntouched(saved);
  });

  it.each(['ios', 'android'])('on %s honours the denial at the next start that can read it', async (os) => {
    launchOn(os);
    failing = true;
    await sdk.initialize(config);
    await use();
    failing = false;
    await restart().initialize(config);
    await h.settle();
    expect(await sdk.isEnabled()).toBe(false);
    expect(h.paths).toEqual([]);
    expect(JSON.parse(disk.get(state)!)).toEqual({ enabled: false, install_id: 'keep' });
    expect(disk.get(queue)).toBe('');
  });

  it.each(['ios', 'android'])('on %s takes a new yes, sends nothing stored before it and saves it', async (os) => {
    launchOn(os);
    failing = true;
    await sdk.initialize(config);
    await Promise.all([sdk.setEnabled(true), sdk.trackEvent('same-turn')]);
    failing = false;
    await h.settle();
    await sdk.trackEvent('new');
    await sdk.flush();
    await h.settle();
    expect(await sdk.isEnabled()).toBe(true);
    // Made while the stored events were still being cleared: ignored.
    expect(h.events().map((e) => e.event_name)).toEqual(['new']);
    for (const event of h.events()) expect(event).not.toHaveProperty('customer_id');
    expect(JSON.parse(disk.get(state)!)).toMatchObject({ enabled: true });
  });

  it('takes a new no, saves it and clears the stored events', async () => {
    launchOn('ios', 'corrupt');
    await sdk.initialize(config);
    await sdk.setEnabled(false);
    expect(JSON.parse(disk.get(state)!)).toEqual({ enabled: false });
    expect(disk.get(queue)).toBe('');
    expect(h.paths).toEqual([]);
  });

  it('refuses a yes while the stored events cannot be cleared, stays off and takes a later one', async () => {
    launchOn('ios');
    failing = true;
    await sdk.initialize(config);
    const write = h.native.writeState!;
    h.native.writeState = async (name, contents) => (name === queue ? false : write(name, contents));
    await expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
    expect(await sdk.isEnabled()).toBe(false);
    await sdk.identify({ customerId: 'A' });
    await sdk.trackEvent('hidden');
    h.open(launch);
    await sdk.flush();
    await h.settle();
    expect(h.paths).toEqual([]);
    expect(disk.get(state)).toBe(denial);
    expect(disk.get(queue)).toBe(stored);

    h.native.writeState = write;
    await sdk.setEnabled(true);
    await h.settle();
    expect(await sdk.isEnabled()).toBe(true);
    expect(JSON.parse(disk.get(state)!)).toMatchObject({ enabled: true });
    expect(JSON.parse(disk.get(state)!)).not.toHaveProperty('customer_id');
    await sdk.trackEvent('new');
    await sdk.flush();
    expect(h.events().map((e) => e.event_name)).toEqual(['new']);
    expect(disk.get(queue)).toBe('');
  });

  it('collects after a yes whose save fails, the stored events being gone', async () => {
    launchOn('ios');
    failing = true;
    await sdk.initialize(config);
    const write = h.native.writeState!;
    h.native.writeState = async (name, contents) => (name === state ? false : write(name, contents));
    await sdk.setEnabled(true);
    expect(await sdk.isEnabled()).toBe(true);
    expect(disk.get(queue)).toBe('');
  });

  it.each(['{"enabled":false,"customer_id":"ol', '{ "enabled" : false, "install_id": "ke'])(
    'applies the denial a cut-short file still names: %j',
    async (saved) => {
      launchOn('android', saved);
      await sdk.initialize(config);
      await h.settle();
      expect(await sdk.isEnabled()).toBe(false);
      expect(JSON.parse(disk.get(state)!)).toEqual({ enabled: false });
      expect(disk.get(queue)).toBe('');
      await sdk.setEnabled(true);
      await h.settle();
      await sdk.flush();
      expect(h.events()).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('applies the yes a cut-short file still names', async () => {
    launchOn('android', '{"enabled":true,"customer_id":"ol');
    await sdk.initialize({ ...config, enabled: false });
    expect(await sdk.isEnabled()).toBe(true);
    await h.settle();
    await sdk.flush();
    expect(h.events().map((e) => e.event_name)).toEqual(['old']);
    expect(h.bodies(installs)).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps an empty file off on every start and says it is corrupt', async () => {
    launchOn('android', '');
    for (let start = 1; start <= 3; start++) {
      if (start > 1) restart();
      await sdk.initialize(config);
      expect(await sdk.isEnabled()).toBe(false);
      h.appStateChange('active');
      await h.settle();
      expect(warn).toHaveBeenCalledTimes(start);
      expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('corrupt'));
      await sdk.dispose();
    }
    expect(h.paths).toEqual([]);
    expect(disk.get(state)).toBe('');
    expect(disk.get(queue)).toBe(stored);
  });

  it('warns once of a read error with debug logging off', async () => {
    launchOn('ios');
    failing = true;
    await sdk.initialize(config);
    h.appStateChange('active');
    await h.settle();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
  });

  const named = JSON.stringify({ enabled: true, customer_id: 'old', last_identify: 'old', install_id: 'keep' });

  it('records a logout made while unreadable and applies it at the next start that can read', async () => {
    launchOn('ios', named);
    failing = true;
    await sdk.initialize(config);
    await sdk.logout();
    await sdk.identify({ customerId: 'ignored' });
    expect(disk.get(state)).toBe(named);
    expect(disk.has(marker)).toBe(true);
    await sdk.dispose();

    failing = false;
    await restart().initialize(config);
    await h.settle();
    await sdk.trackEvent('new');
    await sdk.flush();
    expect(h.events().find((e) => e.event_name === 'new')).not.toHaveProperty('customer_id');
    const saved = JSON.parse(disk.get(state)!);
    expect(saved).toMatchObject({ enabled: true });
    expect(saved).not.toHaveProperty('customer_id');
    expect(saved).not.toHaveProperty('last_identify');
    expect(disk.has(marker)).toBe(false);
  });

  it('keeps the logout record until the state without the customer is saved', async () => {
    launchOn('ios', named);
    failing = true;
    await sdk.initialize(config);
    await sdk.logout();
    await sdk.dispose();
    failing = false;
    const write = h.native.writeState!;
    h.native.writeState = async (name, contents) => (name === state ? false : write(name, contents));
    await restart().initialize(config);
    await h.settle();
    await sdk.trackEvent('new');
    await sdk.flush();
    expect(h.events().find((e) => e.event_name === 'new')).not.toHaveProperty('customer_id');
    expect(disk.has(marker)).toBe(true);
  });

  it('drops the logout record once a new yes replaces the stored state, so a later customer stays', async () => {
    launchOn('ios', named);
    failing = true;
    await sdk.initialize(config);
    await sdk.logout();
    await sdk.setEnabled(true);
    expect(disk.has(marker)).toBe(false);
    await sdk.identify({ customerId: 'next' });
    await sdk.dispose();
    failing = false;
    await restart().initialize(config);
    expect(JSON.parse(disk.get(state)!)).toMatchObject({ customer_id: 'next' });
  });

  it.each(['ios', 'android'])('on %s reads again in the foreground and applies a saved denial', async (os) => {
    launchOn(os);
    failing = true;
    await sdk.initialize(config);
    failing = false;
    h.appStateChange('background');
    await h.settle();
    expect(disk.get(queue)).toBe(stored);
    h.appStateChange('active');
    await h.settle();
    expect(await sdk.isEnabled()).toBe(false);
    expect(JSON.parse(disk.get(state)!)).toEqual({ enabled: false, install_id: 'keep' });
    expect(disk.get(queue)).toBe('');
    h.open(launch);
    await sdk.flush();
    await h.settle();
    expect(h.paths).toEqual([]);
  });

  it.each(['ios', 'android'])('on %s reads again in the foreground and collects under a saved yes', async (os) => {
    launchOn(os, named);
    failing = true;
    await sdk.initialize(config);
    h.appStateChange('active');
    await h.settle();
    expect(await sdk.isEnabled()).toBe(false);
    expect(h.paths).toEqual([]);

    failing = false;
    h.appStateChange('active');
    h.appStateChange('active');
    await h.settle();
    expect(await sdk.isEnabled()).toBe(true);
    expect(h.bodies(installs)).toHaveLength(1);
    expect(h.events().map((e) => e.event_name)).toEqual(['old']);
    h.open(launch);
    await h.settle();
    expect(h.bodies('/api/v1/app-opens')).toHaveLength(1);
    await sdk.trackEvent('new');
    await sdk.flush();
    expect(h.events().find((e) => e.event_name === 'new')).toMatchObject({ customer_id: 'old' });
  });

  it('applies a logout made while unreadable when the foreground read succeeds', async () => {
    launchOn('ios', named);
    failing = true;
    await sdk.initialize(config);
    await sdk.logout();
    failing = false;
    h.appStateChange('active');
    await h.settle();
    await sdk.trackEvent('new');
    await sdk.flush();
    expect(h.events().find((e) => e.event_name === 'new')).not.toHaveProperty('customer_id');
    expect(disk.has(marker)).toBe(false);
  });

  it('keeps an answer given while the foreground read is under way', async () => {
    launchOn('ios', named);
    failing = true;
    await sdk.initialize(config);
    failing = false;
    const slow = holdRead(state);
    h.appStateChange('active');
    await h.settle();
    await sdk.setEnabled(false);
    slow.release();
    await h.settle();
    expect(await sdk.isEnabled()).toBe(false);
    expect(JSON.parse(disk.get(state)!)).toEqual({ enabled: false });
    expect(h.paths).toEqual([]);
  });

  /** The next reads of [file] answer, with what it holds when asked, only
   *  once released. */
  function holdRead(file: string) {
    const read = h.native.readState!;
    const slow = gate();
    h.native.readState = async (name) => {
      const held = read(name);
      if (name === file) await slow.wait;
      return held;
    };
    return slow;
  }

  it.each([state, marker])('applies a logout made while the foreground read of %s is under way', async (file) => {
    launchOn('ios', named);
    failing = true;
    await sdk.initialize(config);
    failing = false;
    const slow = holdRead(file);
    h.appStateChange('active');
    await h.settle();
    await sdk.logout();
    slow.release();
    await h.settle();
    await sdk.trackEvent('new');
    await sdk.flush();
    expect(h.events().find((e) => e.event_name === 'new')).not.toHaveProperty('customer_id');
    expect(JSON.parse(disk.get(state)!)).not.toHaveProperty('customer_id');
    expect(disk.has(marker)).toBe(false);
  });

  it('refuses a yes that cannot clear, even when the foreground read answered first', async () => {
    launchOn('ios');
    failing = true;
    await sdk.initialize(config);
    failing = false;
    const write = h.native.writeState!;
    const clearing = gate();
    h.native.writeState = async (name, contents) => {
      if (name !== queue) return write(name, contents);
      await clearing.wait;
      return false;
    };
    const slow = holdRead(state);
    h.appStateChange('active');
    await h.settle();
    const yes = expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
    slow.release();
    await h.settle();
    clearing.release();
    await yes;
    expect(await sdk.isEnabled()).toBe(false);
    expect(JSON.parse(disk.get(state)!)).toMatchObject({ enabled: false });
    expect(disk.get(queue)).toBe(stored);
  });

  it('refuses a yes after the foreground read found a denial it could not clear', async () => {
    launchOn('ios');
    failing = true;
    await sdk.initialize(config);
    const write = h.native.writeState!;
    h.native.writeState = async (name, contents) => (name === queue ? false : write(name, contents));
    failing = false;
    h.appStateChange('active');
    await h.settle();
    await expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
    expect(await sdk.isEnabled()).toBe(false);
    h.native.writeState = write;
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await h.settle();
    expect(h.events()).toEqual([]);
  });

  it('lets a no that follows the yes in the same turn win', async () => {
    launchOn('ios');
    failing = true;
    await sdk.initialize(config);
    await Promise.all([sdk.setEnabled(true), sdk.setEnabled(false)]);
    await h.settle();
    expect(await sdk.isEnabled()).toBe(false);
    expect(JSON.parse(disk.get(state)!)).toMatchObject({ enabled: false });
    expect(disk.get(queue)).toBe('');
  });

  /** A foreground read and a yes whose clear fails, begun in either order,
   *  over a saved yes. */
  it.each(['the yes, then the read', 'the read, then the yes'])('keeps off after a failed clear over a saved yes: %s', async (order) => {
    launchOn('android', named);
    failing = true;
    await sdk.initialize(config);
    await h.settle();
    failing = false;
    const write = h.native.writeState!;
    const clearing = gate();
    h.native.writeState = async (name, contents) => {
      if (name !== queue) return write(name, contents);
      await clearing.wait;
      return false;
    };
    const slow = holdRead(state);
    const yes = () => expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
    let refused: Promise<void>;
    if (order === 'the yes, then the read') {
      refused = yes();
      await h.settle();
      h.appStateChange('active');
      slow.release();
    } else {
      h.appStateChange('active');
      await h.settle();
      refused = yes();
      await h.settle();
      slow.release();
    }
    await h.settle();
    clearing.release();
    await refused;
    // Nor does a later read bring the saved yes back past the clear it owes.
    h.appStateChange('active');
    await h.settle();
    expect(await sdk.isEnabled()).toBe(false);
    await sdk.flush();
    await h.settle();
    expect(h.paths).toEqual([]);
    expect(disk.get(state)).toBe(named);
    expect(disk.get(queue)).toBe(stored);

    h.native.writeState = write;
    await sdk.setEnabled(true);
    await h.settle();
    await sdk.flush();
    expect(await sdk.isEnabled()).toBe(true);
    expect(h.events()).toEqual([]);
  });

  /** A start that cannot read [saved], then a foreground read that can, its
   *  read of [file] held until the returned gate is released. */
  async function foreground(saved: string, file: string) {
    launchOn('ios', saved);
    failing = true;
    await sdk.initialize(config);
    failing = false;
    const slow = holdRead(file);
    h.appStateChange('active');
    await h.settle();
    return slow;
  }

  /** Make the native writes [fails] names fail; the returned function ends that. */
  function failWrites(fails: (name: string) => boolean): () => void {
    const write = h.native.writeState!;
    h.native.writeState = async (name, contents) => (fails(name) ? false : write(name, contents));
    return () => {
      h.native.writeState = write;
    };
  }

  /** The names of the events [requests] carried. */
  const sentNames = (requests = h.requests) =>
    requests.filter((r) => r.path === '/api/v1/events').flatMap((r) => JSON.parse(r.body).events.map((e: any) => e.event_name));

  /** Runs [during] from inside the state write the foreground read makes for
   *  a logout record: after the read has applied what was saved, and before
   *  the foreground's own code goes on. */
  async function asTheReadApplies(saved: string, during: () => void): Promise<void> {
    launchOn('ios', saved);
    failing = true;
    await sdk.initialize(config);
    await sdk.logout();
    failing = false;
    const write = h.native.writeState!;
    let ran = false;
    h.native.writeState = (name, contents) => {
      if (name === state && !ran) {
        ran = true;
        during();
      }
      return write(name, contents);
    };
    h.appStateChange('active');
    await h.settle();
    expect(ran).toBe(true);
  }

  it('makes a yes wait for the clearing of a denial the foreground read has just applied', async () => {
    let yes!: Promise<void>;
    await asTheReadApplies(denial, () => (yes = sdk.setEnabled(true)));
    await yes;
    await sdk.flush();
    await h.settle();
    expect(sentNames()).not.toContain('old');
  });

  it('keeps a failed no given as the foreground read applies a saved yes', async () => {
    let no!: Promise<void>;
    let restore!: () => void;
    await asTheReadApplies(named, () => {
      restore = failWrites((name) => name === state);
      no = expect(sdk.setEnabled(false)).rejects.toMatchObject({ type: 'configuration' });
    });
    await no;
    restore();
    await expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
    expect(await sdk.isEnabled()).toBe(false);
    await sdk.setEnabled(false);
    await sdk.setEnabled(true);
    await h.settle();
    expect(sentNames()).not.toContain('old');
  });

  // A state file that is odd to JSON.parse or to look into. The native readers
  // keep a byte-order mark.
  it.each([
    '\uFEFF{"nested":{"enabled":true},"enabled":false}',
    '\uFEFF{"enabled":false}',
    '\n\uFEFF{"nested":{"enabled":true},"enabled":false}',
    ' \r\n\t{"enabled":false}',
    '{"nested":{"enabled":true},"enabled":false}x',
    '{"was":"a } \\" \\"enabled\\":true","enabled":false,"cus',
    '{"customer_id":"old","enabled":false,"las',
    '{"enabled":false}{"enabled":true}',
    '{"enabled":false}\0\0',
  ])('takes only the top-level denial from %j', async (saved) => {
    launchOn('android', saved);
    await sdk.initialize(config);
    await h.settle();
    await sdk.trackEvent('new');
    await sdk.flush();
    await h.settle();
    expect(await sdk.isEnabled()).toBe(false);
    expect(h.paths).toEqual([]);
    expect(disk.get(queue)).toBe('');
  });

  it.each([
    '\uFEFF[{"enabled":true}]',
    '\uFEFF"enabled":true',
    '[{"enabled":true}]x',
    '{"nested":{"enabled":true},"cus',
    '{"nested":[{"enabled":true',
    '{"was":"a } b","of":{"enabled":true}',
    '{"enabled":1,"was":{"enabled":true}}x',
    '{"was":"\\"enabled\\":true',
    '{"x":1}{"enabled":true}',
    '"{\\"enabled\\":true',
    // UTF-16 with its mark, decoded as the native readers do.
    new TextDecoder().decode(new Uint8Array([0xff, 0xfe, ...[...'{"enabled":true}'].flatMap((c) => [c.charCodeAt(0), 0])])),
  ])('takes no choice from %j', async (saved) => {
    launchOn('android', saved);
    await expectUntouched(saved);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('corrupt'));
  });

  it('applies a yes behind a byte-order mark', async () => {
    launchOn('android', '\uFEFF{"enabled":true,"customer_id":"old"}');
    await sdk.initialize(config);
    await h.settle();
    await sdk.trackEvent('new');
    await sdk.flush();
    expect(h.events().find((e) => e.event_name === 'new')).toMatchObject({ customer_id: 'old' });
  });

  /** A start under a saved yes with one event queued and not sent. */
  async function collecting(): Promise<void> {
    launchOn('ios', named);
    disk.delete(queue);
    await sdk.initialize(config);
    await h.settle();
    await sdk.trackEvent('old');
  }

  /** Fails the next state write, and holds the [held]th until released. */
  function holdStateWrite(held: number) {
    const write = h.native.writeState!;
    const slow = gate();
    let writes = 0;
    h.native.writeState = async (name, contents) => {
      if (name !== state) return write(name, contents);
      const n = ++writes;
      if (n === 1) return false;
      if (n === held) await slow.wait;
      return write(name, contents);
    };
    return slow;
  }

  /** Queues events, noting those the SDK was on to take. */
  function tracker() {
    const taken: string[] = [];
    const queued: Promise<void>[] = [];
    return {
      taken,
      queued,
      track(name: string): boolean {
        const on = sdk['sdkState'].enabled;
        if (on) taken.push(name);
        queued.push(sdk.trackEvent(name));
        return on;
      },
    };
  }

  it('lets no older opt-out clear what a later yes let in', async () => {
    await collecting();
    const slow = holdStateWrite(3);
    const noes = [sdk.setEnabled(false), sdk.setEnabled(false)];
    await h.settle();
    const yes = sdk.setEnabled(true);
    await h.settle();
    const events = tracker();
    const early = events.track('while-held');
    slow.release();
    await Promise.all([...noes, yes, ...events.queued]);
    events.track('fresh');
    await Promise.all(events.queued);
    await sdk.flush();
    expect(sentNames()).toEqual(events.taken);
    // The yes waited for both.
    expect(early).toBe(false);
    expect(await sdk.isEnabled()).toBe(true);
  });

  /** The first read of the state from here waits to be released, then answers
   *  as it would have when asked: one that was to fail still fails. */
  function holdStateRead() {
    const read = h.native.readState!;
    const slow = gate();
    let reads = 0;
    h.native.readState = async (name) => {
      if (name !== state) return read(name);
      const first = ++reads === 1;
      const answer = failing ? null : read(name);
      if (first) await slow.wait;
      if (!answer) throw new Error('protected data is not available');
      return answer;
    };
    return { release: slow.release, reads: () => reads };
  }

  /** A start that cannot read [saved], then a foreground whose read fails
   *  once released, with storage readable from here on. */
  async function failingForeground(saved: string) {
    launchOn('ios', saved);
    failing = true;
    await sdk.initialize(config);
    const slow = holdStateRead();
    h.appStateChange('active');
    await h.settle();
    failing = false;
    return slow;
  }

  function resume(): void {
    h.appStateChange('background');
    h.appStateChange('active');
  }

  it('reads once more for the foregrounds that came during a read that failed', async () => {
    const slow = await failingForeground(named);
    resume();
    resume();
    slow.release();
    await h.settle();
    expect(slow.reads()).toBe(2);
    expect(await sdk.isEnabled()).toBe(true);
    expect(sentNames()).toEqual(['old']);
  });

  it('reads no further than that while the state still cannot be read', async () => {
    const slow = await failingForeground(named);
    failing = true;
    resume();
    resume();
    slow.release();
    await h.settle();
    expect(slow.reads()).toBe(2);
    expect(await sdk.isEnabled()).toBe(false);
    failing = false;
    resume();
    await h.settle();
    expect(await sdk.isEnabled()).toBe(true);
  });

  /** Each place a call can land between the release of a foreground read and
   *  well past the end of what follows it, one microtask apart. */
  describe('an answer at every point of a foreground read', () => {
    const positions = 96;

    async function sweep(run: (position: number) => Promise<void>): Promise<void> {
      const failed: string[] = [];
      for (let position = 0; position < positions; position++) {
        h = new Harness();
        try {
          await run(position);
        } catch (e) {
          failed.push(`at ${position}: ${(e as Error).message}`);
        } finally {
          // A position that failed may still be starting up.
          await h.settle();
          await sdk.dispose();
        }
      }
      expect(failed).toEqual([]);
    }

    async function turns(count: number): Promise<void> {
      for (let i = 0; i < count; i++) await null;
    }

    it.each([state, marker])('a yes over a saved denial, the read of %s held', async (file) => {
      await sweep(async (position) => {
        const slow = await foreground(denial, file);
        slow.release();
        await turns(position);
        // The sweep begins before the read is applied and ends past the clear.
        if (position === 0) expect(disk.get(queue)).toBe(stored);
        if (position === positions - 1) expect(disk.get(queue)).toBe('');
        await sdk.setEnabled(true);
        await h.settle();
        await sdk.flush();
        await h.settle();
        expect(sentNames()).not.toContain('old');
      });
    });

    it.each([state, marker])('a yes over a saved denial that cannot be cleared, the read of %s held', async (file) => {
      await sweep(async (position) => {
        const slow = await foreground(denial, file);
        const restore = failWrites((name) => name === queue);
        slow.release();
        await turns(position);
        await expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
        await h.settle();
        expect(await sdk.isEnabled()).toBe(false);
        expect(h.paths).toEqual([]);
        restore();
        await sdk.setEnabled(false);
        await sdk.setEnabled(true);
        await h.settle();
        await sdk.flush();
        expect(sentNames()).not.toContain('old');
      });
    });

    it.each([state, marker])('a no that cannot be saved over a saved yes, the read of %s held', async (file) => {
      await sweep(async (position) => {
        const slow = await foreground(named, file);
        slow.release();
        await turns(position);
        // What was sent before the no was sent under the saved yes.
        const before = h.requests.length;
        if (position === 0) expect(before).toBe(0);
        if (position === positions - 1) expect(sentNames()).toContain('old');
        const restore = failWrites((name) => name === state);
        await expect(sdk.setEnabled(false)).rejects.toMatchObject({ type: 'configuration' });
        await h.settle();
        await expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
        restore();
        // Writable again is not enough: the no itself has to succeed first.
        await expect(sdk.setEnabled(true)).rejects.toMatchObject({ type: 'configuration' });
        expect(await sdk.isEnabled()).toBe(false);
        await sdk.setEnabled(false);
        await sdk.setEnabled(true);
        await h.settle();
        await sdk.flush();
        await h.settle();
        expect(sentNames(h.requests.slice(before))).not.toContain('old');
      });
    });

    // The first state write fails, so the first no has a retry, and one of the
    // writes after it is held: the retry, a later no's or the yes's own.
    it.each([2, 3, 4])('no, no, yes, state write %i held, the yes given while it is', async (held) => {
      await sweep(async (position) => {
        await collecting();
        const slow = holdStateWrite(held);
        const answers = [sdk.setEnabled(false), sdk.setEnabled(false)];
        await h.settle();
        answers.push(sdk.setEnabled(true));
        await h.settle();
        const events = tracker();
        events.track('while-held');
        slow.release();
        await turns(position);
        events.track('released');
        if (position === positions - 1) expect(events.taken).toContain('released');
        await Promise.all(answers);
        await h.settle();
        events.track('after');
        await Promise.all(events.queued);
        await sdk.flush();
        await h.settle();
        expect(await sdk.isEnabled()).toBe(true);
        expect(sentNames()).toEqual(events.taken);
      });
    });

    it.each([2, 3, 4])('no, no, yes, state write %i held, the yes given after it', async (held) => {
      await sweep(async (position) => {
        await collecting();
        const slow = holdStateWrite(held);
        const answers = [sdk.setEnabled(false), sdk.setEnabled(false)];
        await h.settle();
        slow.release();
        await turns(position);
        answers.push(sdk.setEnabled(true));
        const events = tracker();
        events.track('at-once');
        await h.settle();
        events.track('after');
        await Promise.all([...answers, ...events.queued]);
        await sdk.flush();
        await h.settle();
        expect(await sdk.isEnabled()).toBe(true);
        expect(events.taken).toContain('after');
        expect(sentNames()).toEqual(events.taken);
      });
    });

    it.each([2, 3, 4])('no, yes, no, state write %i held', async (held) => {
      await sweep(async (position) => {
        await collecting();
        const slow = holdStateWrite(held);
        const answers = [sdk.setEnabled(false), sdk.setEnabled(true)];
        await h.settle();
        slow.release();
        await turns(position);
        const events = tracker();
        events.track('between');
        const before = h.requests.length;
        answers.push(sdk.setEnabled(false));
        await Promise.all([...answers, ...events.queued]);
        await h.settle();
        await sdk.flush();
        expect(await sdk.isEnabled()).toBe(false);
        expect(sentNames()).toEqual([]);
        await sdk.setEnabled(true);
        await h.settle();
        await sdk.trackEvent('after');
        await sdk.flush();
        expect(sentNames(h.requests.slice(before))).toEqual(['after']);
      });
    });

    // Position 0 is before the failing read is released.
    it.each([
      ['yes', named],
      ['no', denial],
    ])('a second pause and resume around a held read that fails, over a saved %s', async (answer, saved) => {
      await sweep(async (position) => {
        const slow = await failingForeground(saved);
        if (position === 0) resume();
        slow.release();
        if (position > 0) {
          await turns(position - 1);
          resume();
        }
        await h.settle();
        await sdk.flush();
        await h.settle();
        expect(await sdk.isEnabled()).toBe(answer === 'yes');
        expect(sentNames()).toEqual(answer === 'yes' ? ['old'] : []);
        expect(disk.get(queue)).toBe('');
      });
    });
  });

  it.each(['[{"enabled":true}]', '[{"enabled":false}]', '{"enabled":1,"was":{"enabled":true}}'])(
    'takes no choice from JSON of the wrong shape: %j',
    async (saved) => {
      launchOn('android', saved);
      await expectUntouched(saved);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('corrupt'));
    },
  );

  it.each([true, false])('removes a logout record an earlier process left, once a fresh answer (%s) replaces the state', async (answer) => {
    launchOn('ios', named);
    failing = true;
    await sdk.initialize(config);
    await sdk.logout();
    await sdk.dispose();
    // A second start that cannot read either, and so never looks for it.
    await restart().initialize(config);
    await sdk.setEnabled(answer);
    expect(disk.has(marker)).toBe(false);
    await sdk.setEnabled(true);
    await sdk.identify({ customerId: 'next' });
    await sdk.dispose();
    failing = false;
    await restart().initialize(config);
    await h.settle();
    expect(JSON.parse(disk.get(state)!)).toMatchObject({ customer_id: 'next' });
  });

  // What the native modules hand over for a write that ended inside a
  // multibyte character; test/nativeModule.test.ts holds them to it.
  it.each([true, false])('keeps the choice (%s) of a file cut inside a multibyte character', async (choice) => {
    const bytes = new TextEncoder().encode(`{"enabled":${choice},"customer_id":"é`);
    launchOn('ios', new TextDecoder().decode(bytes.slice(0, -1)));
    await sdk.initialize(config);
    await h.settle();
    expect(await sdk.isEnabled()).toBe(choice);
  });

  it('takes calls once the clear has succeeded, while the yes is still being saved', async () => {
    launchOn('ios');
    failing = true;
    await sdk.initialize(config);
    const write = h.native.writeState!;
    const saving = gate();
    h.native.writeState = async (name, contents) => {
      if (name === state) await saving.wait;
      return write(name, contents);
    };
    const yes = sdk.setEnabled(true);
    await h.settle();
    const tracked = sdk.trackEvent('after-clear');
    saving.release();
    await Promise.all([yes, tracked]);
    await sdk.flush();
    await h.settle();
    expect(h.events().map((e) => e.event_name)).toEqual(['after-clear']);
  });

  it.each(['ios', 'android'])('on %s a first launch with nothing saved collects as before', async (os) => {
    launchOn(os, null);
    await sdk.initialize(config);
    expect(await sdk.isEnabled()).toBe(true);
    await h.settle();
    await sdk.flush();
    expect(h.events().map((e) => e.event_name)).toEqual(['old']);
    expect(h.bodies(installs)).toHaveLength(1);
  });
});
