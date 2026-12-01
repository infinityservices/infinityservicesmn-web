import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));

import bridgeHandler from '../support-bridge';
import supportHandler from '../support';
import { bridgeCreateBody, bridgeTargets, callBridge, listAll, parseHubCommand } from './support-bridge';

const ID = '33333333-3333-4333-8333-333333333333';
const TRACK = { app: 'infinitrack' as const, url: 'https://track.test/api/support', secret: 'track-secret' };
const HERD = { app: 'infiniherd' as const, url: 'https://herd.test/api/support', secret: 'herd-secret' };

function mockRes() {
  const res: any = { headers: {} as Record<string, string> };
  res.status = (code: number) => ((res.statusCode = code), res);
  res.json = (body: unknown) => ((res.body = body), res);
  res.end = () => res;
  res.setHeader = (k: string, v: string) => (res.headers[k] = v);
  return res;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('bridgeTargets', () => {
  it('needs a secret, defaults only InfiniTrack’s URL, and refuses anything but https', () => {
    expect(bridgeTargets({})).toEqual({});
    expect(bridgeTargets({ INFINITRACK_BRIDGE_SECRET: 's' })).toEqual({
      infinitrack: { app: 'infinitrack', url: 'https://infinitrack.app/api/support', secret: 's' },
    });
    expect(bridgeTargets({ INFINIHERD_BRIDGE_SECRET: 's' })).toEqual({});
    expect(bridgeTargets({ INFINIHERD_BRIDGE_SECRET: 's', INFINIHERD_BRIDGE_URL: 'http://herd.test/api/support' })).toEqual({});
    expect(bridgeTargets({ INFINIHERD_BRIDGE_SECRET: 's', INFINIHERD_BRIDGE_URL: 'https://herd.test/api/support/' }).infiniherd?.url)
      .toBe('https://herd.test/api/support');
  });
});

describe('parseHubCommand', () => {
  it('accepts the four actions and nothing else', () => {
    expect(parseHubCommand({ action: 'list' })).toEqual({ action: 'list', open: true });
    expect(parseHubCommand({ action: 'list', open: false })).toEqual({ action: 'list', open: false });
    expect(parseHubCommand({ action: 'thread', app: 'infiniherd', source: 'request', id: ID })).toMatchObject({ app: 'infiniherd' });
    expect(parseHubCommand({ action: 'reply', app: 'infinitrack', source: 'inbox', id: ID, body: ' hi ' })).toMatchObject({ body: 'hi' });
    expect(parseHubCommand({ action: 'reply', app: 'infinitrack', source: 'inbox', id: ID, body: '  ' })).toBeNull();
    expect(parseHubCommand({ action: 'status', app: 'infinitrack', source: 'inbox', id: ID, status: 'closed' })).toMatchObject({ status: 'closed' });
    expect(parseHubCommand({ action: 'thread', app: 'infinimarket', source: 'inbox', id: ID })).toBeNull();
    expect(parseHubCommand({ action: 'thread', app: 'infinitrack', source: 'inbox', id: 'nope' })).toBeNull();
    expect(parseHubCommand({ action: 'delete', app: 'infinitrack', source: 'inbox', id: ID })).toBeNull();
  });
});

describe('callBridge', () => {
  it('sends the secret as a bearer token to <url>/<action>', async () => {
    const fetchImpl = vi.fn(async () => json({ items: [] }));
    await callBridge(TRACK, 'bridge-list', { open: true }, fetchImpl as any);
    expect(fetchImpl).toHaveBeenCalledWith('https://track.test/api/support/bridge-list', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer track-secret' }),
      body: '{"open":true}',
    }));
  });

  it('passes the app’s own message through, and names a secret mismatch as ours', async () => {
    await expect(callBridge(TRACK, 'bridge-reply', {}, (async () => json({ error: 'Write a reply first.' }, 400)) as any))
      .rejects.toMatchObject({ status: 400, message: 'InfiniTrack: Write a reply first.' });
    await expect(callBridge(HERD, 'bridge-reply', {}, (async () => json({ message: 'Resend did not send it' }, 502)) as any))
      .rejects.toMatchObject({ status: 502, message: 'InfiniHerd: Resend did not send it' });
    await expect(callBridge(TRACK, 'bridge-list', {}, (async () => json({ error: 'Not authorized.' }, 401)) as any))
      .rejects.toMatchObject({ status: 502, message: expect.stringContaining('SUPPORT_BRIDGE_SECRET') });
    await expect(callBridge(TRACK, 'bridge-list', {}, (async () => { throw new Error('ECONNRESET'); }) as any))
      .rejects.toMatchObject({ status: 502, message: expect.stringContaining('did not answer') });
  });
});

describe('listAll', () => {
  it('one app failing leaves the other showing, and an unset app says so', async () => {
    const fetchImpl = vi.fn(async (url: string) => url.startsWith('https://track.test')
      ? json({ items: [{ id: 'a' }] })
      : json({ error: 'boom' }, 500));
    const both = await listAll({ infinitrack: TRACK, infiniherd: HERD }, true, fetchImpl as any);
    expect(both[0]).toMatchObject({ app: 'infinitrack', configured: true, items: [{ id: 'a' }], error: null });
    expect(both[1]).toMatchObject({ app: 'infiniherd', configured: true, items: [], error: 'InfiniHerd: boom' });
    const one = await listAll({ infinitrack: TRACK }, true, fetchImpl as any);
    expect(one[1]).toMatchObject({ app: 'infiniherd', configured: false, error: null });
  });
});

describe('the admin route', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
    vi.stubEnv('INFINITRACK_BRIDGE_URL', TRACK.url);
    vi.stubEnv('INFINITRACK_BRIDGE_SECRET', TRACK.secret);
    vi.stubEnv('INFINIHERD_BRIDGE_SECRET', '');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchMock.mockReset();
  });

  async function post(body: unknown, token: string | null = 'admin-token') {
    const res = mockRes();
    await bridgeHandler({ method: 'POST', body, headers: token ? { authorization: `Bearer ${token}` } : {} } as any, res);
    return res;
  }

  it('asks no app anything without a signed-in admin', async () => {
    expect((await post({ action: 'list' }, null)).statusCode).toBe(401);
    fetchMock.mockResolvedValue(json(false));
    const res = await post({ action: 'list' });
    expect(res.statusCode).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://abc.supabase.co/rest/v1/rpc/am_i_admin');
  });

  it('lists every app, and forwards a reply to the right one', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/rpc/am_i_admin')) return json(true);
      if (url.endsWith('/bridge-list')) return json({ items: [{ id: ID }] });
      if (url.endsWith('/bridge-reply')) return json({ sent: true });
      return json({}, 404);
    });
    const list = await post({ action: 'list' });
    expect(list.statusCode).toBe(200);
    expect(list.body.apps.map((a: any) => [a.app, a.configured, a.items.length])).toEqual([['infinitrack', true, 1], ['infiniherd', false, 0]]);

    const reply = await post({ action: 'reply', app: 'infinitrack', source: 'inbox', id: ID, body: 'Fixed.' });
    expect(reply.statusCode).toBe(200);
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/bridge-reply'))!;
    expect(JSON.parse(call[1].body)).toEqual({ source: 'inbox', id: ID, body: 'Fixed.' });
  });

  it('says an app is not set up rather than calling nothing', async () => {
    fetchMock.mockResolvedValue(json(true));
    const res = await post({ action: 'thread', app: 'infiniherd', source: 'inbox', id: ID });
    expect(res.statusCode).toBe(409);
  });
});

describe('Get help requests about an app go to its inbox', () => {
  const fetchMock = vi.fn();
  const ticket = {
    product: 'infinitrack', name: 'Jane', email: 'jane@example.com', subject: 'Sync stopped',
    message: 'Stock not updating', page_url: 'https://infinitrack.app/items', app_version: '2.4.1',
  };

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('CONTACT_TO_EMAIL', 'to@example.com');
    vi.stubEnv('CONTACT_FROM_EMAIL', 'from@example.com');
    vi.stubEnv('RESEND_API_KEY', 're_key');
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
    vi.stubEnv('INFINITRACK_BRIDGE_URL', TRACK.url);
    vi.stubEnv('INFINITRACK_BRIDGE_SECRET', TRACK.secret);
    send.mockResolvedValue({ data: { id: '1' }, error: null });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    send.mockReset();
    fetchMock.mockReset();
  });

  async function post(body: unknown) {
    const res = mockRes();
    await supportHandler({ method: 'POST', body, headers: { 'user-agent': 'UA' } } as any, res);
    return res;
  }

  it('lands in InfiniTrack and is not also saved as a ticket here', async () => {
    fetchMock.mockResolvedValue(json({ id: ID, created: true }));
    const res = await post(ticket);
    expect(res.body).toEqual({ ok: true, ticket: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${TRACK.url}/bridge-create`);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent).toMatchObject({ name: 'Jane', email: 'jane@example.com', subject: 'Sync stopped' });
    expect(sent.body).toContain('App version: 2.4.1');
    expect(sent.externalId).toMatch(/^web-[0-9a-f-]{36}$/);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('retries once with the same id, then keeps it here as a ticket', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('support_tickets') ? json([{ number: 1005 }], 201) : json({ error: 'down' }, 503));
    const res = await post(ticket);
    expect(res.body).toEqual({ ok: true, ticket: 1005 });
    const creates = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/bridge-create'));
    expect(creates).toHaveLength(2);
    expect(JSON.parse(creates[0][1].body).externalId).toBe(JSON.parse(creates[1][1].body).externalId);
  });

  it('a product with no bridge is a ticket here, as before', async () => {
    fetchMock.mockResolvedValue(json([{ number: 1006 }], 201));
    const res = await post({ ...ticket, product: 'infinimarket' });
    expect(res.body).toEqual({ ok: true, ticket: 1006 });
    expect(fetchMock.mock.calls.every(([u]) => !String(u).includes('bridge'))).toBe(true);
  });

  it('keeps the page and version with the message', () => {
    const body = bridgeCreateBody({ ...ticket, product: 'infinitrack', user_agent: null }, 'web-x123456');
    expect(body.externalId).toBe('web-x123456');
    expect(body.body).toBe('Stock not updating\n\n---\nSent from infinityservicesmn.com/support\nPage: https://infinitrack.app/items\nApp version: 2.4.1');
  });
});
