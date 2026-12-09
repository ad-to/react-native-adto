import { bool, date, int, isObject, type Json, obj, req, reqDate, str, strings } from './json';

/** A routing rule of a link: who it applies to and where it sends them. */
export type AdtoRoutingRule = {
  name: string | null;
  countries: string[] | null;
  languages: string[] | null;
  /** A/B share of taps, 1–100. */
  percent: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  target: string | null;
  /** Where an iPhone or iPad without the app goes on a tap this rule matches
   *  (null: the link's own `iosRedirectUrl`). */
  iosRedirectUrl: string | null;
  /** Where an Android phone without the app goes on a tap this rule matches
   *  (null: the link's own `androidRedirectUrl`). */
  androidRedirectUrl: string | null;
  /** @deprecated Always null: the server answers with `iosRedirectUrl` and
   *  `androidRedirectUrl`, also for a rule it stored with one URL for both. */
  redirectUrl: string | null;
  fallbackUrl: string | null;
  iosDeepLinkPath: string | null;
  androidDeepLinkPath: string | null;
};

export function parseRoutingRule(j: Json): AdtoRoutingRule {
  return {
    name: str(j, 'name'),
    countries: strings(j, 'countries'),
    languages: strings(j, 'languages'),
    percent: int(j, 'percent'),
    startsAt: date(j, 'starts_at'),
    endsAt: date(j, 'ends_at'),
    target: str(j, 'target'),
    iosRedirectUrl: str(j, 'ios_redirect_url'),
    androidRedirectUrl: str(j, 'android_redirect_url'),
    redirectUrl: str(j, 'redirect_url'),
    fallbackUrl: str(j, 'fallback_url'),
    iosDeepLinkPath: str(j, 'ios_deep_link_path'),
    androidDeepLinkPath: str(j, 'android_deep_link_path'),
  };
}

/** A permanent link (`/api/v1/links`). */
export type AdtoLink = {
  id: string;
  slug: string;
  /** Null when the link follows its app's fallback URL. */
  target: string | null;
  url: string;
  appId: string | null;
  clickCount: number;
  createdAt: Date;
  updatedAt: Date | null;
  metadata: Json | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImageUrl: string | null;
  iosDeepLinkPath: string | null;
  androidDeepLinkPath: string | null;
  /** Where an iPhone or iPad without the app goes (null: the App Store). */
  iosRedirectUrl: string | null;
  /** Where an Android phone without the app goes (null: the Play Store). */
  androidRedirectUrl: string | null;
  /** @deprecated Always null: the server answers with `iosRedirectUrl` and
   *  `androidRedirectUrl` and keeps this key, empty, for older apps. */
  redirectUrl: string | null;
  fallbackUrl: string | null;
  label: string | null;
  campaign: string | null;
  adgroup: string | null;
  creative: string | null;
  /** The customer a referral link belongs to. */
  referrerCustomerId: string | null;
  /** null follows the app's setting. */
  iosTapToStore: boolean | null;
  mobileInterstitial: boolean | null;
  appendClickId: boolean | null;
  /** Whether a tap's own query parameters (a share-time ref, an item id,
   *  utm_*) are copied onto the link's web destinations; null is off (or the
   *  template's value). */
  forwardQuery: boolean | null;
  /** Where the link was made: 'dashboard', 'api' (an account key), 'sdk' (an
   *  SDK key) or 'mcp' (the MCP server); null for an older link whose origin
   *  is unknown. */
  createdVia: string | null;
  routingRules: AdtoRoutingRule[] | null;
  templateId: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  externalId: string | null;
  expiresAt: Date | null;
  expiredUrl: string | null;
  disabledAt: Date | null;
  disabledReason: string | null;
  archivedAt: Date | null;
  deletedAt: Date | null;
};

export function parseLink(j: Json): AdtoLink {
  const rules = Array.isArray(j.routing_rules) ? (j.routing_rules as unknown[]).filter(isObject).map(parseRoutingRule) : null;
  return {
    id: str(j, 'id') ?? '',
    slug: req(j, 'slug'),
    target: str(j, 'target'),
    url: req(j, 'url'),
    appId: str(j, 'app_id'),
    clickCount: int(j, 'click_count') ?? 0,
    createdAt: reqDate(j, 'created_at'),
    updatedAt: date(j, 'updated_at'),
    metadata: obj(j, 'metadata'),
    ogTitle: str(j, 'og_title'),
    ogDescription: str(j, 'og_description'),
    ogImageUrl: str(j, 'og_image_url'),
    iosDeepLinkPath: str(j, 'ios_deep_link_path'),
    androidDeepLinkPath: str(j, 'android_deep_link_path'),
    iosRedirectUrl: str(j, 'ios_redirect_url'),
    androidRedirectUrl: str(j, 'android_redirect_url'),
    redirectUrl: str(j, 'redirect_url'),
    fallbackUrl: str(j, 'fallback_url'),
    label: str(j, 'label'),
    campaign: str(j, 'campaign'),
    adgroup: str(j, 'adgroup'),
    creative: str(j, 'creative'),
    referrerCustomerId: str(j, 'referrer_customer_id'),
    iosTapToStore: bool(j, 'ios_tap_to_store'),
    mobileInterstitial: bool(j, 'mobile_interstitial'),
    appendClickId: bool(j, 'append_click_id'),
    forwardQuery: bool(j, 'forward_query'),
    createdVia: str(j, 'created_via'),
    routingRules: rules,
    templateId: str(j, 'template_id'),
    utmSource: str(j, 'utm_source'),
    utmMedium: str(j, 'utm_medium'),
    utmCampaign: str(j, 'utm_campaign'),
    utmTerm: str(j, 'utm_term'),
    utmContent: str(j, 'utm_content'),
    externalId: str(j, 'external_id'),
    expiresAt: date(j, 'expires_at'),
    expiredUrl: str(j, 'expired_url'),
    disabledAt: date(j, 'disabled_at'),
    disabledReason: str(j, 'disabled_reason'),
    archivedAt: date(j, 'archived_at'),
    deletedAt: date(j, 'deleted_at'),
  };
}

/** One page of `getLinks`, newest first. */
export type AdtoLinkPage = {
  links: AdtoLink[];
  /** Pass to `getLinks({ cursor })` for the next page; null on the last one. */
  nextCursor: string | null;
  hasMore: boolean;
};

export function parseLinkPage(j: Json): AdtoLinkPage {
  const data = Array.isArray(j.data) ? (j.data as unknown[]).filter(isObject).map(parseLink) : [];
  const nextCursor = str(j, 'next_cursor');
  return { links: data, nextCursor, hasMore: nextCursor != null };
}

/** A temporary link (`/api/v1/temp-links`). */
export type AdtoTempLink = {
  id: string;
  slug: string;
  target: string | null;
  url: string;
  expiresAt: Date;
  createdAt: Date;
  ttlSeconds: number | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImageUrl: string | null;
  /** Where taps go once it expired. */
  expiredUrl: string | null;
  disabledAt: Date | null;
  disabledReason: string | null;
  archivedAt: Date | null;
  deletedAt: Date | null;
};

export function parseTempLink(j: Json): AdtoTempLink {
  return {
    id: str(j, 'id') ?? '',
    slug: req(j, 'slug'),
    target: str(j, 'target'),
    url: req(j, 'url'),
    expiresAt: reqDate(j, 'expires_at'),
    createdAt: reqDate(j, 'created_at'),
    ttlSeconds: int(j, 'ttl_seconds'),
    ogTitle: str(j, 'og_title'),
    ogDescription: str(j, 'og_description'),
    ogImageUrl: str(j, 'og_image_url'),
    expiredUrl: str(j, 'expired_url'),
    disabledAt: date(j, 'disabled_at'),
    disabledReason: str(j, 'disabled_reason'),
    archivedAt: date(j, 'archived_at'),
    deletedAt: date(j, 'deleted_at'),
  };
}

/** A link as the public resolve route describes it. */
export type AdtoLinkResolution = {
  id: string;
  slug: string;
  target: string | null;
  url: string;
  /** 'permanent' | 'temporary' */
  type: string;
  createdAt: Date;
  clickCount: number | null;
  expiresAt: Date | null;
  ttlSeconds: number | null;
  metadata: Json | null;
  iosDeepLinkPath: string | null;
  androidDeepLinkPath: string | null;
};

export function parseLinkResolution(j: Json): AdtoLinkResolution {
  return {
    id: req(j, 'id'),
    slug: req(j, 'slug'),
    target: str(j, 'target'),
    url: req(j, 'url'),
    type: req(j, 'type'),
    createdAt: reqDate(j, 'created_at'),
    clickCount: int(j, 'click_count'),
    expiresAt: date(j, 'expires_at'),
    ttlSeconds: int(j, 'ttl_seconds'),
    metadata: obj(j, 'metadata'),
    iosDeepLinkPath: str(j, 'ios_deep_link_path'),
    androidDeepLinkPath: str(j, 'android_deep_link_path'),
  };
}
