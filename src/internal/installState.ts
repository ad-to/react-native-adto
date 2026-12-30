import { SDK_VERSION } from '../version';
import type { StateFiles } from './storage';
import { uuidV4 } from './uuid';

/**
 * Install sentinel v2 — the SDK's record of the first-launch registration,
 * the same file and fields as every AdTo SDK (`.adto_install.json`):
 *
 *  - `install_attempt_id`: the idempotency key sent with every attempt, so a
 *    launch that died after the server wrote the row gets the stored verdict
 *    back instead of a second install;
 *  - `package_first_install_ts`: the package's first-install time when the
 *    file was written; a restored backup no longer matches and the flow
 *    starts over;
 *  - `attempt` / `abandoned`: tries are counted (the server stores the
 *    count) and the SDK stops trying once the install is [MAX_AGE_MS] old.
 *    Retries in the same session (Adto.ts) count too, so the limit is an
 *    age, not a number of tries;
 *  - `referrer_claimed` and friends: a non-definitive Play referrer is
 *    re-read on later launches, and marked claimed only once the server
 *    acknowledged it;
 *  - `referrer_sent`: the server has a referrer from this install. A referrer
 *    whose status is not final is sent only while it has none;
 *  - `asa_owed`: a new install whose Apple Ads token the server is not known
 *    to have. Without an app that names the token in `collect`, only such an
 *    install sends it. Written once, in the write that starts the first try of
 *    a new iOS install (begin()), kept over tries and launches, and settled when
 *    the registration ends. Nothing else makes it, so a file of an older
 *    version, an update and an install the server lost never have it.
 */
export type InstallStatus = 'pending' | 'tracked' | 'failed' | 'abandoned';

export type InstallState = {
  status: InstallStatus;
  installAttemptId: string;
  attempt: number;
  createdAt: Date;
  attemptedAt: Date | null;
  trackedAt: Date | null;
  lastAttemptAt: Date | null;
  lastError: string | null;
  installId: string | null;
  packageFirstInstallTs: number | null;
  referrerClaimed: boolean;
  referrerStatus: string | null;
  referrerLaunches: number;
  /** The server acknowledged a registration or a claim that carried a
   *  referrer. False in a file written without it. */
  referrerSent: boolean;
  asaClaimed: boolean;
  /** This SDK saw the install begin, and the server is not known to have its
   *  Apple Ads token. False in a file written without it. */
  asaOwed: boolean;
  /** The install id the server lost; this registration replaces it. */
  recoveredFrom: string | null;
  pluginVersion: string;
};

export type InstallDecision =
  | { kind: 'start'; state: InstallState }
  | { kind: 'inFlight'; state: InstallState }
  | { kind: 'alreadyTracked'; state: InstallState }
  | { kind: 'abandoned'; state: InstallState };

const VERSION = 2;
export const INSTALL_FILE = '.adto_install.json';
/** How long a `pending` claim holds off another try before it is taken to
 *  belong to a try that never finished (the app was closed). The longest
 *  try (the reads, two 15 s posts and a back-off of at most 10 s) ends
 *  within a minute. */
export const PENDING_CLAIM_TTL_MS = 90_000;
/** How long after the first try the SDK keeps trying: an install that old
 *  is abandoned on the device and the server never hears about it. An older
 *  SDK abandoned after ten tries instead; such an install younger than this
 *  is tried again. */
export const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** How many later launches re-read a non-definitive referrer. */
export const MAX_REFERRER_LAUNCHES = 5;
const STATUSES: InstallStatus[] = ['pending', 'tracked', 'failed', 'abandoned'];

function toJson(s: InstallState): Record<string, unknown> {
  const out: Record<string, unknown> = {
    v: VERSION,
    status: s.status,
    install_attempt_id: s.installAttemptId,
    attempt: s.attempt,
    created_at: s.createdAt.toISOString(),
  };
  if (s.attemptedAt) out.attempted_at = s.attemptedAt.toISOString();
  if (s.trackedAt) out.tracked_at = s.trackedAt.toISOString();
  if (s.lastAttemptAt) out.last_attempt_at = s.lastAttemptAt.toISOString();
  if (s.lastError != null) out.last_error = s.lastError;
  if (s.installId != null) out.install_id = s.installId;
  if (s.packageFirstInstallTs != null) out.package_first_install_ts = s.packageFirstInstallTs;
  out.referrer_claimed = s.referrerClaimed;
  if (s.referrerStatus != null) out.referrer_status = s.referrerStatus;
  out.referrer_launches = s.referrerLaunches;
  out.referrer_sent = s.referrerSent;
  out.asa_claimed = s.asaClaimed;
  if (s.asaOwed) out.asa_owed = true;
  if (s.recoveredFrom != null) out.recovered_from = s.recoveredFrom;
  out.plugin_version = s.pluginVersion;
  return out;
}

/** Null for anything that is not a well-formed v2 sentinel. */
export function installStateFromJson(j: unknown): InstallState | null {
  if (j == null || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  if (o.v !== VERSION) return null;
  const status = STATUSES.find((s) => s === o.status);
  const id = o.install_attempt_id;
  const date = (v: unknown) => {
    if (typeof v !== 'string') return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t) : null;
  };
  const createdAt = date(o.created_at);
  if (!status || typeof id !== 'string' || !id || !createdAt) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);
  return {
    status,
    installAttemptId: id,
    attempt: num(o.attempt) ?? 1,
    createdAt,
    attemptedAt: date(o.attempted_at),
    trackedAt: date(o.tracked_at),
    lastAttemptAt: date(o.last_attempt_at),
    lastError: typeof o.last_error === 'string' ? o.last_error : null,
    installId: typeof o.install_id === 'string' ? o.install_id : null,
    packageFirstInstallTs: num(o.package_first_install_ts),
    referrerClaimed: o.referrer_claimed === true,
    referrerStatus: typeof o.referrer_status === 'string' ? o.referrer_status : null,
    referrerLaunches: num(o.referrer_launches) ?? 0,
    referrerSent: o.referrer_sent === true,
    asaClaimed: o.asa_claimed === true,
    asaOwed: o.asa_owed === true,
    recoveredFrom: typeof o.recovered_from === 'string' ? o.recovered_from : null,
    pluginVersion: typeof o.plugin_version === 'string' ? o.plugin_version : SDK_VERSION,
  };
}

export class InstallStateStore {
  private state: InstallState | null = null;
  /** load() found a file that it could not read: a sign of an install that
   *  was here before. */
  private unreadable = false;
  /** The last write failed, so the file is older than [current]. */
  private unsaved = false;

  constructor(private readonly files: StateFiles) {}

  /** The in-memory copy after load() / begin() (null until then). */
  get current(): InstallState | null {
    return this.state;
  }

  /**
   * Read the sentinel. A [packageFirstInstallTs] that no longer matches the
   * stored one is a restored backup: treated as no sentinel, and removed.
   * Any unreadable file is no sentinel too: with the idempotency key a
   * repeated POST is harmless, a skipped install is a lost attribution.
   */
  async load(packageFirstInstallTs?: number | null): Promise<InstallState | null> {
    this.unreadable = false;
    this.unsaved = false;
    try {
      const raw = await this.files.read(INSTALL_FILE);
      if (raw == null) return (this.state = null);
      const s = installStateFromJson(JSON.parse(raw));
      if (!s) {
        this.unreadable = true;
        return (this.state = null);
      }
      if (packageFirstInstallTs != null && s.packageFirstInstallTs != null && s.packageFirstInstallTs !== packageFirstInstallTs) {
        await this.files.remove(INSTALL_FILE).catch(() => false);
        return (this.state = null);
      }
      return (this.state = s);
    } catch {
      this.unreadable = true;
      return (this.state = null);
    }
  }

  /** Decide what this launch does, and claim the attempt (`pending`) when it
   *  should run. [isNewIosInstall]: the phone shows that the app is new on it
   *  (installClassifier.ts); with no saved registration either, the install gets
   *  its `asa_owed` in this same write, so no crash can lose it, and none when
   *  that write fails. */
  async begin(packageFirstInstallTs?: number | null, now: Date = new Date(), isNewIosInstall = false): Promise<InstallDecision> {
    // What this process could not save counts more than the older file. What it
    // did save may have changed there since.
    const last = this.state;
    const existing =
      this.unsaved &&
      last &&
      (packageFirstInstallTs == null || last.packageFirstInstallTs == null || last.packageFirstInstallTs === packageFirstInstallTs)
        ? last
        : await this.load(packageFirstInstallTs);
    if (!existing) {
      let fresh: InstallState = {
        status: 'pending',
        installAttemptId: uuidV4(),
        attempt: 1,
        createdAt: now,
        attemptedAt: now,
        trackedAt: null,
        lastAttemptAt: null,
        lastError: null,
        installId: null,
        packageFirstInstallTs: packageFirstInstallTs ?? null,
        referrerClaimed: false,
        referrerStatus: null,
        referrerLaunches: 0,
        referrerSent: false,
        asaClaimed: false,
        asaOwed: isNewIosInstall && !this.unreadable,
        recoveredFrom: null,
        pluginVersion: SDK_VERSION,
      };
      // The next launch must know of this try before it reads the token by
      // default: on some iOS versions only the first one may (Adto.ts).
      if (!(await this.persist(fresh)) && fresh.asaOwed) {
        fresh = { ...fresh, asaOwed: false };
        this.state = fresh;
      }
      return { kind: 'start', state: fresh };
    }
    switch (existing.status) {
      case 'tracked':
        return { kind: 'alreadyTracked', state: existing };
      case 'abandoned':
        // Given up by an older SDK after ten tries: tried again while young.
        return this.retry(existing, now);
      case 'pending': {
        const at = existing.attemptedAt;
        if (at && now.getTime() - at.getTime() < PENDING_CLAIM_TTL_MS && now.getTime() >= at.getTime()) {
          return { kind: 'inFlight', state: existing };
        }
        // The claim outlived any try: the app was closed before an answer.
        return this.retry({ ...existing, lastError: 'interrupted' }, now);
      }
      case 'failed':
        return this.retry(existing, now);
    }
  }

  /** The server no longer knows [lostInstallId]: the next registration
   *  gets a new attempt id, names the lost id as `recovered_from` and is a
   *  reinstall. A second signal for the same id is a no-op. */
  async beginRecovery(lostInstallId: string, now: Date = new Date()): Promise<boolean> {
    const existing = this.state ?? (await this.load());
    if (existing?.recoveredFrom === lostInstallId) return false;
    await this.persist({
      status: 'failed',
      installAttemptId: uuidV4(),
      attempt: 0,
      createdAt: now,
      attemptedAt: null,
      trackedAt: null,
      lastAttemptAt: null,
      lastError: null,
      installId: null,
      packageFirstInstallTs: existing?.packageFirstInstallTs ?? null,
      referrerClaimed: existing?.referrerClaimed ?? false,
      referrerStatus: existing?.referrerStatus ?? null,
      referrerLaunches: 0,
      referrerSent: false,
      asaClaimed: false,
      asaOwed: false,
      recoveredFrom: lostInstallId,
      pluginVersion: SDK_VERSION,
    });
    return true;
  }

  private async retry(existing: InstallState, now: Date): Promise<InstallDecision> {
    if (now.getTime() - existing.createdAt.getTime() >= MAX_AGE_MS) {
      if (existing.status === 'abandoned') return { kind: 'abandoned', state: existing };
      const gone: InstallState = { ...existing, status: 'abandoned', lastAttemptAt: now };
      await this.persist(gone);
      return { kind: 'abandoned', state: gone };
    }
    const next: InstallState = { ...existing, status: 'pending', attempt: existing.attempt + 1, attemptedAt: now };
    await this.persist(next);
    return { kind: 'start', state: next };
  }

  /** The server accepted the install. [asaClaimed]: with its Apple Ads token.
   *  [asaOpen]: without it, or it is not known, and the token was wanted; a
   *  new install then still owes it. */
  async markTracked(
    input: {
      installId: string | null;
      referrerClaimed: boolean;
      referrerStatus: string | null;
      referrerSent?: boolean;
      asaClaimed?: boolean;
      asaOpen?: boolean;
    },
    now: Date = new Date(),
  ) {
    const s = this.state;
    if (!s) return null;
    const next: InstallState = {
      ...s,
      status: 'tracked',
      trackedAt: now,
      installId: input.installId ?? s.installId,
      referrerClaimed: input.referrerClaimed,
      referrerStatus: input.referrerStatus ?? s.referrerStatus,
      referrerSent: input.referrerSent ?? false,
      asaClaimed: s.asaClaimed || (input.asaClaimed ?? false),
      asaOwed: s.asaOwed && (input.asaOpen ?? false),
      lastError: null,
    };
    await this.persist(next);
    return next;
  }

  /** The try failed for [reason] (internal/installFailure.ts): a later try,
   *  in this session or a later launch, reports it as `previous_error`. */
  async markFailed(reason: string, now: Date = new Date()) {
    const s = this.state;
    if (!s) return null;
    const next: InstallState = {
      ...s,
      status: 'failed',
      lastAttemptAt: now,
      lastError: reason.length > 512 ? reason.slice(0, 512) : reason,
    };
    await this.persist(next);
    return next;
  }

  /** Ack-gated: only after the server answered 200 (or 404) for the claim. */
  async markReferrerClaimed(status: string | null) {
    const s = this.state;
    if (!s) return null;
    const next: InstallState = { ...s, referrerClaimed: true, referrerStatus: status ?? s.referrerStatus };
    await this.persist(next);
    return next;
  }

  /** Ack-gated like markReferrerClaimed, for a referrer whose status is not
   *  final: it does not go again, and the question stays open. */
  async markReferrerSent() {
    const s = this.state;
    if (!s) return null;
    const next: InstallState = { ...s, referrerSent: true };
    await this.persist(next);
    return next;
  }

  async bumpReferrerLaunches() {
    const s = this.state;
    if (!s) return null;
    const next: InstallState = { ...s, referrerLaunches: s.referrerLaunches + 1 };
    await this.persist(next);
    return next;
  }

  /** The server has the Apple Ads token of the registration
   *  [installAttemptId], or no longer knows that install. Nothing changes when
   *  another registration has taken its place since. */
  async markAsaClaimed(installAttemptId: string) {
    const s = this.state;
    if (!s || s.installAttemptId !== installAttemptId) return s;
    const next: InstallState = { ...s, asaClaimed: true, asaOwed: false };
    await this.persist(next);
    return next;
  }

  /** Best effort: whether it was saved, and the in-memory state drives this
   *  process either way. */
  private async persist(state: InstallState): Promise<boolean> {
    this.state = state;
    try {
      this.unsaved = !(await this.files.write(INSTALL_FILE, JSON.stringify(toJson(state))));
    } catch {
      this.unsaved = true;
    }
    return !this.unsaved;
  }
}
