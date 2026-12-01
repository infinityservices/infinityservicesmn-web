import { randomUUID } from 'node:crypto';
import type { SupportRequest } from './support';

/**
 * The live support bridge to each product app.
 *
 * InfiniTrack and InfiniHerd each answer bridge-* actions at
 * `<app>/api/support/<action>`, behind a shared secret. Nothing is copied
 * here: every read and write goes to the app, which stays the only place its
 * support is stored, so a reply sent from either side shows up on both.
 *
 * Configuration, per app (both values are needed, or the app is left out):
 *   INFINITRACK_BRIDGE_URL     defaults to https://infinitrack.app/api/support
 *   INFINITRACK_BRIDGE_SECRET  the app's SUPPORT_BRIDGE_SECRET
 *   INFINIHERD_BRIDGE_URL      no default; e.g. https://<infiniherd domain>/api/support
 *   INFINIHERD_BRIDGE_SECRET   the app's SUPPORT_BRIDGE_SECRET
 */

export const BRIDGE_APPS = ['infinitrack', 'infiniherd'] as const;
export type BridgeApp = (typeof BRIDGE_APPS)[number];

export const BRIDGE_APP_NAMES: Record<BridgeApp, string> = {
  infinitrack: 'InfiniTrack',
  infiniherd: 'InfiniHerd',
};

const DEFAULT_URLS: Partial<Record<BridgeApp, string>> = {
  infinitrack: 'https://infinitrack.app/api/support',
};

export interface BridgeTarget {
  app: BridgeApp;
  url: string;
  secret: string;
}

export function bridgeTargets(env: NodeJS.ProcessEnv = process.env): Partial<Record<BridgeApp, BridgeTarget>> {
  const out: Partial<Record<BridgeApp, BridgeTarget>> = {};
  for (const app of BRIDGE_APPS) {
    const prefix = app.toUpperCase();
    const url = (env[`${prefix}_BRIDGE_URL`] || DEFAULT_URLS[app] || '').trim().replace(/\/+$/, '');
    const secret = (env[`${prefix}_BRIDGE_SECRET`] ?? '').trim();
    if (url.startsWith('https://') && secret) out[app] = { app, url, secret };
  }
  return out;
}

export function isBridgeApp(value: unknown): value is BridgeApp {
  return typeof value === 'string' && (BRIDGE_APPS as readonly string[]).includes(value);
}

export class BridgeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** One call to an app's bridge. A non-2xx answer becomes a BridgeError carrying the app's own message. */
export async function callBridge<T = unknown>(
  target: BridgeTarget,
  action: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(`${target.url}/${action}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${target.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new BridgeError(502, `${BRIDGE_APP_NAMES[target.app]} did not answer (${err instanceof Error ? err.message : 'network error'}).`);
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const detail = typeof json?.['error'] === 'string' ? json['error'] : typeof json?.['message'] === 'string' ? json['message'] : `HTTP ${res.status}`;
    // A 401 from the app means the two secrets disagree, which is ours to fix, not the caller's.
    const status = res.status === 401 ? 502 : res.status >= 500 ? 502 : res.status;
    const message = res.status === 401
      ? `${BRIDGE_APP_NAMES[target.app]} refused the bridge secret. Check that both sides have the same SUPPORT_BRIDGE_SECRET.`
      : `${BRIDGE_APP_NAMES[target.app]}: ${detail}`;
    throw new BridgeError(status, message);
  }
  return json as T;
}

export interface AppListing {
  app: BridgeApp;
  name: string;
  configured: boolean;
  items: unknown[];
  error: string | null;
}

/**
 * Asks every app for its list at once. One app being down, or not set up yet,
 * leaves the others showing: each listing carries its own error.
 */
export async function listAll(
  targets: Partial<Record<BridgeApp, BridgeTarget>>,
  open: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<AppListing[]> {
  return Promise.all(
    BRIDGE_APPS.map(async (app): Promise<AppListing> => {
      const target = targets[app];
      const base = { app, name: BRIDGE_APP_NAMES[app] };
      if (!target) return { ...base, configured: false, items: [], error: null };
      try {
        const answer = await callBridge<{ items?: unknown[] }>(target, 'bridge-list', { open }, fetchImpl);
        return { ...base, configured: true, items: Array.isArray(answer?.items) ? answer.items : [], error: null };
      } catch (err) {
        return { ...base, configured: true, items: [], error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}

const SOURCES = ['inbox', 'request'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HubCommand =
  | { action: 'list'; open: boolean }
  | { action: 'thread'; app: BridgeApp; source: string; id: string }
  | { action: 'reply'; app: BridgeApp; source: string; id: string; body: string }
  | { action: 'status'; app: BridgeApp; source: string; id: string; status: string };

/** What the admin screen may ask for. The app re-validates everything; this keeps junk off the wire. */
export function parseHubCommand(body: unknown): HubCommand | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as Record<string, unknown>;
  if (b['action'] === 'list') return { action: 'list', open: b['open'] !== false };
  if (!isBridgeApp(b['app']) || !SOURCES.includes(b['source'] as string) || !UUID.test(String(b['id'] ?? ''))) return null;
  const ref = { app: b['app'], source: b['source'] as string, id: String(b['id']) };
  if (b['action'] === 'thread') return { action: 'thread', ...ref };
  if (b['action'] === 'reply') {
    const text = typeof b['body'] === 'string' ? b['body'].trim() : '';
    return text ? { action: 'reply', ...ref, body: text } : null;
  }
  if (b['action'] === 'status') {
    return typeof b['status'] === 'string' && b['status'] ? { action: 'status', ...ref, status: b['status'] } : null;
  }
  return null;
}

/**
 * A Get help request about an app with a bridge goes into that app's Support
 * Inbox, so it is answered from the same thread as an email to the app. The
 * page and version are kept with the message, since the inbox has no column
 * for them.
 */
export function bridgeCreateBody(ticket: SupportRequest, externalId: string = `web-${randomUUID()}`) {
  const context = [
    ticket.page_url && `Page: ${ticket.page_url}`,
    ticket.app_version && `App version: ${ticket.app_version}`,
    ticket.user_agent && `Browser: ${ticket.user_agent}`,
  ].filter(Boolean);
  return {
    name: ticket.name,
    email: ticket.email,
    subject: ticket.subject,
    body: ticket.message + (context.length ? `\n\n---\nSent from infinityservicesmn.com/support\n${context.join('\n')}` : '\n\n---\nSent from infinityservicesmn.com/support'),
    externalId,
  };
}
