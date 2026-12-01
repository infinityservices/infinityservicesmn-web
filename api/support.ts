import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isHoneypotTriggered } from './_lib/validate-contact';
import { getSupabaseConfig } from './_lib/save-lead';
import {
  allowedOrigins,
  getSupportEmailConfig,
  saveTicket,
  sendSupportEmails,
  validateSupportRequest,
} from './_lib/support';
import { bridgeCreateBody, bridgeTargets, callBridge, isBridgeApp } from './_lib/support-bridge';

/**
 * Public support intake for every product. The /support page posts here, and
 * the product apps can too (their origins are allowed below).
 *
 * A request about an app with a live bridge (InfiniTrack, InfiniHerd) goes
 * into that app's own Support Inbox, so it is one thread in both places. If
 * the app cannot be reached it is kept here as a ticket instead, so nothing
 * is lost.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const origin = Array.isArray(req.headers?.origin) ? req.headers.origin[0] : req.headers?.origin;
  if (origin && allowedOrigins().includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  if (isHoneypotTriggered(req.body)) {
    res.status(200).json({ ok: true, ticket: null });
    return;
  }

  const ua = req.headers?.['user-agent'];
  const result = validateSupportRequest(req.body, Array.isArray(ua) ? ua[0] : ua);
  if (!result.valid) {
    res.status(400).json({ error: result.error });
    return;
  }

  const ticket = result.data;
  const forwarded = await forwardToApp(ticket);

  const supabase = getSupabaseConfig();
  const email = getSupportEmailConfig();
  if (!forwarded && !supabase && !email) {
    console.error('Support intake has neither Supabase nor email configured.');
    res.status(500).json({ error: 'Support requests are temporarily unavailable. Please email info@infinityservicesmn.com.' });
    return;
  }

  let number: number | null = null;
  let saved = forwarded;
  if (supabase && !forwarded) {
    try {
      number = await saveTicket(ticket, supabase);
      saved = true;
    } catch (err) {
      console.error('Failed to save support ticket:', err);
    }
  }

  let emailed = false;
  if (email) {
    try {
      await sendSupportEmails(ticket, number, email);
      emailed = true;
    } catch (err) {
      console.error('Failed to send support email:', err);
    }
  }

  if (!saved && !emailed) {
    res.status(502).json({ error: 'Could not send your request. Please try again, or email info@infinityservicesmn.com.' });
    return;
  }
  res.status(200).json({ ok: true, ticket: number });
}

/** Puts the request in the app's Support Inbox. One retry, with the same id, so it cannot land twice. */
async function forwardToApp(ticket: Parameters<typeof bridgeCreateBody>[0]): Promise<boolean> {
  if (!isBridgeApp(ticket.product)) return false;
  const target = bridgeTargets()[ticket.product];
  if (!target) return false;
  const body = bridgeCreateBody(ticket);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await callBridge(target, 'bridge-create', body, fetch, 6_000);
      return true;
    } catch (err) {
      console.error(`Forwarding a support request to ${ticket.product} failed (attempt ${attempt}):`, err instanceof Error ? err.message : err);
    }
  }
  return false;
}
