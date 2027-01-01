import { utf8 } from './sha256';
import type { StateFiles } from './storage';
import { uuidV4 } from './uuid';

/** What the server said about one batch. */
export type EventSendOutcome =
  /** Accepted: the batch leaves the queue. */
  | 'sent'
  /** Transient (network, 5xx, 401/408/429, an answer that is not AdTo's): the
   *  batch stays at the head for the next tick, or a `flush` call before it. */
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

const sameIdentity = (a: QueuedEvent, b: QueuedEvent) =>
  a.customer_id === b.customer_id &&
  a.name === b.name &&
  a.email === b.email &&
  a.phone === b.phone &&
  a.gender === b.gender &&
  a.sign_in_method === b.sign_in_method;

/**
 * The durable post-install event queue, the same as every AdTo SDK's:
 * JSON lines in the backup-excluded directory, flushed at 20 events or every
 * 30 s, at most 1000 queued (oldest dropped first), batches of 100, events
 * over 32 KB dropped. Delivery is at-least-once; each event is stamped with
 * a `client_event_id` when queued, so a resend is byte-identical and the
 * server stores it once. Events older than seven days are dropped unsent.
 * After a batch that has to be sent again, new events wait for the next tick.
 */
export class EventQueue {
  private queue: QueuedEvent[] = [];
  private loading: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private sender: EventBatchSender | null = null;
  /** The send under way. */
  private sending: Promise<void> | null = null;
  /** Sending was stopped and started again while that batch, from before, was
   *  on its way: what is queued goes when it ends. */
  private sendAgain = false;
  /** The last batch has to be sent again. New events do not start that before
   *  the next tick, or each of them would. */
  private waitsForTick = false;
  /** Bumped by [clear]: a load, an enqueue or a send that began before it
   *  brings nothing back and removes nothing. */
  private epoch = 0;
  /** The last write queued; it never rejects. */
  private writes: Promise<unknown> = Promise.resolve();
  droppedEvents = 0;
  droppedBatches = 0;

  constructor(
    private readonly files: StateFiles,
    private readonly now: () => number = Date.now,
  ) {}

  /** Begin periodic flushing. Safe to call repeatedly. */
  start(sender: EventBatchSender): void {
    if (!this.sender && this.sending) this.sendAgain = true;
    this.sender = sender;
    this.waitsForTick = false;
    this.timer ??= setInterval(() => {
      this.waitsForTick = false;
      void this.flush();
    }, FLUSH_INTERVAL_MS);
  }

  /** Stop sending; queued events (and new ones) stay on disk. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.sender = null;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  /** Forget every queued event, in memory and on disk, and leave what an
   *  earlier launch wrote unread: what an opt-out does. False when the file
   *  could not be written. */
  clear(): Promise<boolean> {
    this.epoch++;
    this.queue = [];
    this.loading = Promise.resolve();
    return this.persist();
  }

  private ensureLoaded(): Promise<void> {
    return (this.loading ??= this.load());
  }

  private async load(): Promise<void> {
    const epoch = this.epoch;
    try {
      const raw = await this.files.read(FILE);
      if (!raw || epoch !== this.epoch) return;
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

  /** Queue one event; an oversized one is dropped (counted). Flushes at the
   *  threshold, unless the last batch was kept. With [deduplicateIdentify], an
   *  identify with the same fields as the latest one queued is not queued
   *  again: before the first consent answer the queue is the only record of
   *  what was identified. */
  async enqueue(input: QueuedEvent, deduplicateIdentify = false): Promise<void> {
    const event: QueuedEvent = { ...input, client_event_id: input.client_event_id ?? uuidV4() };
    if (utf8(JSON.stringify(event)).length > MAX_EVENT_BYTES) {
      this.droppedEvents++;
      return;
    }
    const epoch = this.epoch;
    await this.ensureLoaded();
    if (epoch !== this.epoch) return;
    if (deduplicateIdentify) {
      // Compared and appended in one turn, once the saved queue is in.
      const last = [...this.queue].reverse().find((e) => e.type === 'identify');
      if (last && sameIdentity(last, event)) return;
    }
    this.queue.push(event);
    while (this.queue.length > MAX_QUEUE) {
      this.queue.shift();
      this.droppedEvents++;
    }
    await this.persist();
    if (this.queue.length >= FLUSH_THRESHOLD && !this.waitsForTick) void this.flush();
  }

  /** Deliver up to 100 events. A call while a send is under way waits for
   *  that one. */
  flush(): Promise<void> {
    const sender = this.sender;
    if (!sender) return Promise.resolve();
    // Set before any await: two calls in one turn must not both send.
    return (this.sending ??= this.sendBatch(sender).then(() => {
      this.sending = null;
      if (!this.sendAgain) return;
      this.sendAgain = false;
      return this.flush();
    }));
  }

  private async sendBatch(sender: EventBatchSender): Promise<void> {
    const epoch = this.epoch;
    try {
      await this.ensureLoaded();
      await this.dropExpired();
      if (epoch !== this.epoch) return;
      const batch = this.queue.slice(0, MAX_BATCH);
      if (batch.length === 0) return;
      const outcome = await sender(batch).catch((): EventSendOutcome => 'retry');
      if (epoch !== this.epoch) return;
      this.waitsForTick = outcome === 'retry';
      if (outcome === 'sent' || outcome === 'drop') {
        if (outcome === 'drop') this.droppedBatches++;
        // By identity: the cap may have dropped some of the batch from the
        // head while it was on its way, and the events behind are unsent.
        const delivered = new Set(batch);
        this.queue = this.queue.filter((e) => !delivered.has(e));
        await this.persist();
      }
    } catch {
      // The file could not be read: what is queued stays.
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

  /** Writes run one at a time, each with the queue as it is then, so a slow
   *  one cannot put back what [clear] removed. False when it failed. */
  private persist(): Promise<boolean> {
    const written = this.writes.then(async () => {
      try {
        return await this.files.write(FILE, this.queue.map((e) => JSON.stringify(e)).join('\n') + (this.queue.length ? '\n' : ''));
      } catch {
        // Best effort: the in-memory queue still flushes.
        return false;
      }
    });
    this.writes = written;
    return written;
  }
}
