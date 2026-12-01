import { describe, expect, it, vi } from 'vitest';
import { browserFrom, buildPageView, deviceFrom, osFrom, referrerHost } from './track';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const WIN_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const ctx = { userAgent: WIN_CHROME, ip: '1.2.3.4', host: 'infinityservicesmn.com', salt: 's', country: 'US', region: 'MN' };

describe('page view tracking', () => {
  it('parses device, browser and OS', () => {
    expect(deviceFrom(IPHONE)).toBe('mobile');
    expect(deviceFrom(WIN_CHROME)).toBe('desktop');
    expect(browserFrom(IPHONE)).toBe('Safari');
    expect(browserFrom(WIN_CHROME)).toBe('Chrome');
    expect(osFrom(IPHONE)).toBe('iOS');
    expect(osFrom(WIN_CHROME)).toBe('Windows');
  });

  it('keeps only outside referrers', () => {
    expect(referrerHost('https://www.google.com/search?q=x', 'infinityservicesmn.com')).toBe('google.com');
    expect(referrerHost('https://www.infinityservicesmn.com/about', 'infinityservicesmn.com')).toBeNull();
    expect(referrerHost('not a url', 'infinityservicesmn.com')).toBeNull();
  });

  it('builds a row from a text beacon', () => {
    const view = buildPageView(JSON.stringify({ path: '/services', referrer: 'https://facebook.com/', utm_source: 'fb' }), ctx);
    expect(view).toMatchObject({
      path: '/services',
      referrer_host: 'facebook.com',
      utm_source: 'fb',
      country: 'US',
      region: 'MN',
      device: 'desktop',
    });
    expect(view!.visitor_id).toHaveLength(20);
  });

  it('gives the same visitor the same ID within a day only', () => {
    const day1 = new Date('2026-12-01T10:00:00Z');
    const a = buildPageView({ path: '/' }, { ...ctx, now: day1 })!;
    const b = buildPageView({ path: '/about' }, { ...ctx, now: day1 })!;
    const c = buildPageView({ path: '/' }, { ...ctx, now: new Date('2026-12-02T10:00:00Z') })!;
    expect(a.visitor_id).toBe(b.visitor_id);
    expect(c.visitor_id).not.toBe(a.visitor_id);
  });

  it('ignores bots, private paths and junk', () => {
    expect(buildPageView({ path: '/' }, { ...ctx, userAgent: 'Googlebot/2.1' })).toBeNull();
    expect(buildPageView({ path: '/admin/leads' }, ctx)).toBeNull();
    expect(buildPageView({ path: '/portal' }, ctx)).toBeNull();
    expect(buildPageView({ path: 'https://evil.com' }, ctx)).toBeNull();
    expect(buildPageView('{bad json', ctx)).toBeNull();
  });
});
