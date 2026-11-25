import type { AdtoError } from '../errors';
import type { ParsedUri } from '../internal/uri';
import { parseUri, queryPairs } from '../internal/uri';
import { isObject, type Json, nonEmpty } from './json';
import type { AdtoLinkResolution } from './links';

/**
 * The `adto_*` values of a click: per-share overrides on an AdTo link
 * (`?adto_campaign=spring&adto_deeplink=products/42`). After a deferred install
 * the server returns them on the verdict; on a warm open they are read from
 * the opened URL. `query` holds the URL's other parameters, the data a share adds.
 */
export type AdtoClickParams = {
  /** `adto_deeplink`: the in-app route (`products/42`). On a warm open, the
   *  raw value as it appeared in the URL. */
  deepLink: string | null;
  label: string | null;
  campaign: string | null;
  adgroup: string | null;
  creative: string | null;
  tracker: string | null;
  /**
   * The tapped URL's own query parameters (`?product=camera&ref=u_1` gives
   * `{ product: 'camera', ref: 'u_1' }`): data a share adds to a link, which
   * survives the install. Without the `adto_*` and `utm_*` keys and AdTo's own
   * markers (`_ch`, `_ipad`, `_ref`); a repeated key at its first valid value; at
   * most 20 keys and 2 KB, a key over 64 or a value over 256 characters (or
   * one with a control character) left out. Null when none is left. On a warm
   * open it is read from the opened URL with the rules the server applies to
   * a tap. Links should not carry personal data.
   */
  query: Readonly<Record<string, string>> | null;
};

/** The server's shape (`click_params` on the verdict). */
export function parseClickParams(j: Json): AdtoClickParams {
  return {
    deepLink: typeof j.deep_link === 'string' ? j.deep_link : null,
    label: typeof j.label === 'string' ? j.label : null,
    campaign: typeof j.campaign === 'string' ? j.campaign : null,
    adgroup: typeof j.adgroup === 'string' ? j.adgroup : null,
    creative: typeof j.creative === 'string' ? j.creative : null,
    tracker: typeof j.tracker === 'string' ? j.tracker : null,
    query: stringMap(j.query),
  };
}

/** The string values of a JSON object; null when it has none. */
function stringMap(v: unknown): Record<string, string> | null {
  if (!isObject(v)) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(v)) if (typeof value === 'string') out[key] = value;
  return Object.keys(out).length ? out : null;
}

const MAX_QUERY_KEYS = 20;
const MAX_QUERY_KEY = 64;
const MAX_QUERY_VALUE = 256;
const MAX_QUERY_BYTES = 2048;
const CONTROL = /[\u0000-\u001f\u007f]/;
const ENGINE_QUERY_KEYS = new Set(['_ch', '_ipad', '_ref']);

/** The server's reading of a tap's own parameters (`readTapQuery`), so a warm
 *  open and a deferred install give the app the same map. It walks the pairs
 *  in URL order, as `URLSearchParams` does: a key is taken at its first valid
 *  value, and the limits fall on the pairs as written. */
function tapQuery(uri: ParsedUri): Record<string, string> | null {
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  let bytes = 2; // {}
  for (const [key, value] of queryPairs(uri.query)) {
    if (seen.size >= MAX_QUERY_KEYS) break;
    const k = key.toLowerCase();
    if (!key || k.startsWith('adto_') || k.startsWith('utm_') || ENGINE_QUERY_KEYS.has(k) || seen.has(key)) continue;
    if (key.length > MAX_QUERY_KEY || value.length > MAX_QUERY_VALUE || CONTROL.test(key) || CONTROL.test(value)) continue;
    const size = JSON.stringify(key).length + JSON.stringify(value).length + (seen.size ? 2 : 1);
    if (bytes + size > MAX_QUERY_BYTES) break;
    out[key] = value;
    seen.add(key);
    bytes += size;
  }
  return seen.size ? out : null;
}

export function clickParamsToJson(p: AdtoClickParams): Json {
  return {
    deep_link: p.deepLink,
    label: p.label,
    campaign: p.campaign,
    adgroup: p.adgroup,
    creative: p.creative,
    tracker: p.tracker,
    query: p.query,
  };
}

/** The `adto_*` values and the own parameters (`query`) of an opened URL; null when it has neither. */
export function clickParamsFromUri(uri: ParsedUri): AdtoClickParams | null {
  const q = (key: string): string | null => {
    const v = uri.queryParameters[`adto_${key}`]?.trim();
    return v ? v : null;
  };
  const p: AdtoClickParams = {
    deepLink: q('deeplink'),
    label: q('label'),
    campaign: q('campaign'),
    adgroup: q('adgroup'),
    creative: q('creative'),
    tracker: q('tracker'),
    query: tapQuery(uri),
  };
  return Object.values(p).some((v) => v != null) ? p : null;
}

/** An AdTo link that opened the app (or that the app passed to `handleUrl`). */
export type AdtoLinkClick = {
  /** The URL that opened the app ('unknown' when the platform reported an error). */
  originalUrl: string;
  slug: string;
  username: string;
  receivedAt: Date;
  /** Why the link could not be processed, if it could not. */
  error: AdtoError | null;
  /** The link as the server describes it, when it resolved. */
  linkResolution: AdtoLinkResolution | null;
  /** Tapped inside the app and passed to `handleUrl`. */
  inApp: boolean;
  /** The `adto_*` values and the own parameters (`query`) of `originalUrl`, or null. */
  clickParams: AdtoClickParams | null;
  /** Every query parameter of `originalUrl` (the app reads its own keys here). */
  queryParameters: Readonly<Record<string, string>>;
};

export function makeLinkClick(input: {
  originalUrl: string;
  slug: string;
  username: string;
  receivedAt?: Date;
  error?: AdtoError | null;
  linkResolution?: AdtoLinkResolution | null;
  inApp?: boolean;
}): AdtoLinkClick {
  const uri = parseUri(input.originalUrl);
  return {
    originalUrl: input.originalUrl,
    slug: input.slug,
    username: input.username,
    receivedAt: input.receivedAt ?? new Date(),
    error: input.error ?? null,
    linkResolution: input.linkResolution ?? null,
    inApp: input.inApp ?? false,
    clickParams: uri ? clickParamsFromUri(uri) : null,
    queryParameters: uri ? { ...uri.queryParameters } : {},
  };
}

/** Whether the click resolved with no error. */
export const isResolved = (click: AdtoLinkClick): boolean => click.linkResolution != null && click.error == null;

export { nonEmpty };
