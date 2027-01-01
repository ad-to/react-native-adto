import { EventQueue, EVENT_TTL_MS } from '../src/internal/eventQueue';
import { INSTALL_FILE, InstallStateStore, MAX_AGE_MS, PENDING_CLAIM_TTL_MS } from '../src/internal/installState';
import { setNativeModuleForTest } from '../src/internal/native';
import { SdkConfigStore } from '../src/internal/sdkConfigStore';
import { SdkStateStore } from '../src/internal/sdkState';
import { memoryFiles } from '../src/internal/storage';

beforeAll(() => setNativeModuleForTest({}));
afterAll(() => setNativeModuleForTest(null));

describe('the install sentinel', () => {
  it('starts a fresh install, then skips a launch in flight, then retries a failure with the same attempt id', async () => {
    const files = memoryFiles();
    const store = new InstallStateStore(files);
    const t0 = new Date(1_000_000);
    const first = await store.begin(111, t0);
    expect(first.kind).toBe('start');
    const id = first.state.installAttemptId;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(files.files.get(INSTALL_FILE)!)).toMatchObject({
      v: 2,
      status: 'pending',
      install_attempt_id: id,
      attempt: 1,
      package_first_install_ts: 111,
    });

    const again = await new InstallStateStore(files).begin(111, new Date(t0.getTime() + 1000));
    expect(again.kind).toBe('inFlight');

    const restarted = new InstallStateStore(files);
    await restarted.begin(111, new Date(t0.getTime() + PENDING_CLAIM_TTL_MS + 1));
    await restarted.markFailed('boom');
    const retry = await new InstallStateStore(files).begin(111, new Date(t0.getTime() + 2 * PENDING_CLAIM_TTL_MS));
    expect(retry).toMatchObject({ kind: 'start', state: { installAttemptId: id, attempt: 3 } });
  });

  it('a restored backup (another first-install time) starts over', async () => {
    const files = memoryFiles();
    const store = new InstallStateStore(files);
    await store.begin(111);
    await store.markTracked({ installId: 'inst-1', referrerClaimed: true, referrerStatus: 'ok' });
    expect((await new InstallStateStore(files).begin(111)).kind).toBe('alreadyTracked');
    const fresh = await new InstallStateStore(files).begin(222);
    expect(fresh.kind).toBe('start');
    expect(fresh.state.attempt).toBe(1);
  });

  it('a try that could not be saved goes on in this process, without the mark of a new install', async () => {
    const files = memoryFiles();
    const { write } = files;
    // Both ways the native module can fail.
    for (const failing of [async () => false, () => Promise.reject(new Error('disk full'))]) {
      files.files.clear();
      files.write = failing;
      const store = new InstallStateStore(files);
      const first = await store.begin(111, new Date(), true);
      expect(first).toMatchObject({ kind: 'start', state: { attempt: 1, asaOwed: false } });
      await store.markFailed('timeout');
      const second = await store.begin(111, new Date(), true);
      expect(second).toMatchObject({
        kind: 'start',
        state: { installAttemptId: first.state.installAttemptId, attempt: 2, lastError: 'timeout', asaOwed: false },
      });
      files.write = write;
      await store.markTracked({ installId: 'inst-1', referrerClaimed: true, referrerStatus: 'ok' });
      expect((await new InstallStateStore(files).begin(111)).kind).toBe('alreadyTracked');
    }
  });

  it('a saved try gives way to what was saved since', async () => {
    const files = memoryFiles();
    const store = new InstallStateStore(files);
    await store.begin(111);
    await store.markFailed('timeout');
    const json = JSON.parse(files.files.get(INSTALL_FILE)!);
    files.files.set(INSTALL_FILE, JSON.stringify({ ...json, status: 'tracked', install_id: 'inst-1' }));
    expect(await store.begin(111)).toMatchObject({ kind: 'alreadyTracked', state: { installId: 'inst-1' } });
  });

  it('a claim younger than the claim window is in flight; an older one never finished, and its retry says so', async () => {
    const files = memoryFiles();
    const t0 = Date.UTC(2026, 9, 12, 10, 0);
    await new InstallStateStore(files).begin(1, new Date(t0));
    expect((await new InstallStateStore(files).begin(1, new Date(t0 + 30_000))).kind).toBe('inFlight');
    // The longest try (reads, two posts, a back-off) ends within a minute:
    // a claim two minutes old belongs to an app that was closed.
    const retried = await new InstallStateStore(files).begin(1, new Date(t0 + 2 * 60_000));
    expect(retried).toMatchObject({ kind: 'start', state: { attempt: 2, lastError: 'interrupted' } });
  });

  it('failed tries are retried however many there are, until the install is 14 days old', async () => {
    const files = memoryFiles();
    const t0 = Date.UTC(2026, 9, 12, 10, 0);
    const hours = (n: number) => new Date(t0 + n * 3_600_000);
    let store = new InstallStateStore(files);
    await store.begin(1, new Date(t0));
    for (let i = 2; i <= 30; i++) {
      await store.markFailed('timeout', hours(i));
      store = new InstallStateStore(files);
      const d = await store.begin(1, hours(i));
      expect([i, d.kind, d.state.attempt]).toEqual([i, 'start', i]);
    }
    await store.markFailed('timeout', hours(31));
    expect((await new InstallStateStore(files).begin(1, new Date(t0 + MAX_AGE_MS + 60_000))).kind).toBe('abandoned');
    expect(JSON.parse(files.files.get(INSTALL_FILE)!).status).toBe('abandoned');
    expect((await new InstallStateStore(files).begin(1, new Date(t0 + MAX_AGE_MS + 24 * 3_600_000))).kind).toBe('abandoned');
  });

  /** What an older SDK left after ten failed launches. */
  const abandonedSince = (createdAt: Date) =>
    memoryFiles({
      [INSTALL_FILE]: JSON.stringify({
        v: 2,
        status: 'abandoned',
        install_attempt_id: '8b1e2b0a-7c1d-4f3e-9a2b-1c2d3e4f5a6b',
        attempt: 10,
        created_at: createdAt.toISOString(),
        last_error: 'AdtoError: Failed to log app install: request timed out',
        referrer_claimed: false,
        referrer_launches: 0,
        asa_claimed: false,
        plugin_version: '1.0.0',
      }),
    });

  it('asa_owed is made only by the first try of a new install, and ends with the token', async () => {
    const files = memoryFiles();
    const reopened = async () => {
      const store = new InstallStateStore(files);
      await store.load();
      return store;
    };
    const tracked = { installId: 'i', referrerClaimed: true, referrerStatus: 'not_android' };

    // Not by a later try, whatever the phone says then.
    let store = new InstallStateStore(files);
    await store.begin(1);
    await store.markFailed('timeout');
    await store.begin(1, new Date(), true);
    await store.markTracked({ ...tracked, asaOpen: true });
    expect((await reopened()).current).toMatchObject({ asaOwed: false });

    await files.remove(INSTALL_FILE);
    store = new InstallStateStore(files);
    const first = await store.begin(1, new Date(), true);
    expect((await reopened()).current).toMatchObject({ status: 'pending', asaOwed: true });
    await store.markFailed('timeout');
    await store.begin(1);
    await store.markTracked({ ...tracked, asaOpen: true });
    // An answer about another registration says nothing about this one.
    await store.markAsaClaimed('another');
    expect((await reopened()).current).toMatchObject({ asaOwed: true, asaClaimed: false });
    await store.markAsaClaimed(first.state.installAttemptId);
    expect((await reopened()).current).toMatchObject({ asaOwed: false, asaClaimed: true });
    await store.beginRecovery('i');
    expect((await reopened()).current).toMatchObject({ asaOwed: false, asaClaimed: false });

    for (const asaClaimed of [true, false]) {
      await files.remove(INSTALL_FILE);
      store = new InstallStateStore(files);
      await store.begin(1, new Date(), true);
      await store.markTracked({ ...tracked, asaClaimed });
      expect((await reopened()).current).toMatchObject({ asaOwed: false, asaClaimed });
    }
  });

  const DAY = 24 * 3_600_000;

  it('an install an older SDK gave up on after ten tries is retried while it is younger than 14 days', async () => {
    const now = new Date(Date.UTC(2026, 10, 20, 9, 0));
    const d = await new InstallStateStore(abandonedSince(new Date(now.getTime() - 2 * DAY))).begin(1, now);
    expect(d).toMatchObject({
      kind: 'start',
      // The same idempotency key, and the older SDK's reason for the next try to report.
      state: {
        attempt: 11,
        installAttemptId: '8b1e2b0a-7c1d-4f3e-9a2b-1c2d3e4f5a6b',
        lastError: 'AdtoError: Failed to log app install: request timed out',
      },
    });
  });

  it('an install given up on more than 14 days after it began stays given up', async () => {
    const now = new Date(Date.UTC(2026, 10, 20, 9, 0));
    const files = abandonedSince(new Date(now.getTime() - 20 * DAY));
    const before = files.files.get(INSTALL_FILE);
    expect((await new InstallStateStore(files).begin(1, now)).kind).toBe('abandoned');
    expect(files.files.get(INSTALL_FILE)).toBe(before);
  });

  it('a corrupt file is no sentinel; recovery names the lost id once', async () => {
    const files = memoryFiles({ [INSTALL_FILE]: '{not json' });
    const store = new InstallStateStore(files);
    expect(await store.load()).toBeNull();
    await store.begin(5);
    await store.markTracked({ installId: 'lost-1', referrerClaimed: false, referrerStatus: 'timeout' });
    expect(await store.beginRecovery('lost-1')).toBe(true);
    expect(await store.beginRecovery('lost-1')).toBe(false);
    const next = await new InstallStateStore(files).begin(5);
    expect(next).toMatchObject({ kind: 'start', state: { recoveredFrom: 'lost-1', attempt: 1 } });
  });

  it('referrer_sent survives a restart, is false in a file without it, and starts over with a recovery and a reinstall', async () => {
    const files = memoryFiles();
    const sent = async () => (await new InstallStateStore(files).load())!.referrerSent;
    const store = new InstallStateStore(files);

    await store.begin(1000);
    await store.markTracked({ installId: 'i', referrerClaimed: false, referrerStatus: 'error' });
    expect(await sent()).toBe(false);
    await store.markReferrerSent();
    expect(await sent()).toBe(true);

    const { referrer_sent: _, ...older } = JSON.parse(files.files.get(INSTALL_FILE)!);
    expect(older.v).toBe(2); // an older SDK still reads the file
    files.files.set(INSTALL_FILE, JSON.stringify(older));
    expect(await sent()).toBe(false);

    await store.markReferrerSent();
    await store.beginRecovery('i');
    expect(await sent()).toBe(false);

    await store.markReferrerSent();
    expect(await store.begin(2000)).toMatchObject({ state: { referrerSent: false } });
  });
});

describe('the SDK state', () => {
  it('persists the customer, the consent choice, the install id and the last open', async () => {
    const files = memoryFiles();
    const a = new SdkStateStore(files);
    await a.load();
    expect(a.enabled).toBe(true);
    a.defaultEnabled = false;
    expect(a.enabled).toBe(false);
    await a.setEnabled(true);
    await a.setCustomerId('c-1', 'key');
    await a.setInstallId('inst');
    await a.setLastOpen({ slug: 'spring', clickId: null, openedAt: new Date(5000) });
    const b = new SdkStateStore(files);
    b.defaultEnabled = false;
    await b.load();
    expect(b).toMatchObject({ customerId: 'c-1', lastIdentify: 'key', installId: 'inst', enabled: true });
    expect(b.lastOpen).toEqual({ slug: 'spring', clickId: null, openedAt: new Date(5000) });
  });

  it('a saved open with a malformed click id reads back without it', async () => {
    const files = memoryFiles();
    await files.write(
      '.adto_sdk_state.json',
      JSON.stringify({ last_open: { slug: 'spring', click_id: 'bad', opened_at: '2026-10-16T10:00:00.000Z' } }),
    );
    const store = new SdkStateStore(files);
    await store.load();
    expect(store.lastOpen).toEqual({ slug: 'spring', clickId: null, openedAt: new Date('2026-10-16T10:00:00.000Z') });
  });
});

it('a no that could not be saved leaves no logout behind for a later customer', async () => {
  const files = memoryFiles();
  const store = new SdkStateStore(files);
  await store.setCustomerId('A');
  const write = files.write;
  let failures = 0;
  let ping: Promise<void> | undefined;
  files.write = async (name, contents) => {
    if (name !== '.adto_sdk_state.json' || failures === 2) return write(name, contents);
    failures += 1;
    // Queued behind the second try, and saved: the disk works again.
    if (failures === 2) ping = store.setPingDay('2026-12-25');
    return false;
  };
  await expect(store.deny()).rejects.toThrow('could not be saved');
  await ping;
  await store.deny();
  await store.setEnabled(true);
  await store.setCustomerId('B');
  const next = new SdkStateStore(files);
  await next.load();
  expect(next.customerId).toBe('B');
});

describe('the SDK settings cache', () => {
  it('is fresh for cache_seconds', async () => {
    const files = memoryFiles();
    const store = new SdkConfigStore(files);
    expect(await store.load()).toBeNull();
    await store.save(
      {
        appId: 'a',
        fbAppId: null,
        oemStoreReferrers: true,
        appleAdsToken: false,
        appleAdReports: true,
        appleAdReportsEndpoint: null,
        readClipboardOnInstall: null,
        iosTapToStore: false,
        iosAppScheme: null,
        androidAppScheme: null,
        iosBundleId: null,
        androidPackage: null,
        linkHosts: ['acme.adto.app'],
        username: 'acme',
        environment: 'live',
        cacheSeconds: 60,
      },
      0,
    );
    const again = new SdkConfigStore(files);
    expect((await again.load())?.username).toBe('acme');
    expect(again.config?.appleAdsToken).toBe(false);
    expect(again.isFresh(59_000)).toBe(true);
    expect(again.isFresh(61_000)).toBe(false);
  });
});

describe('the event queue', () => {
  const ev = (name: string) => ({ type: 'custom', event_name: name, client_timestamp: new Date().toISOString() });

  it('persists FIFO with a client_event_id, and removes a batch only when sent', async () => {
    const files = memoryFiles();
    const q = new EventQueue(files);
    await q.enqueue(ev('a'));
    await q.enqueue({ ...ev('b'), client_event_id: 'mine-0001' });
    const lines = files.files
      .get('.adto_event_queue.jsonl')!
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.event_name)).toEqual(['a', 'b']);
    expect(lines[0].client_event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(lines[1].client_event_id).toBe('mine-0001');
    let outcome: 'retry' | 'sent' = 'retry';
    const batches: unknown[][] = [];
    q.start(async (b) => (batches.push(b), outcome));
    await q.flush();
    expect(q.pendingCount).toBe(2);
    outcome = 'sent';
    await q.flush();
    expect(q.pendingCount).toBe(0);
    expect(batches[0]).toEqual(batches[1]); // resent byte for byte
    q.stop();
  });

  it('a flush in a new process sends what an earlier launch queued', async () => {
    const files = memoryFiles();
    await new EventQueue(files).enqueue(ev('held'));
    const q = new EventQueue(files);
    const sent: unknown[][] = [];
    q.start(async (b) => (sent.push(b), 'sent'));
    await q.flush();
    expect(sent).toHaveLength(1);
    q.stop();
  });

  it('drops oversized events, caps at 1000, batches of 100, expires after 7 days', async () => {
    const files = memoryFiles();
    let now = Date.now();
    const q = new EventQueue(files, () => now);
    await q.enqueue({ type: 'custom', blob: 'x'.repeat(40 * 1024) });
    expect(q.pendingCount).toBe(0);
    for (let i = 0; i < 1005; i++) await q.enqueue({ type: 'custom', event_name: `e${i}`, client_timestamp: new Date(now).toISOString() });
    expect(q.pendingCount).toBe(1000);
    const sizes: number[] = [];
    q.start(async (b) => (sizes.push(b.length), 'sent'));
    await q.flush();
    expect(sizes).toEqual([100]);
    now += EVENT_TTL_MS + 1;
    await q.flush();
    expect(q.pendingCount).toBe(0);
    q.stop();
  });

  it('two flushes at once send one batch, and keep what is queued meanwhile', async () => {
    const q = new EventQueue(memoryFiles());
    for (let i = 0; i < 5; i++) await q.enqueue(ev(`a${i}`));
    const sent: unknown[][] = [];
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    q.start(async (b) => (sent.push(b), await answered, 'sent'));
    const flushes = Promise.all([q.flush(), q.flush()]);
    await new Promise((r) => setImmediate(r)); // the batch is taken
    for (let i = 0; i < 3; i++) await q.enqueue(ev(`b${i}`));
    answer();
    await flushes;
    expect(sent.map((b) => b.length)).toEqual([5]);
    expect(q.pendingCount).toBe(3);
    q.stop();
  });

  it('a full queue that drops events during a send keeps every unsent one', async () => {
    const q = new EventQueue(memoryFiles());
    for (let i = 0; i < 1000; i++) await q.enqueue(ev(`e${i}`));
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const sent: string[][] = [];
    q.start(async (b) => {
      sent.push(b.map((e) => e.event_name as string));
      if (sent.length === 1) await answered;
      return 'sent';
    });
    const flushed = q.flush();
    await new Promise((r) => setImmediate(r)); // the batch is taken
    // The cap drops the 50 oldest, which are in the batch being sent.
    for (let i = 0; i < 50; i++) await q.enqueue(ev(`n${i}`));
    answer();
    await flushed;
    expect(q.pendingCount).toBe(950);
    await q.flush();
    expect(sent[1][0]).toBe('e100');
    q.stop();
  });

  describe('after a batch that has to be sent again', () => {
    let q: EventQueue;
    let sent: number[];
    let outcome: 'retry' | 'sent';
    let held: Promise<void> | null;
    const send = async (batch: unknown[]) => {
      sent.push(batch.length);
      const answer = outcome;
      await held;
      return answer;
    };
    /** Time for the send an event may have started to end. */
    const settle = () => jest.advanceTimersByTimeAsync(0);
    const addEach = async (count: number) => {
      for (let i = 0; i < count; i++) {
        await q.enqueue(ev('e'));
        await settle();
      }
    };

    beforeEach(() => {
      jest.useFakeTimers();
      sent = [];
      outcome = 'retry';
      held = null;
      q = new EventQueue(memoryFiles());
      q.start(send);
    });
    afterEach(() => {
      q.stop();
      jest.useRealTimers();
    });

    it('new events wait for the next tick, or each would send it again', async () => {
      await addEach(60);
      expect(sent).toEqual([20]);
      await jest.advanceTimersByTimeAsync(30_000);
      expect(sent).toEqual([20, 60]);
      await addEach(1); // the tick's send was kept too
      expect(sent).toEqual([20, 60]);

      // The app's own call does not wait.
      outcome = 'sent';
      await q.flush();
      expect(sent).toEqual([20, 60, 61]);
      await addEach(20); // a success ends the wait
      expect(sent).toEqual([20, 60, 61, 20]);
    });

    it('a start ends the wait', async () => {
      await addEach(20);
      q.stop();
      q.start(send);
      await addEach(1);
      expect(sent).toEqual([20, 21]);
    });

    it('a batch sent before an opt-out sets no wait after it', async () => {
      let answer!: () => void;
      held = new Promise((resolve) => (answer = resolve));
      await addEach(20);
      q.stop();
      await q.clear();
      q.start(send);
      answer();
      await settle();
      held = null;
      await addEach(20);
      expect(sent).toEqual([20, 20]);
    });
  });

  it('a stopped queue keeps events and sends nothing', async () => {
    const q = new EventQueue(memoryFiles());
    let calls = 0;
    q.start(async () => (calls++, 'sent'));
    q.stop();
    await q.enqueue(ev('kept'));
    await q.flush();
    expect(calls).toBe(0);
    expect(q.pendingCount).toBe(1);
  });
});
