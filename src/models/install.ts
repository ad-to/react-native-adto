import { type DectogClickParams, clickParamsToJson, parseClickParams } from './click';
import { bool, date, int, isObject, type Json, obj, req, reqDate, str } from './json';

/** The DecTog link that last opened the installed app. */
export type DectogAppOpen = { username: string; slug: string; clickId: string | null; openedAt: Date };

export function parseAppOpen(j: Json): DectogAppOpen {
  return { username: req(j, 'username'), slug: req(j, 'slug'), clickId: str(j, 'click_id'), openedAt: date(j, 'opened_at') ?? new Date(0) };
}

/** The credited permanent link, as the verdict describes it. */
export type DectogAppInstallLink = {
  slug: string;
  target: string | null;
  url: string;
  createdAt: Date;
  metadata: Json | null;
  /** The customer who referred this install: the id passed to `createReferralLink` for a referral
   *  link (read from the link, so nothing in the tapped URL can change it), else the tap's
   *  `dec_referrer` URL parameter, else null. Use it for screens such as "Invited by …"; grant
   *  rewards from the `referral.converted` webhook. */
  referrerCustomerId: string | null;
};

export function parseAppInstallLink(j: Json): DectogAppInstallLink {
  return {
    slug: req(j, 'slug'),
    target: str(j, 'target'),
    url: req(j, 'url'),
    createdAt: reqDate(j, 'created_at'),
    metadata: obj(j, 'metadata'),
    referrerCustomerId: str(j, 'referrer_customer_id'),
  };
}

/** Where to route a user the probabilistic match did not credit (medium confidence). */
export type DectogDeferredRoute = {
  username: string | null;
  slug: string | null;
  deepLink: string | null;
  clickParams: DectogClickParams | null;
  confidence: string | null;
  clickedAt: Date | null;
};

export function parseDeferredRoute(j: Json): DectogDeferredRoute {
  const params = obj(j, 'click_params');
  return {
    username: str(j, 'username'),
    slug: str(j, 'slug'),
    deepLink: str(j, 'deep_link'),
    clickParams: params ? parseClickParams(params) : null,
    confidence: str(j, 'confidence'),
    clickedAt: date(j, 'clicked_at'),
  };
}

/** Apple Search Ads, as Apple's attribution API answered for the install. */
export type DectogAppleSearchAds = {
  /** 'pending' until Apple answers, then 'resolved', 'failed', … */
  status: string;
  attribution: boolean | null;
  resolvedAt: Date | null;
  orgId: number | null;
  campaignId: number | null;
  adGroupId: number | null;
  keywordId: number | null;
  adId: number | null;
  conversionType: string | null;
  claimType: string | null;
  clickDate: string | null;
  impressionDate: string | null;
  countryOrRegion: string | null;
  supplyPlacement: string | null;
};

export function parseAppleSearchAds(j: Json): DectogAppleSearchAds {
  const s = (k: string) => {
    const v = str(j, k);
    return v ? v : null;
  };
  return {
    status: str(j, 'status') ?? 'pending',
    attribution: bool(j, 'attribution'),
    resolvedAt: date(j, 'resolved_at'),
    orgId: int(j, 'org_id'),
    campaignId: int(j, 'campaign_id'),
    adGroupId: int(j, 'ad_group_id'),
    keywordId: int(j, 'keyword_id'),
    adId: int(j, 'ad_id'),
    conversionType: s('conversion_type'),
    claimType: s('claim_type'),
    clickDate: s('click_date'),
    impressionDate: s('impression_date'),
    countryOrRegion: s('country_or_region'),
    supplyPlacement: s('supply_placement'),
  };
}

/**
 * The install verdict: whether a DecTog link is credited with the install,
 * how (`matchSource`, `matchConfidence`), where to route the user
 * (`deepLink`, `clickParams`, or `routing` at medium confidence), and the
 * install's identity. Emitted by `onAppInstalled` (again when a late signal
 * upgrades it) and returned by `getAttributionData()`.
 */
export type DectogAppInstallResponse = {
  /** Credited to a link. */
  matched: boolean;
  /** 'non-organic' | 'organic' */
  type: string;
  /** 'referrer' | 'clipboard' | 'meta_referrer' | 'apple_search_ads' | 'fingerprint' | … */
  matchSource: string | null;
  referrerSource: string | null;
  fraudFlags: string[];
  lastOpen: DectogAppOpen | null;
  username: string | null;
  slug: string | null;
  installId: string | null;
  clickedAt: Date | null;
  link: DectogAppInstallLink | null;
  /** The permanent link's metadata. */
  customParameters: Json | null;
  clickParams: DectogClickParams | null;
  /** The route to open: `dec_deeplink`, else the link's deep-link path. */
  deepLink: string | null;
  /** 'guaranteed' | 'high' | 'medium' | 'low' */
  matchConfidence: string | null;
  routing: DectogDeferredRoute | null;
  /** The server replayed the stored verdict of a retried registration. */
  replayed: boolean;
  isReinstall: boolean;
  /** 'install' | 'reinstall' | 'update' */
  installState: string | null;
  /** Late claims: 'upgraded' | 'unchanged' | … */
  claim: string | null;
  claimReason: string | null;
  appleSearchAds: DectogAppleSearchAds | null;
};

export function parseInstallResponse(j: Json): DectogAppInstallResponse {
  const matched = j.matched === true;
  const lastOpen = obj(j, 'last_open');
  const params = obj(j, 'click_params');
  const link = obj(j, 'link');
  const routing = obj(j, 'routing');
  const asa = obj(j, 'apple_search_ads');
  return {
    matched,
    type: str(j, 'type') ?? (matched ? 'non-organic' : 'organic'),
    matchSource: str(j, 'match_source'),
    referrerSource: str(j, 'referrer_source'),
    fraudFlags: Array.isArray(j.fraud_flags) ? (j.fraud_flags as unknown[]).filter((x): x is string => typeof x === 'string') : [],
    lastOpen: lastOpen ? parseAppOpen(lastOpen) : null,
    username: str(j, 'username'),
    slug: str(j, 'slug'),
    installId: str(j, 'install_id'),
    clickedAt: date(j, 'clicked_at'),
    link: link ? parseAppInstallLink(link) : null,
    customParameters: isObject(j.custom_params) ? (j.custom_params as Json) : null,
    clickParams: params ? parseClickParams(params) : null,
    deepLink: str(j, 'deep_link'),
    matchConfidence: str(j, 'match_confidence'),
    routing: routing ? parseDeferredRoute(routing) : null,
    replayed: j.replayed === true,
    isReinstall: j.is_reinstall === true,
    installState: str(j, 'install_state'),
    claim: str(j, 'claim'),
    claimReason: str(j, 'claim_reason'),
    appleSearchAds: asa ? parseAppleSearchAds(asa) : null,
  };
}

/** The verdict back in the server's shape (for logs and storage). */
export function installResponseToJson(r: DectogAppInstallResponse): Json {
  const out: Json = { matched: r.matched, type: r.type };
  const put = (k: string, v: unknown) => {
    if (v != null) out[k] = v;
  };
  put('match_source', r.matchSource);
  put('referrer_source', r.referrerSource);
  if (r.fraudFlags.length) out.fraud_flags = r.fraudFlags;
  if (r.lastOpen) {
    out.last_open = {
      username: r.lastOpen.username,
      slug: r.lastOpen.slug,
      ...(r.lastOpen.clickId ? { click_id: r.lastOpen.clickId } : {}),
      opened_at: r.lastOpen.openedAt.toISOString(),
    };
  }
  put('username', r.username);
  put('slug', r.slug);
  put('install_id', r.installId);
  put('clicked_at', r.clickedAt?.toISOString());
  if (r.link) {
    out.link = {
      slug: r.link.slug,
      target: r.link.target,
      url: r.link.url,
      created_at: r.link.createdAt.toISOString(),
      ...(r.link.metadata ? { metadata: r.link.metadata } : {}),
      referrer_customer_id: r.link.referrerCustomerId,
    };
  }
  put('custom_params', r.customParameters);
  if (r.clickParams) out.click_params = clickParamsToJson(r.clickParams);
  put('deep_link', r.deepLink);
  put('match_confidence', r.matchConfidence);
  if (r.routing) {
    const route: Json = {};
    if (r.routing.username != null) route.username = r.routing.username;
    if (r.routing.slug != null) route.slug = r.routing.slug;
    if (r.routing.deepLink != null) route.deep_link = r.routing.deepLink;
    if (r.routing.clickParams) route.click_params = clickParamsToJson(r.routing.clickParams);
    if (r.routing.confidence != null) route.confidence = r.routing.confidence;
    if (r.routing.clickedAt) route.clicked_at = r.routing.clickedAt.toISOString();
    out.routing = route;
  }
  if (r.replayed) out.replayed = true;
  if (r.isReinstall) out.is_reinstall = true;
  put('install_state', r.installState);
  put('claim', r.claim);
  put('claim_reason', r.claimReason);
  if (r.appleSearchAds) out.apple_search_ads = { status: r.appleSearchAds.status, attribution: r.appleSearchAds.attribution };
  return out;
}
