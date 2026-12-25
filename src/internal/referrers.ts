/**
 * Install-referrer reads (Android): every store's referrer through the
 * native readers, and the one the install registration carries. Winner rule:
 * among stores that returned a non-empty, non-organic referrer, one that
 * names a click (`adto_click`) beats one that does not; then the latest
 * install-begin time wins (Branch `InstallReferrers.kt`), and Google Play wins
 * ties and unknown times. While the store that installed the app has not
 * answered (a transient status), only a referrer that names a click settles
 * the read: otherwise the result carries that store's status, with another
 * store's referrer if there is one, so the registration sends it and a later
 * launch reads again.
 */

/** Wire statuses of a read, as the native reader and the install row name them. */
export const ReferrerStatus = {
  ok: 'ok',
  organic: 'organic',
  featureNotSupported: 'feature_not_supported',
  serviceUnavailable: 'service_unavailable',
  developerError: 'developer_error',
  permissionError: 'permission_error',
  timeout: 'timeout',
  error: 'error',
  notAvailable: 'not_available',
  notAndroid: 'not_android',
} as const;

/** Definitive answers are never re-read on later launches; service
 *  unavailable, timeout and error are transient. */
export function isDefinitiveStatus(status: string): boolean {
  return ['ok', 'organic', 'feature_not_supported', 'permission_error', 'developer_error', 'not_available', 'not_android'].includes(status);
}

export const ALL_STORES = ['google_play', 'huawei', 'samsung', 'xiaomi', 'vivo'] as const;
export const PLAY_ONLY = ['google_play'] as const;

/** Play's referrer for an install that came from no campaign link. */
export const ORGANIC_PLAY_REFERRER = 'utm_source=google-play&utm_medium=organic';

export function isOrganicReferrer(referrer: string | null | undefined): boolean {
  const v = referrer?.trim() ?? '';
  return v === '' || v === ORGANIC_PLAY_REFERRER;
}

/** One store's read. Epochs are milliseconds. */
export type StoreReferrer = {
  store: string;
  status: string;
  referrer: string | null;
  clickTs: number | null;
  installBeginTs: number | null;
  clickServerTs: number | null;
  installBeginServerTs: number | null;
  installVersion: string | null;
  instant: boolean | null;
  attempts: number;
  waitMs: number;
  error: string | null;
  /** Whether this store installed the app. */
  installer: boolean;
};

const str = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? null : s;
};
const pos = (v: unknown): number | null => {
  const n = typeof v === 'number' ? Math.trunc(v) : typeof v === 'string' && /^\s*-?\d+\s*$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : null);

export function storeReferrerFrom(store: string, m: Record<string, unknown>): StoreReferrer {
  return {
    store,
    status: str(m.status) ?? 'error',
    referrer: str(m.referrer),
    clickTs: pos(m.clickTs),
    installBeginTs: pos(m.installBeginTs),
    clickServerTs: pos(m.clickServerTs),
    installBeginServerTs: pos(m.installBeginServerTs),
    installVersion: str(m.installVersion),
    instant: bool(m.instant),
    attempts: typeof m.attempts === 'number' ? Math.trunc(m.attempts) : 0,
    waitMs: typeof m.waitMs === 'number' ? Math.trunc(m.waitMs) : 0,
    error: str(m.error),
    installer: bool(m.installer) ?? false,
  };
}

/** The referrer a registration carries, with the read's telemetry. */
export type ReferrerResult = {
  status: string;
  store: string | null;
  referrer: string | null;
  clickTs: number | null;
  installBeginTs: number | null;
  clickServerTs: number | null;
  installBeginServerTs: number | null;
  installVersion: string | null;
  instant: boolean | null;
  attempts: number;
  waitMs: number;
  all: Record<string, StoreReferrer>;
};

export function noReferrer(status: string, waitMs = 0, attempts = 0): ReferrerResult {
  return {
    status,
    store: null,
    referrer: null,
    clickTs: null,
    installBeginTs: null,
    clickServerTs: null,
    installBeginServerTs: null,
    installVersion: null,
    instant: null,
    attempts,
    waitMs,
    all: {},
  };
}

export const hasReferrer = (r: ReferrerResult): boolean => r.referrer != null && r.referrer !== '';

/** The click a referrer names, as the server reads it. */
const CLICK_TAG = /adto_click=[A-Za-z0-9_-]/;
const namesClick = (s: StoreReferrer): boolean => CLICK_TAG.test(s.referrer ?? '');

/** Pure winner selection over every store's read. */
export function pickWinner(all: Record<string, StoreReferrer>, waitMs?: number): ReferrerResult {
  const entries = Object.values(all);
  const candidates = entries.filter((s) => s.referrer != null && s.referrer.trim() !== '' && !isOrganicReferrer(s.referrer));
  // The store that installed the app, when it still owes its answer.
  const owed = entries.find((s) => s.installer && !isDefinitiveStatus(s.status));
  const totalWait = waitMs ?? entries.reduce((m, s) => (s.waitMs > m ? s.waitMs : m), 0);
  const totalAttempts = entries.reduce((m, s) => m + s.attempts, 0);
  const order = ALL_STORES as readonly string[];
  if (candidates.length) {
    candidates.sort((a, b) => {
      if (namesClick(a) !== namesClick(b)) return namesClick(a) ? -1 : 1;
      const ta = a.installBeginTs ?? 0;
      const tb = b.installBeginTs ?? 0;
      if (ta !== tb) return tb - ta; // latest install-begin first
      if (a.store === 'google_play') return -1;
      if (b.store === 'google_play') return 1;
      return order.indexOf(a.store) - order.indexOf(b.store);
    });
    const w = candidates[0];
    const status = !owed || namesClick(w) ? ReferrerStatus.ok : owed.status;
    return { ...w, status, referrer: w.referrer!.trim(), attempts: totalAttempts, waitMs: totalWait, all };
  }
  // No referrer: the owed store's status describes the read, else Play's own.
  const primary = owed ?? all.google_play ?? entries[0];
  if (!primary) return noReferrer(ReferrerStatus.notAvailable, totalWait);
  // An ok read with no usable referrer is an organic install.
  const status = primary.status === ReferrerStatus.ok ? ReferrerStatus.organic : primary.status;
  return { ...primary, status, referrer: null, attempts: totalAttempts, waitMs: totalWait, all };
}

/** What the registration ships now, and the answer still in flight natively. */
export type ReferrerRead = { result: ReferrerResult; late: Promise<ReferrerResult> | null };

/** Native reads get this much room over the timeout before the SDK stops waiting. */
const CHANNEL_SLACK_MS = 750;

export async function readInstallReferrer(options: {
  isAndroid: boolean;
  timeoutMs: number;
  oemStores: boolean;
  provider?: (() => Promise<string | null>) | null;
  native: (timeoutMs: number, stores: readonly string[]) => Promise<Record<string, unknown> | null>;
  now?: () => number;
}): Promise<ReferrerRead> {
  if (!options.isAndroid) return { result: noReferrer(ReferrerStatus.notAndroid), late: null };
  const now = options.now ?? Date.now;
  const started = now();
  const elapsed = () => now() - started;
  if (options.provider) {
    // A host-supplied source: a string only; empty or Play's organic marker is organic.
    try {
      const value = (await withTimeout(options.provider(), options.timeoutMs))?.trim() ?? null;
      if (isOrganicReferrer(value)) return { result: noReferrer(ReferrerStatus.organic, elapsed(), 1), late: null };
      return { result: { ...noReferrer(ReferrerStatus.ok, elapsed(), 1), store: 'google_play', referrer: value }, late: null };
    } catch (e) {
      return { result: noReferrer(e instanceof TimeoutError ? ReferrerStatus.timeout : ReferrerStatus.error, elapsed(), 1), late: null };
    }
  }
  const stores = options.oemStores ? ALL_STORES : PLAY_ONLY;
  const pending = options.native(options.timeoutMs, stores);
  const fromRaw = (raw: Record<string, unknown> | null): ReferrerResult => {
    if (raw == null) return noReferrer(ReferrerStatus.notAvailable, elapsed());
    const all: Record<string, StoreReferrer> = {};
    for (const [store, value] of Object.entries(raw)) {
      if (store && value && typeof value === 'object') all[store] = storeReferrerFrom(store, value as Record<string, unknown>);
    }
    return pickWinner(all, elapsed());
  };
  try {
    return { result: fromRaw(await withTimeout(pending, options.timeoutMs + CHANNEL_SLACK_MS)), late: null };
  } catch (e) {
    if (e instanceof TimeoutError) {
      // The native read keeps going; its answer can still be claimed.
      const late = pending.then(fromRaw, () => noReferrer(ReferrerStatus.error, elapsed()));
      return { result: noReferrer(ReferrerStatus.timeout, elapsed()), late };
    }
    return { result: noReferrer(ReferrerStatus.error, elapsed()), late: null };
  }
}

export class TimeoutError extends Error {
  constructor() {
    super('timed out');
    this.name = 'TimeoutError';
  }
}

/** [promise], or a TimeoutError after [ms]. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError()), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
