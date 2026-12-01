import { createHash } from 'node:crypto';
import { authHeaders, type SupabaseConfig } from './save-lead';

export interface PageView {
  path: string;
  referrer_host: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  country: string | null;
  region: string | null;
  device: 'desktop' | 'mobile' | 'tablet';
  browser: string;
  os: string;
  visitor_id: string;
}

export interface TrackContext {
  userAgent: string;
  ip: string;
  /** The site's own host, so internal links don't count as referrers. */
  host: string;
  country?: string;
  region?: string;
  salt: string;
  now?: Date;
}

const BOT_PATTERN =
  /bot|crawl|spider|slurp|preview|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|go-http|facebookexternalhit|embedly|whatsapp|vercel-/i;

export function isBot(userAgent: string): boolean {
  return !userAgent || BOT_PATTERN.test(userAgent);
}

export function deviceFrom(ua: string): PageView['device'] {
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android/i.test(ua)) return 'mobile';
  return 'desktop';
}

export function browserFrom(ua: string): string {
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser/.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS/.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS/.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Other';
}

export function osFrom(ua: string): string {
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Other';
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\x00-\x1F\x7F]/g, '').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export function referrerHost(referrer: unknown, ownHost: string): string | null {
  const raw = text(referrer, 500);
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname.replace(/^www\./, '').toLowerCase();
    const own = ownHost.replace(/^www\./, '').toLowerCase();
    return host && host !== own ? host : null;
  } catch {
    return null;
  }
}

/**
 * Builds the row to store, or null when the hit should be ignored (bots,
 * private paths, junk). The visitor ID changes every day by design.
 */
export function buildPageView(body: unknown, ctx: TrackContext): PageView | null {
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (typeof body !== 'object' || body === null) return null;
  if (isBot(ctx.userAgent)) return null;
  const b = body as Record<string, unknown>;

  const path = text(b['path'], 300);
  if (!path || !path.startsWith('/') || /^\/(admin|portal|api)(\/|$)/.test(path)) return null;

  const day = (ctx.now ?? new Date()).toISOString().slice(0, 10);
  const visitor_id = createHash('sha256')
    .update(`${ctx.salt}|${day}|${ctx.ip}|${ctx.userAgent}`)
    .digest('hex')
    .slice(0, 20);

  return {
    path,
    referrer_host: referrerHost(b['referrer'], ctx.host),
    utm_source: text(b['utm_source'], 100),
    utm_medium: text(b['utm_medium'], 100),
    utm_campaign: text(b['utm_campaign'], 100),
    country: text(ctx.country, 2),
    region: text(ctx.region ? decodeURIComponent(ctx.region) : null, 60),
    device: deviceFrom(ctx.userAgent),
    browser: browserFrom(ctx.userAgent),
    os: osFrom(ctx.userAgent),
    visitor_id,
  };
}

export async function savePageView(view: PageView, config: SupabaseConfig, fetchImpl: typeof fetch = fetch) {
  const response = await fetchImpl(`${config.url}/rest/v1/page_views`, {
    method: 'POST',
    headers: authHeaders(config.serviceRoleKey),
    body: JSON.stringify(view),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Supabase insert failed (${response.status}): ${detail}`);
  }
}
