/**
 * Decides whether an incoming link URL is a new open or a repeat delivery.
 *
 *  - The cold-start URL: delivered by `Linking.getInitialURL()` for the whole
 *    process and often by the 'url' event too, so it is consumed once per
 *    process (Branch marks the intent `branch_used`).
 *  - An identical URL delivered twice within seconds by two entry points:
 *    a short window.
 */
export class LinkDeduper {
  private readonly consumedInitial = new Set<string>();
  private readonly recent = new Map<string, number>();

  constructor(private readonly windowMs = 10_000) {}

  /** Whether [key] (the URL) should be processed; [initial] marks the cold start. */
  shouldProcess(key: string, initial: boolean, now: number = Date.now()): boolean {
    for (const [k, seen] of this.recent) if (now - seen > this.windowMs) this.recent.delete(k);
    if (initial) {
      if (this.consumedInitial.has(key)) return false;
      this.consumedInitial.add(key);
      this.recent.set(key, now);
      return true;
    }
    if (this.recent.has(key)) return false;
    this.recent.set(key, now);
    return true;
  }

  wasConsumedInitial(key: string): boolean {
    return this.consumedInitial.has(key);
  }
}
