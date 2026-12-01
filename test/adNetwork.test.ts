import { installResponseToJson, parseInstallResponse } from '../src/models/install';

const verdict = (network: unknown) => parseInstallResponse({ matched: false, type: 'organic', install_id: 'i1', network });

describe('the ad network that has an install', () => {
  it('no network asked, a pending answer, and one no network has', () => {
    const none = verdict(null);
    expect(none.network).toBeNull();
    expect('network' in installResponseToJson(none)).toBe(false);

    expect(verdict({ status: 'pending', touch: null }).network).toEqual({ status: 'pending', touch: null });

    // Apple answered, but a credited link or nobody has the install.
    const nobody = verdict({ status: 'resolved', touch: null });
    expect(nobody.network).toEqual({ status: 'resolved', touch: null });
    expect(installResponseToJson(nobody).network).toEqual({ status: 'resolved', touch: null });
  });

  it('a view-through with no time reads as sent and round-trips', () => {
    const r = verdict({
      status: 'resolved',
      touch: {
        network: 'apple_ads',
        kind: 'view',
        touched_at: null,
        campaign_id: '542370539',
        campaign_name: null,
        ad_group_id: '542317095',
        ad_group_name: null,
        ad_id: null,
        claim_id: null,
      },
    });
    expect(r.network?.touch).toMatchObject({ kind: 'view', touchedAt: null, campaignId: '542370539', adId: null });
    const again = parseInstallResponse(installResponseToJson(r));
    expect(again.network).toEqual(r.network);
  });

  it('a network, kind and status a later server adds still parse', () => {
    const r = verdict({
      status: 'partial',
      touch: {
        network: 'other_ads',
        kind: 'engaged_view',
        touched_at: '2026-11-01T08:30:00.000Z',
        campaign_id: 120210000000000,
        campaign_name: 'Autumn',
        ad_group_id: 'as_1',
        ad_group_name: 'Lookalike',
        ad_id: 'cr_9',
        ad_name: 'Creator video 3',
        publisher: 'instagram',
        placement: 'instagram_reels',
        claim_id: 'clm_1',
      },
    });
    expect(r.network).toEqual({
      status: 'partial',
      touch: {
        network: 'other_ads',
        kind: 'engaged_view',
        touchedAt: new Date('2026-11-01T08:30:00.000Z'),
        // A number reads as its text.
        campaignId: '120210000000000',
        campaignName: 'Autumn',
        adGroupId: 'as_1',
        adGroupName: 'Lookalike',
        adId: 'cr_9',
        adName: 'Creator video 3',
        publisher: 'instagram',
        placement: 'instagram_reels',
        claimId: 'clm_1',
      },
    });
  });
});
