import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  INVOICE_SOURCE,
  formEncode,
  handleStripeEvent,
  stripeInvoiceRow,
  subscriptionRow,
  verifyStripeSignature,
} from './stripe';
import type { SupabaseRest } from './supabase-rest';

function fakeDb(selectResults: unknown[][] = []) {
  const queue = [...selectResults];
  return {
    select: vi.fn(async () => queue.shift() ?? []),
    upsert: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
  };
}

describe('verifyStripeSignature', () => {
  const secret = 'whsec_test';
  const body = '{"id":"evt_1"}';
  const now = 1_800_000_000;
  const sign = (t: number) =>
    createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

  it('accepts a valid signature', () => {
    expect(verifyStripeSignature(body, `t=${now},v1=${sign(now)}`, secret, now)).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(verifyStripeSignature(body + ' ', `t=${now},v1=${sign(now)}`, secret, now)).toBe(false);
  });

  it('rejects an old timestamp', () => {
    expect(verifyStripeSignature(body, `t=${now - 600},v1=${sign(now - 600)}`, secret, now)).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verifyStripeSignature(body, undefined, secret, now)).toBe(false);
  });
});

describe('subscriptionRow', () => {
  it('maps price, period end (item-level) and customer', () => {
    const row = subscriptionRow({
      id: 'sub_1',
      customer: 'cus_1',
      status: 'active',
      items: {
        data: [
          {
            price: { nickname: 'Standard support', unit_amount: 15000, recurring: { interval: 'month' } },
            current_period_end: 1_800_000_000,
          },
        ],
      },
    });
    expect(row).toMatchObject({
      stripe_subscription_id: 'sub_1',
      stripe_customer_id: 'cus_1',
      plan_name: 'Standard support',
      amount: 150,
      billing_interval: 'month',
      status: 'active',
      cancel_at_period_end: false,
    });
    expect(row.current_period_end).toBe(new Date(1_800_000_000_000).toISOString());
  });
});

describe('handleStripeEvent', () => {
  const subEvent = {
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_1', customer: 'cus_1', status: 'active' } },
  };

  it('saves a subscription for a linked client', async () => {
    const db = fakeDb([[{ id: 'client-1' }]]);
    expect(await handleStripeEvent(subEvent, db as unknown as SupabaseRest)).toBe('saved');
    expect(db.upsert).toHaveBeenCalledWith(
      'subscriptions',
      expect.objectContaining({ stripe_subscription_id: 'sub_1', client_id: 'client-1' }),
      'stripe_subscription_id',
    );
  });

  it('ignores subscriptions from customers who are not clients (e.g. InfiniTrack)', async () => {
    const db = fakeDb([[]]);
    expect(await handleStripeEvent(subEvent, db as unknown as SupabaseRest)).toBe('ignored');
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it('links a client by email when a customer is created', async () => {
    const db = fakeDb([[{ id: 'client-1' }]]);
    const outcome = await handleStripeEvent(
      { type: 'customer.created', data: { object: { id: 'cus_9', email: 'a@b.co' } } },
      db as unknown as SupabaseRest,
    );
    expect(outcome).toBe('linked');
    expect(db.update).toHaveBeenCalledWith('clients', 'id=eq.client-1', { stripe_customer_id: 'cus_9' });
  });
});

describe('formEncode', () => {
  it('nests objects and arrays the way Stripe expects', () => {
    expect(decodeURIComponent(formEncode({ a: 1, m: { k: 'v' }, l: ['x'], skip: undefined }))).toBe(
      'a=1&m[k]=v&l[0]=x',
    );
  });
});

describe('stripeInvoiceRow', () => {
  it('maps a Stripe invoice to an invoices row', () => {
    const row = stripeInvoiceRow({
      id: 'in_1',
      customer: 'cus_1',
      customer_name: 'Jane Doe',
      customer_email: 'j@x.co',
      number: 'ABC-0001',
      status: 'open',
      amount_paid: 0,
      total: 40000,
      due_date: 1_796_000_000,
      hosted_invoice_url: 'https://invoice.stripe.com/i/x',
      metadata: { title: 'Website (50% deposit)' },
    });
    expect(row).toMatchObject({
      stripe_invoice_id: 'in_1',
      stripe_customer_id: 'cus_1',
      invoice_number: 'ABC-0001',
      title: 'Website (50% deposit)',
      recipient_name: 'Jane Doe',
      amount: 400,
      status: 'unpaid',
      paid_at: null,
      public_url: 'https://invoice.stripe.com/i/x',
    });
    expect(row.due_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it.each([
    [{ status: 'open', amount_paid: 100 }, 'partially_paid'],
    [{ status: 'void' }, 'canceled'],
    [{ status: 'uncollectible' }, 'failed'],
    [{ status: 'draft' }, 'draft'],
  ])('maps %o to %s', (over, status) => {
    expect(stripeInvoiceRow({ id: 'in_1', ...over }).status).toBe(status);
  });

  it('records when it was paid', () => {
    const row = stripeInvoiceRow({ id: 'in_1', status: 'paid', status_transitions: { paid_at: 1_800_000_000 } });
    expect(row.paid_at).toBe(new Date(1_800_000_000_000).toISOString());
  });
});

describe('handleStripeEvent (invoices)', () => {
  const invoice = (over: Record<string, unknown> = {}) => ({
    type: 'invoice.paid',
    data: { object: { id: 'in_1', object: 'invoice', customer: 'cus_1', status: 'paid', ...over } },
  });

  it('attaches to the client with the same Stripe customer ID', async () => {
    const db = fakeDb([[{ id: 'client-1' }]]);
    expect(await handleStripeEvent(invoice(), db as unknown as SupabaseRest)).toBe('saved');
    expect(db.upsert).toHaveBeenCalledWith(
      'invoices',
      expect.objectContaining({ client_id: 'client-1', status: 'paid' }),
      'stripe_invoice_id',
    );
  });

  it('saves admin-made invoices without a client_id when the customer is unlinked', async () => {
    const db = fakeDb([[]]);
    await handleStripeEvent(invoice({ metadata: { source: INVOICE_SOURCE } }), db as unknown as SupabaseRest);
    const row = db.upsert.mock.calls[0][1] as Record<string, unknown>;
    expect(row).not.toHaveProperty('client_id');
  });

  it('ignores other products\' invoices for unlinked customers', async () => {
    const db = fakeDb([[]]);
    expect(await handleStripeEvent(invoice(), db as unknown as SupabaseRest)).toBe('ignored');
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it('ignores subscription invoices', async () => {
    const db = fakeDb([[{ id: 'client-1' }]]);
    const event = invoice({ parent: { subscription_details: { subscription: 'sub_1' } } });
    expect(await handleStripeEvent(event, db as unknown as SupabaseRest)).toBe('ignored');
  });

  it('marks deleted drafts canceled', async () => {
    const db = fakeDb();
    await handleStripeEvent({ type: 'invoice.deleted', data: { object: { id: 'in_1' } } }, db as unknown as SupabaseRest);
    expect(db.update).toHaveBeenCalledWith('invoices', 'stripe_invoice_id=eq.in_1', { status: 'canceled' });
  });
});
