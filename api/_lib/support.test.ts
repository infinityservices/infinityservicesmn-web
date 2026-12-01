import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));

import handler from '../support';
import { validateSupportRequest } from './support';

function mockRes() {
  const res: any = { headers: {} as Record<string, string> };
  res.status = (code: number) => ((res.statusCode = code), res);
  res.json = (body: unknown) => ((res.body = body), res);
  res.end = () => res;
  res.setHeader = (k: string, v: string) => (res.headers[k] = v);
  return res;
}

const valid = {
  product: 'infinitrack',
  name: 'Jane',
  email: 'jane@example.com',
  subject: 'Sync stopped',
  message: 'Stock not updating',
  page_url: 'https://infinitrack.app/items',
  app_version: '2.4.1',
};

async function post(body: unknown, headers: Record<string, string> = {}) {
  const res = mockRes();
  await handler({ method: 'POST', body, headers } as any, res);
  return res;
}

describe('validateSupportRequest', () => {
  it('accepts a full request and keeps context', () => {
    const r = validateSupportRequest(valid, 'UA');
    expect(r.valid && r.data).toMatchObject({ product: 'infinitrack', app_version: '2.4.1', user_agent: 'UA' });
  });

  it('rejects unknown products and missing fields', () => {
    expect(validateSupportRequest({ ...valid, product: 'nope' }).valid).toBe(false);
    expect(validateSupportRequest({ ...valid, email: 'x' }).valid).toBe(false);
    expect(validateSupportRequest({ ...valid, subject: ' ' }).valid).toBe(false);
    expect(validateSupportRequest({ ...valid, message: '' }).valid).toBe(false);
  });
});

describe('support handler', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock);
    process.env['CONTACT_TO_EMAIL'] = 'to@example.com';
    process.env['CONTACT_FROM_EMAIL'] = 'from@example.com';
    process.env['RESEND_API_KEY'] = 're_key';
    process.env['SUPABASE_URL'] = 'https://abc.supabase.co';
    process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service-key';
    send.mockResolvedValue({ data: { id: '1' }, error: null });
    fetchMock.mockResolvedValue(new Response(JSON.stringify([{ number: 1001 }]), { status: 201 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    send.mockReset();
    fetchMock.mockReset();
  });

  it('saves the ticket, emails Jeremy and the customer, and returns the number', async () => {
    const res = await post(valid);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, ticket: 1001 });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://abc.supabase.co/rest/v1/support_tickets?select=number',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'to@example.com', replyTo: 'jane@example.com' });
    expect(send.mock.calls[0][0].subject).toContain('#1001');
    expect(send.mock.calls[1][0]).toMatchObject({ to: 'jane@example.com' });
  });

  it('still succeeds when only the email goes through', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 500 }));
    const res = await post(valid);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, ticket: null });
  });

  it('fails when neither saving nor email works', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 500 }));
    send.mockResolvedValue({ data: null, error: new Error('nope') });
    const res = await post(valid);
    expect(res.statusCode).toBe(502);
  });

  it('rejects invalid input and silently drops honeypot hits', async () => {
    expect((await post({ ...valid, product: '' })).statusCode).toBe(400);
    const bot = await post({ ...valid, website: 'spam.com' });
    expect(bot.statusCode).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows CORS only from known product sites', async () => {
    const ok = await post(valid, { origin: 'https://infinitrack.app' });
    expect(ok.headers['Access-Control-Allow-Origin']).toBe('https://infinitrack.app');
    const other = await post(valid, { origin: 'https://evil.example' });
    expect(other.headers['Access-Control-Allow-Origin']).toBeUndefined();
  });
});
