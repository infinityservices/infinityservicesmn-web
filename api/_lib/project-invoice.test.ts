import { describe, expect, it, vi } from 'vitest';
import {
  HttpError,
  assertAdmin,
  cancelInvoice,
  createProjectInvoice,
  dueTimestamp,
  invoiceParts,
  parseCreateInput,
  refreshInvoices,
  sendInvoice,
} from './project-invoice';
import { StripeApi } from './stripe';
import type { SupabaseRest } from './supabase-rest';

const TODAY = '2026-11-05';
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const CLIENT_ID = '22222222-2222-4222-8222-222222222222';

function fakeDb(selectResults: unknown[][]) {
  const queue = [...selectResults];
  const db = {
    select: vi.fn(async () => queue.shift() ?? []),
    upsert: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    insert: vi.fn(async () => undefined),
  };
  return db as typeof db & SupabaseRest;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A fake Stripe API that answers by method + path and records every call. */
function fakeStripe(routes: Record<string, unknown | unknown[]>) {
  const calls: Array<{ method: string; path: string; body: URLSearchParams; headers: Record<string, string> }> = [];
  const queues = new Map(Object.entries(routes).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]));
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const full = String(url).replace('https://api.stripe.com/v1', '');
    const path = full.split('?')[0];
    const method = init?.method ?? 'GET';
    calls.push({ method, path, body: new URLSearchParams(String(init?.body ?? '')), headers: init?.headers as Record<string, string> });
    const queue = queues.get(`${method} ${path}`);
    if (!queue?.length) return json({ error: { message: `No such route ${method} ${path}` } }, 404);
    return json(queue.length > 1 ? queue.shift() : queue[0]);
  });
  return { api: new StripeApi({ secretKey: 'sk_test' }, fetchImpl as typeof fetch), calls };
}

const input = (over: Record<string, unknown> = {}) => ({
  projectId: PROJECT_ID,
  amount: 800,
  split: true,
  depositDue: TODAY,
  balanceDue: '2026-11-30',
  description: '',
  ...over,
});

describe('parseCreateInput', () => {
  it('converts dollars to cents and defaults the deposit date to today', () => {
    const r = parseCreateInput(input({ amount: '412.5', depositDue: '' }), TODAY);
    expect(r.cents).toBe(41250);
    expect(r.depositDue).toBe(TODAY);
  });

  it.each([
    [{ projectId: 'nope' }, 'Missing project.'],
    [{ amount: 0 }, 'Enter an amount'],
    [{ balanceDue: '2026-11-01' }, 'in the past'],
    [{ depositDue: '2026-12-15' }, 'deposit must be due before'],
  ])('rejects %o', (over, message) => {
    expect(() => parseCreateInput(input(over), TODAY)).toThrow(message);
  });
});

describe('invoiceParts', () => {
  it('splits into a deposit and a balance, odd cent on the deposit', () => {
    expect(invoiceParts(80001, true, TODAY, '2026-11-30')).toEqual([
      { part: 'deposit', cents: 40001, dueDate: TODAY },
      { part: 'balance', cents: 40000, dueDate: '2026-11-30' },
    ]);
  });

  it('is one invoice when not split', () => {
    expect(invoiceParts(30000, false, TODAY, '2026-11-30')).toEqual([
      { part: 'full', cents: 30000, dueDate: '2026-11-30' },
    ]);
  });
});

describe('dueTimestamp', () => {
  it('is the end of the due day in Minnesota', () => {
    expect(new Date(dueTimestamp('2026-11-30') * 1000).toISOString()).toBe('2026-12-01T05:00:00.000Z');
  });
});

describe('assertAdmin', () => {
  it('rejects a missing token without calling Supabase', async () => {
    const f = vi.fn();
    await expect(assertAdmin(undefined, 'https://x', 'pk', f)).rejects.toMatchObject({ status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it('rejects a signed-in non-admin', async () => {
    const f = vi.fn(async () => json(false));
    await expect(assertAdmin('jwt', 'https://x', 'pk', f as typeof fetch)).rejects.toMatchObject({ status: 403 });
  });

  it('accepts an admin, checking with the caller’s own token', async () => {
    const f = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) => json(true));
    await assertAdmin('jwt', 'https://x', 'pk', f as typeof fetch);
    const headers = f.mock.calls[0][1]!.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer jwt');
    expect(headers['apikey']).toBe('pk');
  });
});

const project = (client: Record<string, unknown> = {}) => ({
  id: PROJECT_ID,
  title: 'Booking page',
  quoted_amount: 800,
  client_id: CLIENT_ID,
  clients: { id: CLIENT_ID, name: 'Ann Lee', business: 'Lee Farms', email: 'ann@example.com', stripe_customer_id: null, ...client },
});

const draft = (id: string, cents: number, over: Record<string, unknown> = {}) => ({
  id,
  customer: 'cus_1',
  status: 'draft',
  total: cents,
  amount_paid: 0,
  metadata: { title: 'Booking page' },
  ...over,
});

describe('createProjectInvoice', () => {
  it('creates the Stripe customer and two draft invoices for a split job', async () => {
    const db = fakeDb([[project()], []]);
    const { api, calls } = fakeStripe({
      'GET /customers': { data: [] },
      'POST /customers': { id: 'cus_1' },
      'POST /invoices': [{ id: 'in_dep' }, { id: 'in_bal' }],
      'POST /invoiceitems': { id: 'ii_1' },
      'GET /invoices/in_dep': draft('in_dep', 40000),
      'GET /invoices/in_bal': draft('in_bal', 40000),
    });

    const result = await createProjectInvoice(input(), { stripe: api, db, today: TODAY });

    expect(result).toEqual({ invoiceIds: ['in_dep', 'in_bal'], status: 'draft' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /customers',
      'POST /customers',
      'POST /invoices',
      'POST /invoiceitems',
      'GET /invoices/in_dep',
      'POST /invoices',
      'POST /invoiceitems',
      'GET /invoices/in_bal',
    ]);
    expect(calls[1].body.get('name')).toBe('Ann Lee (Lee Farms)');
    expect(calls[2].body.get('collection_method')).toBe('send_invoice');
    expect(calls[2].body.get('auto_advance')).toBe('false');
    expect(calls[2].body.get('metadata[part]')).toBe('deposit');
    expect(calls[2].body.get('metadata[title]')).toBe('Booking page (50% deposit)');
    expect(calls[2].body.get('due_date')).toBe(String(dueTimestamp(TODAY)));
    expect(calls[3].body.get('amount')).toBe('40000');
    expect(calls[3].body.get('invoice')).toBe('in_dep');
    expect(calls[5].body.get('due_date')).toBe(String(dueTimestamp('2026-11-30')));
    expect(calls[2].headers['Idempotency-Key']).toBeTruthy();
    // Nothing is finalized or sent: drafts are never emailed automatically.
    expect(calls.some((c) => c.path.endsWith('/send') || c.path.endsWith('/finalize'))).toBe(false);

    expect(db.update).toHaveBeenCalledWith('clients', `id=eq.${CLIENT_ID}`, { stripe_customer_id: 'cus_1' });
    expect(db.upsert).toHaveBeenCalledTimes(2);
    expect(db.upsert).toHaveBeenCalledWith(
      'invoices',
      expect.objectContaining({ stripe_invoice_id: 'in_dep', client_id: CLIENT_ID, project_id: PROJECT_ID, status: 'draft', amount: 400 }),
      'stripe_invoice_id',
    );
    expect(db.insert).toHaveBeenCalledWith('activity', expect.objectContaining({ project_id: PROJECT_ID }));
  });

  it('reuses a linked Stripe customer and makes one invoice when not split', async () => {
    const db = fakeDb([[project({ stripe_customer_id: 'cus_9' })], []]);
    const { api, calls } = fakeStripe({
      'POST /invoices': { id: 'in_1' },
      'POST /invoiceitems': { id: 'ii_1' },
      'GET /invoices/in_1': draft('in_1', 80000),
    });
    await createProjectInvoice(input({ split: false }), { stripe: api, db, today: TODAY });
    expect(calls.some((c) => c.path.startsWith('/customers'))).toBe(false);
    expect(calls[0].body.get('customer')).toBe('cus_9');
    expect(calls[1].body.get('amount')).toBe('80000');
    expect(db.update).not.toHaveBeenCalled();
  });

  it('reuses an existing Stripe customer with the same email', async () => {
    const db = fakeDb([[project()], []]);
    const { api, calls } = fakeStripe({
      'GET /customers': { data: [{ id: 'cus_old' }] },
      'POST /invoices': { id: 'in_1' },
      'POST /invoiceitems': { id: 'ii_1' },
      'GET /invoices/in_1': draft('in_1', 80000),
    });
    await createProjectInvoice(input({ split: false }), { stripe: api, db, today: TODAY });
    expect(calls.some((c) => c.method === 'POST' && c.path === '/customers')).toBe(false);
    expect(db.update).toHaveBeenCalledWith('clients', `id=eq.${CLIENT_ID}`, { stripe_customer_id: 'cus_old' });
  });

  it('refuses a second open invoice for the same project', async () => {
    const db = fakeDb([[project()], [{ invoice_number: '0007', status: 'unpaid' }]]);
    const { api, calls } = fakeStripe({});
    await expect(createProjectInvoice(input(), { stripe: api, db, today: TODAY })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('#0007'),
    });
    expect(calls).toHaveLength(0);
  });

  it('needs a client email when there is no Stripe customer yet', async () => {
    const db = fakeDb([[project({ email: null })], []]);
    const { api } = fakeStripe({});
    await expect(createProjectInvoice(input(), { stripe: api, db, today: TODAY })).rejects.toThrow('Add an email');
  });
});

describe('sendInvoice', () => {
  const known = [{ client_id: CLIENT_ID, project_id: PROJECT_ID, title: 'Booking page' }];

  it('finalizes and sends a draft, then logs it', async () => {
    const db = fakeDb([known]);
    const { api, calls } = fakeStripe({
      'GET /invoices/in_1': draft('in_1', 40000),
      'POST /invoices/in_1/finalize': draft('in_1', 40000, { status: 'open' }),
      'POST /invoices/in_1/send': draft('in_1', 40000, { status: 'open', number: 'AB-0008', hosted_invoice_url: 'https://pay' }),
    });
    const result = await sendInvoice('in_1', { stripe: api, db });
    expect(result).toEqual({ status: 'unpaid', publicUrl: 'https://pay' });
    expect(calls.map((c) => c.path)).toEqual(['/invoices/in_1', '/invoices/in_1/finalize', '/invoices/in_1/send']);
    expect(db.upsert).toHaveBeenCalledWith('invoices', expect.objectContaining({ status: 'unpaid', invoice_number: 'AB-0008' }), 'stripe_invoice_id');
    expect(db.insert).toHaveBeenCalledWith('activity', expect.objectContaining({ kind: 'email' }));
  });

  it('does not re-send an invoice that is no longer a draft', async () => {
    const db = fakeDb([known]);
    const { api, calls } = fakeStripe({ 'GET /invoices/in_1': draft('in_1', 1, { status: 'open' }) });
    await expect(sendInvoice('in_1', { stripe: api, db })).rejects.toMatchObject({ status: 409 });
    expect(calls).toHaveLength(1);
  });

  it('only sends invoices the admin knows about', async () => {
    const { api, calls } = fakeStripe({});
    await expect(sendInvoice('in_zzz', { stripe: api, db: fakeDb([[]]) })).rejects.toMatchObject({ status: 404 });
    expect(calls).toHaveLength(0);
  });

  it('rejects IDs that are not Stripe invoice IDs', async () => {
    const { api } = fakeStripe({});
    await expect(sendInvoice('inv:1', { stripe: api, db: fakeDb([]) })).rejects.toMatchObject({ status: 400 });
  });

  it('passes Stripe errors through with their message', async () => {
    const db = fakeDb([known]);
    const { api } = fakeStripe({});
    const err = await sendInvoice('in_1', { stripe: api, db }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.message).toContain('Stripe said');
  });
});

describe('cancelInvoice', () => {
  const known = [{ client_id: CLIENT_ID, project_id: PROJECT_ID, title: 'Booking page' }];

  it('voids a sent, unpaid invoice', async () => {
    const db = fakeDb([known]);
    const { api, calls } = fakeStripe({
      'GET /invoices/in_1': draft('in_1', 1, { status: 'open', number: 'AB-1' }),
      'POST /invoices/in_1/void': draft('in_1', 1, { status: 'void' }),
    });
    expect(await cancelInvoice('in_1', { stripe: api, db })).toEqual({ status: 'canceled' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /invoices/in_1', 'POST /invoices/in_1/void']);
    expect(db.update).toHaveBeenCalledWith('invoices', 'stripe_invoice_id=eq.in_1', { status: 'canceled' });
    expect(db.insert).toHaveBeenCalledWith('activity', expect.objectContaining({ kind: 'note' }));
  });

  it('deletes a draft instead, since it was never sent', async () => {
    const db = fakeDb([known]);
    const { api, calls } = fakeStripe({
      'GET /invoices/in_1': draft('in_1', 1),
      'DELETE /invoices/in_1': { deleted: true },
    });
    await cancelInvoice('in_1', { stripe: api, db });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'DELETE']);
  });

  it('just records an invoice already voided in Stripe', async () => {
    const db = fakeDb([known]);
    const { api, calls } = fakeStripe({ 'GET /invoices/in_1': draft('in_1', 1, { status: 'void' }) });
    await cancelInvoice('in_1', { stripe: api, db });
    expect(calls).toHaveLength(1);
    expect(db.update).toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'paid' }, 'Refund it'],
    [{ status: 'open', amount_paid: 500 }, 'credit note'],
  ])('refuses to cancel %o', async (over, message) => {
    const db = fakeDb([known]);
    const { api } = fakeStripe({ 'GET /invoices/in_1': draft('in_1', 1, over) });
    await expect(cancelInvoice('in_1', { stripe: api, db })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(message),
    });
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe('refreshInvoices', () => {
  it('re-reads every open Stripe invoice and counts status changes', async () => {
    const db = fakeDb([
      [
        { stripe_invoice_id: 'in_1', status: 'unpaid' },
        { stripe_invoice_id: 'in_2', status: 'unpaid' },
      ],
    ]);
    const { api } = fakeStripe({
      'GET /invoices/in_1': draft('in_1', 1, { status: 'paid' }),
      'GET /invoices/in_2': draft('in_2', 1, { status: 'open' }),
    });
    expect(await refreshInvoices(undefined, { stripe: api, db })).toEqual({ checked: 2, changed: 1 });
    expect(db.select.mock.calls[0]).toEqual([expect.stringContaining('stripe_invoice_id=not.is.null&status=in.(draft,unpaid')]);
    expect(db.upsert).toHaveBeenCalledWith('invoices', expect.objectContaining({ stripe_invoice_id: 'in_1', status: 'paid' }), 'stripe_invoice_id');
  });

  it('marks a draft deleted in Stripe as canceled', async () => {
    const db = fakeDb([[{ stripe_invoice_id: 'in_1', status: 'draft' }]]);
    const { api } = fakeStripe({});
    expect(await refreshInvoices(['in_1'], { stripe: api, db })).toEqual({ checked: 1, changed: 1 });
    expect(db.update).toHaveBeenCalledWith('invoices', 'stripe_invoice_id=eq.in_1', { status: 'canceled' });
  });

  it('rejects malformed invoice IDs', async () => {
    const { api } = fakeStripe({});
    await expect(refreshInvoices(['in_1', 'bad)id'], { stripe: api, db: fakeDb([]) })).rejects.toMatchObject({ status: 400 });
  });
});
