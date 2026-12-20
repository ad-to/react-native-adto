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

/**
 * Persisted SDK identity and preferences: the customer id set by
 * `identify()` (stamped on later events until `logout()` or an opt-out), the
 * `enabled` choice (`setEnabled`), the install id, the last identify's
 * fingerprint, the last open and the last day a device ping went out. One
 * JSON file in the backup-excluded directory, best effort, except the
 * opt-out ([deny]), which says when it could not be written.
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

  constructor(private readonly files: StateFiles) {}

  /** The app's last `setEnabled` choice, else `AdtoConfig.enabled`. */
  get enabled(): boolean {
    return this.enabledChoice ?? this.defaultEnabled;
  }

  /** The app said no (`setEnabled(false)`, now or in an earlier launch) and
   *  has not said yes since. A false `AdtoConfig.enabled` is not that: it
   *  waits for the first answer. */
  get denied(): boolean {
    return this.enabledChoice === false;
  }

  /** Read the file once per process; concurrent callers share the read. */
  load(): Promise<void> {
    return (this.loading ??= this.read().then(() => {
      this.loaded = true;
    }));
  }

  private async read(): Promise<void> {
    try {
      const raw = await this.files.read(FILE);
      if (raw == null) return;
      const j = JSON.parse(raw) as Record<string, unknown>;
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
    } catch {
      // A corrupt file reads as no state.
    }
  }

  async setCustomerId(customerId: string | null, identifyKey: string | null = null): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.denied) return;
    this.customerId = customerId;
    this.lastIdentify = identifyKey;
    await this.persist();
  }

  /** The app's choice, best effort; [deny] is the opt-out that says when it
   *  could not be saved. */
  async setEnabled(enabled: boolean): Promise<void> {
    if (!this.loaded) await this.load();
    this.enabledChoice = enabled;
    await this.persist();
  }

  /**
   * Save an opt-out. The choice holds in memory at once; the file is written
   * without the customer, the last identify and the last open, once more if
   * the first write failed, and memory forgets them after it. Rejects when
   * both writes failed.
   */
  async deny(): Promise<void> {
    if (!this.loaded) await this.load();
    this.enabledChoice = false;
    if (!(await this.write()) && !(await this.write())) throw new Error('The consent choice could not be saved');
    this.forget();
  }

  /** At start-up under a saved opt-out: rewrite a file that still names a
   *  customer or an open. Rejects when it cannot be written. */
  async clearLeftover(): Promise<void> {
    if (this.leftover) await this.deny();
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
      try {
        return await this.files.write(FILE, this.serialize());
      } catch {
        return false;
      }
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
