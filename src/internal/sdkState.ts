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
 * `identify()` (stamped on later events until `logout()`), the `enabled`
 * choice (`setEnabled`), the install id, the last identify's fingerprint,
 * the last open and the last day a device ping went out. One JSON file in
 * the backup-excluded directory, best effort.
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

  constructor(private readonly files: StateFiles) {}

  /** The app's last `setEnabled` choice, else `AdtoConfig.enabled`. */
  get enabled(): boolean {
    return this.enabledChoice ?? this.defaultEnabled;
  }

  /** Read the file once per process; concurrent callers share the read. */
  load(): Promise<void> {
    return (this.loading ??= this.read());
  }

  private async read(): Promise<void> {
    try {
      const raw = await this.files.read(FILE);
      if (raw == null) return;
      const j = JSON.parse(raw) as Record<string, unknown>;
      this.customerId = typeof j.customer_id === 'string' ? j.customer_id : null;
      this.enabledChoice = typeof j.enabled === 'boolean' ? j.enabled : null;
      this.installId = typeof j.install_id === 'string' ? j.install_id : null;
      this.lastIdentify = typeof j.last_identify === 'string' ? j.last_identify : null;
      this.pingDay = typeof j.ping_day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.ping_day) ? j.ping_day : null;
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
    await this.load();
    this.customerId = customerId;
    this.lastIdentify = identifyKey;
    await this.persist();
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.load();
    this.enabledChoice = enabled;
    await this.persist();
  }

  async setInstallId(installId: string | null): Promise<void> {
    await this.load();
    if (this.installId === installId) return;
    this.installId = installId;
    await this.persist();
  }

  async setPingDay(day: string): Promise<void> {
    await this.load();
    if (this.pingDay === day) return;
    this.pingDay = day;
    await this.persist();
  }

  async setLastOpen(open: LastOpen): Promise<void> {
    await this.load();
    this.lastOpen = open;
    await this.persist();
  }

  /** The server refused [refused] (404 or 410: a paused, expired,
   *  deleted or unknown link), so the open before it, [previous], stands
   *  again, unless a newer open has replaced [refused] meanwhile. */
  async undoLastOpen(refused: LastOpen, previous: LastOpen | null): Promise<void> {
    await this.load();
    if (this.lastOpen !== refused) return;
    this.lastOpen = previous;
    await this.persist();
  }

  private async persist(): Promise<void> {
    const j: Record<string, unknown> = {};
    if (this.customerId != null) j.customer_id = this.customerId;
    if (this.enabledChoice != null) j.enabled = this.enabledChoice;
    if (this.installId != null) j.install_id = this.installId;
    if (this.lastIdentify != null) j.last_identify = this.lastIdentify;
    if (this.pingDay != null) j.ping_day = this.pingDay;
    if (this.lastOpen) {
      j.last_open = {
        slug: this.lastOpen.slug,
        ...(this.lastOpen.clickId ? { click_id: this.lastOpen.clickId } : {}),
        opened_at: this.lastOpen.openedAt.toISOString(),
        ...(this.lastOpen.clockGapMs != null ? { clock_gap_ms: this.lastOpen.clockGapMs } : {}),
      };
    }
    try {
      await this.files.write(FILE, JSON.stringify(j));
    } catch {
      // Best effort.
    }
  }
}
