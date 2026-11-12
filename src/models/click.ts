import type { AdtoError } from '../errors';
import type { ParsedUri } from '../internal/uri';
import { parseUri } from '../internal/uri';
import { type Json, nonEmpty } from './json';
import type { AdtoLinkResolution } from './links';

/**
 * The `adto_*` values of a click: per-share overrides on an AdTo link
 * (`?adto_campaign=spring&adto_deeplink=products/42`). After a deferred install
 * the server returns them on the verdict; on a warm open they are read from
 * the opened URL.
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
  };
}

export function clickParamsToJson(p: AdtoClickParams): Json {
  return { deep_link: p.deepLink, label: p.label, campaign: p.campaign, adgroup: p.adgroup, creative: p.creative, tracker: p.tracker };
}

/** The `adto_*` values of an opened URL; null when it has none. */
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
  /** The `adto_*` values of `originalUrl`, or null. */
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
