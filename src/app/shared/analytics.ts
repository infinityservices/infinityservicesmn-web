import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

/**
 * Site analytics, two ways (both cookieless):
 * 1. Our own page-view beacon to /api/track, stored in Supabase and charted
 *    at /admin/analytics.
 * 2. Vercel Web Analytics, viewable in the Vercel dashboard (it must be
 *    turned on in the Vercel project's Analytics tab).
 * Nothing is sent from the admin area, the client portal, preview or local
 * builds, browsers asking not to be tracked, or a browser Jeremy has signed
 * into /admin from.
 */

const PRODUCTION_HOSTS = ['infinityservicesmn.com', 'www.infinityservicesmn.com'];
export const IGNORE_KEY = 'is-analytics-ignore';

/** Paths that never count as site visits. */
export function isPrivatePath(path: string): boolean {
  return /^\/(admin|portal|api)(\/|\?|#|$)/.test(path);
}

export function trackingAllowed(env: {
  host: string;
  doNotTrack?: string | null;
  globalPrivacyControl?: boolean;
  ignored?: boolean;
}): boolean {
  if (!PRODUCTION_HOSTS.includes(env.host)) return false;
  if (env.doNotTrack === '1' || env.globalPrivacyControl) return false;
  return !env.ignored;
}

/** The fields we send for one page view: path, first-view referrer, and campaign tags. */
export function pageViewPayload(url: string, referrer: string | null) {
  const parsed = new URL(url, 'https://infinityservicesmn.com');
  const utm = (key: string) => parsed.searchParams.get(key)?.slice(0, 100) || null;
  return {
    path: parsed.pathname,
    referrer: referrer || null,
    utm_source: utm('utm_source'),
    utm_medium: utm('utm_medium'),
    utm_campaign: utm('utm_campaign'),
  };
}

function isIgnored(): boolean {
  try {
    return localStorage.getItem(IGNORE_KEY) === '1';
  } catch {
    return false;
  }
}

export function startSiteAnalytics(router: Router) {
  if (typeof window === 'undefined') return;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const allowed = () =>
    trackingAllowed({
      host: location.hostname,
      doNotTrack: nav.doNotTrack,
      globalPrivacyControl: nav.globalPrivacyControl,
      ignored: isIgnored(),
    });
  if (!allowed()) return;

  injectVercelAnalytics();

  let first = true;
  let lastPath = '';
  router.events.pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd)).subscribe((e) => {
    const payload = pageViewPayload(e.urlAfterRedirects, first ? document.referrer : null);
    first = false;
    // Ignore private areas, repeat events for the same page, and a browser
    // that signed into /admin during this visit.
    if (isPrivatePath(payload.path) || payload.path === lastPath || !allowed()) return;
    lastPath = payload.path;
    const body = JSON.stringify(payload);
    if (!navigator.sendBeacon?.('/api/track', new Blob([body], { type: 'text/plain' }))) {
      fetch('/api/track', { method: 'POST', body, keepalive: true }).catch(() => {});
    }
  });
}

/** Vercel Web Analytics without the npm package: a queue plus Vercel's own script. */
function injectVercelAnalytics() {
  const w = window as unknown as { va?: (...args: unknown[]) => void; vaq?: unknown[] };
  w.va =
    w.va ||
    function (...args: unknown[]) {
      (w.vaq = w.vaq || []).push(args);
    };
  w.va('beforeSend', (event: { url: string }) =>
    isPrivatePath(new URL(event.url).pathname) || isIgnored() ? null : event,
  );
  const script = document.createElement('script');
  script.src = '/_vercel/insights/script.js';
  script.defer = true;
  document.head.appendChild(script);
}
