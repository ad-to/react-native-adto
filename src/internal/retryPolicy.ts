/**
 * Transport decisions for the install POST, modelled on the Adjust package
 * handler (jittered exponential backoff, the server's wait honoured) and the
 * Branch request queue (4xx responses are not retried). Pure functions.
 */
export type RetryDecision = 'retryNow' | 'retryLater' | 'done';

/** How a failed install POST is handled; [status] null for network errors. */
export function installRetryDecision(status: number | null): RetryDecision {
  if (status == null) return 'retryNow';
  if (status >= 200 && status < 300) return 'done';
  // 408 and 429 are transient like 5xx; 429 also carries Retry-After.
  if (status === 408 || status === 429 || status >= 500) return 'retryNow';
  // 401 (the app may ship a fix), 400/404/413…: one more try next launch,
  // bounded by the cross-launch attempt cap.
  return 'retryLater';
}

/** Whether an event batch rejected with [status] is dropped (Branch drops
 *  400–451): 401, 408 and 429 stay queued. */
export function shouldDropEventBatch(status: number): boolean {
  if (status < 400 || status >= 500) return false;
  return status !== 401 && status !== 408 && status !== 429;
}

/** Backoff for attempt [attempt] (1-based): 1 s · 2^(attempt−1), scaled by
 *  a random factor in [0.5, 1), capped at [maxMs]. */
export function backoffDelayMs(attempt: number, baseMs = 1000, maxMs = 60_000, random: () => number = Math.random): number {
  const n = attempt < 1 ? 1 : attempt;
  const exp = baseMs * 2 ** Math.min(Math.max(n - 1, 0), 20);
  const ms = Math.round(exp * (0.5 + random() * 0.5));
  return Math.min(ms, maxMs);
}

const HTTP_DATE_RE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A `Retry-After` header in milliseconds: delta-seconds or an IMF-fixdate.
 *  Null when absent or unreadable; a past date is 0. */
export function parseRetryAfterMs(header: string | null | undefined, now: number = Date.now()): number | null {
  const v = header?.trim();
  if (!v) return null;
  if (/^-?\d+$/.test(v)) return Math.max(0, Number(v)) * 1000;
  const m = HTTP_DATE_RE.exec(v);
  if (!m) return null;
  const at = Date.UTC(Number(m[3]), MONTHS.indexOf(m[2]), Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Math.max(0, at - now);
}
