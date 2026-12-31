import { type AdtoClickParams, clickParamsToJson, parseClickParams } from './click';
import { bool, date, int, isObject, type Json, nonEmpty, obj, req, reqDate, str } from './json';

/** The AdTo link that last opened the installed app. */
export type AdtoAppOpen = { username: string; slug: string; clickId: string | null; openedAt: Date };

export function parseAppOpen(j: Json): AdtoAppOpen {
  return { username: req(j, 'username'), slug: req(j, 'slug'), clickId: str(j, 'click_id'), openedAt: date(j, 'opened_at') ?? new Date(0) };
}

/** The credited permanent link, as the verdict describes it. */
export type AdtoAppInstallLink = {
  slug: string;
  target: string | null;
  url: string;
  createdAt: Date;
  metadata: Json | null;
  /** The customer who referred this install: the id passed to `createReferralLink` for a referral
   *  link (read from the link, so nothing in the tapped URL can change it), else the tap's
   *  `adto_referrer` URL parameter, else null. Use it for screens such as "Invited by …"; grant
   *  rewards from the `referral.converted` webhook. */
  referrerCustomerId: string | null;
};

export function parseAppInstallLink(j: Json): AdtoAppInstallLink {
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
export type AdtoDeferredRoute = {
  username: string | null;
  slug: string | null;
  deepLink: string | null;
  clickParams: AdtoClickParams | null;
  confidence: string | null;
  clickedAt: Date | null;
};

export function parseDeferredRoute(j: Json): AdtoDeferredRoute {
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
export type AdtoAppleSearchAds = {
  /** 'pending' until Apple answers, then 'resolved', 'no_attribution',
   *  'invalid' or 'expired'. */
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

export function parseAppleSearchAds(j: Json): AdtoAppleSearchAds {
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
 * The ad an ad network says led to an install. The ids are strings in every
 * network's shape (Apple's numbers as text, Meta's 18-digit ids exactly) and
 * match the network's own reports; on Meta the campaign is the Ads Manager
 * campaign, the ad group the ad set and the ad the ad.
 */
export type AdtoAdNetworkTouch = {
  /** 'apple_ads' or 'meta'. Kept as sent, so a network a later server adds still parses. */
  network: string;
  /** 'click' (the user tapped the ad) or 'view' (the user saw it), kept as sent too. */
  kind: string;
  /** When, as the network reports it; null when it gives no time. Apple sends
   *  one only when the user allowed tracking. */
  touchedAt: Date | null;
  campaignId: string | null;
  /** Null until a network reports names; Meta does, Apple sends none. */
  campaignName: string | null;
  adGroupId: string | null;
  /** Null until a network reports names; Meta does, Apple sends none. */
  adGroupName: string | null;
  adId: string | null;
  /** The ad's name, when the network reports one; Meta does, Apple sends none. */
  adName: string | null;
  /** Where the ad ran, when the network says: Meta's app ('instagram', 'facebook',
   *  'messenger', 'whatsapp', 'audience_network'); null from Apple. */
  publisher: string | null;
  /** The place in it, when the network says (Meta's 'instagram_reels', 'instagram_stories', 'status'…). */
  placement: string | null;
  /** The network's own id for its claim, when it has one (none from Apple or Meta). */
  claimId: string | null;
};

/**
 * Which ad network has an install, in one shape for every network. `status`
 * is 'pending' until every network asked has answered, then 'resolved' (kept
 * as sent). `touch` is the ad behind the install when a network has it; null
 * when an AdTo link has the install, or nobody does. A credited link keeps the
 * install whatever a network answers later, and a later claim that credits a
 * link takes it from the network.
 */
export type AdtoAdNetwork = {
  status: string;
  touch: AdtoAdNetworkTouch | null;
};

export function parseAdNetworkTouch(j: Json): AdtoAdNetworkTouch {
  // The ids are strings on the wire; a number is read as its text.
  const id = (k: string) => {
    const v = j[k];
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    return nonEmpty(j, k);
  };
  return {
    network: str(j, 'network') ?? '',
    kind: str(j, 'kind') ?? '',
    touchedAt: date(j, 'touched_at'),
    campaignId: id('campaign_id'),
    campaignName: nonEmpty(j, 'campaign_name'),
    adGroupId: id('ad_group_id'),
    adGroupName: nonEmpty(j, 'ad_group_name'),
    adId: id('ad_id'),
    adName: nonEmpty(j, 'ad_name'),
    publisher: nonEmpty(j, 'publisher'),
    placement: nonEmpty(j, 'placement'),
    claimId: id('claim_id'),
  };
}

export function parseAdNetwork(j: Json): AdtoAdNetwork {
  const touch = obj(j, 'touch');
  return { status: str(j, 'status') ?? 'pending', touch: touch ? parseAdNetworkTouch(touch) : null };
}

/** The server's shape: every field, null ones included. */
function adNetworkToJson(n: AdtoAdNetwork): Json {
  const t = n.touch;
  return {
    status: n.status,
    touch: t
      ? {
          network: t.network,
          kind: t.kind,
          touched_at: t.touchedAt ? t.touchedAt.toISOString() : null,
          campaign_id: t.campaignId,
          campaign_name: t.campaignName,
          ad_group_id: t.adGroupId,
          ad_group_name: t.adGroupName,
          ad_id: t.adId,
          ad_name: t.adName,
          publisher: t.publisher,
          placement: t.placement,
          claim_id: t.claimId,
        }
      : null,
  };
}

/**
 * The install verdict: whether an AdTo link is credited with the install,
 * how (`matchSource`, `matchConfidence`), where to route the user
 * (`deepLink`, `clickParams`, or `routing` at medium confidence), and the
 * install's identity. Emitted by `onAppInstalled` (again when a late signal
 * upgrades it) and returned by `getAttributionData()`.
 */
export type AdtoAppInstallResponse = {
  /** Credited to a link. */
  matched: boolean;
  /** 'non-organic' | 'organic' */
  type: string;
  /** 'referrer' | 'clipboard' | 'meta_referrer' | 'apple_search_ads' | 'fingerprint' | … */
  matchSource: string | null;
  referrerSource: string | null;
  fraudFlags: string[];
  lastOpen: AdtoAppOpen | null;
  username: string | null;
  slug: string | null;
  installId: string | null;
  clickedAt: Date | null;
  link: AdtoAppInstallLink | null;
  /** The permanent link's metadata. */
  customParameters: Json | null;
  clickParams: AdtoClickParams | null;
  /** The route to open: `adto_deeplink`, else the link's deep-link path. */
  deepLink: string | null;
  /** 'guaranteed' | 'high' | 'medium' | 'low' */
  matchConfidence: string | null;
  routing: AdtoDeferredRoute | null;
  /** The server replayed the stored verdict of a retried registration. */
  replayed: boolean;
  isReinstall: boolean;
  /** 'install' | 'reinstall' | 'update' */
  installState: string | null;
  /** What the install counts as in AdTo's reports: 'install' | 'reinstall' |
   *  'update'. A reinstall after a long absence (the periods are set per app
   *  on AdTo) counts as a new install: this reads 'install' while
   *  `isReinstall` stays true. Null from a server that does not send it. */
  countedAs: string | null;
  /** Late claims: 'upgraded' | 'unchanged' | … */
  claim: string | null;
  claimReason: string | null;
  /** Apple's own answer; `network` says whether Apple Ads has the install. */
  appleSearchAds: AdtoAppleSearchAds | null;
  /**
   * Which ad network has the install. Null while no network was asked about
   * it; today the only one is Apple Ads, asked when the SDK sends the
   * AdServices token. A network has the install only when no AdTo link is
   * credited (`matched` is false) and it is not an app update; then `touch`
   * names the ad. `matched` and `type` keep their meanings: an install Apple
   * Ads has reads `matched: false`, `organic`.
   */
  network: AdtoAdNetwork | null;
};

export function parseInstallResponse(j: Json): AdtoAppInstallResponse {
  const matched = j.matched === true;
  const lastOpen = obj(j, 'last_open');
  const params = obj(j, 'click_params');
  const link = obj(j, 'link');
  const routing = obj(j, 'routing');
  const asa = obj(j, 'apple_search_ads');
  const network = obj(j, 'network');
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
    countedAs: str(j, 'counted_as'),
    claim: str(j, 'claim'),
    claimReason: str(j, 'claim_reason'),
    appleSearchAds: asa ? parseAppleSearchAds(asa) : null,
    network: network ? parseAdNetwork(network) : null,
  };
}

/** The verdict back in the server's shape (for logs and storage). */
export function installResponseToJson(r: AdtoAppInstallResponse): Json {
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
  put('counted_as', r.countedAs);
  put('claim', r.claim);
  put('claim_reason', r.claimReason);
  if (r.appleSearchAds) out.apple_search_ads = { status: r.appleSearchAds.status, attribution: r.appleSearchAds.attribution };
  if (r.network) out.network = adNetworkToJson(r.network);
  return out;
}
