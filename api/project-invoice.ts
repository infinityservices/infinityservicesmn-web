import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  DEFAULT_PUBLISHABLE_KEY,
  HttpError,
  assertAdmin,
  cancelInvoice,
  createProjectInvoice,
  refreshInvoices,
  sendInvoice,
} from './_lib/project-invoice';
import { getSupabaseConfig } from './_lib/save-lead';
import { StripeApi, getStripeConfig } from './_lib/stripe';
import { SupabaseRest } from './_lib/supabase-rest';

/**
 * Admin-only Stripe invoicing for job work.
 * - { action: 'create', projectId, amount, split, depositDue, balanceDue, description }
 *   creates draft invoices for a project (two for a 50/50 split).
 * - { action: 'send', invoiceId } finalizes a draft, and Stripe emails it.
 * - { action: 'cancel', invoiceId } voids a sent invoice or deletes a draft.
 * - { action: 'refresh', invoiceIds? } re-reads invoices from Stripe (all open ones if omitted).
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const supabase = getSupabaseConfig();
  const stripeConfig = getStripeConfig();
  if (!supabase || !stripeConfig) {
    res.status(500).json({ error: 'Stripe invoicing is not set up yet (STRIPE_SECRET_KEY is missing).' });
    return;
  }

  const auth = req.headers.authorization ?? '';
  const body = ((typeof req.body === 'string' ? safeJson(req.body) : req.body) ?? {}) as Record<string, unknown>;

  try {
    await assertAdmin(
      auth.startsWith('Bearer ') ? auth.slice(7) : undefined,
      supabase.url,
      process.env['SUPABASE_PUBLISHABLE_KEY'] || DEFAULT_PUBLISHABLE_KEY,
    );
    const deps = { stripe: new StripeApi(stripeConfig), db: new SupabaseRest(supabase) };
    if (body['action'] === 'send') {
      res.status(200).json(await sendInvoice(body['invoiceId'], deps));
    } else if (body['action'] === 'cancel') {
      res.status(200).json(await cancelInvoice(body['invoiceId'], deps));
    } else if (body['action'] === 'refresh') {
      res.status(200).json(await refreshInvoices(body['invoiceIds'], deps));
    } else if (body['action'] === 'create') {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
      res.status(200).json(
        await createProjectInvoice(
          {
            projectId: body['projectId'],
            amount: body['amount'],
            split: body['split'],
            depositDue: body['depositDue'],
            balanceDue: body['balanceDue'],
            description: body['description'],
          },
          { ...deps, today },
        ),
      );
    } else {
      res.status(400).json({ error: 'Unknown action.' });
    }
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('Project invoice failed:', err);
    res.status(500).json({ error: 'Something went wrong talking to Stripe.' });
  }
}

function safeJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}
