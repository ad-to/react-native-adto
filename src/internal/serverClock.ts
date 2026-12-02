/** A gap under this is no gap: Date is to the second and the answer took time to arrive. */
export const CLOCK_GAP_MIN_MS = 60_000;

/** On a queued event: the clock gap the SDK knew when the event was queued
 *  (its `client_timestamp`), in milliseconds. Kept on the device, never sent. */
export const EVENT_CLOCK_GAP_KEY = '_adto_clock_gap_ms';

/** On a queued event: the clock gap the SDK knew when the link in its
 *  `open_at` opened the app, in milliseconds. Kept on the device, never sent. */
export const OPEN_CLOCK_GAP_KEY = '_adto_open_clock_gap_ms';

/**
 * How far the phone's clock is from AdTo's, learned from the Date header of
 * the API's own answers (they carry an x-request-id; a proxy's or a captive
 * portal's do not). A phone set to the wrong time zone, or to a time by
 * hand, signs every call outside the server's ±30-minute window: the server
 * still serves the calls a repeat cannot change and refuses the others
 * (clicks, link opens, links) with stale_timestamp. Signed on the server's
 * time, every call is in the window. Only signing, the event times sent and
 * the ping day use it; the rest of the SDK keeps the phone's clock. Not
 * stored: each launch learns it again from its first answer.
 */
export class ServerClock {
  private gapMs = 0;
  private told = false;

  constructor(private readonly deviceNow: () => number) {}

  /** Server time minus phone time, in milliseconds; 0 until an answer said otherwise. */
  get offsetMs(): number {
    return this.gapMs;
  }

  /** Whether an answer of this launch told the server's time. */
  get known(): boolean {
    return this.told;
  }

  /** The time on the server's clock, as far as the phone knows it. */
  now(): number {
    return this.deviceNow() + this.gapMs;
  }

  /** Learns the gap from an answer's headers; an answer that is not the API's changes nothing. */
  observe(headers: { get(name: string): string | null }): void {
    if (!headers.get('x-request-id')) return;
    const date = headers.get('date');
    const server = date ? Date.parse(date) : NaN;
    if (!Number.isFinite(server)) return;
    const gap = server - this.deviceNow();
    this.gapMs = Math.abs(gap) >= CLOCK_GAP_MIN_MS ? gap : 0;
    this.told = true;
  }

  /** The gap to note on something recorded now, or null while no answer told the time. */
  gapToRecordMs(): number | null {
    return this.told ? this.gapMs : null;
  }

  /**
   * A queued event as it is sent: its phone times moved to the server's
   * clock, each by the gap known when it was recorded (or, recorded before
   * any answer, by today's), and the on-device notes left out. While no
   * answer of this launch told the time the batch is signed on the phone's
   * clock, so its times stay on it too and the server moves both alike.
   */
  eventToSend(event: Record<string, unknown>): Record<string, unknown> {
    const { [EVENT_CLOCK_GAP_KEY]: eventGap, [OPEN_CLOCK_GAP_KEY]: openGap, ...sent } = event;
    if (!this.told) return sent;
    const gapOf = (recorded: unknown) => (typeof recorded === 'number' && Number.isFinite(recorded) ? recorded : this.gapMs);
    sent.client_timestamp = shiftIso(event.client_timestamp, gapOf(eventGap));
    if ('open_at' in event) sent.open_at = shiftIso(event.open_at, gapOf(openGap));
    return sent;
  }
}

/** An answer as sendSigned reads it. */
type SignedAnswer = { status: number; text: string };

/** Whether the server refused the call for the phone's clock. */
export function refusedForClock(answer: SignedAnswer): boolean {
  if (answer.status !== 401) return false;
  try {
    return (JSON.parse(answer.text) as { error?: { code?: unknown } }).error?.code === 'stale_timestamp';
  } catch {
    return false;
  }
}

/** A clock that only moves forward when the platform has one (React Native and Node do). */
const monotonicNow = (): number => {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
};

/**
 * One signed call. [send] signs as it sends (attempt 0, then 1), with the
 * time left before [timeoutMs]. A call the server refused for the phone's
 * clock (stale_timestamp), when that answer told [clock] a different time,
 * is sent once more on it: the refusal counted nothing. Only within
 * [timeoutMs] from the start, so nothing is sent after the caller gave up,
 * and only while [stillWanted] says so (a report of the SDK's own:
 * collection still on). An event batch does not come here: its event times
 * must be on the clock it is signed on, and the queue sends it again on the
 * new time.
 */
export async function sendSigned<A extends SignedAnswer>(
  clock: ServerClock,
  send: (attempt: number, timeoutMs: number) => Promise<A>,
  opts: { timeoutMs: number; stillWanted?: () => boolean; elapsedFrom?: () => number },
): Promise<A> {
  const now = opts.elapsedFrom ?? monotonicNow;
  const start = now();
  const gapBefore = clock.offsetMs;
  const first = await send(0, opts.timeoutMs);
  if (!refusedForClock(first)) return first;
  const left = opts.timeoutMs - (now() - start);
  if (Math.abs(clock.offsetMs - gapBefore) < CLOCK_GAP_MIN_MS || left <= 0) return first;
  if (opts.stillWanted && !opts.stillWanted()) return first;
  return send(1, left);
}

/** An ISO time moved by [offsetMs]; anything else as it was. */
export function shiftIso(value: unknown, offsetMs: number): unknown {
  if (typeof value !== 'string' || offsetMs === 0) return value;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t + offsetMs).toISOString() : value;
}
