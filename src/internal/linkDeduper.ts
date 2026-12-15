/** How many delivered URLs are remembered for the cold-start check. */
const MAX_DELIVERED = 100;

/**
 * Decides whether an incoming link URL is a new open or a repeat delivery.
 *
 *  - The cold-start URL: delivered by `Linking.getInitialURL()` for the whole
 *    process and sometimes by the 'url' event too, which can come first, so it is
 *    consumed once per process (Branch marks the intent `branch_used`). A URL
 *    the 'url' event already delivered in this process is the same open when
 *    `getInitialURL()` returns it, however late.
 *  - An identical URL delivered twice within seconds by two entry points:
 *    a short window.
 */
export class LinkDeduper {
  private readonly consumedInitial = new Set<string>();
  private readonly recent = new Map<string, number>();
  /** The URLs delivered other than as the cold start, oldest first. */
  private readonly delivered = new Set<string>();

  constructor(private readonly windowMs = 10_000) {}

  /** Whether [key] (the URL) should be processed; [initial] marks the cold start. */
  shouldProcess(key: string, initial: boolean, now: number = Date.now()): boolean {
    for (const [k, seen] of this.recent) if (now - seen > this.windowMs) this.recent.delete(k);
    if (initial) {
      if (this.consumedInitial.has(key)) return false;
      this.consumedInitial.add(key);
      // The 'url' event delivered it first.
      if (this.delivered.has(key) || this.recent.has(key)) return false;
      this.recent.set(key, now);
      return true;
    }
    this.remember(key);
    if (this.recent.has(key)) return false;
    this.recent.set(key, now);
    return true;
  }

  private remember(key: string): void {
    this.delivered.delete(key);
    this.delivered.add(key);
    while (this.delivered.size > MAX_DELIVERED) this.delivered.delete(this.delivered.values().next().value as string);
  }

  wasConsumedInitial(key: string): boolean {
    return this.consumedInitial.has(key);
  }
}
