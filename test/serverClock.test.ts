import type { AdtoSdk } from '../src/Adto';
import { setNativeModuleForTest } from '../src/internal/native';
import { EVENT_CLOCK_GAP_KEY, OPEN_CLOCK_GAP_KEY, sendSigned, ServerClock } from '../src/internal/serverClock';
import { config, Harness, type Sent } from './harness';

/**
 * A phone whose clock is wrong (a wrong time zone, a time set by hand) signs
 * its calls on the server's clock once an answer told it the time, so the
 * server's ±30-minute signature window holds for every call: clicks and
 * link opens too, which the server refuses from a wrong clock.
 */

const HOUR = 60 * 60 * 1000;
const WINDOW_S = 30 * 60;

const headersOf = (date: number, requestId: string | null = 'r-1') => {
  const map = new Map<string, string>([['date', new Date(date).toUTCString()]]);
  if (requestId) map.set('x-request-id', requestId);
  return { get: (n: string) => map.get(n.toLowerCase()) ?? null };
};

describe('ServerClock', () => {
  it('learns the gap from an API answer and adds it to the phone clock', () => {
    let phone = Date.parse('2026-12-01T21:00:00Z');
    const clock = new ServerClock(() => phone);
    expect(clock.now()).toBe(phone);
    clock.observe(headersOf(Date.parse('2026-12-01T22:00:00Z')));
    expect(clock.offsetMs).toBe(HOUR);
    phone += 5000;
    expect(clock.now()).toBe(Date.parse('2026-12-01T22:00:05Z'));
  });

  it('keeps a gap under a minute as none', () => {
    const phone = Date.parse('2026-12-01T21:00:00Z');
    const clock = new ServerClock(() => phone);
    clock.observe(headersOf(phone + 59_000));
    expect(clock.offsetMs).toBe(0);
    expect(clock.now()).toBe(phone);
  });

  it('goes back to the phone clock once the phone clock is right again', () => {
    let phone = Date.parse('2026-12-01T21:00:00Z');
    const clock = new ServerClock(() => phone);
    clock.observe(headersOf(phone + HOUR));
    expect(clock.offsetMs).toBe(HOUR);
    phone += HOUR;
    clock.observe(headersOf(phone));
    expect(clock.offsetMs).toBe(0);
  });

  it('ignores an answer that is not the API one (no x-request-id) and a Date it cannot read', () => {
    const phone = Date.parse('2026-12-01T21:00:00Z');
    const clock = new ServerClock(() => phone);
    clock.observe(headersOf(phone + HOUR, null));
    clock.observe({ get: (n: string) => (n === 'date' ? 'not a date' : 'r-1') });
    clock.observe({ get: () => null });
    expect(clock.offsetMs).toBe(0);
  });
});

describe('sendSigned', () => {
  const refusal = (clock: ServerClock) => {
    clock.observe(headersOf(Date.now() + 3 * HOUR));
    return { status: 401, text: '{"error":{"code":"stale_timestamp","message":"x","request_id":"r"}}' };
  };

  it('sends a clock refusal that told the time once more, with the time left', async () => {
    const clock = new ServerClock(() => Date.now());
    const sends: number[] = [];
    let t = 0;
    const answer = await sendSigned(
      clock,
      async (attempt, left) => {
        sends.push(left);
        t += 40;
        return attempt === 0 ? refusal(clock) : { status: 200, text: '{}' };
      },
      { timeoutMs: 100, elapsedFrom: () => t },
    );
    expect(answer.status).toBe(200);
    expect(sends).toEqual([100, 60]);
  });

  it('sends nothing more once the time is up', async () => {
    const clock = new ServerClock(() => Date.now());
    let t = 0;
    let sends = 0;
    const answer = await sendSigned(
      clock,
      async () => {
        sends += 1;
        t += 100;
        return refusal(clock);
      },
      { timeoutMs: 100, elapsedFrom: () => t },
    );
    expect(answer.status).toBe(401);
    expect(sends).toBe(1);
  });

  it('not when the caller no longer wants it (collection off)', async () => {
    const clock = new ServerClock(() => Date.now());
    let sends = 0;
    await sendSigned(
      clock,
      async () => {
        sends += 1;
        return refusal(clock);
      },
      { timeoutMs: 1000, stillWanted: () => false },
    );
    expect(sends).toBe(1);
  });

  it('not another 401, and not a refusal that told no other time', async () => {
    const clock = new ServerClock(() => Date.now());
    let sends = 0;
    const other = { status: 401, text: '{"error":{"code":"invalid_signature","message":"x","request_id":"r"}}' };
    await sendSigned(
      clock,
      async () => {
        sends += 1;
        clock.observe(headersOf(Date.now() + 3 * HOUR));
        return other;
      },
      { timeoutMs: 1000 },
    );
    expect(sends).toBe(1);
    // The clock already knows the gap: a second refusal teaches nothing new.
    await sendSigned(
      clock,
      async () => {
        sends += 1;
        return refusal(clock);
      },
      { timeoutMs: 1000 },
    );
    expect(sends).toBe(2);
  });
});

describe('eventToSend', () => {
  const at = '2026-12-01T21:00:00.000Z';
  const clockWithGap = (gap: number) => {
    const phone = Date.parse(at);
    const clock = new ServerClock(() => phone);
    clock.observe(headersOf(phone + gap));
    return clock;
  };

  it('moves each time by the gap known when it was recorded', () => {
    // Recorded while the phone clock was right; it was set three hours back since.
    const sent = clockWithGap(3 * HOUR).eventToSend({
      client_timestamp: at,
      [EVENT_CLOCK_GAP_KEY]: 0,
      open_at: at,
      [OPEN_CLOCK_GAP_KEY]: HOUR,
    });
    expect(sent).toEqual({ client_timestamp: at, open_at: '2026-12-01T22:00:00.000Z' });
  });

  it('a time recorded before any answer moves by the gap known now', () => {
    expect(clockWithGap(HOUR).eventToSend({ client_timestamp: at, open_at: at })).toEqual({
      client_timestamp: '2026-12-01T22:00:00.000Z',
      open_at: '2026-12-01T22:00:00.000Z',
    });
  });

  it('while no answer told the time, the phone times go as they are', () => {
    expect(new ServerClock(() => Date.parse(at)).eventToSend({ client_timestamp: at, [EVENT_CLOCK_GAP_KEY]: HOUR })).toEqual({
      client_timestamp: at,
    });
  });
});

describe('a phone clock that is wrong', () => {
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

  const skewS = (r: Sent) => Number(r.headers['x-adto-timestamp']) - Date.now() / 1000;
  const minutesOff = (iso: unknown) => Math.abs(Date.parse(String(iso)) - Date.now()) / 60_000;

  it('signs on the server clock and sends event times on it, once an answer said the time', async () => {
    h.clock = () => Date.now() - 3 * HOUR;
    h.serverClock = () => Date.now();
    h.initialLink = 'https://demo.adto.app/spring';
    await sdk.initialize(config);
    await h.settle();
    await sdk.trackEvent('cart_viewed');
    await sdk.flush();
    await h.settle();

    // The first call went out on the phone clock; every call after the first answer is in the window.
    const later = h.requests.slice(1).filter((r) => r.headers['x-adto-timestamp']);
    expect(later.length).toBeGreaterThan(0);
    for (const r of later) expect(Math.abs(skewS(r))).toBeLessThan(WINDOW_S);
    const [event] = h.events();
    expect(minutesOff(event.client_timestamp)).toBeLessThan(2);
    expect(minutesOff(event.open_at)).toBeLessThan(2);
  });

  it('a batch sent again is moved once, not once per send', async () => {
    h.clock = () => Date.now() - 3 * HOUR;
    h.serverClock = () => Date.now();
    await sdk.initialize(config);
    await h.settle();
    h.responses['/api/v1/events'] = [
      { status: 503, body: '{"error":{"code":"unavailable","message":"down","request_id":"r"}}' },
      { body: '{"ok":true}' },
    ];
    await sdk.trackEvent('a');
    await sdk.flush();
    await sdk.flush();
    await h.settle();
    const sent = h.bodies('/api/v1/events').map((b) => (b.events as { client_timestamp: string }[])[0].client_timestamp);
    expect(sent).toHaveLength(2);
    for (const t of sent) expect(minutesOff(t)).toBeLessThan(2);
  });

  it('with no time from the server, calls and event times stay on the phone clock', async () => {
    h.clock = () => Date.now() - 3 * HOUR;
    await sdk.initialize(config);
    await h.settle();
    await sdk.trackEvent('a');
    await sdk.flush();
    await h.settle();
    for (const r of h.requests.filter((x) => x.headers['x-adto-timestamp'])) {
      expect(Math.abs(skewS(r) + 3 * 3600)).toBeLessThan(60);
    }
    expect(minutesOff(h.events()[0].client_timestamp)).toBeGreaterThan(170);
  });

  it('a phone under a minute off keeps its own clock', async () => {
    h.clock = () => Date.now() - 30_000;
    h.serverClock = () => Date.now();
    await sdk.initialize(config);
    await h.settle();
    for (const r of h.requests.filter((x) => x.headers['x-adto-timestamp'])) {
      expect(skewS(r)).toBeLessThan(-25);
    }
  });

  /** Answers like the server: a call outside the window that it does not
   *  serve from a wrong clock is refused with stale_timestamp. Only the
   *  refusals carry the time, so the SDK first learns it from one. */
  const refuseOutsideWindow = (paths: string[]) => async (sent: Sent) => {
    if (!paths.includes(sent.path) || Math.abs(skewS(sent)) <= WINDOW_S) return undefined;
    return {
      status: 401,
      body: '{"error":{"code":"stale_timestamp","message":"SDK request timestamp is stale or invalid","request_id":"r"}}',
      headers: { date: new Date().toUTCString(), 'x-request-id': 'r-401' },
    };
  };

  it('a link open or click the server refused for the clock is sent once more, on its clock', async () => {
    h.clock = () => Date.now() - 3 * HOUR;
    h.answer = refuseOutsideWindow(['/api/v1/app-opens', '/api/v1/clicks']);
    h.initialLink = 'https://demo.adto.app/spring';
    await sdk.initialize(config);
    await h.settle();
    let resent = 0;
    for (const path of ['/api/v1/app-opens', '/api/v1/clicks']) {
      const sent = h.requests.filter((r) => r.path === path);
      // Refused once at most; a call after the refusal is signed on the server's time.
      expect(sent.length).toBeGreaterThanOrEqual(1);
      expect(sent.length).toBeLessThanOrEqual(2);
      expect(Math.abs(skewS(sent[sent.length - 1]))).toBeLessThan(WINDOW_S);
      if (sent.length === 2) {
        resent += 1;
        expect(Math.abs(skewS(sent[0]))).toBeGreaterThan(WINDOW_S);
        expect(sent[1].body).toBe(sent[0].body);
      }
    }
    expect(resent).toBeGreaterThanOrEqual(1);
  });

  it('another 401 is not sent again', async () => {
    h.clock = () => Date.now() - 3 * HOUR;
    h.answer = async (sent) =>
      sent.path === '/api/v1/app-opens'
        ? {
            status: 401,
            body: '{"error":{"code":"invalid_signature","message":"Invalid SDK request signature","request_id":"r"}}',
            headers: { date: new Date().toUTCString(), 'x-request-id': 'r-401' },
          }
        : undefined;
    h.initialLink = 'https://demo.adto.app/spring';
    await sdk.initialize(config);
    await h.settle();
    expect(h.requests.filter((r) => r.path === '/api/v1/app-opens')).toHaveLength(1);
  });

  it('a link open refused for the clock is not sent again once collection is off', async () => {
    h.clock = () => Date.now() - 3 * HOUR;
    let refused!: () => void;
    const refusal = new Promise<void>((r) => (refused = r));
    let release!: () => void;
    const turnedOff = new Promise<void>((r) => (release = r));
    h.answer = async (sent) => {
      if (sent.path !== '/api/v1/app-opens') return undefined;
      refused();
      await turnedOff;
      return {
        status: 401,
        body: '{"error":{"code":"stale_timestamp","message":"SDK request timestamp is stale or invalid","request_id":"r"}}',
        headers: { date: new Date().toUTCString(), 'x-request-id': 'r-401' },
      };
    };
    h.initialLink = 'https://demo.adto.app/spring';
    await sdk.initialize(config);
    await refusal;
    await sdk.setEnabled(false);
    release();
    await h.settle();
    expect(h.requests.filter((r) => r.path === '/api/v1/app-opens')).toHaveLength(1);
  });

  it('an event keeps the clock it was recorded on when the phone clock changes before it is sent', async () => {
    h.serverClock = () => Date.now();
    await sdk.initialize(config);
    await h.settle();
    await sdk.trackEvent('before_the_change');
    // The phone clock is set three hours back; an answer tells it.
    h.clock = () => Date.now() - 3 * HOUR;
    await sdk.resolveLink('demo', 'spring');
    await sdk.flush();
    await h.settle();
    const [event] = h.events();
    expect(minutesOff(event.client_timestamp)).toBeLessThan(2);
    expect(Object.keys(event).filter((k) => k.startsWith('_'))).toEqual([]);
  });

  it('the ping day saved is the server day its answer told', async () => {
    const dayAhead = 24 * HOUR;
    h.answer = async (sent) =>
      sent.path === '/api/v1/device-ping'
        ? { body: '{"ok":true}', headers: { date: new Date(Date.now() + dayAhead).toUTCString(), 'x-request-id': 'r-ping' } }
        : undefined;
    await sdk.initialize(config);
    await h.settle();
    expect(h.paths).toContain('POST /api/v1/device-ping');
    const state = JSON.parse((await h.files.read('.adto_sdk_state.json')) ?? '{}');
    expect(state.ping_day).toBe(new Date(Date.now() + dayAhead).toISOString().slice(0, 10));
  });

  it('an event batch refused for the clock waits for the next send', async () => {
    h.clock = () => Date.now() - 3 * HOUR;
    await sdk.initialize(config);
    await h.settle();
    h.answer = refuseOutsideWindow(['/api/v1/events']);
    await sdk.trackEvent('a');
    await sdk.flush();
    await h.settle();
    expect(h.bodies('/api/v1/events')).toHaveLength(1);
    // The refusal said the time: the next send is on it, times and all.
    await sdk.flush();
    await h.settle();
    const sent = h.requests.filter((r) => r.path === '/api/v1/events');
    expect(sent).toHaveLength(2);
    expect(Math.abs(skewS(sent[1]))).toBeLessThan(WINDOW_S);
    expect(minutesOff(h.events()[1].client_timestamp)).toBeLessThan(2);
  });
});
