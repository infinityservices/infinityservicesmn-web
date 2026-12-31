import { createHmac, timingSafeEqual } from 'node:crypto';
import { eq, ieq, SupabaseRest } from './supabase-rest';

/** Tags invoices the admin creates, so the webhook can tell them apart. */
export const INVOICE_SOURCE = 'infinity-services-admin';

const STRIPE_VERSION = '2025-09-30.clover';

export class StripeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Encodes nested params the way Stripe's form API expects (a[b]=c, a[0]=d). */
export function formEncode(params: Record<string, unknown>): string {
  const out = new URLSearchParams();
  const walk = (prefix: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((v, i) => walk(`${prefix}[${i}]`, v));
    else if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(`${prefix}[${k}]`, v);
    } else out.append(prefix, String(value));
  };
  for (const [k, v] of Object.entries(params)) walk(k, v);
  return out.toString();
}

export interface StripeConfig {
  secretKey: string;
}

export function getStripeConfig(env: NodeJS.ProcessEnv = process.env): StripeConfig | null {
  const secretKey = env['STRIPE_SECRET_KEY'];
  return secretKey ? { secretKey } : null;
}

/** Thin Stripe REST client: just the calls invoicing needs. */
export class StripeApi {
  constructor(
    private readonly config: StripeConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<T> {
    const query = method === 'GET' && params ? `?${formEncode(params)}` : '';
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.secretKey}`,
      'Stripe-Version': STRIPE_VERSION,
    };
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await this.fetchImpl(`https://api.stripe.com/v1${path}${query}`, {
      method,
      headers,
      body: method === 'POST' ? formEncode(params ?? {}) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string } };
    if (!res.ok) {
      const detail = json.error?.message ?? json.error?.code ?? `HTTP ${res.status}`;
      throw new StripeError(res.status === 404 ? 404 : 502, `Stripe said: ${detail}`);
    }
    return json as T;
  }
}

export interface StripeInvoice {
  id: string;
  object?: string;
  customer?: string | { id: string } | null;
  customer_name?: string | null;
  customer_email?: string | null;
  number?: string | null;
  description?: string | null;
  status?: string | null;
  total?: number;
  amount_paid?: number;
  due_date?: number | null;
  hosted_invoice_url?: string | null;
  metadata?: Record<string, string>;
  status_transitions?: { paid_at?: number | null };
  subscription?: string | null;
  parent?: { subscription_details?: unknown } | null;
}

/** Stripe's invoice statuses in the words the admin and portal already use. */
export function invoiceStatus(invoice: Pick<StripeInvoice, 'status' | 'amount_paid'>): string {
  switch (invoice.status) {
    case 'open':
      return (invoice.amount_paid ?? 0) > 0 ? 'partially_paid' : 'unpaid';
    case 'void':
      return 'canceled';
    case 'uncollectible':
      return 'failed';
    default:
      return invoice.status ?? 'unknown';
  }
}

/** A Unix time as a date in Minnesota. */
function chicagoDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
}

/** Maps a Stripe invoice to a row for the `invoices` table. */
export function stripeInvoiceRow(invoice: StripeInvoice) {
  const customer = typeof invoice.customer === 'object' ? invoice.customer?.id : invoice.customer;
  const status = invoiceStatus(invoice);
  const paidAt = invoice.status_transitions?.paid_at;
  return {
    stripe_invoice_id: invoice.id,
    stripe_customer_id: customer ?? null,
    invoice_number: invoice.number ?? null,
    title: invoice.metadata?.['title'] || invoice.description || null,
    recipient_name: invoice.customer_name ?? null,
    recipient_email: invoice.customer_email ?? null,
    amount: invoice.total != null ? invoice.total / 100 : null,
    status,
    due_date: invoice.due_date ? chicagoDate(invoice.due_date) : null,
    paid_at: status === 'paid' ? new Date((paidAt ?? Date.now() / 1000) * 1000).toISOString() : null,
    public_url: invoice.hosted_invoice_url ?? null,
  };
}

const TOLERANCE_SECONDS = 300;

/** Verifies a `Stripe-Signature` header against the raw body (Stripe's v1 scheme). */
export function verifyStripeSignature(
  rawBody: string,
  header: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const timestamp = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return false;

  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest();
  return signatures.some((sig) => {
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

interface StripePrice {
  nickname?: string | null;
  lookup_key?: string | null;
  unit_amount?: number | null;
  recurring?: { interval?: string } | null;
  product?: string | { name?: string } | null;
}

interface StripeSubscription {
  id: string;
  customer: string | { id: string };
  status: string;
  cancel_at_period_end?: boolean;
  current_period_end?: number;
  items?: { data?: Array<{ price?: StripePrice; current_period_end?: number }> };
}

interface StripeCustomer {
  id: string;
  email?: string | null;
}

export interface StripeEvent {
  type: string;
  data: { object: unknown };
}

/** Maps a Stripe subscription to a row for the `subscriptions` table. */
export function subscriptionRow(sub: StripeSubscription) {
  const item = sub.items?.data?.[0];
  const price = item?.price;
  const productName = typeof price?.product === 'object' ? price.product?.name : undefined;
  const periodEnd = item?.current_period_end ?? sub.current_period_end;
  return {
    stripe_subscription_id: sub.id,
    stripe_customer_id: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
    plan_name: price?.nickname ?? productName ?? price?.lookup_key ?? null,
    amount: price?.unit_amount != null ? price.unit_amount / 100 : null,
    billing_interval: price?.recurring?.interval ?? null,
    status: sub.status,
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    cancel_at_period_end: sub.cancel_at_period_end ?? false,
  };
}

export type StripeOutcome = 'saved' | 'linked' | 'ignored';

/**
 * Applies one invoice event. Subscription invoices are skipped (those are
 * product or support-plan billing). Other invoices are kept when the admin made
 * them or the customer is linked to a client.
 */
async function handleInvoiceEvent(event: StripeEvent, db: SupabaseRest): Promise<StripeOutcome> {
  const invoice = event.data.object as StripeInvoice;
  if (!invoice?.id || invoice.subscription || invoice.parent?.subscription_details) return 'ignored';

  if (event.type === 'invoice.deleted') {
    await db.update('invoices', `stripe_invoice_id=${eq(invoice.id)}`, { status: 'canceled' });
    return 'saved';
  }

  const row = stripeInvoiceRow(invoice);
  let clientId: string | null = null;
  if (row.stripe_customer_id) {
    const byId = await db.select<{ id: string }>(
      `clients?select=id&stripe_customer_id=${eq(row.stripe_customer_id)}`,
    );
    clientId = byId[0]?.id ?? null;
  }
  if (!clientId && invoice.metadata?.['source'] !== INVOICE_SOURCE) return 'ignored';

  // Leave client_id out when unknown, so a manual link made in the admin
  // isn't wiped by a later webhook for the same invoice.
  await db.upsert('invoices', clientId ? { ...row, client_id: clientId } : row, 'stripe_invoice_id');
  return 'saved';
}

/**
 * Applies one Stripe event to the database.
 * - customer.created/updated: links a client with the same email (no ID yet).
 * - invoice.*: saves one-off job invoices (see handleInvoiceEvent).
 * - customer.subscription.*: saves the subscription, but only for customers
 *   linked to a client, so other products on the same Stripe account
 *   (InfiniTrack, InfiniHerd) don't show up as support plans.
 */
export async function handleStripeEvent(event: StripeEvent, db: SupabaseRest): Promise<StripeOutcome> {
  if (event.type === 'customer.created' || event.type === 'customer.updated') {
    const customer = event.data.object as StripeCustomer;
    if (!customer.email) return 'ignored';
    const matches = await db.select<{ id: string }>(
      `clients?select=id&email=${ieq(customer.email)}&stripe_customer_id=is.null`,
    );
    if (matches.length !== 1) return 'ignored';
    await db.update('clients', `id=${eq(matches[0].id)}`, { stripe_customer_id: customer.id });
    return 'linked';
  }

  if (event.type.startsWith('invoice.') && !event.type.startsWith('invoice.upcoming')) {
    return handleInvoiceEvent(event, db);
  }

  if (event.type.startsWith('customer.subscription.')) {
    const row = subscriptionRow(event.data.object as StripeSubscription);
    const clients = await db.select<{ id: string }>(
      `clients?select=id&stripe_customer_id=${eq(row.stripe_customer_id)}`,
    );
    if (clients.length === 0) return 'ignored';
    await db.upsert('subscriptions', { ...row, client_id: clients[0].id }, 'stripe_subscription_id');
    return 'saved';
  }

  return 'ignored';
}
