import * as fs from 'fs';
import * as path from 'path';
import { type AdtoDependencies, AdtoSdk } from '../src/Adto';
import type { HostEnvironment } from '../src/internal/environment';
import { type NativeAdto, setNativeModuleForTest } from '../src/internal/native';
import { memoryFiles } from '../src/internal/storage';

/**
 * The SDK driven end to end with the native module, the network and React
 * Native faked, so behaviour that spans the pieces can be tested: what the
 * SDK sends, and what it must not send. Mirrors flutter_adto's
 * test/sdk_harness_test.dart.
 */
export type Sent = {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal | null;
};
/** [stalledBody]: the headers arrive and the body never does. */
type Canned = { status?: number; body: string; headers?: Record<string, string>; stalledBody?: boolean; elsewhere?: boolean };

export const wire = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures/wire', `${name}.json`), 'utf8');

export class Harness {
  requests: Sent[] = [];
  responses: Record<string, Canned | Canned[]> = {};
  /** Answers ahead of [responses], for a reply that waits or depends on the
   *  request (undefined: fall through). */
  answer: ((sent: Sent) => Promise<Canned | undefined>) | null = null;
  files = memoryFiles();
  os = 'android';
  isDev = true;
  initialLink: string | null = null;
  deviceId: string | null = 'android-id-1';
  /** The SDK's clock; a test replaces it to move time. */
  clock: () => number = () => Date.now();
  /** The server's clock: when set, every answer carries its Date header. */
  serverClock: (() => number) | null = null;
  native: Partial<NativeAdto> = {};
  /** The display settings React Native reports; replace a read to vary it. */
  display = {
    fontScale: (): number | null => 1,
    colorScheme: (): string | null => 'light',
    reduceMotion: async (): Promise<boolean | null> => false,
    darkerSystemColors: async (): Promise<boolean | null> => false,
  };
  private urlHandler: ((e: { url: string }) => void) | null = null;
  private readonly appStateHandlers = new Set<(state: string) => void>();

  constructor() {
    this.native = {
      getDeviceId: async () => this.deviceId,
      getAppInfo: async () => ({ packageName: 'app.adto.harness', appName: 'Harness', version: '1.0.0', buildNumber: '1' }),
      getDeviceInfo: async () => ({
        model: 'Pixel 9',
        manufacturer: 'Google',
        kind: 'phone',
        cpuType: 'arm64-v8a',
        osBuild: 'AP4A',
        osVersion: '16',
        isPhysicalDevice: true,
        locale: 'en-US',
      }),
      getConnectivityType: async () => 'wifi',
      getCarrierInfo: async () => null,
      getPackageInstallInfo: async () => ({
        firstInstallTime: 1_700_000_000_000,
        lastUpdateTime: 1_700_000_000_000,
        installer: 'com.android.vending',
      }),
      getLaunchInfo: async () => ({ fromHistory: false, hasIntentData: this.initialLink != null }),
      getInstallReferrers: async () => ({ google_play: { status: 'organic', attempts: 1, waitMs: 5 } }),
      pasteboardHasUrl: async () => false,
      randomUUID: () => require('crypto').randomUUID(),
    };
    setNativeModuleForTest(this.native);
  }

  get paths(): string[] {
    return this.requests.map((r) => `${r.method} ${r.path}`);
  }

  bodies(pathname: string): Record<string, unknown>[] {
    return this.requests.filter((r) => r.path === pathname).map((r) => JSON.parse(r.body || '{}'));
  }

  events(): Record<string, unknown>[] {
    return this.bodies('/api/v1/events').flatMap((b) => b.events as Record<string, unknown>[]);
  }

  /** Deliver a URL as React Native's Linking 'url' event would. */
  open(url: string): void {
    this.urlHandler?.({ url });
  }

  /** Move the app to [state] ('active', 'background', …) as React Native's
   *  AppState 'change' event would. */
  appStateChange(state: string): void {
    for (const handler of [...this.appStateHandlers]) handler(state);
  }

  /** How many AppState listeners are subscribed. */
  get appStateListeners(): number {
    return this.appStateHandlers.size;
  }

  environment = (): HostEnvironment => ({
    os: this.os,
    isDev: this.isDev,
    linking: {
      getInitialURL: async () => this.initialLink,
      addEventListener: (_type, handler) => {
        this.urlHandler = handler;
        return { remove: () => (this.urlHandler = null) };
      },
    },
    appState: {
      addEventListener: (_type, handler) => {
        this.appStateHandlers.add(handler);
        return { remove: () => this.appStateHandlers.delete(handler) };
      },
    },
    screen: () => ({ width: '1080', height: '2424', density: '2.625' }),
    fontScale: () => this.display.fontScale(),
    colorScheme: () => this.display.colorScheme(),
    reduceMotion: () => this.display.reduceMotion(),
    darkerSystemColors: () => this.display.darkerSystemColors(),
    reactNativeVersion: '0.86.3',
  });

  fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const sent: Sent = {
      method: init.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      headers,
      body: typeof init.body === 'string' ? init.body : '',
      signal: init.signal ?? null,
    };
    this.requests.push(sent);
    let canned = (await this.answer?.(sent)) ?? this.responses[url.pathname];
    if (Array.isArray(canned)) canned = canned.length > 1 ? canned.shift()! : canned[0];
    const reply: Canned =
      canned ??
      (url.pathname === '/api/v1/app-installs'
        ? { body: wire('install-verdict-organic') }
        : url.pathname.endsWith('/claim')
          ? { body: JSON.stringify({ ...JSON.parse(wire('install-verdict-organic')), claim: 'unchanged' }) }
          : url.pathname.startsWith('/api/v1/resolve/')
            ? { body: wire('resolution') }
            : url.pathname === '/api/v1/sdk-config'
              ? { status: 404, body: '{"error":{"code":"not_found","message":"no app","request_id":"r"}}' }
              : { body: '{"ok":true}' });
    // Every answer of AdTo's names its request; one from something in between,
    // such as a Wi-Fi sign-in page, does not.
    const fromAdto = reply.elsewhere
      ? {}
      : { 'x-request-id': `r-${this.requests.length}`, ...(this.serverClock ? { date: new Date(this.serverClock()).toUTCString() } : {}) };
    const replyHeaders = new Map(
      Object.entries({ 'content-type': 'application/json', ...fromAdto, ...(reply.headers ?? {}) }).map(([k, v]) => [k.toLowerCase(), v]),
    );
    return {
      status: reply.status ?? 200,
      headers: { get: (n: string) => replyHeaders.get(n.toLowerCase()) ?? null },
      text: () => (reply.stalledBody ? new Promise<string>(() => {}) : Promise.resolve(reply.body)),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  /** A new SDK on the fakes; [overrides] replace its other dependencies
   *  (the install retry waits, for one). */
  sdk(overrides: AdtoDependencies = {}): AdtoSdk {
    return new AdtoSdk({ fetch: this.fetch, files: this.files, environment: this.environment, now: () => this.clock(), ...overrides });
  }

  /** Let fire-and-forget work (click logs, opens, pings) reach the network. */
  async settle(rounds = 20): Promise<void> {
    for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
  }
}

export const config = {
  apiKey: 'adto_pub_0123456789abcdef0123456789abcdef',
  baseUrl: 'https://api.adto.app',
  linkRootDomain: 'adto.app',
};
