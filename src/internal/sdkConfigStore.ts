import { type DectogSdkConfig, parseSdkConfig, sdkConfigToJson } from '../models/sdkConfig';
import type { StateFiles } from './storage';

const FILE = '.dectog_sdk_config.json';

/** The server's SDK settings, cached with the time they were fetched,
 *  so a launch without network still uses the last known values. */
export class SdkConfigStore {
  config: DectogSdkConfig | null = null;
  private fetchedAt: number | null = null;
  private loaded = false;

  constructor(private readonly files: StateFiles) {}

  /** The cached settings, read once per process. */
  async load(): Promise<DectogSdkConfig | null> {
    if (this.loaded) return this.config;
    this.loaded = true;
    try {
      const raw = await this.files.read(FILE);
      if (raw != null) {
        const j = JSON.parse(raw) as Record<string, unknown>;
        const c = j.config;
        this.config = c && typeof c === 'object' && !Array.isArray(c) ? parseSdkConfig(c as Record<string, unknown>) : null;
        const at = typeof j.fetched_at === 'string' ? Date.parse(j.fetched_at) : NaN;
        this.fetchedAt = Number.isFinite(at) ? at : null;
      }
    } catch {
      // No cache.
    }
    return this.config;
  }

  /** Whether the cache is younger than its `cache_seconds`. */
  isFresh(now: number = Date.now()): boolean {
    return this.fetchedAt != null && this.config != null && now - this.fetchedAt < this.config.cacheSeconds * 1000;
  }

  async save(config: DectogSdkConfig, now: number = Date.now()): Promise<void> {
    this.config = config;
    this.fetchedAt = now;
    this.loaded = true;
    try {
      await this.files.write(FILE, JSON.stringify({ fetched_at: new Date(now).toISOString(), config: sdkConfigToJson(config) }));
    } catch {
      // Best effort.
    }
  }
}
