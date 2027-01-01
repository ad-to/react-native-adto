import type { AdtoSdk, AdtoSignInMethod, AdtoStore, AdtoTransactionType } from '../../src/Adto';
import type { StateFiles } from '../../src/internal/storage';
import type { AdtoLinkClick } from '../../src/models/click';
import type { AdtoAppInstallResponse } from '../../src/models/install';
import { Harness, type Sent, wire } from '../harness';
import {
  type BehaviourCase,
  type BehaviourFile,
  CaseFailure,
  dayOf,
  FormatError,
  type Json,
  Matcher,
  parseDuration,
  type Platform,
  stepName,
} from './format';

/**
 * Runs one case of behaviour-cases.json against the real SDK, on the harness
 * the other tests use. The clock and the timers are Jest's: they move only
 * when a step says that time passes.
 */
export async function runCase(file: BehaviourFile, c: BehaviourCase, platform: Platform): Promise<void> {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'], now: Date.UTC(2026, 2, 10, 12) });
  // What the SDK tells the developer about an unreadable choice.
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await new Run(file, c, platform).run();
  } finally {
    warn.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  }
}

/** Requests the SDK makes for itself, checked by `all_requests` or when a case
 *  lists them. */
const isBackground = (send: string) =>
  send === 'GET /api/v1/sdk-config' || send === 'POST /api/v1/device-ping' || send.startsWith('GET /api/v1/resolve/');

type Answer = {
  status?: number;
  body?: Json;
  wire?: string;
  headers?: Record<string, string>;
  delay?: string;
  offline?: boolean;
  checks_clock?: boolean;
};
type Request = { send: string; sent: Sent; at: number };
type Call = { name: string; fails: boolean; done: boolean; error?: unknown };
type StoredFile = { text: string | null; unreadable: boolean; writeFails: boolean };

/** A list something is added to and a case checks bit by bit. */
class Log<T> {
  readonly all: T[] = [];
  private checked = 0;
  get unchecked(): T[] {
    return this.all.slice(this.checked);
  }
  take(): T[] {
    const news = this.unchecked;
    this.checked = this.all.length;
    return news;
  }
}

const show = (r: Request) => `${r.send} ${r.sent.body}`;

class Run {
  private harness!: Harness;
  private sdk!: AdtoSdk;
  private running = false;
  private readonly matcher = new Matcher();
  private readonly phone = new Map<string, StoredFile>();
  private readonly requests = new Log<Request>();
  private calls: Call[] = [];
  private readonly links = new Map<string, Log<AdtoLinkClick>>();
  private readonly installs = new Map<string, Log<AdtoAppInstallResponse>>();
  private readonly returned = new Map<string, AdtoLinkClick | null>();
  private readonly answers = new Map<string, Answer[]>();
  private readonly answered = new Map<string, number>();
  private stores: Json = {};
  private storesDelay = 0;
  private referrerReads = 0;
  private linkTwice = false;
  private serverAhead = 0;
  /** Grows with every piece of work the SDK hands to the phone or the server. */
  private activity = 0;
  private busy = 0;

  constructor(
    private readonly file: BehaviourFile,
    private readonly c: BehaviourCase,
    private readonly platform: Platform,
  ) {}

  async run(): Promise<void> {
    this.newProcess();
    const start = this.c.start ?? {};
    if (start.setup) this.writeFiles(this.file.setups[start.setup]);
    this.writeFiles(start.files ?? {});
    this.setAnswers(start.answers ?? {});
    this.setReferrers(start.referrers ?? this.file.referrers);
    if (start.server_ahead) this.serverAhead = parseDuration(start.server_ahead);
    for (const [i, step] of this.c.steps.entries()) {
      try {
        await this.step(step);
        this.checkCalls();
      } catch (e) {
        if (e instanceof CaseFailure) throw new CaseFailure(`step ${i + 1} (${stepName(step)}): ${e.message}`);
        throw e;
      }
    }
    this.checkDeliveries();
    const left = this.requests.unchecked.filter((r) => !isBackground(r.send));
    if (left.length) throw new CaseFailure(`sent and not expected: ${left.map(show).join('\n  ')}`);
  }

  // ---- the phone and the server ---------------------------------------

  /** The process ends (its timers with it, and the answers still on their way)
   *  and its place is taken by one that has not started. */
  private newProcess(): void {
    // Jest also puts its clock back to the start when it clears the timers.
    const now = Date.now();
    jest.clearAllTimers();
    jest.setSystemTime(now);
    this.running = false;
    this.calls = [];
    this.links.clear();
    this.installs.clear();
    this.referrerReads = 0;
    const h = (this.harness = new Harness());
    h.os = this.platform;
    h.deviceId = 'device-1';
    h.native.getAdReportEndpoints = async () => ({ ...this.c.start?.info_plist });
    h.serverClock = () => Date.now() + this.serverAhead;
    h.answer = (sent) => this.answer(sent);
    h.native.getInstallReferrers = async () => {
      this.referrerReads++;
      const stores = this.stores;
      await this.delay(this.storesDelay);
      return stores;
    };
    const { environment } = h;
    this.linkTwice = false;
    h.environment = () => {
      const env = environment();
      const linking = env.linking!;
      return {
        ...env,
        linking: {
          ...linking,
          addEventListener: (type, handler) => {
            const subscription = linking.addEventListener(type, handler);
            // The system hands the launch link to who listens for links, too.
            if (this.linkTwice && h.initialLink) h.open(h.initialLink);
            return subscription;
          },
        },
      };
    };
    this.sdk = h.sdk({ files: this.stateFiles() });
  }

  private stateFiles(): StateFiles {
    /** Each operation ends in a later turn, as a real one does. */
    const later = async <T>(body: () => T): Promise<T> => {
      this.busy++;
      await turn();
      this.busy--;
      this.activity++;
      return body();
    };
    return {
      read: (name) =>
        later(() => {
          const stored = this.phone.get(name);
          if (stored?.unreadable) throw new Error(`${name} cannot be read`);
          return stored?.text ?? null;
        }),
      write: (name, contents) =>
        later(() => {
          const stored = this.stored(name);
          if (stored.writeFails) return false;
          stored.text = contents;
          stored.unreadable = false;
          return true;
        }),
      remove: (name) =>
        later(() => {
          const stored = this.stored(name);
          const was = stored.text != null;
          stored.text = null;
          stored.unreadable = false;
          return was;
        }),
    };
  }

  private stored(name: string): StoredFile {
    let stored = this.phone.get(name);
    if (!stored) this.phone.set(name, (stored = { text: null, unreadable: false, writeFails: false }));
    return stored;
  }

  private writeFiles(files: Json): void {
    for (const [name, contents] of Object.entries(files) as [string, Json | Json[]][]) {
      const stored = this.stored(name);
      if (!Array.isArray(contents) && '$write_fails' in contents) {
        stored.writeFails = contents.$write_fails as boolean;
      } else if (!Array.isArray(contents) && '$unreadable' in contents) {
        stored.text ??= '';
        stored.unreadable = contents.$unreadable as boolean;
      } else {
        stored.unreadable = false;
        stored.text = Array.isArray(contents)
          ? contents.map((line) => `${JSON.stringify(startValue(line))}\n`).join('')
          : '$text' in contents
            ? (contents.$text as string)
            : JSON.stringify(startValue(contents));
      }
    }
  }

  private setAnswers(changes: Json): void {
    for (const [path, answer] of Object.entries(changes)) {
      this.answered.delete(path);
      if (answer === null) this.answers.delete(path);
      else this.answers.set(path, (Array.isArray(answer) ? answer : [answer]) as Answer[]);
    }
  }

  private setReferrers(referrers: Json): void {
    this.storesDelay = parseDuration((referrers.delay as string) ?? '0s');
    this.stores = Object.fromEntries(
      Object.entries(referrers.stores as Record<string, Json>).map(([store, { install_begin_ts, ...rest }]) => [
        store,
        { ...rest, ...(install_begin_ts == null ? {} : { installBeginTs: install_begin_ts }), attempts: 1, waitMs: 5 },
      ]),
    );
  }

  private delay(ms: number): Promise<void> {
    this.activity++;
    return ms === 0 ? Promise.resolve() : new Promise((done) => setTimeout(done, ms));
  }

  /** The case's answer for [path], else the file's own: the exact path, then a
   *  pattern, then `*`. */
  private answerFor(path: string): Answer {
    const key = keyFor([...this.answers.keys()], path);
    const list = key == null ? undefined : this.answers.get(key);
    if (!list) return this.fileAnswer(path);
    const n = this.answered.get(key!) ?? 0;
    this.answered.set(key!, n + 1);
    return list[Math.min(n, list.length - 1)];
  }

  private fileAnswer(path: string): Answer {
    const key = keyFor(Object.keys(this.file.answers), path);
    if (key == null) throw new FormatError(`no answer for ${path}`);
    return this.file.answers[key] as Answer;
  }

  private async answer(sent: Sent): Promise<{ status: number; body: string; headers?: Record<string, string> }> {
    this.requests.all.push({ send: `${sent.method} ${sent.path}`, sent, at: Date.now() });
    const answer = this.answerFor(sent.path);
    // A request the SDK gave up on ends there, as fetch does.
    await Promise.race([
      this.delay(parseDuration(answer.delay ?? '0s')),
      new Promise((_, reject) => sent.signal?.addEventListener('abort', () => reject(new Error('Aborted')))),
    ]);
    if (answer.offline) throw new TypeError('Network request failed');
    if (answer.checks_clock) {
      const off = (Date.now() + this.serverAhead) / 1000 - Number(sent.headers['x-adto-timestamp']);
      if (Math.abs(off) > 30 * 60) {
        return { status: 401, body: '{"error":{"code":"stale_timestamp","message":"The clock is off","request_id":"r"}}' };
      }
    }
    // An answer that names no body has the file's own for that path.
    const { wire: name, body } = answer.wire || answer.body ? answer : this.fileAnswer(sent.path);
    return { status: answer.status ?? 200, body: name ? wire(name) : JSON.stringify(body ?? null), headers: answer.headers };
  }

  // ---- time ------------------------------------------------------------

  /** Runs what is ready: no time passes. A turn empties the microtask queue,
   *  so after two turns in which nothing was asked of the phone, the server or
   *  a timer, all that is left waits for time. */
  private async settle(): Promise<void> {
    for (let idle = 0; idle < 3; idle++) {
      const before = this.activity;
      const timers = jest.getTimerCount();
      await turn();
      await jest.advanceTimersByTimeAsync(0);
      if (this.busy > 0 || this.activity !== before || jest.getTimerCount() !== timers) idle = -1;
    }
  }

  private async wait(ms: number): Promise<void> {
    let over = false;
    setTimeout(() => (over = true), ms);
    // From timer to timer, so what one starts is done before the next.
    while (!over) {
      await this.settle();
      await jest.advanceTimersToNextTimerAsync();
    }
    await this.settle();
  }

  // ---- steps -----------------------------------------------------------

  private async step(step: Json): Promise<void> {
    const name = stepName(step);
    const value = step[name] as never;
    switch (name) {
      case 'close':
        if (!this.running) throw new FormatError('close: the app is not running');
        this.checkDeliveries();
        this.newProcess();
        break;
      case 'background':
        this.harness.appStateChange('background');
        break;
      case 'foreground':
        this.harness.appStateChange('active');
        break;
      case 'listen':
        for (const [what, as] of Object.entries(value as Record<string, string>)) this.listen(what, as);
        break;
      case 'wait':
        await this.wait(parseDuration(value));
        break;
      case 'answers':
        this.setAnswers(value);
        break;
      case 'referrers':
        this.setReferrers(value);
        break;
      case 'files':
        this.writeFiles(value);
        break;
      case 'together':
        for (const part of value as Json[]) this.callStep(part);
        break;
      case 'expect':
        return this.expect(value);
      default:
        this.callStep(step);
    }
    await this.settle();
  }

  private callStep(step: Json): void {
    const name = stepName(step);
    const { sdk } = this;
    const call = (body: () => Promise<unknown>) => {
      const call: Call = { name, fails: step.fails === true, done: false };
      this.calls.push(call);
      const end = (error?: unknown) => {
        call.done = true;
        call.error = error;
      };
      // A call that throws at once fails as one that rejects.
      new Promise((resolve) => resolve(body())).then(() => end(), end);
    };
    switch (name) {
      case 'launch':
        return this.launch(step.launch as Json, call);
      case 'link':
        return this.harness.open(step.link as string);
      case 'handle_url': {
        const { url, as } = step.handle_url as { url: string; as: string };
        return call(async () => this.returned.set(as, await sdk.handleUrl(url)));
      }
      case 'initial_link': {
        const { as } = step.initial_link as { as: string };
        return call(async () => this.returned.set(as, await sdk.getInitialLink()));
      }
      case 'set_enabled':
        return call(() => sdk.setEnabled(step.set_enabled as boolean));
      case 'identify': {
        const who = step.identify as Record<string, string>;
        return call(() =>
          sdk.identify({
            customerId: who.customer_id,
            name: who.name,
            email: who.email,
            phone: who.phone,
            gender: who.gender as 'female' | 'male' | undefined,
            signInMethod: who.sign_in_method as AdtoSignInMethod | undefined,
          }),
        );
      }
      case 'logout':
        return call(() => sdk.logout());
      case 'track_event': {
        const { name: event, data, times } = step.track_event as { name: string; data?: Json; times?: number };
        for (let i = 0; i < (times ?? 1); i++) call(() => sdk.trackEvent(event, data as never));
        return;
      }
      case 'track_conversion': {
        const what = step.track_conversion as Record<string, string>;
        return call(() =>
          sdk.trackConversion({
            revenue: Number(what.revenue),
            currency: what.currency,
            eventName: what.event_name,
            transactionId: what.transaction_id,
            store: what.store as AdtoStore | undefined,
            transactionType: what.transaction_type as AdtoTransactionType | undefined,
          }),
        );
      }
      case 'flush':
        return call(() => sdk.flush());
    }
    throw new FormatError(`unknown step "${name}"`);
  }

  private launch(how: Json, call: (body: () => Promise<unknown>) => void): void {
    if (this.running) throw new FormatError('launch: the app is already running');
    for (const only of ['background', 'process']) {
      if (only in how) throw new FormatError(`launch.${only}: React Native starts with the app`);
    }
    this.running = true;
    const h = this.harness;
    const link = (how.link as string) ?? null;
    h.initialLink = link;
    if (how.from_recents) h.native.getLaunchInfo = async () => ({ fromHistory: true, hasIntentData: link != null });
    this.linkTwice = how.link_twice === true;
    const { sdk } = this;
    const { api_key: apiKey, base_url: baseUrl, link_root_domain: linkRootDomain } = this.file.config;
    const enabled = (how.config as { enabled?: boolean } | undefined)?.enabled;
    call(() => sdk.initialize({ apiKey, baseUrl, linkRootDomain, ...(enabled == null ? {} : { enabled }) }));
  }

  private listen(what: string, as: string): void {
    if (this.links.has(as) || this.installs.has(as)) throw new FormatError(`listen: "${as}" is already listening`);
    if (what === 'links') {
      const log = new Log<AdtoLinkClick>();
      this.links.set(as, log);
      this.sdk.onLinkClick((click) => log.all.push(click));
    } else {
      const log = new Log<AdtoAppInstallResponse>();
      this.installs.set(as, log);
      this.sdk.onAppInstalled((verdict) => log.all.push(verdict));
    }
  }

  // ---- checks ----------------------------------------------------------

  private same(want: unknown, actual: unknown, at: string, now = Date.now()): void {
    const wrong = this.matcher.difference(want, actual, now, at);
    if (wrong) throw new CaseFailure(wrong);
  }

  private async expect(expect: Json): Promise<void> {
    const log = <T>(logs: Map<string, Log<T>>, as: string) => {
      const found = logs.get(as);
      if (!found) throw new FormatError(`nobody listens as "${as}"`);
      return found;
    };
    for (const [what, value] of Object.entries(expect)) {
      switch (what) {
        case 'requests':
        case 'all_requests':
          this.expectRequests(value as Json[], what === 'all_requests');
          break;
        case 'links':
          for (const [as, clicks] of Object.entries(value as Json)) {
            this.same(clicks, log(this.links, as).take().map(clickJson), `links.${as}`);
          }
          break;
        case 'installs':
          for (const [as, verdicts] of Object.entries(value as Json)) {
            this.same(verdicts, log(this.installs, as).take().map(verdictJson), `installs.${as}`);
          }
          break;
        case 'returned':
          for (const [as, click] of Object.entries(value as Json)) {
            const got = this.returned.get(as);
            if (got === undefined) throw new CaseFailure(`returned.${as}: the call has not returned`);
            this.same(click, got && clickJson(got), `returned.${as}`);
          }
          break;
        case 'enabled': {
          let enabled: boolean | null = null;
          void this.sdk.isEnabled().then((v) => (enabled = v));
          await this.settle();
          this.same(value, enabled, 'enabled');
          break;
        }
        case 'files':
          for (const [name, contents] of Object.entries(value as Record<string, Json | Json[]>)) this.expectFile(name, contents);
          break;
        case 'referrer_reads':
          this.same(value, this.referrerReads, 'referrer_reads');
          break;
        default:
          throw new FormatError(`unknown expectation "${what}"`);
      }
    }
  }

  private expectRequests(expected: Json[], all: boolean): void {
    const listed = new Set(expected.map((e) => e.send as string));
    const sent = this.requests.take().filter((r) => all || !isBackground(r.send) || listed.has(r.send));
    for (const send of new Set([...listed, ...sent.map((r) => r.send)])) {
      const want = expected.filter((e) => e.send === send);
      const got = sent.filter((r) => r.send === send);
      if (want.length !== got.length) {
        throw new CaseFailure([`${send}: ${got.length} sent, expected ${want.length}`, ...got.map(show)].join('\n  '));
      }
      for (const [i, { sent: request, at }] of got.entries()) {
        const name = got.length === 1 ? send : `${send} no. ${i + 1}`;
        if (want[i].body) this.same(want[i].body, request.body ? JSON.parse(request.body) : null, `${name} body`, at);
        if (want[i].headers) this.same(want[i].headers, request.headers, `${name} headers`, at);
      }
    }
  }

  private expectFile(name: string, want: Json | Json[]): void {
    const text = this.phone.get(name)?.text ?? null;
    if (Array.isArray(want)) {
      const lines = (text ?? '').split('\n').filter((line) => line !== '');
      return this.same(
        want,
        lines.map((line) => JSON.parse(line)),
        name,
      );
    }
    if ('$absent' in want) {
      if (text != null) throw new CaseFailure(`${name} is there: ${text}`);
      return;
    }
    if ('$text' in want) return this.same(want.$text, text, name);
    if (text == null) throw new CaseFailure(`${name} is not there`);
    let contents: unknown;
    try {
      contents = JSON.parse(text);
    } catch {
      throw new CaseFailure(`${name} is not JSON: ${text}`);
    }
    this.same(want, contents, name);
  }

  /** A call that failed though the case does not say so, or did not though it
   *  does. */
  private checkCalls(): void {
    for (const { name, fails, error } of this.calls) {
      if (!fails && error !== undefined) throw new CaseFailure(`${name} failed: ${String(error)}`);
      if (fails && error === undefined) throw new CaseFailure(`${name} did not fail`);
    }
    this.calls = this.calls.filter((call) => !call.done);
  }

  private checkDeliveries(): void {
    for (const [as, log] of [...this.links, ...this.installs]) {
      if (log.unchecked.length) {
        throw new CaseFailure(`delivered to "${as}" and not expected: ${JSON.stringify(log.unchecked)}`);
      }
    }
  }
}

/** One turn of the real event loop; the microtasks before it are done. */
const turn = () => new Promise<void>((done) => setImmediate(done));

function keyFor(keys: string[], path: string): string | undefined {
  const parts = path.split('/');
  const fits = (key: string) => {
    const pattern = key.split('/');
    return pattern.length === parts.length && pattern.every((p, i) => p === '*' || p === parts[i]);
  };
  return keys.find((k) => k === path) ?? keys.find((k) => k !== '*' && fits(k)) ?? keys.find((k) => k === '*');
}

function startValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(startValue);
  if (typeof value !== 'object' || value === null) return value;
  const { $time, $day } = value as { $time?: string; $day?: string };
  if ($time) return new Date(Date.now() + parseDuration($time)).toISOString();
  if ($day) return dayOf(Date.now() + parseDuration($day));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, startValue(v)]));
}

const clickJson = (c: AdtoLinkClick): Json => ({
  url: c.originalUrl,
  slug: c.slug,
  username: c.username,
  in_app: c.inApp,
  resolved: c.linkResolution != null,
});

const verdictJson = (v: AdtoAppInstallResponse): Json => ({ matched: v.matched, install_id: v.installId, claim: v.claim });
