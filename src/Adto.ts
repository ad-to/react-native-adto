import {
  collectsAdId,
  collectsDeviceTier,
  type AdtoAdvertisingId,
  type AdtoCollection,
  type AdtoConfig,
  appleSearchAdsTokenSetting,
  oemReferrersSetting,
  pasteboardSetting,
  type ResolvedConfig,
  resolveConfig,
  resolveReadClipboard,
} from './config';
import { AdtoError } from './errors';
import { type AdtoLinkClick, makeLinkClick } from './models/click';
import { type AdtoAppInstallResponse, parseInstallResponse } from './models/install';
import type { Json } from './models/json';
import {
  type AdtoLink,
  type AdtoLinkPage,
  type AdtoLinkResolution,
  type AdtoTempLink,
  parseLink,
  parseLinkPage,
  parseLinkResolution,
  parseTempLink,
} from './models/links';
import { type AdtoDiagnostics, type AdtoSdkConfig, parseSdkConfig } from './models/sdkConfig';
import {
  deviceLanguage,
  type HostEnvironment,
  iosTextSize,
  reactNativeEnvironment,
  timezoneOffset,
  utcOffsetMinutes,
} from './internal/environment';
import { type AdReportEndpoint, adReportEndpoint, adReportHint } from './internal/adReportEndpoint';
import { attributionTokenResetsConversionValues } from './internal/attributionToken';
import { type EventSendOutcome, EventQueue, type QueuedEvent } from './internal/eventQueue';
import { deviceReadTimeoutMs } from './internal/deviceReads';
import { classifyInstallState, isNewIosInstall } from './internal/installClassifier';
import { installFailureReason, isTransientInstallFailure, isTransportFailure, previousErrorForWire } from './internal/installFailure';
import { type InstallState, InstallStateStore, MAX_AGE_MS, MAX_REFERRER_LAUNCHES, PENDING_CLAIM_TTL_MS } from './internal/installState';
import { isSensitiveUrl } from './internal/linkFilter';
import { LinkDeduper } from './internal/linkDeduper';
import { type AppInfo, type DeviceInfo, hasNativeModule, native } from './internal/native';
import { PasteboardGate } from './internal/pasteboardGate';
import { hasReferrer, isDefinitiveStatus, readInstallReferrer, type ReferrerResult, TimeoutError, withTimeout } from './internal/referrers';
import { backoffDelayMs, installRetryDecision, parseRetryAfterMs, shouldDropEventBatch } from './internal/retryPolicy';
import { MAX_SCREEN_NAME_LENGTH, screenParams, sliceChars } from './internal/screenParams';
import { SdkConfigStore } from './internal/sdkConfigStore';
import { SdkStateStore, validClickId } from './internal/sdkState';
import { EVENT_CLOCK_GAP_KEY, OPEN_CLOCK_GAP_KEY, sendSigned, ServerClock } from './internal/serverClock';
import { sdkSignatureHeaders } from './internal/signature';
import { defaultFiles, type StateFiles } from './internal/storage';
import { type LinkRef, parseAdtoUrl } from './internal/urlParser';
import { type ParsedUri, parseUri } from './internal/uri';
import { uuidV4 } from './internal/uuid';
import { type NavigationRefLike, type ScreenTrackingOptions, trackNavigation } from './navigation';
import { SDK_IDENTITY, SDK_VERSION } from './version';

/** A listener registration; call `remove()` to stop listening. */
export type AdtoSubscription = { remove(): void };

/** The store a purchase was made in. */
export type AdtoStore = 'app_store' | 'play';
/** What was bought. */
export type AdtoPurchaseType = 'one_time' | 'subscription';
/** What happened to the transaction: a refund subtracts, a cancel counts nothing. */
export type AdtoTransactionType = 'purchase' | 'refund' | 'cancel';
/** A customer's gender. */
export type AdtoGender = 'female' | 'male';
/** How a customer signed up or signed in: `email` is email and password,
 *  `guest` a guest or anonymous account. `unknown`, the default, is not sent. */
export type AdtoSignInMethod = 'unknown' | 'email' | 'google' | 'apple' | 'facebook' | 'github' | 'phone' | 'guest' | 'other';
const SIGN_IN_METHODS: readonly unknown[] = [
  'email',
  'google',
  'apple',
  'facebook',
  'github',
  'phone',
  'guest',
  'other',
] satisfies AdtoSignInMethod[];

/** Link fields for create and update. On update, '' clears a field and an
 *  omitted field keeps its value. If `redirectUrl` is sent, it supplies the
 *  value for each omitted platform URL. */
export type AdtoLinkFields = {
  target?: string;
  metadata?: Json;
  iosDeepLinkPath?: string;
  androidDeepLinkPath?: string;
  /** The link's custom destination for iOS visitors without the app. */
  iosRedirectUrl?: string;
  /** The link's custom destination for Android visitors without the app. */
  androidRedirectUrl?: string;
  /** @deprecated Use `iosRedirectUrl` and `androidRedirectUrl`. Still sent as
   *  `redirect_url`, which the server reads as both platforms' URL, except a
   *  platform given its own in the same call. */
  redirectUrl?: string;
  fallbackUrl?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImageUrl?: string;
  label?: string;
  campaign?: string;
  adgroup?: string;
  creative?: string;
};

export type AdtoConversion = {
  revenue: number;
  currency?: string;
  eventName?: string;
  productId?: string;
  transactionId?: string;
  originalTransactionId?: string;
  store?: AdtoStore;
  purchaseType?: AdtoPurchaseType;
  quantity?: number;
  /** iOS: a StoreKit 2 `jwsRepresentation`; the server verifies it and takes
   *  the transaction id, price and currency from it. */
  appStoreJws?: string;
  transactionType?: AdtoTransactionType;
  metadata?: Json;
};

/** The SDK's own dependencies, replaceable in tests. */
export type AdtoDependencies = {
  fetch?: typeof fetch;
  files?: StateFiles;
  environment?: () => HostEnvironment;
  now?: () => number;
  /** The waits before an install retry in the same session, after a try
   *  that failed for a reason that may pass; the last repeats. Default
   *  30 s, 2, 5 and 10 minutes; a longer Retry-After from the server wins. */
  installRetryWaitsMs?: readonly number[];
  /** The least time between a try's end and a retry that the app coming
   *  back, or an event batch that went through, starts early after a failed
   *  connection. Default 30 s. */
  installRetrySpacingMs?: number;
};

const HTTP_TIMEOUT_MS = 30_000;

/** An answer with its body read. */
type Answer = { status: number; headers: { get(name: string): string | null }; text: string };

/** Auxiliary reads (network, UA, Meta IPC, launch info, install dates; the
 *  device id and hardware too, which on Android get the install referrer's
 *  longer wait): 1.5 s each, concurrently. */
const AUX_TIMEOUT_MS = 1500;
/** The Info.plist is in memory already, so its read never needs longer. */
const INFO_PLIST_TIMEOUT_MS = 500;
/** The AdServices token (Branch's dispatch_group_wait). */
const ASA_TIMEOUT_MS = 500;
/** The pasteboard read: iOS 16+ blocks it on the alert the user answers. */
const PASTEBOARD_TIMEOUT_MS = 6000;
/** Install POST: two posts in one try, 15 s each; a Retry-After longer than
 *  10 s ends the try, and a later try sends it again. */
const INSTALL_POST_TIMEOUT_MS = 15_000;
const INSTALL_POST_ATTEMPTS = 2;
/** How long a start with no cached app settings waits for them. The request
 *  itself runs on, and its answer is kept when it lands. */
const SETTINGS_WAIT_MS = 2500;
/** How long an incoming link waits for its details before it reaches
 *  `onLinkClick` without them. */
const LINK_RESOLVE_TIMEOUT_MS = 4000;
const MAX_IN_PROCESS_RETRY_AFTER_MS = 10_000;
/** In-session install retries: after a try that failed for a reason that
 *  may pass (no connection, a timeout, a 5xx), the next try waits this long,
 *  or as long as the server's Retry-After when that is longer; the last wait
 *  repeats while the app runs. */
const INSTALL_RETRY_WAITS_MS: readonly number[] = [30_000, 2 * 60_000, 5 * 60_000, 10 * 60_000];
const INSTALL_RETRY_SPACING_MS = 30_000;
/** How long an event batch with no install id waits for an install try, so
 *  it can carry the id. The longest try ends within a minute; the batch goes
 *  anyway after this. */
const EVENTS_WAIT_FOR_INSTALL_MS = 45_000;
/** setTimeout's longest wait: a longer one fires at once, so a server's
 *  Retry-After is held to it. */
const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_LINK_RESULTS = 50;
const MAX_PARKED_LINKS = 10;
/** How long a link click nobody was listening for waits for a listener. */
const HELD_CLICK_MS = 60_000;

/** When a link reached the SDK: its place among the links (the cold start
 *  is the oldest), and how many times the SDK had been disposed. [receivedAt]
 *  is the time it came, for a link that is processed later than that: the
 *  launch link, and one held while the SDK started. */
type LinkArrival = { order: number; disposals: number; receivedAt?: number };
type LinkResult = { arrival: LinkArrival; processing: Promise<AdtoLinkClick> };
type LinkSubscription = { listener: (click: AdtoLinkClick) => void };

/** A link on its way to the listeners; its click once processed. */
type Delivery = { arrival: LinkArrival; click: AdtoLinkClick | null };

/** A start that has not taken in the launch link yet: the links the 'url'
 *  event brought meanwhile, and what `getInitialLink` waits for. */
type Startup = { held: { url: string; arrival: LinkArrival }[]; done: Promise<void>; finish: () => void };

/** A link click no listener was there for, and when it was held. */
type HeldClick = { click: AdtoLinkClick; heldAt: number };

type ParkedLink = {
  uri: ParsedUri;
  username: string;
  slug: string;
  clickId: string | null;
  receivedAt: Date;
  inApp: boolean;
  generation: number;
};

/** A link read from the pasteboard, with the pasteboard's change
 *  counter at that read: the mark only this read's verdict clears against. */
type PastedLink = { url: string; mark: number | null };
type MetaReferrer = NonNullable<Awaited<ReturnType<typeof native.metaReferrer>>>;

/** The first-launch pasteboard read; a read that outlives the POST comes
 *  back as [late]. */
type ClipboardRead = { read: PastedLink | null; late: Promise<PastedLink | null> | null };

/** How one install try ended. */
type InstallRun =
  /** Registered (now or before), or given up: nothing more this session. */
  | { kind: 'settled' }
  /** Another try holds the claim: look again after [recheckInMs]. */
  | { kind: 'inFlight'; recheckInMs: number }
  /** Failed for [reason] (internal/installFailure.ts); [retryAfterMs] when
   *  the server asked for a wait. */
  | { kind: 'failed'; reason: string; retryAfterMs: number | null };

type HardwareInfo = {
  deviceModel: string | null;
  deviceManufacturer: string | null;
  deviceKind: string | null;
  cpuType: string | null;
  osBuild: string | null;
  osVersion: string | null;
  isPhysicalDevice: boolean | null;
  screenWidth: string | null;
  screenHeight: string | null;
  screenDensity: string | null;
  locale: string | null;
};

/** The user's display settings the device tier sends; null when unread. */
type DisplaySettings = {
  textSize: number | null;
  darkMode: boolean | null;
  highContrast: boolean | null;
  reduceMotion: boolean | null;
};

/** One best-effort read with a deadline: null on timeout or any error. */
async function guard<T>(read: () => Promise<T | null>, timeoutMs = AUX_TIMEOUT_MS): Promise<T | null> {
  try {
    return await withTimeout(read(), timeoutMs);
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * AdTo for React Native and Expo: links that open the app, deferred deep
 * links and install attribution, post-install events, and link management,
 * on the hosted AdTo service. Use the default export:
 *
 * ```ts
 * import Adto from 'react-native-adto';
 * Adto.onLinkClick((click) => router.push(click.clickParams?.deepLink ?? '/'));
 * await Adto.initialize({ apiKey: 'adto_pub_…' });
 * ```
 *
 * The same contract as every AdTo SDK (`docs/API_CONTRACT.md` in the
 * server repository), held to the server's golden fixtures.
 */
export class AdtoSdk {
  private readonly deps: Required<AdtoDependencies>;
  /** The server's time as the API's answers tell it: what calls are signed on. */
  private readonly serverClock: ServerClock;
  private config: ResolvedConfig | null = null;
  private env: HostEnvironment | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  /** The install try in flight, or the finished one once the install is
   *  settled (registered, or given up). Set before the try's first await so
   *  two tries never run at once; cleared after a try that may be retried. */
  private installTracking: Promise<void> | null = null;
  /** Whether a later try in this session may help: the last one failed for
   *  a reason that may pass, or met another try's claim. */
  private installRetryable = false;
  /** The next timed retry, and when it is due (the SDK's clock). */
  private installRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private installRetryAt: number | null = null;
  /** Timed retries scheduled in this session: picks the wait. */
  private installRetries = 0;
  /** When the last install try in this session ended, and why it failed
   *  (null when it did not fail). */
  private installTryEndedAt: number | null = null;
  private installLastFailure: string | null = null;
  /** The first-launch pasteboard read, once per process: a retry in the same
   *  session reuses it instead of reading (and on iOS asking) again. */
  private clipboardRead: Promise<ClipboardRead> | null = null;
  private linkSubscription: { remove(): void } | null = null;
  /** Tries an install that had no connection again when the app comes back
   *  to the foreground. */
  private appStateSubscription: { remove(): void } | null = null;

  private readonly linkListeners = new Set<LinkSubscription>();
  private readonly installListeners = new Set<(verdict: AdtoAppInstallResponse) => void>();
  private currentInstall: AdtoAppInstallResponse | null = null;
  /** The latest link click that found no listener, for the first one. */
  private heldClick: HeldClick | null = null;
  private launchArrival: LinkArrival | null = null;
  private linkArrivals = 0;
  private startup: Startup | null = null;
  /** The links not yet given to the listeners, in the order they arrived. */
  private deliveries: Delivery[] = [];
  /** Remember the newest valid click even after it was consumed or expired. */
  private latestClickOrder = 0;
  private disposals = 0;

  private readonly files: StateFiles;
  private readonly installState: InstallStateStore;
  private readonly sdkState: SdkStateStore;
  private readonly sdkConfig: SdkConfigStore;
  private readonly eventQueue: EventQueue;
  private readonly linkDeduper = new LinkDeduper();
  private readonly linkResults = new Map<string, LinkResult>();
  private readonly pasteboard: PasteboardGate;
  /** One random id per process, stamped on every event. */
  private readonly sessionId = uuidV4();

  private lastInstallId: string | null = null;
  private lastDeviceId: string | null = null;
  private cachedHardware: HardwareInfo | null = null;
  private registeredThisProcess = false;
  /** The follow-ups of an earlier launch's install have run (maybeLateClaim):
   *  once per launch, also when the app disposes the SDK and starts it again. */
  private lateClaimed = false;
  /** A paste-button link (with its read's mark) that came before the install id. */
  private pendingPaste: { link: PastedLink; generation: number } | null = null;
  private launchedFromHistory = false;
  private parkedLinks: ParkedLink[] = [];
  private consentGeneration = 0;
  /** The latest opt-out, until it has saved and cleared; it ends only after
   *  every earlier one. It stays here rejected when it failed, so
   *  `setEnabled(true)` cannot overtake it. */
  private optOut: Promise<void> | null = null;
  /** Links that arrived up to this one came before or during an opt-out. */
  private discardReportsThrough = 0;
  /** A foreground's second read of the saved state is under way. */
  private rereading = false;
  /** The app came to the foreground again meanwhile: one more read follows,
   *  in case this one still fails. */
  private rereadAgain = false;
  private lastScreen: string | null = null;
  private recovering = false;

  constructor(deps: AdtoDependencies = {}) {
    this.deps = {
      fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
      files: deps.files ?? defaultFiles(),
      environment: deps.environment ?? reactNativeEnvironment,
      now: deps.now ?? Date.now,
      installRetryWaitsMs: deps.installRetryWaitsMs?.length ? deps.installRetryWaitsMs : INSTALL_RETRY_WAITS_MS,
      installRetrySpacingMs: deps.installRetrySpacingMs ?? INSTALL_RETRY_SPACING_MS,
    };
    this.files = this.deps.files;
    this.installState = new InstallStateStore(this.files);
    this.sdkState = new SdkStateStore(this.files);
    this.sdkConfig = new SdkConfigStore(this.files);
    this.eventQueue = new EventQueue(this.files, this.deps.now);
    this.serverClock = new ServerClock(this.deps.now);
    this.pasteboard = new PasteboardGate(
      () => native.pasteboardChangeCount(),
      () => native.clearPasteboard(),
    );
  }

  // ============================================================
  // Lifecycle
  // ============================================================

  /**
   * Start the SDK: read its state, register the install on the first launch
   * (once per install; a try that fails is tried again later in the session
   * and on later launches), report the link that opened the app and start
   * listening for links. Call once, early; a failed call can be retried with
   * a corrected config. While a `dispose()` is still under way it waits for
   * it, hears no `url` event yet, and rejects if `dispose()` is called again.
   * A `dispose()` during the start ends it: the promise resolves, and the SDK is
   * off.
   */
  initialize(config: AdtoConfig): Promise<void> {
    if (this.disposing) {
      const calls = this.disposeCalls;
      return this.disposing.then(() => {
        if (calls !== this.disposeCalls) throw AdtoError.configuration('Adto was disposed before it started');
        return this.initialize(config);
      });
    }
    if (this.initialized) return Promise.reject(AdtoError.configuration('Adto is already initialized'));
    this.initPromise ??= this.doInitialize(config).catch((e: unknown) => {
      this.initPromise = null;
      throw e;
    });
    return this.initPromise;
  }

  private async doInitialize(config: AdtoConfig): Promise<void> {
    if (!config || typeof config.apiKey !== 'string' || config.apiKey.trim() === '') {
      throw AdtoError.configuration('AdtoConfig.apiKey is required');
    }
    this.config = resolveConfig(config);
    // Reserve the launch before any wait. A tap can beat the platform's URL
    // read, and the launch link reached the app before any tap.
    const launch = { ...this.linkArrival(), receivedAt: this.deps.now() };
    this.launchArrival = launch;
    // Asked after each wait: a start that was disposed does nothing more, so it
    // cannot run beside the next one or undo it.
    const disposed = () => launch.disposals !== this.disposals;
    try {
      this.env = this.deps.environment();
      // Before the first wait: a link that arrives while the SDK starts must
      // not be lost.
      this.listenForLinks(launch);
      if (!hasNativeModule()) {
        this.warn(
          'The native module is missing (Expo Go, the web, or a build without the SDK): links are delivered, but no install is registered and nothing is kept between launches. Use a development build.',
        );
      }
      await this.sdkState.load();
      if (disposed()) return;
      // Until the app chooses with setEnabled, the config decides.
      this.sdkState.defaultEnabled = this.config.enabled;
      // A saved opt-out: what a killed launch or an older SDK left goes,
      // unread, before anything can load it to send. An unreadable choice
      // may be one, or not: what is stored stays.
      if (this.sdkState.unreadable) {
        // Printed with debug logging off too: the app collects nothing.
        // eslint-disable-next-line no-console
        console.warn(
          this.sdkState.corrupt
            ? '[Adto] The saved consent choice is corrupt: nothing is sent until setEnabled is called again. Set the answer your consent manager holds with setEnabled at start-up.'
            : '[Adto] The saved consent choice could not be read: nothing is sent until it can be, or until setEnabled is called again.',
        );
      } else if (this.sdkState.denied) await this.discardSaved();
      if (disposed()) return;
      // Set before the links are read: the cold-start link must not be
      // refused as "not initialized".
      this.initialized = true;
      this.watchForeground();
      // The dashboard's settings before the registration reads them.
      await this.loadSdkConfig();
      if (disposed()) return;
      await this.startTelemetry();
      if (disposed()) return;
      // The cold-start link and the registration run concurrently: nothing
      // may delay the install POST.
      await Promise.all([this.setupLinking(launch), this.trackAppInstallIfNeeded()]);
      if (disposed()) return;
      // Later launches: a referrer that was not definitive, an AdServices
      // token that was not ready. Background.
      void this.maybeLateClaim();
      this.log(`react-native-adto ${SDK_VERSION} initialized`);
    } catch (e) {
      if (disposed()) return;
      this.initialized = false;
      this.linkSubscription?.remove();
      this.linkSubscription = null;
      this.dropStartup();
      this.stopWatchingForeground();
      this.stopInstallRetries();
      throw e instanceof AdtoError && e.type === 'configuration'
        ? e
        : AdtoError.configuration(`Failed to initialize: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Stop listening and the install retries, and flush once (which can wait
   *  for an install try, as `flush` does); queued events stay on disk. */
  dispose(): Promise<void> {
    this.disposeCalls++;
    this.disposing ??= this.doDispose().finally(() => (this.disposing = null));
    return this.disposing;
  }

  private disposing: Promise<void> | null = null;
  /** So that an `initialize()` waiting for one knows of a later one. */
  private disposeCalls = 0;

  private async doDispose(): Promise<void> {
    this.linkSubscription?.remove();
    this.linkSubscription = null;
    this.linkListeners.clear();
    // A link still being processed is not held for a later listener either.
    this.disposals++;
    this.launchArrival = null;
    this.heldClick = null;
    this.deliveries = [];
    this.dropStartup();
    this.installListeners.clear();
    await this.eventQueue.flush();
    this.eventQueue.stop();
    // No install retry outlives the SDK: a try still running ends on its own.
    this.stopInstallRetries();
    this.stopWatchingForeground();
    this.installRetryable = false;
    this.initialized = false;
    this.config = null;
    this.initPromise = null;
    this.installTracking = null;
  }

  private ensureInitialized(): ResolvedConfig {
    if (!this.initialized || !this.config) {
      throw AdtoError.configuration('Adto is not initialized. Call Adto.initialize() first.');
    }
    return this.config;
  }

  private log(message: string): void {
    // eslint-disable-next-line no-console
    if (this.config?.debug) console.log(`[Adto] ${message}`);
  }

  private warn(message: string): void {
    // eslint-disable-next-line no-console
    if (this.config?.debug) console.warn(`[Adto] ${message}`);
  }

  private get os(): string {
    return this.env?.os ?? 'unknown';
  }

  private get isAndroid(): boolean {
    return this.os === 'android';
  }

  private get isIOS(): boolean {
    return this.os === 'ios';
  }

  // ============================================================
  // Links that open the app
  // ============================================================

  /** Subscribe before `initialize()` to receive every open, including the launch.
   *  Links come in the order they arrived; one whose details take over about 4 seconds
   *  comes without them. If no one is listening, the latest valid system click waits up to 60 seconds
   *  for the first listener. It is delivered asynchronously, once, unless
   *  `getInitialLink()` already returned it. In-app clicks are never held. */
  onLinkClick(listener: (click: AdtoLinkClick) => void): AdtoSubscription {
    const first = this.linkListeners.size === 0;
    // Removing and re-adding the same callback creates a different subscription.
    const subscription = { listener };
    this.linkListeners.add(subscription);
    const held = this.heldClick;
    if (first && held) {
      void Promise.resolve().then(() => {
        if (this.heldClick !== held) return;
        const expired = this.deps.now() - held.heldAt >= HELD_CLICK_MS;
        if (!expired && !this.linkListeners.has(subscription)) return;
        this.heldClick = null;
        if (!expired) this.callLinkListener(listener, held.click);
      });
    }
    return { remove: () => this.linkListeners.delete(subscription) };
  }

  /** The install verdict: on the first launch, again when a late signal
   *  upgrades it. A late subscriber gets the current verdict at once. */
  onAppInstalled(listener: (verdict: AdtoAppInstallResponse) => void): AdtoSubscription {
    this.installListeners.add(listener);
    const current = this.currentInstall;
    if (current) void Promise.resolve().then(() => this.installListeners.has(listener) && listener(current));
    return { remove: () => this.installListeners.delete(listener) };
  }

  /** The verdict this process received, if any. */
  get currentAppInstall(): AdtoAppInstallResponse | null {
    return this.currentInstall;
  }

  private linkArrival(): LinkArrival {
    return { order: ++this.linkArrivals, disposals: this.disposals };
  }

  private emitClick(click: AdtoLinkClick, arrival: LinkArrival): void {
    if (arrival.disposals !== this.disposals) return;
    // Active listeners still get every open as it resolves. Only a newer
    // successful click can replace the one waiting for a listener.
    if (!click.error && arrival.order > this.latestClickOrder) {
      this.latestClickOrder = arrival.order;
      this.heldClick = !click.inApp && this.linkListeners.size === 0 ? { click, heldAt: this.deps.now() } : null;
    }
    for (const { listener } of [...this.linkListeners]) {
      if (arrival.disposals !== this.disposals) break;
      this.callLinkListener(listener, click);
    }
  }

  /** A read can share a resolution with a system event. A later tap can
   *  have the very same URL, so consume only the click we returned. */
  private consumeClick(click: AdtoLinkClick, arrival: LinkArrival): void {
    if (click.error) return;
    this.latestClickOrder = Math.max(this.latestClickOrder, arrival.order);
    if (this.heldClick?.click === click) this.heldClick = null;
  }

  private callLinkListener(listener: (click: AdtoLinkClick) => void, click: AdtoLinkClick): void {
    try {
      listener(click);
    } catch (e) {
      this.log(`onLinkClick listener threw: ${String(e)}`);
    }
  }

  private emitInstall(verdict: AdtoAppInstallResponse): void {
    this.currentInstall = verdict;
    for (const l of [...this.installListeners]) {
      try {
        l(verdict);
      } catch (e) {
        this.log(`onAppInstalled listener threw: ${String(e)}`);
      }
    }
  }

  /** Listen for the links that open the running app. Those that arrive while
   *  the SDK starts are held, and handled after the launch link. */
  private listenForLinks(launch: LinkArrival): void {
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    this.startup = { held: [], done, finish };
    this.linkSubscription =
      this.env?.linking?.addEventListener('url', ({ url }) => {
        if (launch.disposals !== this.disposals) return;
        const arrival = this.linkArrival();
        if (this.startup) this.startup.held.push({ url, arrival: { ...arrival, receivedAt: this.deps.now() } });
        else this.handleIncomingLink(url, false, arrival);
      }) ?? null;
  }

  /** The launch link is taken in: the held links follow it, in order. */
  private finishStartup(): void {
    const startup = this.startup;
    if (!startup) return;
    this.startup = null;
    for (const { url, arrival } of startup.held) this.handleIncomingLink(url, false, arrival);
    startup.finish();
  }

  /** The start failed, or the SDK was disposed: the held links are dropped. */
  private dropStartup(): void {
    this.startup?.finish();
    this.startup = null;
  }

  /** Hand the launch link to processing. Waits for no link's details, so the
   *  rest of the start does not wait for them either. */
  private async setupLinking(launch: LinkArrival): Promise<void> {
    if (launch.disposals !== this.disposals) return;
    const linking = this.env?.linking;
    try {
      if (!linking) return;
      if (this.isAndroid) {
        // A task re-launched from recents replays its original intent and
        // link: not a new open (Branch's FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY).
        const info = await guard(() => native.launchInfo());
        if (launch.disposals !== this.disposals) return;
        this.launchedFromHistory = info?.fromHistory ?? false;
      }
      // A read that never answers must not keep the held links back; a late
      // answer is still taken.
      await withTimeout(
        linking.getInitialURL().then((url) => this.takeLaunchLink(url, launch)),
        AUX_TIMEOUT_MS,
      );
    } catch (e) {
      this.log(`No initial link: ${String(e)}`);
    } finally {
      if (launch.disposals === this.disposals) this.finishStartup();
    }
  }

  private takeLaunchLink(url: string | null | undefined, launch: LinkArrival): void {
    if (!url || !this.initialized || launch.disposals !== this.disposals) return;
    if (this.launchedFromHistory) {
      this.linkDeduper.shouldProcess(url.trim(), true, this.deps.now());
      this.log('Initial link ignored: launched from history');
      return;
    }
    // Read after the start: on Android an app started without a screen (a
    // background push) gets its launch link only once the user opens it.
    this.handleIncomingLink(url, true, this.startup ? launch : { ...launch, receivedAt: this.deps.now() });
  }

  /** Returns the latest click for the launch URL, including a later tap on that URL.
   *  While the SDK starts, it waits until the start has taken the launch link,
   *  so a listener already subscribed gets it too. A listener added after this
   *  returned it does not get it again. */
  async getInitialLink(): Promise<AdtoLinkClick | null> {
    this.ensureInitialized();
    const launch = this.launchArrival;
    await this.startup?.done;
    if (!launch || launch.disposals !== this.disposals || !this.initialized || this.launchedFromHistory) return null;
    try {
      const initial = await this.env?.linking?.getInitialURL();
      if (!initial || launch.disposals !== this.disposals) return null;
      const uri = parseUri(initial);
      if (!uri || isSensitiveUrl(uri)) return null;
      const [result, duplicate] = this.processOnce(uri, true, false, { ...launch, receivedAt: this.deps.now() });
      // The start could not read the launch link: the listeners get it from here.
      if (!duplicate) this.deliverInOrder(result.processing, result.arrival, initial);
      const click = await result.processing;
      if (result.arrival.disposals !== this.disposals) return null;
      this.consumeClick(click, result.arrival);
      return click;
    } catch (e) {
      if (launch.disposals !== this.disposals) return null;
      return makeLinkClick({
        originalUrl: 'unknown',
        slug: 'unknown',
        username: 'unknown',
        error: AdtoError.link(`Failed to get initial link: ${String(e)}`),
      });
    }
  }

  /**
   * Route an AdTo link tapped inside the app (a chat message, a
   * push) like one that opened it: the open is reported (not a click) and
   * current `onLinkClick` listeners receive it once, after the links that
   * arrived before it. Returns the click, which is never replayed later, or
   * null for a non-AdTo URL.
   */
  async handleUrl(url: string): Promise<AdtoLinkClick | null> {
    this.ensureInitialized();
    const uri = parseUri(url);
    if (!uri || !uri.scheme) return null;
    if (isSensitiveUrl(uri)) {
      this.log('handleUrl: ignoring a sensitive URL (auth callback)');
      return null;
    }
    if (!this.parseLink(uri)) return null;
    const [result, duplicate] = this.processOnce(uri, false, true, this.linkArrival());
    if (!duplicate) this.deliverInOrder(result.processing, result.arrival, url);
    const click = await result.processing;
    if (result.arrival.disposals !== this.disposals) return null;
    if (duplicate) this.consumeClick(click, result.arrival);
    return click;
  }

  private handleIncomingLink(raw: string, initial: boolean, arrival: LinkArrival): void {
    if (!this.initialized || !this.config) {
      this.emitClick(
        makeLinkClick({
          originalUrl: raw,
          slug: 'unknown',
          username: 'unknown',
          error: AdtoError.configuration('Adto is not initialized'),
        }),
        arrival,
      );
      return;
    }
    try {
      const uri = parseUri(raw);
      if (!uri) return;
      // OAuth and social-login callbacks are never clicks: not reported, not emitted.
      if (isSensitiveUrl(uri)) {
        this.log(`Ignoring a sensitive URL (auth callback): ${uri.scheme}`);
        return;
      }
      const [result, duplicate] = this.processOnce(uri, initial, false, arrival);
      if (!duplicate) this.deliverInOrder(result.processing, arrival, raw);
    } catch (e) {
      this.deliverInOrder(Promise.reject(e), arrival, raw);
    }
  }

  /** Give a link to the listeners once it is processed and every link before
   *  it has been given, so they get them in the order they arrived. Nothing
   *  else waits: its click and open are under way already. */
  private deliverInOrder(processing: Promise<AdtoLinkClick>, arrival: LinkArrival, originalUrl: string): void {
    const delivery: Delivery = { arrival, click: null };
    this.deliveries.push(delivery);
    const ready = (click: AdtoLinkClick) => {
      delivery.click = click;
      while (this.deliveries[0]?.click) {
        const next = this.deliveries.shift()!;
        this.emitClick(next.click!, next.arrival);
      }
    };
    void processing.then(ready, (e: unknown) =>
      ready(
        makeLinkClick({
          originalUrl,
          slug: 'unknown',
          username: 'unknown',
          error: AdtoError.link(`Failed to process link: ${String(e)}`),
        }),
      ),
    );
  }

  /** A duplicate shares both the resolution and its original arrival number.
   *  The cold-start URL can arrive twice, and again from getInitialLink. */
  private processOnce(uri: ParsedUri, initial: boolean, inApp: boolean, arrival: LinkArrival): [LinkResult, boolean] {
    const key = uri.raw;
    if (!this.linkDeduper.shouldProcess(key, initial, this.deps.now())) {
      const seen = this.linkResults.get(key);
      if (seen) return [seen, true];
      const parsed = this.parseLink(uri);
      return [
        {
          arrival,
          processing: Promise.resolve(
            makeLinkClick({ originalUrl: key, slug: parsed?.slug ?? 'unknown', username: parsed?.username ?? 'unknown', inApp }),
          ),
        },
        true,
      ];
    }
    const result = { arrival, processing: this.processLink(uri, inApp, arrival) };
    this.linkResults.set(key, result);
    while (this.linkResults.size > MAX_LINK_RESULTS) this.linkResults.delete(this.linkResults.keys().next().value as string);
    return [result, false];
  }

  private async processLink(uri: ParsedUri, inApp: boolean, arrival: LinkArrival): Promise<AdtoLinkClick> {
    const originalUrl = uri.raw;
    const started = this.deps.now();
    const receivedAt = new Date(arrival.receivedAt ?? started);
    const parsed = this.parseLink(uri);
    if (!parsed) {
      return makeLinkClick({
        originalUrl,
        slug: 'unknown',
        username: 'unknown',
        error: AdtoError.link('Invalid AdTo URL format'),
        receivedAt,
      });
    }
    let username = parsed.username;
    const slug = parsed.slug;
    const bouncedClickId = validClickId(uri.queryParameters.adto_click);

    // Collection off: the app gets the link as parsed; nothing is resolved
    // or sent. Before the first consent answer its click and open wait for
    // setEnabled(true); after an opt-out they are dropped.
    const unresolved = () => makeLinkClick({ originalUrl, slug, username, inApp, receivedAt });
    if (arrival.order <= this.discardReportsThrough) return unresolved();
    if (!this.sdkState.enabled) {
      if (!this.sdkState.denied) {
        this.parkedLinks.push({ uri, username, slug, clickId: bouncedClickId, receivedAt, inApp, generation: this.consentGeneration });
        while (this.parkedLinks.length > MAX_PARKED_LINKS) this.parkedLinks.shift();
        this.log(`Collection off: link to ${slug} delivered, its report held`);
      }
      return unresolved();
    }

    // A custom-domain link before the server named the account.
    const stillWanted = this.stillCollecting();
    if (!username) username = (await this.accountUsername()) ?? '';
    if (!stillWanted()) return unresolved();
    this.log(`Processing AdTo link: username=${username}, slug=${slug}`);
    this.reportLink(username, slug, uri, bouncedClickId, receivedAt, inApp);

    let linkResolution: AdtoLinkResolution | null = null;
    try {
      if (!username) throw new Error('the account of a custom-domain link is not known yet');
      // The person who tapped is looking at the app: the account read above
      // counts towards the wait.
      const left = LINK_RESOLVE_TIMEOUT_MS - (this.deps.now() - started);
      linkResolution = await this.resolve(username, slug, Math.min(Math.max(left, 0), LINK_RESOLVE_TIMEOUT_MS));
    } catch (e) {
      this.log(`Failed to resolve link details: ${String(e)}`);
    }
    return makeLinkClick({ originalUrl, slug, username, linkResolution, inApp, receivedAt });
  }

  /** The click (unless tapped inside the app) and the open of a link. */
  private reportLink(username: string, slug: string, uri: ParsedUri, clickId: string | null, receivedAt: Date, inApp: boolean): void {
    if (!inApp) void this.logMobileClick(slug, uri, clickId, receivedAt);
    void this.reportAppOpen(username, slug, clickId, receivedAt);
  }

  /** Only reports were parked. The click already received its arrival
   *  number and was emitted, so replay cannot change delivery order. */
  private async replayParkedLinks(): Promise<void> {
    const parked = this.parkedLinks;
    this.parkedLinks = [];
    for (const p of parked) {
      if (!this.canSend(p.generation)) return;
      const username = p.username || ((await this.accountUsername()) ?? '');
      if (!this.canSend(p.generation)) return;
      this.reportLink(username, p.slug, p.uri, p.clickId, p.receivedAt, p.inApp);
    }
  }

  private parseLink(uri: ParsedUri): LinkRef | null {
    const c = this.config;
    if (!c) return null;
    return parseAdtoUrl(uri, c.baseUrl, {
      linkRootDomain: c.linkRootDomain,
      // The custom domains the app lists, and the ones the server names.
      linkDomains: [...c.linkDomains, ...(this.sdkConfig.config?.linkHosts ?? [])],
      username: this.sdkConfig.config?.username ?? null,
    });
  }

  /** The account a custom-domain link belongs to (this key's own). */
  private async accountUsername(): Promise<string | null> {
    const cached = this.sdkConfig.config?.username;
    if (cached) return cached;
    return (await this.fetchSdkConfig(1500))?.username ?? null;
  }

  // ============================================================
  // HTTP
  // ============================================================

  private authHeaders(rawBody: string, jsonBody: boolean): Record<string, string> {
    const c = this.config!;
    return {
      ...(jsonBody ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${c.apiKey}`,
      // The SDK build, stored on installs, events and clicks.
      'x-adto-sdk': SDK_IDENTITY,
      ...sdkSignatureHeaders(c.apiKey, rawBody, this.serverClock.now()),
    };
  }

  private get userAgent(): string {
    return `${SDK_IDENTITY} (${this.os})`;
  }

  /**
   * One request with its answer read; network failures throw AdtoError.
   * Every API answer tells the server's time (ServerClock). A signed call the
   * server refused for the phone's clock is signed again on the server's
   * time and sent once more, within the same timeout and while [stillWanted]
   * says so (sendSigned). Not an event batch, whose event times must be on
   * the clock it is signed on: the queue sends it again, on the new time.
   */
  private async send(
    method: string,
    path: string,
    rawBody: string | null,
    headers: Record<string, string>,
    timeoutMs: number,
    failure: string,
    stillWanted?: () => boolean,
    /** The body for a send after a clock refusal; else the same again. */
    remake?: () => string,
  ): Promise<Answer> {
    const signed = 'x-adto-signature' in headers;
    if (!signed || path === '/api/v1/events') return this.sendOnce(method, path, rawBody, headers, timeoutMs, failure);
    return sendSigned(
      this.serverClock,
      (attempt, left) => {
        const raw = attempt > 0 && remake ? remake() : rawBody;
        return this.sendOnce(
          method,
          path,
          raw,
          attempt === 0 ? headers : { ...headers, ...sdkSignatureHeaders(this.config!.apiKey, raw ?? '', this.serverClock.now()) },
          left,
          failure,
        );
      },
      { timeoutMs, stillWanted },
    );
  }

  /**
   * One raw request, its answer read, under one timeout for the headers and
   * the body: expo/fetch, the global fetch from Expo SDK 56, resolves at the
   * headers, and a body that then stalls has no deadline of its own.
   */
  private async sendOnce(
    method: string,
    path: string,
    rawBody: string | null,
    headers: Record<string, string>,
    timeoutMs: number,
    failure: string,
  ): Promise<Answer> {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Rejected first, so whatever the abort fails is reported as a timeout.
        reject(AdtoError.network(`${failure}: request timed out`));
        controller?.abort();
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        this.deps.fetch(`${this.config!.baseUrl}${path}`, {
          method,
          headers: { ...headers, 'User-Agent': this.userAgent },
          ...(rawBody != null && method !== 'GET' ? { body: rawBody } : {}),
          ...(controller ? { signal: controller.signal } : {}),
        }),
        timeout,
      ]);
      this.serverClock.observe(res.headers);
      // A body that cannot be read is an empty one; one that never arrives is a timeout.
      const text = await Promise.race([res.text().catch(() => ''), timeout]);
      return { status: res.status, headers: res.headers, text };
    } catch (e) {
      if (e instanceof AdtoError) throw e;
      throw AdtoError.network(`Network error: ${e instanceof Error ? e.message : String(e)}`, e);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** One v1 API call: JSON in and out, signed unless [auth] is false. A
   *  Retry-After rides the error's details as `retry_after_ms`. */
  private async api(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    opts: {
      /** A function is asked again for a send after a clock refusal. */
      body?: Json | (() => Json);
      expect?: number;
      orStatus?: number;
      auth?: boolean;
      timeoutMs?: number;
      failure: string;
      /** For a request of the SDK's own: whether to send it again after a
       *  clock refusal. */
      stillWanted?: () => boolean;
    },
  ): Promise<unknown> {
    this.ensureInitialized();
    const body = opts.body;
    const remake = typeof body === 'function' ? () => JSON.stringify((body as () => Json)()) : undefined;
    const raw = remake ? remake() : body == null ? '' : JSON.stringify(body);
    const auth = opts.auth ?? true;
    const headers = auth ? this.authHeaders(raw, opts.body != null) : opts.body != null ? { 'Content-Type': 'application/json' } : {};
    const res = await this.send(
      method,
      path,
      opts.body == null ? null : raw,
      headers,
      opts.timeoutMs ?? HTTP_TIMEOUT_MS,
      opts.failure,
      opts.stillWanted,
      remake,
    );
    const text = res.text;
    if (res.status === (opts.expect ?? 200) || (opts.orStatus != null && res.status === opts.orStatus)) {
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        throw AdtoError.network(`${opts.failure}: the server answered something that is not JSON`);
      }
    }
    const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'), this.deps.now());
    throw AdtoError.fromResponse({
      statusCode: res.status,
      body: text,
      fallbackMessage: `${opts.failure} (HTTP ${res.status})`,
      headerRequestId: res.headers.get('x-request-id'),
      extraDetails: retryAfter != null ? { retry_after_ms: retryAfter } : {},
    });
  }

  /** A signed fire-and-forget POST; the status, or null on a network failure.
   *  [stillWanted]: whether it is still wanted, asked before the send and
   *  again before a send after a clock refusal. */
  private async post(path: string, body: Json, stillWanted: () => boolean): Promise<number | null> {
    if (!stillWanted()) return null;
    try {
      const raw = JSON.stringify(body);
      const res = await this.send('POST', path, raw, this.authHeaders(raw, true), HTTP_TIMEOUT_MS, `POST ${path}`, stillWanted);
      return res.status;
    } catch {
      return null;
    }
  }

  // ============================================================
  // Link management
  // ============================================================

  private static linkBody(f: AdtoLinkFields & { appId?: string }): Json {
    const out: Json = {};
    const put = (k: string, v: unknown) => {
      if (v !== undefined && v !== null) out[k] = v;
    };
    put('target', f.target);
    put('metadata', f.metadata);
    put('app_id', f.appId);
    put('ios_deep_link_path', f.iosDeepLinkPath);
    put('android_deep_link_path', f.androidDeepLinkPath);
    put('ios_redirect_url', f.iosRedirectUrl);
    put('android_redirect_url', f.androidRedirectUrl);
    // Deprecated: the server reads it as both platforms' URL, except a
    // platform set on its own in the same body.
    put('redirect_url', f.redirectUrl);
    put('fallback_url', f.fallbackUrl);
    put('og_title', f.ogTitle);
    put('og_description', f.ogDescription);
    put('og_image_url', f.ogImageUrl);
    put('label', f.label);
    put('campaign', f.campaign);
    put('adgroup', f.adgroup);
    put('creative', f.creative);
    return out;
  }

  /** The app that makes a link: with it the server gives a new link to this
   *  app. Without it, an account with several apps gets the link for its
   *  oldest one. An `app_id` in the request wins. Empty when the app's name
   *  can't be read in time. */
  private async callerApp(): Promise<Json> {
    const platform = this.isAndroid ? 'android' : this.isIOS ? 'ios' : null;
    if (!platform) return {};
    const name = (await guard(() => this.appInfo()))?.packageName;
    // The server refuses the whole link for a longer one.
    if (!name || name.length > 255) return {};
    return { package_name: name, platform };
  }

  /** Create a permanent link (needs an SDK key with links:write). */
  async createLink(input: { slug: string; appId?: string } & AdtoLinkFields): Promise<AdtoLink> {
    this.ensureInitialized();
    // Read into JSON now, before the wait for the app's name: the app may
    // change its own objects right after the call.
    const body = JSON.parse(JSON.stringify({ slug: input.slug, ...AdtoSdk.linkBody(input) })) as Json;
    const json = await this.api('POST', '/api/v1/links', {
      body: { ...body, ...(await this.callerApp()) },
      expect: 201,
      failure: 'Failed to create link',
    });
    return parseLink(json as Json);
  }

  /** The customer's referral link, created on first use. */
  async createReferralLink(input: { customerId: string; campaign?: string }): Promise<AdtoLink> {
    // Made before the wait for the app's name, as in createLink.
    const body = { customer_id: input.customerId, ...(input.campaign != null ? { campaign: input.campaign } : {}) };
    const json = await this.api('POST', '/api/v1/referral-links', {
      body: { ...body, ...(await this.callerApp()) },
      expect: 201,
      orStatus: 200,
      failure: 'Failed to create the referral link',
    });
    return parseLink(json as Json);
  }

  async updateLink(slug: string, fields: AdtoLinkFields): Promise<AdtoLink> {
    const json = await this.api('PUT', `/api/v1/links/${encodeURIComponent(slug)}`, {
      body: AdtoSdk.linkBody(fields),
      failure: 'Failed to update link',
    });
    return parseLink(json as Json);
  }

  /** One page of links, newest first. */
  async getLinks(options: { limit?: number; cursor?: string } = {}): Promise<AdtoLinkPage> {
    const q: string[] = [];
    if (options.limit != null) q.push(`limit=${encodeURIComponent(String(options.limit))}`);
    if (options.cursor != null) q.push(`cursor=${encodeURIComponent(options.cursor)}`);
    const json = await this.api('GET', `/api/v1/links${q.length ? `?${q.join('&')}` : ''}`, { failure: 'Failed to fetch links' });
    return parseLinkPage(json as Json);
  }

  async getLink(slug: string): Promise<AdtoLink> {
    const json = await this.api('GET', `/api/v1/links/${encodeURIComponent(slug)}`, { failure: 'Failed to fetch link' });
    return parseLink(json as Json);
  }

  /** Delete a link; its history stays unless [permanently]. */
  async deleteLink(slug: string, options: { permanently?: boolean } = {}): Promise<void> {
    await this.api('DELETE', `/api/v1/links/${encodeURIComponent(slug)}${options.permanently ? '?permanent=true' : ''}`, {
      failure: 'Failed to delete link',
    });
  }

  async createTempLink(
    input: { target?: string; slug?: string; ttlSeconds?: number; ogTitle?: string; ogDescription?: string; ogImageUrl?: string } = {},
  ): Promise<AdtoTempLink> {
    const json = await this.api('POST', '/api/v1/temp-links', {
      body: {
        ...(input.slug != null ? { slug: input.slug } : {}),
        ttlSeconds: input.ttlSeconds ?? 900,
        ...AdtoSdk.linkBody({
          target: input.target,
          ogTitle: input.ogTitle,
          ogDescription: input.ogDescription,
          ogImageUrl: input.ogImageUrl,
        }),
      },
      expect: 201,
      failure: 'Failed to create temporary link',
    });
    return parseTempLink(json as Json);
  }

  async updateTempLink(
    slug: string,
    fields: { target?: string; ogTitle?: string; ogDescription?: string; ogImageUrl?: string },
  ): Promise<AdtoTempLink> {
    const json = await this.api('PUT', `/api/v1/temp-links/${encodeURIComponent(slug)}`, {
      body: AdtoSdk.linkBody(fields),
      failure: 'Failed to update temporary link',
    });
    return parseTempLink(json as Json);
  }

  async getTempLink(slug: string): Promise<AdtoTempLink> {
    const json = await this.api('GET', `/api/v1/temp-links/${encodeURIComponent(slug)}`, { failure: 'Failed to fetch temporary link' });
    return parseTempLink(json as Json);
  }

  async deleteTempLink(slug: string, options: { permanently?: boolean } = {}): Promise<void> {
    await this.api('DELETE', `/api/v1/temp-links/${encodeURIComponent(slug)}${options.permanently ? '?permanent=true' : ''}`, {
      failure: 'Failed to delete temporary link',
    });
  }

  /** A link as anyone may see it (public, unsigned). */
  async resolveLink(username: string, slug: string): Promise<AdtoLinkResolution> {
    return this.resolve(username, slug);
  }

  private async resolve(username: string, slug: string, timeoutMs?: number): Promise<AdtoLinkResolution> {
    const json = await this.api('GET', `/api/v1/resolve/${encodeURIComponent(username)}/${encodeURIComponent(slug)}`, {
      auth: false,
      timeoutMs,
      failure: 'Failed to resolve link',
    });
    return parseLinkResolution(json as Json);
  }

  // ============================================================
  // The dashboard's settings and diagnostics
  // ============================================================

  /** An install try that starts meanwhile waits too (runInstallTry). */
  private loadSdkConfig(): Promise<void> {
    const load = this.readSdkConfig();
    const ended: Promise<void> = load
      .catch(() => {})
      .then(() => {
        if (this.settingsLoad === ended) this.settingsLoad = null;
      });
    this.settingsLoad = ended;
    return load;
  }

  /** The end of the newest loadSdkConfig under way. */
  private settingsLoad: Promise<void> | null = null;

  private async readSdkConfig(): Promise<void> {
    const cached = await this.sdkConfig.load();
    const isFresh = this.sdkConfig.isFresh(this.deps.now());
    if (isFresh) void this.hintAdReports(cached);
    // Collection off: the cached settings only, no request.
    if (!this.sdkState.enabled || isFresh) return;
    const fetched = this.fetchSdkConfig();
    // Without a cache the start waits, but not for long: the request runs on.
    if (cached == null) await withTimeout(fetched, SETTINGS_WAIT_MS).catch(() => {});
  }

  private async fetchSdkConfig(timeoutMs?: number): Promise<AdtoSdkConfig | null> {
    if (!this.sdkState.enabled) return null;
    const stillWanted = this.stillCollecting();
    try {
      const pkg = (await guard(() => this.appInfo(), 3000))?.packageName;
      if (!stillWanted()) return null;
      const json = await this.api('GET', `/api/v1/sdk-config${pkg ? `?package=${encodeURIComponent(pkg)}` : ''}`, {
        failure: 'Failed to read the app settings',
        timeoutMs: timeoutMs ?? HTTP_TIMEOUT_MS,
        stillWanted,
      });
      const config = parseSdkConfig(json as Json);
      // Collection may have gone off while the answer was on its way.
      if (!stillWanted()) return null;
      void this.hintAdReports(config);
      await this.sdkConfig.save(config, this.deps.now());
      return config;
    } catch (e) {
      this.log(`App settings not refreshed: ${String(e)}`);
      return null;
    }
  }

  /** Where the Info.plist lets Apple send copies of its ad reports. Null on
   *  Android, and when it could not be read. */
  private async readAdReportEndpoint(): Promise<AdReportEndpoint | null> {
    if (!this.isIOS) return null;
    const keys = await guard(() => native.adReportEndpoints(), INFO_PLIST_TIMEOUT_MS);
    return keys && adReportEndpoint(keys);
  }

  /** What is missing for Apple's ad reports, for an account that has begun
   *  their setup. Null when nothing is, or nobody knows. */
  private async adReportsHint(server: AdtoSdkConfig | null): Promise<string | null> {
    if (!server?.appleAdReports || !server.appleAdReportsEndpoint?.trim()) return null;
    const endpoint = await this.readAdReportEndpoint();
    return endpoint && adReportHint(endpoint);
  }

  /** Logs [adReportsHint], for settings that are new in this launch. Nobody
   *  waits for it. */
  private async hintAdReports(server: AdtoSdkConfig | null): Promise<void> {
    if (!this.config?.debug || this.adReportsHinted) return;
    const hint = await this.adReportsHint(server);
    if (hint) this.logAdReportsHint(hint);
  }

  /** Once in a launch, whoever asks. */
  private logAdReportsHint(hint: string): void {
    if (!this.config?.debug || this.adReportsHinted) return;
    this.adReportsHinted = true;
    this.log(hint);
  }

  private adReportsHinted = false;

  /**
   * Compare this build with the dashboard's record of the app: bundle ID or
   * package, the iOS URL scheme in Info.plist, the Android App Links
   * verification of each link host, and the key's environment. Logs the
   * warnings with `enableDebugLogging`; never blocks the SDK.
   */
  async diagnostics(): Promise<AdtoDiagnostics> {
    const config = this.ensureInitialized();
    const warnings: string[] = [];
    const server = (await this.fetchSdkConfig()) ?? this.sdkConfig.config;
    if (!server) {
      warnings.push('The app settings could not be read from the server.');
      return { serverConfig: null, warnings, ok: false };
    }
    const expected = config.environment;
    if (expected != null && expected !== server.environment) {
      warnings.push(
        `This build expects a ${expected} key, but its key belongs to the ${server.environment} environment (${server.username ?? 'unknown'}).`,
      );
    } else if (expected == null && !(this.env?.isDev ?? false) && server.environment === 'test') {
      warnings.push(
        `A release build with a test environment key (${server.username ?? 'unknown'}): its installs and events stay out of your live numbers.`,
      );
    }
    const pkg = (await guard(() => this.appInfo(), 3000))?.packageName ?? null;
    if (this.isIOS) {
      if (pkg && server.iosBundleId && server.iosBundleId !== pkg)
        warnings.push(`The dashboard has bundle ID ${server.iosBundleId}, this build is ${pkg}.`);
      const scheme = server.iosAppScheme;
      if (scheme) {
        const schemes = (await guard(() => native.urlSchemes())) ?? [];
        if (!schemes.map((s) => s.toLowerCase()).includes(scheme.toLowerCase())) {
          warnings.push(`The URL scheme "${scheme}" from the dashboard is not in Info.plist CFBundleURLTypes.`);
        }
      }
    } else if (this.isAndroid) {
      if (pkg && server.androidPackage && server.androidPackage !== pkg)
        warnings.push(`The dashboard has package ${server.androidPackage}, this build is ${pkg}.`);
      const states = await guard(() => native.domainVerification());
      if (states) {
        for (const host of server.linkHosts) {
          const state = states[host];
          if (state === 'verified') continue;
          const problem =
            state == null
              ? `${host} is not declared in the manifest intent filter.`
              : state === 'selected'
                ? `${host} is not verified. Its links open this app on this phone only because the user chose that in the phone's settings, unless opening supported links is turned off for the app.`
                : `${host} is not verified, so its links open the browser.`;
          warnings.push(`Android App Links: ${problem}`);
        }
      }
    }
    for (const w of warnings) this.log(`Diagnostics: ${w}`);
    const adReports = await this.adReportsHint(server);
    if (adReports) {
      warnings.push(adReports);
      this.logAdReportsHint(adReports);
    }
    return { serverConfig: server, warnings, ok: warnings.length === 0 };
  }

  // ============================================================
  // Reports of link opens
  // ============================================================

  private async appInfo(): Promise<AppInfo | null> {
    return native.appInfo();
  }

  private async hardware(timeoutMs = AUX_TIMEOUT_MS): Promise<HardwareInfo> {
    if (this.cachedHardware) return this.cachedHardware;
    const info: DeviceInfo | null = await guard(() => native.deviceInfo(), timeoutMs);
    const screen = this.env?.screen() ?? { width: null, height: null, density: null };
    const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const hw: HardwareInfo = {
      deviceModel: s(info?.model),
      deviceManufacturer: s(info?.manufacturer),
      deviceKind: s(info?.kind),
      cpuType: s(info?.cpuType),
      osBuild: s(info?.osBuild),
      osVersion: s(info?.osVersion),
      isPhysicalDevice: typeof info?.isPhysicalDevice === 'boolean' ? info.isPhysicalDevice : null,
      screenWidth: screen.width,
      screenHeight: screen.height,
      screenDensity: screen.density,
      locale: deviceLanguage(s(info?.locale)),
    };
    if (info) this.cachedHardware = hw;
    return hw;
  }

  /** Text size and Increase Contrast (iOS only), dark mode and reduce motion,
   *  each read on its own: one that fails or times out is left out. Off iOS,
   *  React Native answers false for Increase Contrast, so it is not asked. */
  private async displaySettings(): Promise<DisplaySettings> {
    const env = this.env;
    if (!env) return { textSize: null, darkMode: null, highContrast: null, reduceMotion: null };
    const [fontScale, scheme, highContrast, reduceMotion] = await Promise.all([
      this.isIOS ? guard(async () => env.fontScale()) : null,
      guard(async () => env.colorScheme()),
      this.isIOS ? guard(() => env.darkerSystemColors()) : null,
      guard(() => env.reduceMotion()),
    ]);
    return {
      textSize: iosTextSize(fontScale),
      darkMode: scheme === 'dark' ? true : scheme === 'light' ? false : null,
      highContrast: typeof highContrast === 'boolean' ? highContrast : null,
      reduceMotion: typeof reduceMotion === 'boolean' ? reduceMotion : null,
    };
  }

  /** POST /api/v1/clicks: the link that opened the app, with its `adto_*` and
   *  `utm_*` values; the rest of the URL stays on the device. */
  private async logMobileClick(slug: string, uri: ParsedUri, clickId: string | null, receivedAt: Date): Promise<void> {
    const config = this.config;
    if (!config || !this.sdkState.enabled) return;
    const stillWanted = this.stillCollecting();
    try {
      const tier = collectsDeviceTier(config);
      const deviceId = tier ? await this.deviceIdForTelemetry() : null;
      // The OS version and language go out without the device tier, the model only with it.
      const hw = await this.hardware();
      const launchReferrer = this.isAndroid ? ((await guard(() => native.launchInfo()))?.referrer ?? null) : null;
      const body: Json = {
        slug,
        ...(clickId ? { click_id: clickId } : {}),
        device_type: 'mobile',
        platform: this.os,
        is_mobile_app: true,
        session_id: `${this.deps.now()}_${Math.floor(Math.random() * 10000)}`,
        language: hw.locale ?? 'unknown',
        ...(hw.osVersion ? { os_version: hw.osVersion } : {}),
        ...(deviceId ? { device_id: deviceId } : {}),
        ...(tier && hw.deviceModel ? { device_model: hw.deviceModel } : {}),
        // When the link reached the device (Adjust click_time).
        client_click_time: receivedAt.toISOString(),
        ...(launchReferrer ? { launch_referrer: launchReferrer } : {}),
        metadata: { react_native_adto_version: SDK_VERSION, timestamp: new Date(this.deps.now()).toISOString() },
      };
      for (const [k, v] of Object.entries(uri.queryParameters)) if (k.startsWith('utm_')) body[k] = v;
      const linkParams: Record<string, string> = {};
      for (const [k, v] of Object.entries(uri.queryParameters)) if (k.startsWith('adto_')) linkParams[k] = v;
      if (Object.keys(linkParams).length) body.link_params = linkParams;
      const status = await this.post('/api/v1/clicks', body, stillWanted);
      this.log(status === 200 ? `Mobile click logged: ${slug}` : `Failed to log mobile click: ${status ?? 'network'}`);
    } catch (e) {
      this.log(`Error logging mobile click: ${String(e)}`);
    }
  }

  /** Whether work begun under consent [generation] may still send: collection
   *  is on and was not turned off since. Asked after every await, right
   *  before the send. */
  private canSend(generation: number): boolean {
    return this.sdkState.enabled && generation === this.consentGeneration;
  }

  /** [canSend] for work starting now. */
  private stillCollecting(): () => boolean {
    const generation = this.consentGeneration;
    return () => this.canSend(generation);
  }

  /** POST /api/v1/app-opens: a link opened the installed app. */
  private async reportAppOpen(username: string, slug: string, clickId: string | null, openedAt: Date): Promise<void> {
    if (!this.config || !this.sdkState.enabled) return;
    // Later events name this open, so a re-engagement is credited.
    const previous = this.sdkState.lastOpen;
    const open = { slug, clickId, openedAt, clockGapMs: this.serverClock.gapToRecordMs() };
    const stillWanted = this.stillCollecting();
    const saved = this.sdkState.setLastOpen(open);
    const appVersion = (await guard(() => this.appInfo(), 3000))?.version ?? null;
    // Read rather than cached: after the first launch the install step stops
    // early and never caches the id, and most opens come later.
    const deviceId = await this.deviceIdForTelemetry();
    const status = await this.post(
      '/api/v1/app-opens',
      {
        ...(clickId ? { click_id: clickId } : {}),
        username,
        slug,
        app_version: appVersion,
        os: this.os,
        ...(deviceId ? { device_id: deviceId } : {}),
        ...(this.lastInstallId ? { install_id: this.lastInstallId } : {}),
      },
      stillWanted,
    );
    if (status === 404 || status === 410) {
      // Not an open the server counts; the earlier one stands.
      await saved;
      await this.sdkState.undoLastOpen(open, previous);
      this.log(`App open refused (${status}): ${slug} is not live`);
    } else if (status !== 200) this.log(`Failed to report app open: ${status ?? 'network'}`);
  }

  // ============================================================
  // Install registration
  // ============================================================

  private trackAppInstallIfNeeded(): Promise<void> {
    // Without the native module nothing survives the process: a
    // registration could not be kept to once per install.
    if (!hasNativeModule()) return Promise.resolve();
    // Disabled: not memoized, so setEnabled(true) can still register it.
    if (!this.sdkState.enabled) {
      this.log('Collection off: the install registration waits for setEnabled(true)');
      return Promise.resolve();
    }
    return (this.installTracking ??= this.runInstallTry());
  }

  /** One install try, then what follows it in this session: nothing once the
   *  install is settled; a timed retry after a failure that may pass, or when
   *  another try's claim runs out. */
  private runInstallTry(): Promise<void> {
    const generation = this.consentGeneration;
    // The dashboard's settings decide what the try reads, so it waits for them
    // wherever it was started from. After a no it does not begin: a try that
    // read nothing must not count as the install's first.
    const settings = this.settingsLoad ?? Promise.resolve();
    const attempt: Promise<void> = settings.then(async () => {
      if (this.installTracking !== attempt) return;
      const run: InstallRun = this.canSend(generation)
        ? await this.trackAppInstallOnce(generation)
        : { kind: 'failed', reason: 'interrupted', retryAfterMs: null };
      // Disposed, or a recovery started a newer try: that one owns the state.
      if (this.installTracking !== attempt) return;
      if (run.kind === 'settled' || this.canSend(generation)) return this.afterInstallTry(run);
      // Consent went while this try ran: no retry of it follows. If it is
      // back already, start afresh, now that this try's claim is released.
      this.installTracking = null;
      this.installRetryable = false;
      if (this.sdkState.enabled) void this.trackAppInstallIfNeeded();
    });
    return attempt;
  }

  private afterInstallTry(run: InstallRun): void {
    this.installTryEndedAt = this.deps.now();
    this.installLastFailure = run.kind === 'failed' ? run.reason : null;
    this.stopInstallRetries();
    switch (run.kind) {
      case 'settled':
        this.installRetryable = false;
        return;
      case 'inFlight':
        this.installTracking = null;
        this.installRetryable = true;
        this.scheduleInstallRetry(run.recheckInMs);
        return;
      case 'failed': {
        this.installTracking = null;
        this.installRetryable = isTransientInstallFailure(run.reason);
        if (!this.installRetryable) return;
        const waits = this.deps.installRetryWaitsMs;
        const wait = waits[Math.min(this.installRetries, waits.length - 1)];
        // A server's Retry-After longer than the wait is honoured.
        this.scheduleInstallRetry(Math.min(Math.max(wait, run.retryAfterMs ?? 0), MAX_TIMER_MS));
        this.installRetries++;
      }
    }
  }

  private scheduleInstallRetry(waitMs: number): void {
    // Collection went off while the try ran: setEnabled(true) starts the next.
    if (!this.initialized || !this.sdkState.enabled) return;
    this.installRetryAt = this.deps.now() + waitMs;
    this.installRetryTimer = setTimeout(() => {
      // Due now, whatever the SDK's clock says: the timer keeps its own time,
      // and a retry skipped here would not come back.
      this.installRetryTimer = null;
      this.installRetryAt = null;
      void this.retryInstall(false);
    }, waitMs);
  }

  /** No timed retry pending (a try started, collection off, dispose). */
  private stopInstallRetries(): void {
    if (this.installRetryTimer != null) clearTimeout(this.installRetryTimer);
    this.installRetryTimer = null;
    this.installRetryAt = null;
  }

  /**
   * Starts the install again unless a try is running, the install is
   * settled, or the last try failed for a reason the same request would meet
   * again (that waits for the next launch). A timed retry waits until it is
   * due; a [force]d one (the app came back, an event batch went through: the
   * connection may be back) only the retry spacing, and only after a failed
   * connection: a server that answered keeps its own back-off.
   */
  private retryInstall(force: boolean): Promise<void> {
    const running = this.installTracking;
    if (running) return running;
    if (!this.installRetryable || !this.initialized || !this.sdkState.enabled) return Promise.resolve();
    const now = this.deps.now();
    if (force) {
      // A working connection says nothing of a server that refused.
      const failure = this.installLastFailure;
      if (failure != null && !isTransportFailure(failure)) return Promise.resolve();
      const ended = this.installTryEndedAt;
      if (ended != null && now - ended < this.deps.installRetrySpacingMs) return Promise.resolve();
    } else {
      const at = this.installRetryAt;
      if (at != null && now < at) return Promise.resolve();
    }
    this.stopInstallRetries();
    return this.trackAppInstallIfNeeded();
  }

  /** Whether a timed install retry is due now. */
  private get installRetryDue(): boolean {
    if (!this.installRetryable || this.installTracking) return false;
    const at = this.installRetryAt;
    return at == null || this.deps.now() >= at;
  }

  /** Before an event batch with no install id: the install try in flight,
   *  or a retry that is due, runs first, for at most 45 s, so the batch can
   *  carry the id. */
  private async installBeforeEvents(): Promise<void> {
    if (this.lastInstallId) return;
    const attempt = this.installTracking ?? (this.installRetryDue ? this.retryInstall(false) : null);
    if (!attempt) return;
    try {
      await withTimeout(attempt, EVENTS_WAIT_FOR_INSTALL_MS);
    } catch {
      // The batch goes without the id.
    }
  }

  private watchForeground(): void {
    this.stopWatchingForeground();
    try {
      this.appStateSubscription =
        this.env?.appState?.addEventListener('change', (state) => {
          if (state !== 'active') return;
          if (this.sdkState.unreadable) void this.rereadState();
          else void this.retryInstall(true);
        }) ?? null;
    } catch {
      // No AppState to listen to: no retries or second read when the app comes back.
      this.appStateSubscription = null;
    }
  }

  /** The app came to the foreground with its saved choice still unread (an
   *  iOS launch before the first unlock, an I/O error): read it again, and if
   *  it can be now, do what a start-up that read it does. */
  private async rereadState(): Promise<void> {
    if (this.rereading) {
      this.rereadAgain = true;
      return;
    }
    this.rereading = true;
    try {
      await this.initPromise;
      const disposals = this.disposals;
      const generation = this.consentGeneration;
      let discard = null as Promise<void> | null;
      // A saved denial is held like an opt-out from the moment it takes
      // effect: a yes waits for this clearing, and is refused if it failed.
      const read = await this.sdkState.reread(() => {
        if (disposals === this.disposals) discard = this.optOut = this.discardSaved();
      });
      if (discard) {
        await discard;
        // Never over a newer opt-out's.
        if (this.optOut === discard) this.optOut = null;
        return;
      }
      // An opt-out made meanwhile does its own work.
      if (!read || disposals !== this.disposals || generation !== this.consentGeneration) return;
      await this.loadSdkConfig();
      await this.startTelemetry();
      await this.trackAppInstallIfNeeded();
      await this.maybeLateClaim();
    } catch (e) {
      this.log(`Reading the saved state again failed: ${String(e)}`);
    } finally {
      this.rereading = false;
      const again = this.rereadAgain;
      this.rereadAgain = false;
      // Nothing is read once the choice is known, or answered.
      if (again && this.sdkState.unreadable) void this.rereadState();
    }
  }

  private stopWatchingForeground(): void {
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
    this.rereadAgain = false;
  }

  /** One install registration try: how it ended, and why it failed. */
  private async trackAppInstallOnce(generation: number): Promise<InstallRun> {
    try {
      // The package's first-install time validates the sentinel against a
      // restored backup.
      const pkg = this.isAndroid ? await guard(() => native.packageInstallInfo()) : null;
      const dates = this.isIOS ? await guard(() => native.installDates()) : null;
      const decision = await this.installState.begin(
        pkg?.firstInstallTime ?? dates?.documentsCtime ?? null,
        new Date(this.deps.now()),
        isNewIosInstall(dates),
      );
      switch (decision.kind) {
        case 'alreadyTracked':
          this.lastInstallId ??= decision.state.installId ?? this.sdkState.installId;
          this.log('App install already tracked');
          return { kind: 'settled' };
        case 'inFlight': {
          // Another try holds the claim; look again when it runs out.
          const at = decision.state.attemptedAt?.getTime();
          const left = at == null ? PENDING_CLAIM_TTL_MS : PENDING_CLAIM_TTL_MS - (this.deps.now() - at);
          this.log('App install registration already in flight: checking again when its claim runs out');
          return { kind: 'inFlight', recheckInMs: Math.max(0, left) + 1000 };
        }
        case 'abandoned':
          this.log(`App install registration abandoned: not registered within ${MAX_AGE_MS / 86_400_000} days`);
          return { kind: 'settled' };
        case 'start':
          break;
      }
      const state = decision.state;
      // Consent went during those reads: nothing is read or sent for this try.
      if (!this.canSend(generation)) {
        await this.installState.markFailed('interrupted', new Date(this.deps.now()));
        return { kind: 'failed', reason: 'interrupted', retryAfterMs: null };
      }
      this.log(
        state.attempt === 1 ? 'First launch: registering the install' : `Retrying the install registration (attempt ${state.attempt})`,
      );
      try {
        const outcome = await this.registerInstall(state, generation, pkg, dates);
        const response = outcome.response;
        this.emitInstall(response);
        this.lastInstallId = response.installId;
        // The server has the install now, so its verdict is kept whatever
        // consent says; nothing more is done for it after an opt-out.
        if (this.canSend(generation) && outcome.clipboard && response.matchSource === 'clipboard')
          void this.pasteboard.clearIfUnchanged(outcome.clipboard.mark);
        void this.sdkState.setInstallId(response.installId);
        this.registeredThisProcess = true;
        // A replayed verdict is the first try's: the server did not read
        // this one's referrer, which may be the first to name the tap.
        const referrerUnseen = response.replayed && hasReferrer(outcome.referrer);
        // A non-definitive referrer is asked again on later launches.
        await this.installState.markTracked(
          {
            installId: response.installId,
            referrerClaimed: isDefinitiveStatus(outcome.referrer.status) && !referrerUnseen,
            referrerStatus: outcome.referrer.status,
            referrerSent: hasReferrer(outcome.referrer) && !response.replayed,
            // Nor whether the first try's had the Apple Ads token.
            asaClaimed: outcome.asa.sent && !response.replayed,
            asaOpen: outcome.asa.wanted && (response.replayed || !outcome.asa.sent),
          },
          new Date(this.deps.now()),
        );
        this.log(
          response.matched
            ? `Install matched to ${response.username}/${response.slug} (${response.matchConfidence})`
            : `Install tracked as organic${response.routing ? ` (routing candidate: ${response.routing.slug})` : ''}`,
        );
        if (!this.canSend(generation)) {
          this.claimPendingPaste();
          return { kind: 'settled' };
        }
        // What a replayed registration carried and the server has not read is
        // claimed now, all in one claim: the server tries the signals in the
        // order it tries a registration's, and a claim that fails cannot leave
        // a later signal to take the install from the store referrer. A
        // referrer that is not final names no tap, so no signal can take the
        // install from it: it goes beside another one only so that the server
        // has it, and alone it waits for the next launch, which asks the
        // stores again.
        if (response.replayed) {
          const copied = response.matchSource === 'clipboard' ? null : outcome.clipboard;
          const meta = response.referrerSource === 'meta' ? null : outcome.meta;
          const carried = referrerUnseen && (isDefinitiveStatus(outcome.referrer.status) || copied || meta);
          void this.claimSignals(carried ? outcome.referrer : null, generation, { copied, meta });
        }
        // Signals still in flight when the POST left.
        if (outcome.lateReferrer) void outcome.lateReferrer.then((r) => this.claimSignals(r, generation));
        if (outcome.lateClipboard)
          void outcome.lateClipboard.then((link) => (link ? this.claimClipboard(link, 'clipboard', generation) : undefined));
        this.claimPendingPaste();
        return { kind: 'settled' };
      } catch (e) {
        // Downgrade the claim to a retry marker: a later try, in this session
        // or a later launch, re-POSTs with the SAME install_attempt_id and
        // says why this one failed.
        // Cut short by an opt-out, the try never finished.
        const reason = this.canSend(generation) ? installFailureReason(e) : 'interrupted';
        await this.installState.markFailed(reason, new Date(this.deps.now()));
        this.log(`Failed to register the install (${reason}): ${String(e)}`);
        const retryAfter = e instanceof AdtoError ? e.details?.retry_after_ms : null;
        return { kind: 'failed', reason, retryAfterMs: typeof retryAfter === 'number' ? retryAfter : null };
      }
    } catch (e) {
      this.log(`Failed to register the install: ${String(e)}`);
      return { kind: 'failed', reason: 'other', retryAfterMs: null };
    }
  }

  private readClipboard(config: ResolvedConfig): boolean {
    return resolveReadClipboard(pasteboardSetting(config) ?? this.sdkConfig.config?.readClipboardOnInstall, this.isIOS);
  }

  private oemStoreReferrers(config: ResolvedConfig): boolean {
    return oemReferrersSetting(config) ?? this.sdkConfig.config?.oemStoreReferrers ?? true;
  }

  /** The Apple Ads token: `collect`, else the dashboard, else on. Only iOS
   *  has one. */
  private wantsAppleAdsToken(config: ResolvedConfig): boolean {
    return this.isIOS && (appleSearchAdsTokenSetting(config) ?? this.sdkConfig.config?.appleAdsToken ?? true);
  }

  /**
   * The Apple Ads token when it is ready in time, else null. Only for a try
   * or a launch that wants it (wantsAppleAdsToken).
   *
   * An app that names the token in `collect` gets it for every install. By
   * default it is only for a [state] with `asaOwed`: a phone that had the app
   * before sends nothing. And on the iOS versions where a read resets the
   * conversion values that the app or another SDK has set by then, only the
   * first try of such an install reads it.
   */
  private async readAppleAdsToken(config: ResolvedConfig, state: InstallState): Promise<string | null> {
    if (appleSearchAdsTokenSetting(config) == null) {
      if (!state.asaOwed) return null;
      if (state.status !== 'pending' || state.attempt > 1) {
        const generation = this.consentGeneration;
        if (attributionTokenResetsConversionValues((await this.hardware()).osVersion) || !this.canSend(generation)) return null;
      }
    }
    return guard(() => native.attributionToken(), ASA_TIMEOUT_MS);
  }

  /**
   * The pasteboard's AdTo link, when it holds one that names a click: on
   * by default on iOS. The silent `hasURLs` check runs first, so the
   * pasteboard is only read (iOS 16+ alert) when it holds a URL. A read that
   * outlives the POST (the alert answered late) comes back as [late].
   */
  private async readClipboardAdtoUrl(generation: number): Promise<ClipboardRead> {
    const none = { read: null, late: null };
    const config = this.config;
    if (!config || (!this.isIOS && !this.isAndroid) || !this.readClipboard(config)) return none;
    try {
      const hasUrl = await withTimeout(native.pasteboardHasUrl(), AUX_TIMEOUT_MS);
      // An opt-out during the silent check: no read, so no alert.
      if (!hasUrl || !this.canSend(generation)) return none;
      const pending = native.readPasteboardUrl();
      try {
        return { read: await this.acceptClipboardText(await withTimeout(pending, PASTEBOARD_TIMEOUT_MS)), late: null };
      } catch (e) {
        if (e instanceof TimeoutError) return { read: null, late: pending.then((t) => this.acceptClipboardText(t)).catch(() => null) };
        return none;
      }
    } catch {
      return none;
    }
  }

  /** Only an AdTo URL that names a click is sent, with the mark of
   *  this read; only a verdict that credits it clears, against that mark. */
  private async acceptClipboardText(raw: string | null): Promise<PastedLink | null> {
    const text = raw?.trim() ?? '';
    if (!text || text.length > 2048) return null;
    const uri = parseUri(text);
    if (!uri || !uri.scheme || !this.parseLink(uri)) return null;
    if (!PasteboardGate.carriesClickTag(text)) return null;
    return { url: text, mark: await this.pasteboard.remember() };
  }

  private async registerInstall(
    state: InstallState,
    generation: number,
    pkg: { firstInstallTime: number | null; lastUpdateTime: number | null; installer: string | null } | null,
    dates: {
      executableCtime: number | null;
      libraryCtime: number | null;
      documentsCtime: number | null;
      keychainFirstInstall: number | null;
    } | null,
  ) {
    const config = this.config!;
    const deviceTier = collectsDeviceTier(config);
    // Everything concurrently; the referrer read is the only latency-critical
    // one, every other read is capped at 1.5 s.
    const appInfoP = guard(() => this.appInfo(), 3000);
    const referrerP = readInstallReferrer({
      isAndroid: this.isAndroid,
      timeoutMs: config.installReferrerTimeoutMs,
      oemStores: this.oemStoreReferrers(config),
      provider: config.installReferrerProvider,
      native: (timeoutMs, stores) => native.installReferrers(timeoutMs, stores),
      now: this.deps.now,
    });
    // The two reads an install is poorest without get as long as the
    // referrer read beside them already takes (internal/deviceReads.ts).
    const deviceReadMs = deviceReadTimeoutMs(this.isAndroid, AUX_TIMEOUT_MS, config.installReferrerTimeoutMs);
    const deviceIdP = deviceTier ? guard(() => native.deviceId(config.persistDeviceId), deviceReadMs) : Promise.resolve(null);
    // Read always (the OS version and locale go out without the device tier);
    // the hardware fields are sent only with it. hardware() bounds the native
    // read itself; the outer guard only covers the rest.
    const hardwareP = guard(() => this.hardware(deviceReadMs), deviceReadMs + AUX_TIMEOUT_MS);
    const networkP = deviceTier
      ? guard(async () => ({ connectivity: await native.connectivityType(), carrier: await native.carrierInfo() }))
      : Promise.resolve(null);
    const webUaP = deviceTier && this.isAndroid ? guard(() => native.webViewUserAgent()) : Promise.resolve(null);
    const displayP = deviceTier ? this.displaySettings() : Promise.resolve(null);
    const fbAppId = config.fbAppId ?? this.sdkConfig.config?.fbAppId ?? null;
    const metaP = fbAppId && this.isAndroid ? guard(() => native.metaReferrer(fbAppId)) : Promise.resolve(null);
    // A recovery registration happens mid-session; the
    // first-launch read would prompt again, credit whatever link the user
    // copied since and clear it. The server ignores it there anyway. A
    // retry in the same session sends what the first try read.
    const clipboardP: Promise<ClipboardRead> = state.recoveredFrom
      ? Promise.resolve({ read: null, late: null })
      : (this.clipboardRead ??= this.readClipboardAdtoUrl(generation));
    const adIdP = guard(() => this.readAdvertisingId(config));
    // Decided once for the try: a refresh of the settings meanwhile can take
    // the token away (below), never ask for one that was not read.
    const wantsAsa = this.wantsAppleAdsToken(config);
    const asaP = wantsAsa ? this.readAppleAdsToken(config, state) : Promise.resolve(null);

    const adReportEndpointP = this.readAdReportEndpoint();

    const [appInfo, deviceId, hardware, network, referrerRead, webUserAgent, display, meta, clipboard, adId, asaToken, adReports] =
      await Promise.all([
        appInfoP,
        deviceIdP,
        hardwareP,
        networkP,
        referrerP,
        webUaP,
        displayP,
        metaP,
        clipboardP,
        adIdP,
        asaP,
        adReportEndpointP,
      ]);
    if (deviceId) this.lastDeviceId ??= deviceId;
    const tier = deviceTier ? hardware : null;
    const referrer = referrerRead.result;
    this.log(`Install referrer: ${referrer.status}${referrer.store ? ` (${referrer.store})` : ''}`);

    // Client classification: an `update` is an existing user, never fingerprinted.
    const installState = classifyInstallState({
      isAndroid: this.isAndroid,
      firstInstallTs: pkg?.firstInstallTime ?? appInfo?.installTime ?? null,
      lastUpdateTs: pkg?.lastUpdateTime ?? appInfo?.updateTime ?? null,
      keychainFirstInstallTs: dates?.keychainFirstInstall ?? null,
      documentsCtimeTs: dates?.documentsCtime ?? null,
      executableCtimeTs: dates?.executableCtime ?? null,
      libraryCtimeTs: dates?.libraryCtime ?? null,
    });
    const firstInstallTs = this.isAndroid
      ? (pkg?.firstInstallTime ?? appInfo?.installTime ?? null)
      : (dates?.keychainFirstInstall ?? dates?.documentsCtime ?? appInfo?.installTime ?? null);

    const asa = { wanted: wantsAsa, sent: false };
    const buildBody = (): Json => {
      const b: Json = {};
      const put = (k: string, v: unknown) => {
        if (v !== undefined && v !== null) b[k] = v;
      };
      put('app_platform', 'react_native');
      put('app_version', appInfo?.version);
      put('app_build_number', appInfo?.buildNumber);
      put('os', this.os);
      put('os_version', hardware?.osVersion);
      put('language', hardware?.locale);
      put('timezone', timezoneOffset(new Date(this.deps.now())));
      put('utc_offset_min', utcOffsetMinutes(new Date(this.deps.now())));
      put('install_referrer', referrer.referrer);
      put('metadata', {
        react_native_adto_version: SDK_VERSION,
        ...(this.env?.reactNativeVersion ? { react_native_version: this.env.reactNativeVersion } : {}),
        platform: this.os,
        is_mobile: this.isIOS || this.isAndroid,
        api_version: 'v1',
        logged_via: 'react_native_sdk_auto',
        timestamp: new Date(this.deps.now()).toISOString(),
        ...(appInfo?.buildSignature ? { build_signature: appInfo.buildSignature } : {}),
        ...(Object.keys(referrer.all).length
          ? {
              referrer_reads: Object.fromEntries(
                Object.entries(referrer.all).map(([k, v]) => [k, { status: v.status, attempts: v.attempts, wait_ms: v.waitMs }]),
              ),
            }
          : {}),
      });
      put('device_id', deviceId);
      put('device_model', tier?.deviceModel);
      put('device_manufacturer', tier?.deviceManufacturer);
      put('device_kind', tier?.deviceKind);
      put('cpu_type', tier?.cpuType);
      put('os_build', tier?.osBuild);
      put('screen_width', tier?.screenWidth);
      put('screen_height', tier?.screenHeight);
      put('screen_density', tier?.screenDensity);
      put('connectivity_type', network?.connectivity);
      put('carrier_mcc', network?.carrier?.mcc);
      put('carrier_mnc', network?.carrier?.mnc);
      put('text_size', display?.textSize);
      put('dark_mode', display?.darkMode);
      put('high_contrast', display?.highContrast);
      put('reduce_motion', display?.reduceMotion);
      put('package_name', appInfo?.packageName);
      put('is_physical_device', tier?.isPhysicalDevice);
      put('installer_package', appInfo?.installerStore ?? pkg?.installer);
      put('install_time', appInfo?.installTime ?? pkg?.firstInstallTime);
      put('update_time', appInfo?.updateTime ?? pkg?.lastUpdateTime);
      put('referrer_click_ts', referrer.clickTs);
      put('install_begin_ts', referrer.installBeginTs);
      put('web_user_agent', webUserAgent);
      put('meta_referrer', meta?.referrer);
      put('meta_referrer_ts', meta?.ts);
      put('meta_referrer_is_ct', meta?.isCt);
      put('clipboard_url', clipboard.read?.url);
      // ---- contract v2 ----
      put('install_attempt_id', state.installAttemptId);
      put('recovered_from', state.recoveredFrom);
      put('attempt', state.attempt);
      // Why the try before this one failed (internal/installFailure.ts).
      put('previous_error', state.attempt > 1 ? previousErrorForWire(state.lastError) : null);
      put('created_at_client', state.createdAt.toISOString());
      put('sent_at_client', new Date(this.deps.now()).toISOString());
      put('referrer_status', referrer.status);
      put('referrer_attempts', referrer.attempts);
      put('referrer_wait_ms', referrer.waitMs);
      put('referrer_click_server_ts', referrer.clickServerTs);
      put('install_begin_server_ts', referrer.installBeginServerTs);
      put('install_version', referrer.installVersion);
      put('google_play_instant', referrer.instant);
      put('referrer_store', hasReferrer(referrer) ? referrer.store : null);
      // A recovery is a reinstall from the server's point of view.
      put('install_state', state.recoveredFrom ? 'reinstall' : installState);
      put('first_install_ts', firstInstallTs);
      // As this body says: the last one made is the one the server answered.
      asa.wanted = wantsAsa && this.wantsAppleAdsToken(config);
      asa.sent = asa.wanted && !!asaToken;
      put('asa_token', asa.wanted ? asaToken : null);
      put('apple_ad_reports_endpoint', adReports);
      put('ad_id', adId && !adId.limited ? adId.id : null);
      put('ad_tracking_limited', adId ? (adId.limited ?? false) : null);
      return b;
    };

    const response = await this.postInstallWithRetry(buildBody, generation);
    return {
      response,
      referrer,
      meta,
      lateReferrer: referrerRead.late,
      lateClipboard: clipboard.late,
      clipboard: clipboard.read,
      asa,
    };
  }

  /** The advertising id from the app's provider, or null. A limited id is
   *  never sent; only the limited flag is. A blank id or one of zeros is what a
   *  platform gives when the user allows none, so it counts as limited. */
  private async readAdvertisingId(config: ResolvedConfig): Promise<AdtoAdvertisingId | null> {
    if (!config.advertisingIdProvider || !collectsAdId(config)) return null;
    const read = await config.advertisingIdProvider();
    if (read?.id == null) return read;
    const id = read.id.trim();
    return /^[0-]*$/.test(id) ? { id: null, limited: true } : { ...read, id };
  }

  /** Two attempts with jittered backoff; Retry-After honoured up to 10 s.
   *  4xx other than 408/429 are not retried in this process. */
  private async postInstallWithRetry(body: () => Json, generation: number): Promise<AdtoAppInstallResponse> {
    let last: unknown = null;
    for (let attempt = 1; attempt <= INSTALL_POST_ATTEMPTS; attempt++) {
      // Asked after the reads and after each back-off.
      if (!this.canSend(generation)) throw AdtoError.configuration('Collection was turned off during the install registration');
      try {
        const json = await this.api('POST', '/api/v1/app-installs', {
          body,
          failure: 'Failed to log app install',
          timeoutMs: INSTALL_POST_TIMEOUT_MS,
          stillWanted: () => this.canSend(generation),
        });
        const result = parseInstallResponse(json as Json);
        checkNamesInstall(result);
        return result;
      } catch (e) {
        last = e;
        if (!(e instanceof AdtoError)) throw AdtoError.network(`Network error while logging app install: ${String(e)}`);
        const decision = installRetryDecision(e.statusCode);
        if (decision !== 'retryNow' || attempt === INSTALL_POST_ATTEMPTS) throw e;
        const retryAfter = typeof e.details?.retry_after_ms === 'number' ? (e.details.retry_after_ms as number) : null;
        if (retryAfter != null && retryAfter > MAX_IN_PROCESS_RETRY_AFTER_MS) throw e;
        const delay = retryAfter ?? backoffDelayMs(attempt);
        this.log(`Install POST failed (${e.statusCode ?? 'network'}), retrying in ${delay} ms`);
        await sleep(delay);
      }
    }
    throw last instanceof Error ? last : AdtoError.network('Failed to log app install');
  }

  // ---- late claims ----

  /** POST /api/v1/app-installs/:id/claim: a deterministic signal that came
   *  after the registration. An upgraded verdict is emitted again. Null on
   *  the server's 404 (nothing left to upgrade). One without its request id, or
   *  a 2xx without an install id, is from something in between, and throws
   *  like any other failure. */
  private async claim(installId: string, body: Json, stillOpen: () => boolean = () => true): Promise<AdtoAppInstallResponse | null> {
    const stillCollecting = this.stillCollecting();
    try {
      const json = await this.api('POST', `/api/v1/app-installs/${encodeURIComponent(installId)}/claim`, {
        body,
        failure: 'Failed to claim install signal',
        timeoutMs: INSTALL_POST_TIMEOUT_MS,
        stillWanted: () => stillCollecting() && stillOpen(),
      });
      const verdict = parseInstallResponse(json as Json);
      checkNamesInstall(verdict);
      this.log(`Install claim (${String(body.claim_source)}): ${verdict.claim} ${verdict.claimReason ?? ''}`);
      if (verdict.claim === 'upgraded') this.emitInstall(verdict);
      return verdict;
    } catch (e) {
      if (e instanceof AdtoError && e.statusCode === 404 && e.requestId) return null;
      throw e;
    }
  }

  private get trackedInstallId(): string | null {
    return this.lastInstallId ?? this.installState.current?.installId ?? this.sdkState.installId;
  }

  /** One claim with signals the server has not read: a referrer read after
   *  the registration, or what a replayed registration carried. The claim is
   *  tried in the order a registration's signals are.
   *
   *  A final referrer settles the question, marked claimed only once the
   *  server acknowledged it. A referrer whose status is not final goes only
   *  while the server has none from this install (`referrer_sent`), and leaves
   *  the question open. A copied link or Meta referrer in a claim that fails
   *  is not sent again: later launches do not read them. */
  private async claimSignals(
    read: ReferrerResult | null,
    generation: number,
    { copied = null, meta = null }: { copied?: PastedLink | null; meta?: MetaReferrer | null } = {},
  ): Promise<void> {
    if (!this.canSend(generation)) return;
    const installId = this.trackedInstallId;
    const state = this.installState.current;
    if (!installId || !this.config) return;
    const owed = read && !state?.referrerClaimed && (isDefinitiveStatus(read.status) || (hasReferrer(read) && !state?.referrerSent));
    const referrer = owed ? read : null;
    if (!referrer && !copied && !meta) return;
    try {
      const body: Json = { claim_source: !referrer && copied ? 'clipboard' : 'late_referrer' };
      if (referrer) {
        body.referrer_status = referrer.status;
        body.referrer_attempts = referrer.attempts;
        body.referrer_wait_ms = referrer.waitMs;
        if (hasReferrer(referrer)) {
          body.install_referrer = referrer.referrer;
          body.referrer_store = referrer.store;
        }
        if (referrer.clickTs != null) body.referrer_click_ts = referrer.clickTs;
        if (referrer.installBeginTs != null) body.install_begin_ts = referrer.installBeginTs;
        if (referrer.clickServerTs != null) body.referrer_click_server_ts = referrer.clickServerTs;
        if (referrer.installBeginServerTs != null) body.install_begin_server_ts = referrer.installBeginServerTs;
        if (referrer.installVersion != null) body.install_version = referrer.installVersion;
        if (referrer.instant != null) body.google_play_instant = referrer.instant;
        if (this.installState.current) body.attempt = this.installState.current.attempt;
      }
      if (copied) body.clipboard_url = copied.url;
      if (meta) {
        body.meta_referrer = meta.referrer;
        if (meta.ts != null) body.meta_referrer_ts = meta.ts;
        if (meta.isCt != null) body.meta_referrer_is_ct = meta.isCt;
      }
      const verdict = await this.claim(installId, body);
      if (copied && verdict?.claim === 'upgraded' && verdict.matchSource === 'clipboard')
        void this.pasteboard.clearIfUnchanged(copied.mark);
      // Acknowledged: a final answer, or an install the server no longer knows
      // (404), settles the question.
      if (referrer) {
        if (isDefinitiveStatus(referrer.status) || !verdict) await this.installState.markReferrerClaimed(referrer.status);
        else await this.installState.markReferrerSent();
      }
      if (!verdict) this.log('Install claim: unknown install, referrer retries stopped');
    } catch (e) {
      this.log(`Install claim failed, a referrer in it is retried next launch: ${String(e)}`);
    }
  }

  /** A link pasted before there was an install to claim it on, under the
   *  consent it was pasted under. */
  private claimPendingPaste(): void {
    const pending = this.pendingPaste;
    if (!pending) return;
    this.pendingPaste = null;
    void this.claimClipboard(pending.link, 'paste_control', pending.generation);
  }

  /** An AdTo URL from the pasteboard (alert answered late) or the paste
   *  control. An upgraded verdict clears the pasteboard, against the
   *  mark of the read that found it. */
  private async claimClipboard(link: PastedLink, source: 'clipboard' | 'paste_control', generation: number): Promise<void> {
    if (!this.canSend(generation)) return;
    const installId = this.trackedInstallId;
    if (!installId) {
      this.pendingPaste = { link, generation };
      return;
    }
    try {
      const verdict = await this.claim(installId, { claim_source: source, clipboard_url: link.url });
      if (verdict?.claim === 'upgraded') void this.pasteboard.clearIfUnchanged(link.mark);
    } catch (e) {
      this.log(`Clipboard claim failed: ${String(e)}`);
    }
  }

  /** What `AdtoPasteButton` pasted (iOS 16+ UIPasteControl).
   *  @internal The paste button calls it. */
  handlePastedUrl(url: string): void {
    const uri = parseUri(url);
    if (!uri || !uri.scheme || !this.config || !this.sdkState.enabled) return;
    if (!this.parseLink(uri)) {
      this.log('Paste control: not an AdTo link, ignored');
      return;
    }
    if (!PasteboardGate.carriesClickTag(url)) {
      this.log('Paste control: the link names no click, not sent');
      return;
    }
    const generation = this.consentGeneration;
    void (async () => {
      const link = { url: url.trim(), mark: await this.pasteboard.remember() };
      await this.claimClipboard(link, 'paste_control', generation);
    })();
  }

  /** Follow-ups for an install registered by an earlier launch: a referrer
   *  that was not definitive (up to five launches), an AdServices token that
   *  was not ready. */
  private async maybeLateClaim(): Promise<void> {
    const config = this.config;
    if (!config || this.registeredThisProcess || this.lateClaimed || !this.sdkState.enabled) return;
    const generation = this.consentGeneration;
    try {
      const state = this.installState.current;
      if (!state || state.status !== 'tracked') return;
      const installId = state.installId ?? this.trackedInstallId;
      if (!installId) return;
      this.lateClaimed = true;
      if (this.isAndroid && !state.referrerClaimed && state.referrerLaunches < MAX_REFERRER_LAUNCHES) {
        await this.installState.bumpReferrerLaunches();
        const read = await readInstallReferrer({
          isAndroid: true,
          timeoutMs: config.installReferrerTimeoutMs,
          oemStores: this.oemStoreReferrers(config),
          provider: config.installReferrerProvider,
          native: (timeoutMs, stores) => native.installReferrers(timeoutMs, stores),
          now: this.deps.now,
        });
        // A no-op unless the answer is final, or a referrer the server has
        // none of yet.
        await this.claimSignals(read.result, generation);
        if (read.late) void read.late.then((r) => this.claimSignals(r, generation));
      }
      // An app that names the token claims it until the server has it. By
      // default only a new install that still owes it does (readAppleAdsToken).
      if (!state.asaClaimed && this.wantsAppleAdsToken(config)) {
        const token = await this.readAppleAdsToken(config, state);
        // The switch may be off by now, or the install another one.
        const stillOpen = () => this.wantsAppleAdsToken(config) && this.installState.current?.installAttemptId === state.installAttemptId;
        if (token && this.canSend(generation) && stillOpen()) {
          try {
            await this.claim(installId, { claim_source: 'late_referrer', asa_token: token }, stillOpen);
            await this.installState.markAsaClaimed(state.installAttemptId);
          } catch (e) {
            this.log(`AdServices token claim failed, will retry next launch: ${String(e)}`);
          }
        }
      }
    } catch (e) {
      this.log(`Late claim skipped: ${String(e)}`);
    }
  }

  /**
   * Whether this launch's pasteboard read would show the iOS 16+ paste
   * alert, so the app can explain it first. Callable before `initialize`;
   * [collect] stands in for the config's until then. Always false on Android.
   */
  async willShowPasteboardPrompt(options: { collect?: AdtoCollection[] } = {}): Promise<boolean> {
    const env = this.env ?? safeEnvironment(this.deps.environment);
    if (env?.os !== 'ios') return false;
    const setting = options.collect ? options.collect.includes('pasteboard') : this.config ? pasteboardSetting(this.config) : null;
    if (!resolveReadClipboard(setting ?? this.sdkConfig.config?.readClipboardOnInstall, true)) return false;
    // iOS 15 shows a passive banner; the alert is iOS 16+.
    const info = await guard(() => native.deviceInfo());
    const major = Number.parseInt(info?.osVersion ?? '', 10);
    if (!Number.isFinite(major) || major < 16) return false;
    try {
      const state = this.installState.current ?? (await this.installState.load());
      if (state?.status === 'tracked') return false;
      return (await withTimeout(native.pasteboardHasUrl(), AUX_TIMEOUT_MS)) === true;
    } catch {
      return false;
    }
  }

  // ============================================================
  // Post-install events
  // ============================================================

  private async startTelemetry(): Promise<void> {
    try {
      this.lastInstallId ??= this.sdkState.installId;
      if (this.sdkState.enabled) {
        this.eventQueue.start((batch) => this.postEventsBatch(batch));
        void this.eventQueue.flush();
      }
      if (this.config && collectsDeviceTier(this.config) && this.sdkState.enabled) void this.sendDevicePing();
    } catch (e) {
      this.log(`Telemetry start-up skipped: ${String(e)}`);
    }
  }

  private async deviceIdForTelemetry(): Promise<string | null> {
    const config = this.config;
    // First: an earlier start, with another `collect`, may have read the id.
    if (!config || !collectsDeviceTier(config)) return null;
    if (this.lastDeviceId) return this.lastDeviceId;
    const id = await guard(() => native.deviceId(config.persistDeviceId));
    if (id) this.lastDeviceId = id;
    return id;
  }

  /** Marks the device active today, for retention. The server keeps one
   *  row per device per UTC day, so the first ping of the day is the only
   *  one sent; the day is remembered once the server took it. */
  private async sendDevicePing(): Promise<void> {
    if (!this.sdkState.enabled) return;
    const stillWanted = this.stillCollecting();
    // The server's UTC day, which it keeps one row per device for.
    const today = new Date(this.serverClock.now()).toISOString().slice(0, 10);
    if (this.sdkState.pingDay === today) return;
    const deviceId = await this.deviceIdForTelemetry();
    if (!deviceId) return;
    const appVersion = (await guard(() => this.appInfo(), 3000))?.version ?? null;
    const status = await this.post(
      '/api/v1/device-ping',
      { device_id: deviceId, ...(appVersion ? { app_version: appVersion } : {}), os: this.os },
      stillWanted,
    );
    // On the server's clock as this answer told it: the first answer of a
    // launch can be this one.
    if (status != null && status >= 200 && status < 300)
      await this.sdkState.setPingDay(new Date(this.serverClock.now()).toISOString().slice(0, 10));
  }

  /** One batch to POST /api/v1/events. A 4xx other than 401/408/429 drops
   *  it (it can never succeed and must not wedge the queue). */
  private async postEventsBatch(batch: QueuedEvent[]): Promise<EventSendOutcome> {
    const stillWanted = this.stillCollecting();
    // An opt-out that began just before this batch was taken: a yes given
    // while the install try runs would make it wanted again.
    if (!stillWanted()) return 'retry';
    try {
      await this.installBeforeEvents();
      const deviceId = await this.deviceIdForTelemetry();
      // Asked here, right before the send: nothing is awaited in between.
      if (!stillWanted()) return 'retry';
      // The queue holds the phone's times; they go on the clock the batch is
      // signed on (nothing awaited in between), each by the gap known when it
      // was recorded, or the server would move them a second time.
      const events = batch.map((e) => this.serverClock.eventToSend(e));
      const raw = JSON.stringify({
        ...(deviceId ? { device_id: deviceId } : {}),
        ...(this.lastInstallId ? { install_id: this.lastInstallId } : {}),
        events,
      });
      const res = await this.send('POST', '/api/v1/events', raw, this.authHeaders(raw, true), HTTP_TIMEOUT_MS, 'Failed to send events');
      const text = res.text;
      // An answer that names no request is not AdTo's, such as the sign-in
      // page of a Wi-Fi network: it has not taken the events, and its no
      // drops none.
      if (!res.headers.get('x-request-id')) {
        this.log(`Events not sent: the answer (${res.status}) is not from AdTo`);
        return 'retry';
      }
      if (res.status >= 200 && res.status < 300) {
        try {
          const result = JSON.parse(text) as Json;
          if (Array.isArray(result.rejected) && result.rejected.length)
            this.log(`Events rejected by the server: ${JSON.stringify(result.rejected)}`);
          // The server no longer knows this install. An answer to a batch from
          // before an opt-out starts nothing, also after a later yes.
          if (result.action === 'reregister' && stillWanted()) void this.recoverInstall();
        } catch {
          // A 2xx without a body: still sent.
        }
        // The connection works again: an install that had no connection is
        // tried now (a server's refusal keeps its back-off).
        if (!this.lastInstallId) void this.retryInstall(true);
        return 'sent';
      }
      if (shouldDropEventBatch(res.status)) {
        this.log(`Event batch rejected (${res.status}), dropped: ${text}`);
        return 'drop';
      }
      return 'retry';
    } catch {
      return 'retry';
    }
  }

  /** Queue an event with the customer, the device clock, the re-engagement
   *  context and this process's session. Before the first consent answer the
   *  queue holds it on the device; after an opt-out it is dropped. */
  private async enqueueEvent(event: Json, deduplicateIdentify = false): Promise<void> {
    this.ensureInitialized();
    if (this.sdkState.denied) return;
    const customerId = this.sdkState.customerId;
    const lastOpen = this.sdkState.lastOpen;
    await this.eventQueue.enqueue(
      {
        ...event,
        ...(customerId != null && event.customer_id == null ? { customer_id: customerId } : {}),
        client_timestamp: new Date(this.deps.now()).toISOString(),
        // The clock gap known now, so a send after the phone's clock changed
        // moves this time by the gap it was taken with (never sent).
        ...(this.serverClock.gapToRecordMs() != null ? { [EVENT_CLOCK_GAP_KEY]: this.serverClock.gapToRecordMs() } : {}),
        ...(lastOpen
          ? {
              open_slug: lastOpen.slug,
              ...(lastOpen.clickId ? { open_click_id: lastOpen.clickId } : {}),
              open_at: lastOpen.openedAt.toISOString(),
              ...(lastOpen.clockGapMs != null ? { [OPEN_CLOCK_GAP_KEY]: lastOpen.clockGapMs } : {}),
            }
          : {}),
        session_id: this.sessionId,
      },
      deduplicateIdentify,
    );
  }

  /** Name the user; later events carry the id until `logout()` or an opt-out.
   *  The first identify of a new user on a fresh install is their signup
   *  lead. An identify with the same fields as the last one is skipped.
   *  Ignored after `setEnabled(false)`. */
  async identify(input: {
    customerId: string;
    name?: string;
    email?: string;
    phone?: string;
    /** The customer's gender, sent to Meta with the customer's other details. */
    gender?: AdtoGender;
    /** How the customer signed up or signed in, for example
     *  `signInMethod: 'google'`. Leave it out when the app does not know it,
     *  as when it restores a session at launch. */
    signInMethod?: AdtoSignInMethod;
  }): Promise<void> {
    this.ensureInitialized();
    if (this.sdkState.denied) return;
    const generation = this.consentGeneration;
    // Without TypeScript a caller may pass anything else: it is not sent.
    const gender = input.gender === 'female' || input.gender === 'male' ? input.gender : null;
    // An unknown method is not sent, so it cannot replace one the server has.
    const method = SIGN_IN_METHODS.includes(input.signInMethod) ? input.signInMethod : null;
    if (method == null && input.signInMethod != null && input.signInMethod !== 'unknown') {
      this.log(`identify: signInMethod is none of ${SIGN_IN_METHODS.join(', ')}; treated as unknown`);
    }
    // Gender and method join the key only when given, so a key stored before they existed still
    // matches. With a method the gender keeps its place, so neither reads as the other.
    const key = JSON.stringify([
      input.customerId,
      input.name ?? null,
      input.email ?? null,
      input.phone ?? null,
      ...(gender == null && method == null ? [] : [gender]),
      ...(method == null ? [] : [method]),
    ]);
    if (key === this.sdkState.lastIdentify) return;
    // Before the first consent answer no fingerprint is kept (a held event can
    // expire unsent): a repeat is skipped while it is the latest one queued.
    const pendingRepeat = !this.sdkState.enabled && this.sdkState.customerId === input.customerId;
    await this.sdkState.setCustomerId(input.customerId, this.sdkState.enabled ? key : null);
    // Opted out while the state was written.
    if (generation !== this.consentGeneration) return;
    await this.enqueueEvent(
      {
        type: 'identify',
        customer_id: input.customerId,
        ...(input.name != null ? { name: input.name } : {}),
        ...(input.email != null ? { email: input.email } : {}),
        ...(input.phone != null ? { phone: input.phone } : {}),
        ...(gender != null ? { gender: gender === 'female' ? 'f' : 'm' } : {}),
        ...(method != null ? { sign_in_method: method } : {}),
      },
      pendingRepeat,
    );
  }

  /** A purchase, renewal, refund or cancel. With `transactionId` and
   *  `store` one purchase reported twice counts once. A `revenue` of NaN or
   *  infinity tracks nothing. */
  async trackConversion(c: AdtoConversion): Promise<void> {
    this.ensureInitialized();
    // A failed parse of a store price: JSON would send it as null.
    if (typeof c.revenue === 'number' && !Number.isFinite(c.revenue)) {
      this.warn(`trackConversion: revenue ${c.revenue} is not a number, not tracked`);
      return;
    }
    const type = c.transactionType ?? 'purchase';
    const e: Json = { type: 'conversion', event_name: c.eventName ?? type, revenue: c.revenue };
    if (c.currency != null) e.currency = c.currency;
    if (c.productId != null) e.product_id = c.productId;
    if (c.transactionId != null) e.transaction_id = c.transactionId;
    if (c.originalTransactionId != null) e.original_transaction_id = c.originalTransactionId;
    if (c.store != null) e.store = c.store;
    if (c.purchaseType != null) e.purchase_type = c.purchaseType;
    if (c.quantity != null) e.quantity = c.quantity;
    if (c.appStoreJws != null) e.app_store_jws = c.appStoreJws;
    e.transaction_type = type;
    if (c.metadata != null) e.metadata = c.metadata;
    await this.enqueueEvent(e);
  }

  /** A custom event; [data] becomes its metadata. */
  async trackEvent(eventName: string, data?: Json): Promise<void> {
    await this.enqueueEvent({ type: 'custom', event_name: eventName, ...(data != null ? { metadata: data } : {}) });
  }

  /**
   * A screen the app showed. Screen views count in no event total; the
   * dashboard lists the screens people reached after a link opened the app.
   * [name] is cut to 200 characters; [params] keeps strings (cut to 256),
   * finite numbers and booleans. Keep personal data out of both.
   */
  async trackScreenView(name: string, params?: Record<string, unknown>): Promise<void> {
    let screen = name.trim();
    if (!screen) {
      this.log('trackScreenView: an empty screen name is not reported');
      return;
    }
    if (screen.length > MAX_SCREEN_NAME_LENGTH) screen = sliceChars(screen, MAX_SCREEN_NAME_LENGTH);
    const kept = screenParams(params);
    this.ensureInitialized();
    if (this.sdkState.denied) return;
    const previous = this.lastScreen;
    // Before the await, so an opt-out during it leaves nothing behind.
    this.lastScreen = screen;
    await this.enqueueEvent({
      type: 'screen_view',
      event_name: screen,
      ...(previous != null || kept != null
        ? { metadata: { ...(previous != null ? { previous_screen: previous } : {}), ...(kept ? { params: kept } : {}) } }
        : {}),
    });
  }

  /**
   * Report every screen a React Navigation or Expo Router container
   * shows (`trackScreenView` per screen, 350 ms debounce, name only unless
   * `captureParams` allows params). Call it once the container is ready and
   * keep the subscription.
   */
  trackNavigation(ref: NavigationRefLike | null | undefined, options?: ScreenTrackingOptions): AdtoSubscription {
    return trackNavigation(ref, (name, params) => this.trackScreenView(name, params), options);
  }

  /** Send up to 100 queued events now; while a batch is on its way, wait for
   *  that one instead. Before the install is registered, a batch first waits,
   *  at most 45 s, for an install try that is in flight or due, so it can
   *  carry the install id. */
  async flush(): Promise<void> {
    this.ensureInitialized();
    await this.eventQueue.flush();
  }

  /** Forget the customer id, at once for the calls that follow, then flush
   *  (which can wait for an install try, as `flush` does). While the saved
   *  consent choice cannot be read, the logout is recorded and applied once it
   *  can. */
  async logout(): Promise<void> {
    this.ensureInitialized();
    // Recorded for the start that can read the state.
    if (this.sdkState.unreadable) return this.sdkState.logout();
    if (this.sdkState.denied) return;
    // Forgotten before the first wait, so an event tracked without waiting for
    // this call has no customer. The queued ones keep the one they were
    // tracked with.
    const forgotten = this.sdkState.logout();
    await Promise.all([forgotten, this.eventQueue.flush()]);
  }

  /**
   * Collection consent, persisted. It wins over `AdtoConfig.enabled` on every
   * later launch. The app's own calls (createLink, resolveLink, …) are not
   * affected either way.
   *
   * Before the first call, `enabled: false` in the config holds events
   * (`identify` too) on the device for up to seven days, and up to ten link
   * reports in memory. `true` sends them and registers the install if it
   * never ran.
   *
   * `false` is an opt-out. Collection stops at once, and the choice is saved
   * (tried twice). Then the queued events, the held link reports, the
   * customer, the last link open and the previous screen are discarded.
   * Until `true`, `identify`, `logout` and the track calls do nothing, a link
   * reaches `onLinkClick` as parsed but is neither reported nor resolved, and
   * the SDK starts and repeats no request of its own; one already sent can
   * finish. `true` after that sends nothing from before or during the
   * opt-out: call `identify` again to name the customer.
   *
   * A saved choice that cannot be read (a read error) is not taken for no
   * choice. The SDK is off as after `false`, but what is stored is neither
   * sent nor cleared. It reads again when the app next comes to the foreground,
   * unless `setEnabled` has been called, and on the next launch. A file that
   * is not valid JSON (a write cut short) gives the choice it still names. One
   * that names none (an empty file), or is valid JSON of the wrong shape, is
   * corrupt and stays off on every launch until `setEnabled` is called, so
   * call it at start-up with the answer your consent manager holds. Meanwhile
   * `logout` is recorded and applied once the state can be read.
   *
   * Either answer replaces an unreadable choice, and once it is saved, nothing
   * stored before it is sent. `true` first clears the stored events: collection
   * stays off and calls are ignored until the queue cleanup succeeds, so await
   * it.
   *
   * @throws AdtoError of type `configuration` when the opt-out could not be
   * saved, or was saved but the queued events could not be cleared.
   * Collection stays off in this process, and `true` rejects too until a
   * `false` succeeds. Also thrown by `true` over an unreadable choice when the
   * stored events could not be cleared: collection stays off, and `true` can
   * be called again.
   *
   * A rejected answer holds for this process only. When an opt-out was not
   * saved, the queued events are still cleared, but the previous choice stays
   * on the device and the next launch reads it again: a saved yes collects.
   * When the stored events could not be cleared before a yes, both stay. A
   * saved opt-out whose clearing failed is finished by the next `initialize`,
   * which rejects if it fails again.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    this.ensureInitialized();
    if (!enabled) {
      // All of this before any await: a call in the same turn is dropped, and
      // a send about to go is not.
      this.consentGeneration++;
      this.discardReportsThrough = this.linkArrivals;
      this.eventQueue.stop();
      this.stopInstallRetries();
      this.sdkState.refuse();
      // One opt-out at a time, its write, retry and clearing together: none is
      // left to clear what a later yes lets in.
      const earlier = this.optOut ?? Promise.resolve();
      const optOut = (this.optOut = earlier.catch(() => {}).then(() => this.saveAndDiscard()));
      await optOut;
      if (this.optOut === optOut) this.optOut = null;
      return;
    }
    const generation = this.consentGeneration;
    // Before any await: a foreground read under way may find a saved yes, and
    // that must not stand in for the clearing this answer owes.
    if (this.sdkState.unreadable) this.sdkState.answerUnread();
    // Never ahead of an opt-out: it has to finish, and to succeed.
    if (this.optOut) await this.optOut;
    // A newer opt-out wins.
    if (generation !== this.consentGeneration) return;
    // A yes over an unreadable choice: the stored events are never sent. They
    // go before the yes is saved, so no later start finds the two together,
    // and until then the SDK stays off.
    if (this.sdkState.unreadable) {
      const cleared = await this.eventQueue.clear();
      if (generation !== this.consentGeneration) return;
      // Readable already: another yes cleared and answered meanwhile.
      if (!cleared && this.sdkState.unreadable) {
        throw AdtoError.configuration('The stored events could not be cleared. Collection is off; call setEnabled(true) again.');
      }
    }
    const was = this.sdkState.enabled;
    if (this.sdkState.denied) this.discardReportsThrough = this.linkArrivals;
    await this.sdkState.setEnabled(true);
    if (was || generation !== this.consentGeneration) return;
    this.eventQueue.start((batch) => this.postEventsBatch(batch));
    void this.eventQueue.flush();
    void this.loadSdkConfig();
    // A launch that started disabled never registered the install: do it now,
    // once those settings are there.
    void this.trackAppInstallIfNeeded().catch((e) => this.log(`Install registration after setEnabled(true) failed: ${String(e)}`));
    void this.replayParkedLinks();
    if (this.config && collectsDeviceTier(this.config)) void this.sendDevicePing();
  }

  /** The opt-out on disk, in order, never both at once: first the choice, so
   *  a launch that dies before the rest still knows to discard it. */
  private async saveAndDiscard(): Promise<void> {
    const saved = await this.sdkState.deny().then(
      () => true,
      () => false,
    );
    // What was waiting is dropped even when the no could not be saved: the
    // next launch reads the old choice, and would send it.
    this.parkedLinks = [];
    this.lastScreen = null;
    this.pendingPaste = null;
    this.clipboardRead = null;
    const cleared = await this.eventQueue.clear();
    if (!saved) throw AdtoError.configuration('The opt-out could not be saved. Collection is off; call setEnabled(false) again.');
    if (!cleared) {
      throw AdtoError.configuration('The opt-out is saved, but the queued events could not be cleared. Call setEnabled(false) again.');
    }
  }

  /** At start-up under a saved opt-out. Rejects when the disk cannot be
   *  cleared, so nothing starts. */
  private async discardSaved(): Promise<void> {
    if (!(await this.eventQueue.clear())) throw AdtoError.configuration('The events an opt-out discards could not be cleared');
    await this.sdkState.clearLeftover().catch(() => {
      throw AdtoError.configuration('What an opt-out discards could not be cleared from the saved state');
    });
  }

  /** Whether collection is on: the app's last `setEnabled` choice, else
   *  `AdtoConfig.enabled`. False while the saved choice cannot be read and the
   *  app has not called `setEnabled`. */
  async isEnabled(): Promise<boolean> {
    this.ensureInitialized();
    return this.sdkState.enabled;
  }

  /** The install verdict: the one this process received, else pulled from
   *  the server by device id (device tier) or install id. Null when the
   *  server knows no install for this device. */
  async getAttributionData(): Promise<AdtoAppInstallResponse | null> {
    this.ensureInitialized();
    if (this.currentInstall) return this.currentInstall;
    if (!this.sdkState.enabled) return null;
    const stillWanted = this.stillCollecting();
    const deviceId = await this.deviceIdForTelemetry();
    if (!stillWanted()) return null;
    const installId = this.trackedInstallId;
    const query = deviceId ? `device_id=${encodeURIComponent(deviceId)}` : installId ? `install_id=${encodeURIComponent(installId)}` : null;
    if (!query) return null;
    try {
      const verdict = parseInstallResponse(
        (await this.api('GET', `/api/v1/attribution?${query}`, { failure: 'Failed to fetch attribution', stillWanted })) as Json,
      );
      if (stillWanted()) {
        this.lastInstallId ??= verdict.installId;
        void this.sdkState.setInstallId(verdict.installId);
      }
      return verdict;
    } catch (e) {
      if (e instanceof AdtoError && e.statusCode === 404) {
        // An install id the server lost: register again.
        if (e.code === 'install_not_found' && stillWanted()) void this.recoverInstall();
        return null;
      }
      throw e;
    }
  }

  /** The server answered `install_not_found` for the install id held:
   *  reset the sentinel and register again with `recovered_from`. */
  private async recoverInstall(): Promise<void> {
    const lost = this.trackedInstallId;
    if (!lost || this.recovering || !this.sdkState.enabled) return;
    this.recovering = true;
    try {
      if (!(await this.installState.beginRecovery(lost, new Date(this.deps.now())))) return;
      this.log(`The server no longer knows install ${lost}: registering again`);
      this.lastInstallId = null;
      await this.sdkState.setInstallId(null);
      this.installTracking = null;
      await this.trackAppInstallIfNeeded();
    } catch (e) {
      this.log(`Install recovery failed: ${String(e)}`);
    } finally {
      this.recovering = false;
    }
  }
}

/** The server always names the install, also when it answers a claim. Another
 *  answer is from something in between, like a proxy or a gateway. */
function checkNamesInstall(answer: AdtoAppInstallResponse): void {
  if (!answer.installId?.trim()) throw AdtoError.network('Network error: the answer names no install');
}

function safeEnvironment(make: () => HostEnvironment): HostEnvironment | null {
  try {
    return make();
  } catch {
    return null;
  }
}

/** The SDK. `import Adto from 'react-native-adto'`. */
export const Adto = new AdtoSdk();
