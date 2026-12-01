import type { VercelRequest, VercelResponse } from '@vercel/node';
import { DEFAULT_PUBLISHABLE_KEY, HttpError, assertAdmin } from './_lib/project-invoice';
import { getSupabaseConfig } from './_lib/save-lead';
import { BridgeError, bridgeTargets, callBridge, listAll, parseHubCommand } from './_lib/support-bridge';

/**
 * Admin-only: the support hub's live view of each product app's support.
 * The admin's own Supabase login is checked (am_i_admin) before any app is
 * asked anything, and the bridge secrets never leave the server.
 *
 * - { action: 'list', open? }                    every app's items, each with its own error
 * - { action: 'thread', app, source, id }        one item and its messages
 * - { action: 'reply', app, source, id, body }   answer it in the app
 * - { action: 'status', app, source, id, status }
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  const supabase = getSupabaseConfig();
  if (!supabase) {
    res.status(500).json({ error: 'Supabase is not configured.' });
    return;
  }
  const body = typeof req.body === 'string' ? safeJson(req.body) : req.body;
  const auth = req.headers.authorization ?? '';

  try {
    await assertAdmin(
      auth.startsWith('Bearer ') ? auth.slice(7) : undefined,
      supabase.url,
      process.env['SUPABASE_PUBLISHABLE_KEY'] || DEFAULT_PUBLISHABLE_KEY,
      fetch,
      'Only the admin can see app support.',
    );
    const command = parseHubCommand(body);
    if (!command) {
      res.status(400).json({ error: 'Unknown or incomplete request.' });
      return;
    }
    const targets = bridgeTargets();
    if (command.action === 'list') {
      res.status(200).json({ apps: await listAll(targets, command.open) });
      return;
    }
    const target = targets[command.app];
    if (!target) {
      res.status(409).json({ error: `The ${command.app} bridge is not set up yet.` });
      return;
    }
    const ref = { source: command.source, id: command.id };
    if (command.action === 'thread') {
      res.status(200).json(await callBridge(target, 'bridge-thread', ref));
    } else if (command.action === 'reply') {
      res.status(200).json(await callBridge(target, 'bridge-reply', { ...ref, body: command.body }));
    } else {
      res.status(200).json(await callBridge(target, 'bridge-status', { ...ref, status: command.status }));
    }
  } catch (err) {
    if (err instanceof HttpError || err instanceof BridgeError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('Support bridge failed:', err);
    res.status(500).json({ error: 'Something went wrong talking to the app.' });
  }
}

function safeJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}
