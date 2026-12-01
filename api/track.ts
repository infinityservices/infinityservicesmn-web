import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSupabaseConfig } from './_lib/save-lead';
import { buildPageView, savePageView } from './_lib/track';

function header(req: VercelRequest, name: string): string {
  const value = req.headers?.[name];
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

/** Cookieless page-view beacon from the public site. Always answers 204. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  const config = getSupabaseConfig();
  const view =
    config &&
    buildPageView(req.body, {
      userAgent: header(req, 'user-agent'),
      ip: header(req, 'x-forwarded-for').split(',')[0].trim() || header(req, 'x-real-ip'),
      host: header(req, 'host'),
      country: header(req, 'x-vercel-ip-country') || undefined,
      region: header(req, 'x-vercel-ip-country-region') || undefined,
      salt: process.env['ANALYTICS_SALT'] || config.serviceRoleKey,
    });
  if (view) {
    try {
      await savePageView(view, config!);
    } catch (err) {
      console.error('Failed to save page view:', err);
    }
  }
  res.status(204).end();
}
