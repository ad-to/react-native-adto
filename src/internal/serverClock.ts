/** A gap under this is no gap: Date is to the second and the answer took time to arrive. */
export const CLOCK_GAP_MIN_MS = 60_000;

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

  constructor(private readonly deviceNow: () => number) {}

  /** Server time minus phone time, in milliseconds; 0 until an answer said otherwise. */
  get offsetMs(): number {
    return this.gapMs;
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
  }
}

/** An ISO time moved by [offsetMs]; anything else as it was. */
export function shiftIso(value: unknown, offsetMs: number): unknown {
  if (typeof value !== 'string' || offsetMs === 0) return value;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t + offsetMs).toISOString() : value;
}
