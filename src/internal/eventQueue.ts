import { utf8 } from './sha256';
import type { StateFiles } from './storage';
import { uuidV4 } from './uuid';

/** What the server said about one batch. */
export type EventSendOutcome =
  /** Accepted: the batch leaves the queue. */
  | 'sent'
  /** Transient (network, 5xx, 401/408/429): the batch stays at the head. */
  | 'retry'
  /** Rejected for good (another 4xx): dropped so it cannot wedge the queue. */
  | 'drop';

export type QueuedEvent = Record<string, unknown>;
export type EventBatchSender = (batch: QueuedEvent[]) => Promise<EventSendOutcome>;

const FILE = '.adto_event_queue.jsonl';
const FLUSH_THRESHOLD = 20;
const FLUSH_INTERVAL_MS = 30_000;
const MAX_QUEUE = 1000;
const MAX_BATCH = 100;
const MAX_EVENT_BYTES = 32 * 1024;
/** How long an undelivered event is kept. */
export const EVENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The durable post-install event queue, the same as every AdTo SDK's:
 * JSON lines in the backup-excluded directory, flushed at 20 events or every
 * 30 s, at most 1000 queued (oldest dropped first), batches of 100, events
 * over 32 KB dropped. Delivery is at-least-once; each event is stamped with
 * a `client_event_id` when queued, so a resend is byte-identical and the
 * server stores it once. Events older than seven days are dropped unsent.
 */
export class EventQueue {
  private queue: QueuedEvent[] = [];
  private loading: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private sender: EventBatchSender | null = null;
  private sending = false;
  droppedEvents = 0;
  droppedBatches = 0;

  constructor(
    private readonly files: StateFiles,
    private readonly now: () => number = Date.now,
  ) {}

  /** Begin periodic flushing. Safe to call repeatedly. */
  start(sender: EventBatchSender): void {
    this.sender = sender;
    this.timer ??= setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
  }

  /** Stop sending; queued events (and new ones) stay on disk. Also
   *  what `setEnabled(false)` does. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.sender = null;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  private ensureLoaded(): Promise<void> {
    return (this.loading ??= this.load());
  }

  private async load(): Promise<void> {
    try {
      const raw = await this.files.read(FILE);
      if (!raw) return;
      const persisted: QueuedEvent[] = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const decoded = JSON.parse(line);
          if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) persisted.push(decoded as QueuedEvent);
        } catch {
          // A half-written tail line must never wedge the queue.
        }
      }
      this.queue.unshift(...persisted);
    } catch {
      // No file.
    }
  }

  /** Queue one event; an oversized one is dropped (counted). Flushes at the threshold. */
  async enqueue(input: QueuedEvent): Promise<void> {
    const event: QueuedEvent = { ...input, client_event_id: input.client_event_id ?? uuidV4() };
    if (utf8(JSON.stringify(event)).length > MAX_EVENT_BYTES) {
      this.droppedEvents++;
      return;
    }
    await this.ensureLoaded();
    this.queue.push(event);
    while (this.queue.length > MAX_QUEUE) {
      this.queue.shift();
      this.droppedEvents++;
    }
    await this.persist();
    if (this.queue.length >= FLUSH_THRESHOLD) void this.flush();
  }

  /** Deliver up to 100 events; concurrent calls coalesce. */
  async flush(): Promise<void> {
    const sender = this.sender;
    if (!sender || this.sending) return;
    // Taken before any await: two calls in one turn must not both send.
    this.sending = true;
    try {
      await this.ensureLoaded();
      await this.dropExpired();
      const batch = this.queue.slice(0, MAX_BATCH);
      if (batch.length === 0) return;
      const outcome = await sender(batch);
      if (outcome === 'sent' || outcome === 'drop') {
        if (outcome === 'drop') this.droppedBatches++;
        // By identity: the cap may have dropped some of the batch from the
        // head while it was on its way, and the events behind are unsent.
        const delivered = new Set(batch);
        this.queue = this.queue.filter((e) => !delivered.has(e));
        await this.persist();
      }
    } catch {
      // A sender error means "retry later".
    } finally {
      this.sending = false;
    }
  }

  private async dropExpired(): Promise<void> {
    const cutoff = this.now() - EVENT_TTL_MS;
    const before = this.queue.length;
    this.queue = this.queue.filter((e) => {
      const at = typeof e.client_timestamp === 'string' ? Date.parse(e.client_timestamp) : NaN;
      return !(Number.isFinite(at) && at < cutoff);
    });
    const expired = before - this.queue.length;
    if (expired > 0) {
      this.droppedEvents += expired;
      await this.persist();
    }
  }

  private async persist(): Promise<void> {
    try {
      await this.files.write(FILE, this.queue.map((e) => JSON.stringify(e)).join('\n') + (this.queue.length ? '\n' : ''));
    } catch {
      // Best effort: the in-memory queue still flushes.
    }
  }
}
