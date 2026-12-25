import type { StateFiles } from './storage';

/** The AdTo link that last opened the app, stamped on later events. */
/** The link that last opened the app. `openedAt` is on the phone's clock;
 *  `clockGapMs` is the server's clock minus the phone's then (ServerClock),
 *  null when no answer had told it yet. */
export type LastOpen = { slug: string; clickId: string | null; openedAt: Date; clockGapMs?: number | null };

/** A click id as the server writes it (`CLICK_ID_RE` in the server's util.ts),
 *  or null. A link's malformed `adto_click` is never kept or sent; the
 *  server once refused every event that named one. */
export function validClickId(id: unknown): string | null {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,32}$/.test(id) ? id : null;
}

const FILE = '.adto_sdk_state.json';
/** There while a logout that came with the state unreadable is not applied. */
const LOGOUT_FILE = '.adto_logout.json';

/** The top-level `enabled` of a file that does not parse, or undefined: a
 *  write cut short keeps a prefix of the new contents. The text is walked, so
 *  that a key in a nested value or inside a string is never taken, and only an
 *  object is looked into. */
function savedChoice(text: string): boolean | undefined {
  if (!/^\s*\{/.test(text)) return undefined;
  // Each string (one cut short runs to the end) and bracket, in order.
  const token = /"[^"\\]*(?:\\[^][^"\\]*)*"?|[{}[\]]/g;
  const value = /\s*:\s*(true|false)/y;
  let depth = 0;
  for (let found = token.exec(text); found; found = token.exec(text)) {
    const t = found[0];
    if (t === '{' || t === '[') depth++;
    else if (t === '}' || t === ']') {
      // The object is over: what trails it is not part of it.
      if (--depth === 0) break;
    } else if (depth === 1 && t === '"enabled"') {
      value.lastIndex = token.lastIndex;
      const choice = value.exec(text)?.[1];
      if (choice) return choice === 'true';
    }
  }
  return undefined;
}

/** The state in [raw]; null for JSON that is not one, undefined for text that
 *  is not JSON, the only kind a choice is looked for in. */
function parseState(raw: string): Record<string, unknown> | null | undefined {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j) || (j.enabled !== undefined && typeof j.enabled !== 'boolean')) return null;
  return j;
}

/**
 * Persisted SDK identity and preferences: the customer id set by
 * `identify()` (stamped on later events until `logout()` or an opt-out), the
 * `enabled` choice (`setEnabled`), the install id, the last identify's
 * fingerprint, the last open and the last day a device ping went out. One
 * JSON file in the backup-excluded directory, best effort, except the
 * opt-out ([deny]), which says when it could not be written.
 *
 * A file that is there and cannot be read may hold an opt-out, so collection
 * is off and the file is left as it is ([unreadable]) until it can be read or
 * the app answers again. So is a file that reads and is [corrupt]: JSON that
 * is no state, or text that is not JSON and names no choice. Text that is not
 * JSON and still names its choice gives that one.
 *
 * Once loaded, a setter changes memory before its first await, so a consent
 * choice and the calls around it take effect in the order they were made.
 * Writes run one at a time, each with the state as it is then.
 */
export class SdkStateStore {
  customerId: string | null = null;
  private enabledChoice: boolean | null = null;
  installId: string | null = null;
  lastIdentify: string | null = null;
  lastOpen: LastOpen | null = null;
  /** The UTC day ('YYYY-MM-DD') of the last device ping the server took;
   *  the server keeps one row per device per day. */
  pingDay: string | null = null;
  /** `AdtoConfig.enabled`, set by initialize. */
  defaultEnabled = true;
  private loading: Promise<void> | null = null;
  private loaded = false;
  /** The last write queued; it never rejects. */
  private writes: Promise<unknown> = Promise.resolve();
  /** The file read under a saved opt-out still names a customer or an open. */
  private leftover = false;
  /** The file could not be read: it is not to be written over. */
  private keepStored = false;
  /** The file read, but it is no state and no choice can be taken from it. */
  corrupt = false;
  /** An answer came while the choice was unread: no read is applied after it. */
  private answered = false;
  /** A logout is recorded, or [LOGOUT_FILE] is there: the file goes once the
   *  state is saved. */
  private logoutMarked = false;

  constructor(private readonly files: StateFiles) {}

  /** The app's last `setEnabled` choice, else `AdtoConfig.enabled`. */
  get enabled(): boolean {
    return !this.unreadable && (this.enabledChoice ?? this.defaultEnabled);
  }

  /** The saved choice could not be read, and the app has not answered in
   *  this process. */
  get unreadable(): boolean {
    return this.keepStored && this.enabledChoice == null;
  }

  /** Nothing is to be taken in: the app said no (`setEnabled(false)`, now or
   *  in an earlier launch) and has not said yes since, or its answer cannot
   *  be read. A false `AdtoConfig.enabled` is not that: it waits for the
   *  first answer. */
  get denied(): boolean {
    return this.unreadable || this.enabledChoice === false;
  }

  /** Read the file once per process; concurrent callers share the read. */
  load(): Promise<void> {
    return (this.loading ??= this.read().then(() => {
      this.loaded = true;
    }));
  }

  /** Read an unreadable file again. True when it could be read this time and
   *  the app had not answered meanwhile. [onDenial] runs as a saved denial
   *  takes effect, before any other code can see the state as readable. */
  async reread(onDenial: () => void): Promise<boolean> {
    await this.load();
    return this.unreadable && !this.answered && (await this.read(onDenial));
  }

  /** The app is answering over an unreadable choice, and owes the clearing of
   *  what was stored before the answer is saved. A saved yes, read now or
   *  later, must not turn collection on in its place. */
  answerUnread(): void {
    this.answered = true;
  }

  /** Take what the file says; false when that is nothing: it cannot be read,
   *  or the app answered first. */
  private async read(onDenial?: () => void): Promise<boolean> {
    let raw: string | null = null;
    let failed = false;
    try {
      raw = await this.files.read(FILE);
    } catch {
      // A read error, unlike no file at all.
      failed = true;
    }
    const marked = !failed && (await this.hasLogoutMarker());
    if (this.enabledChoice != null || this.answered) return false;
    // Nothing is awaited from here: what was read takes effect at once.
    // A byte-order mark, which the native readers keep, is not part of it.
    const text = raw?.replace(/^\uFEFF+/, '');
    const j = text == null ? null : parseState(text);
    const saved = text != null && j === undefined ? savedChoice(text) : undefined;
    this.corrupt = raw != null && !j && saved === undefined;
    this.keepStored = failed || this.corrupt;
    if (this.keepStored) return false;
    if (j) this.take(j);
    else if (saved !== undefined) {
      this.enabledChoice = saved;
      // A denial is written again, whole, without what was beside it.
      this.leftover = !this.enabledChoice;
    }
    if (marked) this.logoutMarked = true;
    if (this.logoutMarked) this.applyLogout(raw != null);
    if (this.denied) onDenial?.();
    return true;
  }

  private take(j: Record<string, unknown>): void {
    this.enabledChoice = typeof j.enabled === 'boolean' ? j.enabled : null;
    this.installId = typeof j.install_id === 'string' ? j.install_id : null;
    this.pingDay = typeof j.ping_day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.ping_day) ? j.ping_day : null;
    // Under a saved opt-out, what a killed launch or an older SDK left is
    // not read back; [clearLeftover] takes it off the disk.
    if (this.denied) {
      this.leftover = j.customer_id != null || j.last_identify != null || j.last_open != null;
      return;
    }
    this.customerId = typeof j.customer_id === 'string' ? j.customer_id : null;
    this.lastIdentify = typeof j.last_identify === 'string' ? j.last_identify : null;
    const open = j.last_open as Record<string, unknown> | undefined;
    const at = typeof open?.opened_at === 'string' ? Date.parse(open.opened_at) : NaN;
    this.lastOpen =
      open && typeof open.slug === 'string' && open.slug && Number.isFinite(at)
        ? {
            slug: open.slug,
            clickId: validClickId(open.click_id),
            openedAt: new Date(at),
            ...(typeof open.clock_gap_ms === 'number' && Number.isFinite(open.clock_gap_ms) ? { clockGapMs: open.clock_gap_ms } : {}),
          }
        : null;
  }

  private async hasLogoutMarker(): Promise<boolean> {
    try {
      return (await this.files.read(LOGOUT_FILE)) != null;
    } catch {
      // There, but not readable: it still says a logout came.
      return true;
    }
  }

  /** The logout that came while the state could not be read. */
  private applyLogout(stored: boolean): void {
    this.customerId = null;
    this.lastIdentify = null;
    // The record goes once a state without the customer is saved.
    if (stored) void this.persist();
    else this.writes = this.writes.then(() => this.removeLogoutMarker());
  }

  private async removeLogoutMarker(): Promise<void> {
    try {
      // Nothing to remove is as good as removed.
      this.logoutMarked = !(await this.files.remove(LOGOUT_FILE)) && (await this.hasLogoutMarker());
    } catch {
      // Tried again after the next write.
    }
  }

  /** Forget the customer. While the stored file is not to be written over,
   *  the logout is recorded beside it, for the start that can read it. */
  async logout(): Promise<void> {
    if (!this.loaded) await this.load();
    // Before the await: a read under way takes this logout too.
    const marked = this.keepStored ? this.markLogout() : null;
    await Promise.all([marked, this.setCustomerId(null)]);
  }

  /** Record beside the stored file that its customer is to be forgotten. */
  private markLogout(): Promise<unknown> {
    this.logoutMarked = true;
    return (this.writes = this.writes.then(async () => {
      // A write queued before this one found no marker and took that back.
      this.logoutMarked = true;
      try {
        await this.files.write(LOGOUT_FILE, '{}');
      } catch {
        // Best effort, as every logout.
      }
    }));
  }

  async setCustomerId(customerId: string | null, identifyKey: string | null = null): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.denied) return;
    this.customerId = customerId;
    this.lastIdentify = identifyKey;
    await this.persist();
  }

  /** The app's yes, best effort; [deny] is the opt-out, which says when it
   *  could not be saved. Over an unreadable choice the caller has already
   *  cleared the stored events. The file then written has no `install_id` or
   *  `ping_day`, which were never read: the install sentinel still has the
   *  install id, and the cost is at most one extra device ping. */
  async setEnabled(enabled: boolean): Promise<void> {
    if (!this.loaded) await this.load();
    this.enabledChoice = enabled;
    this.replaceUnread();
    await this.persist();
  }

  /** An answer replaces a file that could not be read, and with it a logout
   *  record an earlier start left, which this one may never have seen. */
  private replaceUnread(): void {
    if (this.keepStored) this.logoutMarked = true;
    this.keepStored = false;
  }

  /** The app's no, in memory at once: nothing is taken in from here, however
   *  long [deny] is in getting to save it. */
  refuse(): void {
    this.enabledChoice = false;
    this.replaceUnread();
  }

  /**
   * Save an opt-out. The choice holds in memory at once; the file is written
   * without the customer, the last identify and the last open, once more if
   * the first write failed, and memory forgets them after it. Rejects when
   * both writes failed.
   */
  async deny(): Promise<void> {
    if (!this.loaded) await this.load();
    this.refuse();
    if (!(await this.write()) && !(await this.write())) {
      // The stored file still names the customer, whose identify may be among
      // the events the caller drops: the next start must not skip it as sent.
      await this.markLogout();
      throw new Error('The consent choice could not be saved');
    }
    this.forget();
  }

  /** At start-up under a saved opt-out: rewrite a file that still names a
   *  customer or an open. Rejects when it cannot be written. */
  async clearLeftover(): Promise<void> {
    // Not over a yes given since the file was read.
    if (this.leftover && this.enabledChoice === false) await this.deny();
  }

  async setInstallId(installId: string | null): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.installId === installId) return;
    this.installId = installId;
    await this.persist();
  }

  async setPingDay(day: string): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.pingDay === day) return;
    this.pingDay = day;
    await this.persist();
  }

  async setLastOpen(open: LastOpen): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.denied) return;
    this.lastOpen = open;
    await this.persist();
  }

  /** The server refused [refused] (404 or 410: a paused, expired,
   *  deleted or unknown link), so the open before it, [previous], stands
   *  again, unless a newer open has replaced [refused] meanwhile. */
  async undoLastOpen(refused: LastOpen, previous: LastOpen | null): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.lastOpen !== refused) return;
    this.lastOpen = previous;
    await this.persist();
  }

  private forget(): void {
    this.customerId = null;
    this.lastIdentify = null;
    this.lastOpen = null;
    this.leftover = false;
  }

  private async persist(): Promise<void> {
    await this.write();
  }

  /** Queue a write of the state; false when the file could not be written. */
  private write(): Promise<boolean> {
    const written = this.writes.then(async () => {
      if (this.keepStored) return false;
      let saved = false;
      try {
        saved = await this.files.write(FILE, this.serialize());
      } catch {
        return false;
      }
      // What is stored now names no customer from before the logout.
      if (saved && this.logoutMarked) await this.removeLogoutMarker();
      return saved;
    });
    this.writes = written;
    return written;
  }

  private serialize(): string {
    const j: Record<string, unknown> = {};
    if (this.enabledChoice != null) j.enabled = this.enabledChoice;
    if (this.installId != null) j.install_id = this.installId;
    if (this.pingDay != null) j.ping_day = this.pingDay;
    if (this.denied) return JSON.stringify(j);
    if (this.customerId != null) j.customer_id = this.customerId;
    if (this.lastIdentify != null) j.last_identify = this.lastIdentify;
    if (this.lastOpen) {
      j.last_open = {
        slug: this.lastOpen.slug,
        ...(this.lastOpen.clickId ? { click_id: this.lastOpen.clickId } : {}),
        opened_at: this.lastOpen.openedAt.toISOString(),
        ...(this.lastOpen.clockGapMs != null ? { clock_gap_ms: this.lastOpen.clockGapMs } : {}),
      };
    }
    return JSON.stringify(j);
  }
}
