import * as fs from 'fs';
import * as path from 'path';
import { AdtoError } from '../src/errors';
import { installResponseToJson, parseInstallResponse } from '../src/models/install';
import { parseLink, parseLinkPage, parseLinkResolution, parseTempLink } from '../src/models/links';
import { parseSdkConfig } from '../src/models/sdkConfig';

/** The server's golden wire fixtures (tool/sync_shared.sh copies them from
 *  ad-to/adto, where every live v1 response is held to their shape). */
const dir = path.join(__dirname, 'fixtures/wire');
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));

describe('wire fixtures', () => {
  it('every server fixture is parsed by a test here', () => {
    const files = fs
      .readdirSync(dir)
      .map((f) => f.replace(/\.json$/, ''))
      .sort();
    expect(files).toEqual([
      'attribution',
      'attribution-network',
      'error',
      'install-verdict-matched',
      'install-verdict-organic',
      'link',
      'link-page',
      'resolution',
      'sdk-config',
      'temp-link',
    ]);
  });

  it('a matched install verdict', () => {
    const r = parseInstallResponse(fixture('install-verdict-matched'));
    expect(r).toMatchObject({
      matched: true,
      type: 'non-organic',
      matchSource: 'referrer',
      referrerSource: 'google_play',
      matchConfidence: 'guaranteed',
      username: 'acme',
      slug: 'promo',
      isReinstall: false,
      countedAs: 'install',
    });
    expect(r.installId).toBeTruthy();
    expect(r.clickedAt).toBeInstanceOf(Date);
    expect(r.link?.slug).toBe('promo');
    expect(r.link?.referrerCustomerId).toBeNull();
    expect(r.routing).toMatchObject({ slug: 'promo', confidence: 'guaranteed' });
    expect(r.network).toBeNull();
  });

  it('countedAs says what the install counts as in the reports', () => {
    // Each kind the server names, on a verdict with the fields that make it one.
    const kinds = [
      { counted_as: 'install', is_reinstall: false, install_state: 'install' },
      // A reinstall after a long absence counts as a new install, while the
      // device still had the app before.
      { counted_as: 'install', is_reinstall: true, install_state: 'reinstall' },
      { counted_as: 'reinstall', is_reinstall: true, install_state: 'reinstall' },
      { counted_as: 'update', is_reinstall: false, install_state: 'update' },
    ];
    for (const kind of kinds) {
      const r = parseInstallResponse({ ...fixture('install-verdict-organic'), ...kind });
      expect(r).toMatchObject({ countedAs: kind.counted_as, isReinstall: kind.is_reinstall, installState: kind.install_state });
      // No field lost on the way back out.
      expect(installResponseToJson(r).counted_as).toBe(kind.counted_as);
    }
    // A server that does not send the field yet.
    const { counted_as: _unsent, ...older } = fixture('install-verdict-organic');
    expect(parseInstallResponse(older).countedAs).toBeNull();
  });

  it('an install through a referral link names the referrer', () => {
    const json = fixture('install-verdict-matched');
    const r = parseInstallResponse({ ...json, link: { ...json.link, referrer_customer_id: 'alice' } });
    expect(r.link?.referrerCustomerId).toBe('alice');
    expect((installResponseToJson(r).link as any).referrer_customer_id).toBe('alice');
  });

  it('an organic install verdict', () => {
    const r = parseInstallResponse(fixture('install-verdict-organic'));
    expect(r).toMatchObject({ matched: false, type: 'organic', matchSource: null, routing: null, slug: null, network: null });
    expect(r.installId).toBeTruthy();
  });

  it('the attribution pull carries last_open', () => {
    const json = fixture('attribution');
    expect('last_open' in json).toBe(true);
    const r = parseInstallResponse(json);
    expect(r.matched).toBe(true);
    expect(r.lastOpen).toBeNull();
    expect(r.network).toBeNull();
  });

  it('an install Apple Ads has: no link credited, the ad in network', () => {
    const json = fixture('attribution-network');
    const r = parseInstallResponse(json);
    expect(r).toMatchObject({ matched: false, type: 'organic' });
    expect(r.appleSearchAds).toMatchObject({ status: 'resolved', attribution: true });
    expect(r.network).toEqual({
      status: 'resolved',
      touch: {
        network: 'apple_ads',
        kind: 'click',
        touchedAt: new Date('2026-10-08T17:17:00.000Z'),
        campaignId: '542370539',
        campaignName: null,
        adGroupId: '542317095',
        adGroupName: null,
        adId: '542317136',
        adName: null,
        publisher: null,
        placement: null,
        claimId: null,
      },
    });
    // No field lost: the verdict writes back what the server sent.
    expect(installResponseToJson(r).network).toEqual(json.network);
  });

  it('a permanent link', () => {
    const l = parseLink(fixture('link'));
    expect(l).toMatchObject({
      slug: 'spring',
      target: 'https://example.com/s',
      campaign: 'c1',
      iosTapToStore: null,
      mobileInterstitial: null,
      appendClickId: null,
      forwardQuery: null,
      createdVia: 'api',
      // A URL per platform without the app; the old shared key stays, null.
      iosRedirectUrl: null,
      androidRedirectUrl: null,
      redirectUrl: null,
      routingRules: null,
      templateId: null,
      utmSource: null,
      externalId: null,
      expiresAt: null,
      disabledAt: null,
      deletedAt: null,
    });
    expect(fixture('link')).toMatchObject({ ios_redirect_url: null, android_redirect_url: null, redirect_url: null });
    expect(l.metadata?.screen).toBe('sale');
    expect(l.url.startsWith('https://acme.')).toBe(true);
  });

  it('a page of links', () => {
    const p = parseLinkPage(fixture('link-page'));
    expect(p.links.map((l) => l.slug)).toEqual(['spring']);
    expect(p.nextCursor).toBeTruthy();
    expect(p.hasMore).toBe(true);
  });

  it('a temporary link', () => {
    const t = parseTempLink(fixture('temp-link'));
    expect(t.slug.startsWith('t_')).toBe(true);
    expect(t).toMatchObject({ ttlSeconds: 600, expiredUrl: null, deletedAt: null });
  });

  it('a public resolution', () => {
    expect(parseLinkResolution(fixture('resolution'))).toMatchObject({ slug: 'spring', type: 'permanent', expiresAt: null });
  });

  it('the error envelope', () => {
    const e = AdtoError.fromResponse({ statusCode: 409, body: JSON.stringify(fixture('error')), fallbackMessage: 'fallback' });
    const env = fixture('error').error;
    expect(e).toMatchObject({ type: 'api', statusCode: 409, code: env.code, requestId: env.request_id, message: env.message });
    expect(e.details).toMatchObject(env);
  });

  it('the SDK settings', () => {
    const c = parseSdkConfig(fixture('sdk-config'));
    const raw = fixture('sdk-config');
    expect(c.appId).toBe(raw.app_id);
    expect(c.linkHosts).toEqual(raw.link_hosts);
    expect(c.environment).toBe('live');
    expect(c.cacheSeconds).toBe(raw.cache_seconds);
  });
});
