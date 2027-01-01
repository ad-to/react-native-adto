import * as fs from 'fs';
import * as path from 'path';

/**
 * Reading, checking and comparing behaviour-cases.json (README.md beside this
 * file). No SDK code here: the runner drives the SDK.
 */
export type Json = Record<string, unknown>;
export type Platform = 'android' | 'ios';

/** A case that is written wrong: a name the format does not have, or a value
 *  of the wrong kind. Never skipped. */
export class FormatError extends Error {
  override name = 'FormatError';
}

/** What a case expected and did not get. */
export class CaseFailure extends Error {
  override name = 'CaseFailure';
}

export type Start = {
  setup?: string;
  files?: Json;
  answers?: Json;
  referrers?: Json;
  server_ahead?: string;
  info_plist?: Record<string, string>;
};
export type BehaviourCase = {
  id: string;
  topic: string;
  about: string;
  source: string[];
  platforms?: Platform[];
  native_only?: string;
  start?: Start;
  steps: Json[];
};
export type BehaviourFile = {
  format: number;
  config: { api_key: string; base_url: string; link_root_domain: string };
  setups: Record<string, Json>;
  answers: Json;
  referrers: Json;
  cases: BehaviourCase[];
};

export function readBehaviourFile(): BehaviourFile {
  return checkFile(JSON.parse(fs.readFileSync(path.join(__dirname, 'behaviour-cases.json'), 'utf8')));
}

export const platformsOf = (c: BehaviourCase): Platform[] => c.platforms ?? ['android', 'ios'];

// ---- the names the format has ----------------------------------------

type Check = (value: unknown, at: string) => void;

const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function bad(at: string, what: string): never {
  throw new FormatError(`${at}: ${what}`);
}

const string: Check = (v, at) => void (typeof v === 'string' && v !== '' ? 0 : bad(at, 'not a text'));
const bool: Check = (v, at) => void (typeof v === 'boolean' ? 0 : bad(at, 'not true or false'));
const int: Check = (v, at) => void (Number.isInteger(v) ? 0 : bad(at, 'not a whole number'));
const any: Check = () => {};
const offset: Check = (v, at) => {
  string(v, at);
  parseDuration(v as string);
};
const duration: Check = (v, at) => {
  offset(v, at);
  if (parseDuration(v as string) < 0) bad(at, 'time goes forward');
};
const oneOf =
  (...names: string[]): Check =>
  (v, at) =>
    void (names.includes(v as string) ? 0 : bad(at, `"${String(v)}" is none of ${names.join(', ')}`));
const list =
  (item: Check): Check =>
  (v, at) => {
    if (!Array.isArray(v)) bad(at, 'not a list');
    v.forEach((x, i) => item(x, `${at}[${i}]`));
  };
/** Any names, each value checked by [item]. */
const map =
  (item: Check): Check =>
  (v, at) => {
    if (!isJson(v)) bad(at, 'not an object');
    for (const [k, x] of Object.entries(v)) item(x, `${at}.${k}`);
  };
/** Only the names in [fields]; those in [need] must be there. */
const object =
  (fields: Record<string, Check>, need: string[] = []): Check =>
  (v, at) => {
    if (!isJson(v)) bad(at, 'not an object');
    for (const [k, x] of Object.entries(v)) {
      if (!Object.hasOwn(fields, k)) bad(at, `unknown name "${k}"`);
      fields[k](x, `${at}.${k}`);
    }
    for (const name of need) if (!Object.hasOwn(v, name)) bad(at, `"${name}" is missing`);
  };
const none = object({});

/** The name of the matcher [v] is, or null for a plain object. */
function matcherOf(v: Json, at: string): string | null {
  const name = Object.keys(v).find((k) => k.startsWith('$'));
  if (name == null) return null;
  if (Object.keys(v).length !== 1) bad(at, 'a matcher stands alone');
  return name;
}

const matchers: Record<string, Check> = {
  $absent: (v, at) => void (v === true ? 0 : bad(at, '$absent takes true')),
  $present: (v, at) => void (v === true ? 0 : bad(at, '$present takes true')),
  $save: string,
  $same: string,
  $time: offset,
  $day: offset,
  $count: int,
  $not: any,
};

/** A value with matchers anywhere in it. */
const expected: Check = (v, at) => {
  if (Array.isArray(v)) return list(expected)(v, at);
  if (!isJson(v)) return;
  const name = matcherOf(v, at);
  if (name == null) return map(expected)(v, at);
  if (!Object.hasOwn(matchers, name)) bad(at, `unknown matcher ${name}`);
  matchers[name](v[name], at);
};

/** The contents of a file: an object, a list of JSON lines, or one of [special]. */
const fileContents =
  (special: string[], inner: Check): Check =>
  (v, at) => {
    if (Array.isArray(v)) return list(inner)(v, at);
    if (!isJson(v)) bad(at, 'not an object or a list');
    const name = matcherOf(v, at);
    if (name == null) return map(inner)(v, at);
    if (!special.includes(name)) bad(at, `unknown file contents ${name}`);
    if (name !== '$text') return bool(v[name], at);
    if (typeof v[name] !== 'string') bad(at, '$text takes a text');
  };

/** A value written to a file at the start: only times are computed. */
const startValue: Check = (v, at) => {
  if (Array.isArray(v)) return list(startValue)(v, at);
  if (!isJson(v)) return;
  const name = matcherOf(v, at);
  if (name == null) return map(startValue)(v, at);
  if (name !== '$time' && name !== '$day') bad(at, `unknown value ${name}`);
  offset(v[name], at);
};

const files = map(fileContents(['$text', '$unreadable', '$write_fails'], startValue));
const answerFields = object({
  status: int,
  body: map(any),
  wire: string,
  headers: map(string),
  delay: duration,
  offline: bool,
  checks_clock: bool,
});
const answer: Check = (v, at) => (Array.isArray(v) ? list(answerFields) : answerFields)(v, at);
const answers = map(answer);
const store = object({ status: string, referrer: string, install_begin_ts: int, installer: bool }, ['status']);
const referrers = object(
  {
    delay: duration,
    stores: object({ google_play: store, huawei: store, samsung: store, xiaomi: store, vivo: store }),
  },
  ['stores'],
);
const infoPlist = object({ NSAdvertisingAttributionReportEndpoint: string, AttributionCopyEndpoint: string });
const click = object({ url: string, slug: string, username: string, in_app: bool, resolved: bool });
const requests = list(
  object(
    {
      send: (v, at) => {
        string(v, at);
        if (!/^(GET|POST|PUT|DELETE) \/\S+$/.test(v as string)) bad(at, 'not "METHOD /path"');
      },
      body: expected,
      headers: expected,
    },
    ['send'],
  ),
);
const expect_ = object({
  requests,
  all_requests: requests,
  links: map(list(click)),
  installs: map(list(object({ matched: bool, install_id: string, claim: string }))),
  returned: map((v, at) => (v === null ? undefined : click(v, at))),
  enabled: bool,
  files: map(fileContents(['$text', '$absent'], expected)),
  referrer_reads: int,
});

const steps: Record<string, Check> = {
  launch: object({
    config: object({ enabled: bool }),
    link: string,
    link_twice: bool,
    from_recents: bool,
    background: bool,
    process: oneOf('other'),
  }),
  close: none,
  background: none,
  foreground: none,
  link: string,
  handle_url: object({ url: string, as: string }, ['url', 'as']),
  initial_link: object({ as: string }, ['as']),
  listen: object({ links: string, installs: string }),
  set_enabled: bool,
  identify: object(
    {
      customer_id: string,
      name: string,
      email: string,
      phone: string,
      gender: oneOf('female', 'male'),
      sign_in_method: string,
    },
    ['customer_id'],
  ),
  logout: none,
  track_event: object({ name: string, data: map(any), times: int }, ['name']),
  track_conversion: object(
    {
      revenue: (v, at) => void (typeof v === 'number' || v === 'NaN' ? 0 : bad(at, 'not a number or "NaN"')),
      currency: string,
      event_name: string,
      transaction_id: string,
      store: oneOf('app_store', 'play'),
      transaction_type: oneOf('purchase', 'refund', 'cancel'),
    },
    ['revenue'],
  ),
  flush: none,
  wait: duration,
  // A step can also take an answer back (null).
  answers: map((v, at) => (v === null ? undefined : answer(v, at))),
  referrers,
  files,
  together: (v, at) => {
    list(step)(v, at);
    (v as Json[]).forEach((s, i) => oneOf(...together)(stepName(s), `${at}[${i}]`));
  },
  expect: expect_,
};

/** The steps that can share a turn: calls, and links that arrive. */
const together = ['launch', 'link', 'handle_url', 'set_enabled', 'identify', 'logout', 'track_event', 'track_conversion', 'flush'];

/** The steps that can carry `"fails": true`. */
const canFail = ['launch', 'set_enabled'];

/** The one name of [step] that says what it does. */
export function stepName(s: Json): string {
  return Object.keys(s).find((k) => k !== 'fails') ?? bad('step', 'a step without a name');
}

function step(v: unknown, at: string): void {
  if (!isJson(v)) bad(at, 'not an object');
  const name = stepName(v);
  if (!Object.hasOwn(steps, name)) bad(at, `unknown step "${name}"`);
  for (const other of Object.keys(v)) {
    if (other === name) continue;
    if (other !== 'fails' || !canFail.includes(name)) bad(at, `unknown name "${other}" beside "${name}"`);
    bool(v[other], `${at}.${other}`);
  }
  steps[name](v[name], `${at}.${name}`);
}

/** The whole file, each case and step of it, also of cases that do not run. */
export function checkFile(json: unknown): BehaviourFile {
  if (!isJson(json) || json.format !== 1) bad('format', 'this runner reads format 1');
  const setups = isJson(json.setups) ? Object.keys(json.setups) : [];
  object(
    {
      format: int,
      about: string,
      config: object({ api_key: string, base_url: string, link_root_domain: string }, ['api_key', 'base_url', 'link_root_domain']),
      setups: map(files),
      answers,
      referrers,
      cases: list((v, at) =>
        object(
          {
            id: string,
            topic: string,
            about: string,
            source: list(string),
            platforms: list(oneOf('android', 'ios')),
            native_only: string,
            start: object({ setup: oneOf(...setups), files, answers, referrers, server_ahead: offset, info_plist: infoPlist }),
            steps: list(step),
          },
          ['id', 'topic', 'about', 'source', 'steps'],
        )(v, isJson(v) && typeof v.id === 'string' ? v.id : at),
      ),
    },
    ['format', 'config', 'setups', 'answers', 'referrers', 'cases'],
  )(json, 'file');
  const file = json as unknown as BehaviourFile;
  const ids = new Set<string>();
  for (const c of file.cases) {
    if (ids.has(c.id)) bad(c.id, 'used twice');
    ids.add(c.id);
  }
  return file;
}

// ---- time ------------------------------------------------------------

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** `90s`, `-7d`, `1500ms`, in milliseconds. */
export function parseDuration(text: string): number {
  const m = /^(-?\d+)(ms|s|m|h|d)$/.exec(text);
  if (!m) throw new FormatError(`"${text}" is not a time such as 30s or -7d`);
  return Number(m[1]) * UNITS[m[2]];
}

export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

// ---- comparing -------------------------------------------------------

/** How far a time may be from the expected one. */
const SLACK_MS = 2000;

/** Compares what a case expects with what happened; remembers `$save`. */
export class Matcher {
  private readonly saved = new Map<string, unknown>();

  /** Null when [actual] is as [want] says, else what is wrong. [now] is the
   *  moment `$time` and `$day` count from. */
  difference(want: unknown, actual: unknown, now: number, at: string): string | null {
    const shown = JSON.stringify(actual);
    if (Array.isArray(want)) {
      if (!Array.isArray(actual)) return `${at} is ${shown}, no list`;
      if (actual.length !== want.length) return `${at} has ${actual.length} entries, expected ${want.length}: ${shown}`;
      for (let i = 0; i < want.length; i++) {
        const wrong = this.difference(want[i], actual[i], now, `${at}[${i}]`);
        if (wrong) return wrong;
      }
      return null;
    }
    if (!isJson(want)) return want === actual ? null : `${at} is ${shown}, expected ${JSON.stringify(want)}`;
    const matcher = matcherOf(want, at);
    if (matcher != null) return this.match(matcher, want[matcher], actual, now, at);
    if (!isJson(actual)) return `${at} is ${shown}, no object`;
    for (const [k, value] of Object.entries(want)) {
      const has = Object.hasOwn(actual, k);
      if (isJson(value) && '$absent' in value) {
        if (has) return `${at}.${k} is ${JSON.stringify(actual[k])}, expected none`;
        continue;
      }
      if (!has) return `${at}.${k} is missing`;
      const wrong = this.difference(value, actual[k], now, `${at}.${k}`);
      if (wrong) return wrong;
    }
    return null;
  }

  private match(matcher: string, value: unknown, actual: unknown, now: number, at: string): string | null {
    const shown = JSON.stringify(actual);
    switch (matcher) {
      case '$present':
        return actual == null ? `${at} is null` : null;
      case '$save':
        if (actual == null) return `${at} is null`;
        this.saved.set(value as string, actual);
        return null;
      case '$same': {
        if (!this.saved.has(value as string)) throw new FormatError(`${at}: nothing was saved as "${String(value)}"`);
        const before = this.saved.get(value as string);
        return actual === before ? null : `${at} is ${shown}, expected the same as before: ${JSON.stringify(before)}`;
      }
      case '$not':
        return actual === value ? `${at} is ${shown}` : null;
      case '$count': {
        const n = Array.isArray(actual) ? actual.length : null;
        return n === value ? null : `${at} has ${n} entries, expected ${String(value)}`;
      }
      case '$day': {
        const day = dayOf(now + parseDuration(value as string));
        return actual === day ? null : `${at} is ${shown}, not ${day}`;
      }
      case '$time': {
        // An ISO text, or seconds since 1970 as the signature header has them.
        const time = typeof actual !== 'string' ? NaN : /^\d+$/.test(actual) ? Number(actual) * 1000 : Date.parse(actual);
        if (Number.isNaN(time)) return `${at} is ${shown}, no time`;
        const off = time - now - parseDuration(value as string);
        return Math.abs(off) <= SLACK_MS ? null : `${at} is ${shown}, ${Math.trunc(off / 1000)} s from the expected ${String(value)}`;
      }
    }
    throw new FormatError(`${at}: unknown matcher ${matcher}`);
  }
}
