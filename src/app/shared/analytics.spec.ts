import { isPrivatePath, pageViewPayload, trackingAllowed } from './analytics';

describe('site analytics helpers', () => {
  it('never tracks the admin, portal, or API', () => {
    expect(isPrivatePath('/admin')).toBeTrue();
    expect(isPrivatePath('/admin/leads')).toBeTrue();
    expect(isPrivatePath('/portal?x=1')).toBeTrue();
    expect(isPrivatePath('/api/track')).toBeTrue();
    expect(isPrivatePath('/administrator')).toBeFalse();
    expect(isPrivatePath('/services')).toBeFalse();
  });

  it('only tracks on the production site and respects privacy signals', () => {
    expect(trackingAllowed({ host: 'infinityservicesmn.com' })).toBeTrue();
    expect(trackingAllowed({ host: 'localhost' })).toBeFalse();
    expect(trackingAllowed({ host: 'infinityservicesmn-web-git-x.vercel.app' })).toBeFalse();
    expect(trackingAllowed({ host: 'infinityservicesmn.com', doNotTrack: '1' })).toBeFalse();
    expect(trackingAllowed({ host: 'infinityservicesmn.com', globalPrivacyControl: true })).toBeFalse();
    expect(trackingAllowed({ host: 'infinityservicesmn.com', ignored: true })).toBeFalse();
  });

  it('builds a page view with campaign tags', () => {
    expect(pageViewPayload('/services?utm_source=facebook&utm_campaign=fall', 'https://google.com/')).toEqual({
      path: '/services',
      referrer: 'https://google.com/',
      utm_source: 'facebook',
      utm_medium: null,
      utm_campaign: 'fall',
    });
  });
});
