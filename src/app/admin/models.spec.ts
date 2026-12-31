import { Invoice, appItemKind, appStatusLabel, invoiceDraftFor, isOverdue, isUnpaid, mergeAppItems, monthlyAmount, openInvoiceFor } from './models';

describe('admin billing helpers', () => {
  const today = new Date('2026-11-04T12:00:00Z');

  it('flags unpaid invoices past their due date as overdue', () => {
    expect(isOverdue({ status: 'unpaid', due_date: '2026-11-01' }, today)).toBeTrue();
    expect(isOverdue({ status: 'unpaid', due_date: '2026-11-10' }, today)).toBeFalse();
    expect(isOverdue({ status: 'paid', due_date: '2026-11-01' }, today)).toBeFalse();
    expect(isOverdue({ status: 'unpaid', due_date: null }, today)).toBeFalse();
  });

  it('treats scheduled and partially paid invoices as unpaid', () => {
    expect(isUnpaid({ status: 'scheduled' })).toBeTrue();
    expect(isUnpaid({ status: 'partially_paid' })).toBeTrue();
    expect(isUnpaid({ status: 'canceled' })).toBeFalse();
  });

  it('normalizes subscription amounts to a monthly figure', () => {
    expect(monthlyAmount({ amount: 150, billing_interval: 'month' })).toBe(150);
    expect(monthlyAmount({ amount: 1200, billing_interval: 'year' })).toBe(100);
    expect(monthlyAmount({ amount: null, billing_interval: 'month' })).toBe(0);
  });
});

import { formatMinutes, monthRange, parseDuration, planUsage } from './models';
import { conversionRate, isOpenTicket, lastDays, percentChange, ticketReplyLink } from './models';

describe('support hours helpers', () => {
  it('computes the calendar month range', () => {
    expect(monthRange(new Date(2026, 1, 14))).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(monthRange(new Date(2026, 11, 31))).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('counts only support entries against the plan allowance', () => {
    const usage = planUsage(
      [
        { minutes: 60, category: 'support' },
        { minutes: 45, category: 'support' },
        { minutes: 300, category: 'project' },
      ],
      'standard',
    );
    expect(usage.used).toBe(105);
    expect(usage.allowance).toBe(90);
    expect(usage.overage).toBe(15);
    expect(usage.remaining).toBe(0);
    expect(usage.overageCharge).toBe(25); // 15 min at $100/hr
  });

  it('reports remaining time under the allowance', () => {
    const usage = planUsage([{ minutes: 20, category: 'support' }], 'priority');
    expect(usage.remaining).toBe(160);
    expect(usage.overage).toBe(0);
    expect(usage.ratio).toBeCloseTo(20 / 180);
  });

  it('formats minutes', () => {
    expect(formatMinutes(30)).toBe('30 min');
    expect(formatMinutes(120)).toBe('2 hr');
    expect(formatMinutes(95)).toBe('1 hr 35 min');
  });

  it('parses durations', () => {
    expect(parseDuration('90')).toBe(90);
    expect(parseDuration('45m')).toBe(45);
    expect(parseDuration('1:30')).toBe(90);
    expect(parseDuration('1.5')).toBe(90);
    expect(parseDuration('1.5h')).toBe(90);
    expect(parseDuration('2 hours')).toBe(120);
    expect(parseDuration('.25')).toBe(15);
    expect(parseDuration('abc')).toBeNull();
    expect(parseDuration('0')).toBeNull();
  });
});

describe('project invoice helpers', () => {
  const today = new Date(2026, 10, 5);

  it('splits jobs of $500 or more and uses the project due date', () => {
    expect(invoiceDraftFor({ quoted_amount: 800, due_date: '2026-11-20' }, today)).toEqual({
      amount: 800,
      split: true,
      depositDue: '2026-11-05',
      balanceDue: '2026-11-20',
      description: '',
    });
  });

  it('bills small jobs in one payment due in two weeks when there is no future due date', () => {
    const draft = invoiceDraftFor({ quoted_amount: 125, due_date: '2026-10-01' }, today);
    expect(draft.split).toBeFalse();
    expect(draft.balanceDue).toBe('2026-11-19');
  });

  it('ignores canceled invoices when finding a project invoice', () => {
    const base = { stripe_invoice_id: 'in_x', project_id: 'p1' } as Invoice;
    expect(openInvoiceFor('p1', [{ ...base, status: 'canceled' }])).toBeUndefined();
    expect(openInvoiceFor('p1', [{ ...base, status: 'draft' }])?.status).toBe('draft');
  });
});

describe('analytics helpers', () => {
  it('computes change and conversion', () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(5, 0)).toBeNull();
    expect(conversionRate(3, 200)).toBe(1.5);
    expect(conversionRate(1, 0)).toBe(0);
  });

  it('gives an inclusive range of days ending today', () => {
    expect(lastDays(7, new Date(2026, 11, 1))).toEqual({ from: '2026-11-25', to: '2026-12-01' });
  });
});

describe('support helpers', () => {
  it('treats new, in progress and waiting as open', () => {
    expect(isOpenTicket({ status: 'waiting' })).toBeTrue();
    expect(isOpenTicket({ status: 'resolved' })).toBeFalse();
  });

  it('puts the ticket number in the reply subject', () => {
    expect(ticketReplyLink({ email: 'a@b.com', number: 1001, subject: 'Sync & stock' })).toBe(
      'mailto:a@b.com?subject=Re%3A%20%5B%231001%5D%20Sync%20%26%20stock',
    );
  });
});

describe('app support helpers', () => {
  const item = (id: string, at: string) => ({
    source: 'inbox' as const, id, kind: 'email' as const, subject: id, contactName: null, contactEmail: null,
    organization: null, status: 'open', statuses: ['open', 'closed'], open: true, waitingOnUs: true,
    createdAt: at, lastActivityAt: at,
  });

  it('merges every app into one list, newest activity first, tagged with its app', () => {
    const merged = mergeAppItems([
      { app: 'infinitrack', name: 'InfiniTrack', configured: true, error: null, items: [item('t1', '2026-12-01T08:00:00Z')] },
      { app: 'infiniherd', name: 'InfiniHerd', configured: true, error: null, items: [item('h1', '2026-12-01T09:00:00Z')] },
      { app: 'infiniherd', name: 'InfiniHerd', configured: false, error: null, items: [] },
    ]);
    expect(merged.map((i) => [i.app, i.id])).toEqual([['infiniherd', 'h1'], ['infinitrack', 't1']]);
  });

  it('labels kinds and statuses in plain words', () => {
    expect(appItemKind({ kind: 'problem' })).toBe('Problem');
    expect(appStatusLabel('planned')).toBe('Planned');
  });
});
