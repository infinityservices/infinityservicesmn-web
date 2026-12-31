import { randomUUID } from 'node:crypto';
import {
  INVOICE_SOURCE,
  StripeApi,
  StripeError,
  stripeInvoiceRow,
  type StripeInvoice,
} from './stripe';
import { eq, type SupabaseRest } from './supabase-rest';

/** Jobs at or above this amount are billed 50% up front, 50% on completion. */
export const SPLIT_THRESHOLD = 500;

/**
 * The publishable key is public (it ships in the browser bundle). It is used
 * here only to ask Supabase whether the caller's own login is an admin.
 */
export const DEFAULT_PUBLISHABLE_KEY = 'sb_publishable_e6cm95-aqZtNaGSophD8zg_fO7aisnK';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Confirms the caller's own Supabase login is an admin (their token + am_i_admin). */
export async function assertAdmin(
  accessToken: string | undefined,
  supabaseUrl: string,
  publishableKey: string,
  fetchImpl: typeof fetch = fetch,
  refusal = 'Only the admin can create invoices.',
): Promise<void> {
  if (!accessToken) throw new HttpError(401, 'Sign in first.');
  const res = await fetchImpl(`${supabaseUrl}/rest/v1/rpc/am_i_admin`, {
    method: 'POST',
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  if (!res.ok || (await res.json().catch(() => false)) !== true) {
    throw new HttpError(403, refusal);
  }
}

interface ClientRow {
  id: string;
  name: string;
  business: string | null;
  email: string | null;
  stripe_customer_id: string | null;
}

interface ProjectRow {
  id: string;
  title: string;
  quoted_amount: number | null;
  client_id: string;
  clients: ClientRow | null;
}

export interface CreateInvoiceInput {
  projectId: unknown;
  amount: unknown;
  split: unknown;
  depositDue: unknown;
  balanceDue: unknown;
  description: unknown;
}

/** Validates and normalises the admin's invoice form. */
export function parseCreateInput(input: CreateInvoiceInput, today: string) {
  const projectId = typeof input.projectId === 'string' ? input.projectId : '';
  if (!UUID.test(projectId)) throw new HttpError(400, 'Missing project.');

  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount < 1 || amount > 100_000) {
    throw new HttpError(400, 'Enter an amount between $1 and $100,000.');
  }
  const cents = Math.round(amount * 100);

  const split = input.split === true;
  const balanceDue = typeof input.balanceDue === 'string' ? input.balanceDue : '';
  const depositDue =
    typeof input.depositDue === 'string' && input.depositDue ? input.depositDue : today;
  if (!DATE.test(balanceDue)) throw new HttpError(400, 'Pick a due date.');
  if (balanceDue < today) throw new HttpError(400, 'The due date is in the past.');
  if (split) {
    if (!DATE.test(depositDue) || depositDue < today)
      throw new HttpError(400, 'Pick a deposit due date.');
    if (depositDue > balanceDue)
      throw new HttpError(400, 'The deposit must be due before the final payment.');
  }

  const description =
    typeof input.description === 'string' && input.description.trim()
      ? input.description.trim().slice(0, 1000)
      : null;

  return { projectId, cents, split, depositDue, balanceDue, description };
}

/** One invoice to create: the whole job, or one half of a 50/50 split. */
export interface InvoicePart {
  part: 'full' | 'deposit' | 'balance';
  cents: number;
  dueDate: string;
}

/** The full amount, or a 50% deposit plus the balance (the odd cent goes on the deposit). */
export function invoiceParts(
  cents: number,
  split: boolean,
  depositDue: string,
  balanceDue: string,
): InvoicePart[] {
  if (!split) return [{ part: 'full', cents, dueDate: balanceDue }];
  const deposit = Math.ceil(cents / 2);
  return [
    { part: 'deposit', cents: deposit, dueDate: depositDue },
    { part: 'balance', cents: cents - deposit, dueDate: balanceDue },
  ];
}

/** End of the due day in Minnesota, as Stripe's Unix due_date (05:00 UTC the next day). */
export function dueTimestamp(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d + 1, 5, 0) / 1000);
}

const PART_LABEL: Record<InvoicePart['part'], string> = {
  full: '',
  deposit: ' (50% deposit)',
  balance: ' (50% on completion)',
};

/** Finds or creates the client's Stripe customer, and remembers it on the client. */
async function stripeCustomerFor(
  client: ClientRow,
  stripe: StripeApi,
  db: SupabaseRest,
): Promise<string> {
  if (client.stripe_customer_id) return client.stripe_customer_id;
  if (!client.email)
    throw new HttpError(400, 'Add an email for this client first, so Stripe can send the invoice.');

  const found = await stripe.request<{ data?: Array<{ id: string }> }>('GET', '/customers', {
    email: client.email,
    limit: 1,
  });
  let customerId = found.data?.[0]?.id;
  if (!customerId) {
    const created = await stripe.request<{ id: string }>(
      'POST',
      '/customers',
      {
        name: client.business ? `${client.name} (${client.business})` : client.name,
        email: client.email,
        metadata: { client_id: client.id, source: INVOICE_SOURCE },
      },
      randomUUID(),
    );
    customerId = created.id;
  }
  await db.update('clients', `id=${eq(client.id)}`, { stripe_customer_id: customerId });
  return customerId;
}

/**
 * Creates draft Stripe invoices for a project: one, or a deposit and a balance
 * invoice for a 50/50 split. Nothing is emailed until the admin sends each one
 * (see sendInvoice), so they can be reviewed in Stripe first.
 */
export async function createProjectInvoice(
  input: CreateInvoiceInput,
  deps: { stripe: StripeApi; db: SupabaseRest; today: string },
) {
  const req = parseCreateInput(input, deps.today);
  const { stripe, db } = deps;

  const [project] = await db.select<ProjectRow>(
    `projects?select=id,title,quoted_amount,client_id,clients(id,name,business,email,stripe_customer_id)&id=${eq(req.projectId)}`,
  );
  if (!project?.clients) throw new HttpError(404, 'That project no longer exists.');

  const open = await db.select<{ invoice_number: string | null; status: string }>(
    `invoices?select=invoice_number,status&project_id=${eq(project.id)}&status=not.in.(canceled,failed)`,
  );
  if (open.length) {
    const label = open[0].invoice_number
      ? `#${open[0].invoice_number}`
      : `a ${open[0].status} invoice`;
    throw new HttpError(409, `This project already has ${label}. Cancel it to make a new one.`);
  }

  const customerId = await stripeCustomerFor(project.clients, stripe, db);
  const created: string[] = [];
  for (const part of invoiceParts(req.cents, req.split, req.depositDue, req.balanceDue)) {
    const title = `${project.title}${PART_LABEL[part.part]}`.slice(0, 255);
    const draft = await stripe.request<StripeInvoice>(
      'POST',
      '/invoices',
      {
        customer: customerId,
        collection_method: 'send_invoice',
        due_date: dueTimestamp(part.dueDate),
        auto_advance: false,
        pending_invoice_items_behavior: 'exclude',
        description: req.description ?? undefined,
        metadata: { source: INVOICE_SOURCE, project_id: project.id, part: part.part, title },
      },
      randomUUID(),
    );
    await stripe.request(
      'POST',
      '/invoiceitems',
      {
        customer: customerId,
        invoice: draft.id,
        amount: part.cents,
        currency: 'usd',
        description: title,
      },
      randomUUID(),
    );
    const invoice = await stripe.request<StripeInvoice>('GET', invoicePath(draft.id));
    const row = { ...stripeInvoiceRow(invoice), client_id: project.client_id, project_id: project.id };
    await db.upsert('invoices', row, 'stripe_invoice_id');
    created.push(invoice.id);
  }

  await db.insert('activity', {
    client_id: project.client_id,
    project_id: project.id,
    kind: 'note',
    body: `Drafted ${req.split ? 'Stripe invoices' : 'a Stripe invoice'} for ${formatCents(req.cents)} for “${project.title}”${req.split ? ' (50% deposit, 50% on completion)' : ''}.`,
  });
  return { invoiceIds: created, status: 'draft' };
}

const INVOICE_ID = /^in_[A-Za-z0-9]{1,190}$/;

/** Statuses that can still change, so are worth re-checking. */
export const OPEN_STATUSES = ['draft', 'unpaid', 'partially_paid'];

function invoicePath(id: string) {
  return `/invoices/${encodeURIComponent(id)}`;
}

function checkId(id: unknown): string {
  if (typeof id !== 'string' || !INVOICE_ID.test(id)) throw new HttpError(400, 'Missing invoice.');
  return id;
}

/** Stripe's errors as HttpErrors, so the handler shows their message. */
function asHttp(err: unknown): never {
  if (err instanceof StripeError) throw new HttpError(err.status, err.message);
  throw err;
}

/**
 * Re-reads invoices from Stripe and updates their rows, for when a change made
 * in Stripe hasn't arrived by webhook. With no IDs, re-checks every invoice
 * that is still open. Returns how many rows changed status.
 */
export async function refreshInvoices(
  stripeInvoiceIds: unknown,
  deps: { stripe: StripeApi; db: SupabaseRest },
) {
  const { stripe, db } = deps;
  let rows: Array<{ stripe_invoice_id: string; status: string }>;
  if (Array.isArray(stripeInvoiceIds) && stripeInvoiceIds.length) {
    const ids = stripeInvoiceIds.filter(
      (id): id is string => typeof id === 'string' && INVOICE_ID.test(id),
    );
    if (ids.length !== stripeInvoiceIds.length || ids.length > 50)
      throw new HttpError(400, 'Bad invoice list.');
    rows = await db.select(
      `invoices?select=stripe_invoice_id,status&stripe_invoice_id=in.(${ids.map((id) => `"${id}"`).join(',')})`,
    );
  } else {
    rows = await db.select(
      `invoices?select=stripe_invoice_id,status&stripe_invoice_id=not.is.null&status=in.(${OPEN_STATUSES.join(',')})&limit=50`,
    );
  }

  let changed = 0;
  for (const row of rows) {
    try {
      const invoice = await stripe.request<StripeInvoice>('GET', invoicePath(row.stripe_invoice_id));
      const fresh = stripeInvoiceRow(invoice);
      if (fresh.status !== row.status) changed++;
      await db.upsert('invoices', fresh, 'stripe_invoice_id');
    } catch (err) {
      // Deleted drafts no longer exist in Stripe.
      if (err instanceof StripeError && err.status === 404 && row.status === 'draft') {
        await db.update('invoices', `stripe_invoice_id=${eq(row.stripe_invoice_id)}`, {
          status: 'canceled',
        });
        changed++;
        continue;
      }
      asHttp(err);
    }
  }
  return { checked: rows.length, changed };
}

interface KnownInvoice {
  client_id: string | null;
  project_id: string | null;
  title: string | null;
}

async function knownInvoice(db: SupabaseRest, id: string): Promise<KnownInvoice> {
  const [known] = await db.select<KnownInvoice>(
    `invoices?select=client_id,project_id,title&stripe_invoice_id=${eq(id)}`,
  );
  if (!known) throw new HttpError(404, 'That invoice is not in the admin.');
  return known;
}

/**
 * Cancels an invoice in Stripe. Sent invoices are voided; drafts were never
 * sent, so they are deleted instead.
 */
export async function cancelInvoice(
  stripeInvoiceId: unknown,
  deps: { stripe: StripeApi; db: SupabaseRest },
) {
  const id = checkId(stripeInvoiceId);
  const { stripe, db } = deps;
  const known = await knownInvoice(db, id);

  try {
    const path = invoicePath(id);
    const current = await stripe.request<StripeInvoice>('GET', path);
    let note = '';
    if (current.status === 'draft') {
      await stripe.request('DELETE', path);
      note = `Deleted draft invoice “${known.title ?? ''}”.`;
    } else if (current.status === 'open' && !current.amount_paid) {
      await stripe.request('POST', `${path}/void`);
      note = `Canceled invoice${current.number ? ` #${current.number}` : ''} “${known.title ?? ''}”.`;
    } else if (current.status !== 'void') {
      throw new HttpError(
        409,
        current.status === 'open'
          ? "This invoice is partly paid, so it can't be canceled. Issue a credit note in Stripe instead."
          : `A ${current.status} invoice can't be canceled. Refund it in Stripe instead.`,
      );
    }

    await db.update('invoices', `stripe_invoice_id=${eq(id)}`, { status: 'canceled' });
    if (note && known.client_id) {
      await db.insert('activity', {
        client_id: known.client_id,
        project_id: known.project_id,
        kind: 'note',
        body: note,
      });
    }
    return { status: 'canceled' };
  } catch (err) {
    asHttp(err);
  }
}

/** Finalizes a draft invoice and has Stripe email it to the client. */
export async function sendInvoice(
  stripeInvoiceId: unknown,
  deps: { stripe: StripeApi; db: SupabaseRest },
) {
  const id = checkId(stripeInvoiceId);
  const { stripe, db } = deps;
  const known = await knownInvoice(db, id);

  try {
    const path = invoicePath(id);
    const current = await stripe.request<StripeInvoice>('GET', path);
    if (current.status !== 'draft') throw new HttpError(409, 'This invoice was already sent.');

    await stripe.request('POST', `${path}/finalize`, { auto_advance: false }, randomUUID());
    const invoice = await stripe.request<StripeInvoice>('POST', `${path}/send`, {}, randomUUID());
    const row = stripeInvoiceRow(invoice);
    await db.upsert('invoices', row, 'stripe_invoice_id');
    if (known.client_id) {
      await db.insert('activity', {
        client_id: known.client_id,
        project_id: known.project_id,
        kind: 'email',
        body: `Sent invoice${invoice.number ? ` #${invoice.number}` : ''} “${known.title ?? ''}” through Stripe.`,
      });
    }
    return { status: row.status, publicUrl: row.public_url };
  } catch (err) {
    asHttp(err);
  }
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 })}`;
}
