import { Resend } from 'resend';
import { authHeaders, type SupabaseConfig } from './save-lead';

/** Products the support hub covers. Keep in sync with the admin's SUPPORT_PRODUCTS. */
export const SUPPORT_PRODUCTS = ['infinitrack', 'infiniherd', 'infinimarket', 'website', 'other'] as const;
export type SupportProduct = (typeof SUPPORT_PRODUCTS)[number];

export const PRODUCT_NAMES: Record<SupportProduct, string> = {
  infinitrack: 'InfiniTrack',
  infiniherd: 'InfiniHerd',
  infinimarket: 'InfiniMarket',
  website: 'Website or custom work',
  other: 'Something else',
};

export interface SupportRequest {
  product: SupportProduct;
  name: string;
  email: string;
  subject: string;
  message: string;
  page_url: string | null;
  app_version: string | null;
  user_agent: string | null;
}

export type SupportValidation = { valid: true; data: SupportRequest } | { valid: false; error: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_CHARS = /[\x00-\x1F\x7F]/g;

function optionalText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(CONTROL_CHARS, '').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export function validateSupportRequest(body: unknown, userAgent?: string): SupportValidation {
  if (typeof body !== 'object' || body === null) {
    return { valid: false, error: 'Request body must be a JSON object.' };
  }
  const b = body as Record<string, unknown>;

  const product = SUPPORT_PRODUCTS.includes(b['product'] as SupportProduct)
    ? (b['product'] as SupportProduct)
    : null;
  if (!product) return { valid: false, error: 'Please pick which product you need help with.' };

  const name = typeof b['name'] === 'string' ? b['name'].replace(CONTROL_CHARS, '').trim() : '';
  if (!name) return { valid: false, error: 'Name is required.' };
  if (name.length > 120) return { valid: false, error: 'Name is too long.' };

  const email = typeof b['email'] === 'string' ? b['email'].trim() : '';
  if (!EMAIL_PATTERN.test(email)) return { valid: false, error: 'A valid email address is required.' };
  if (email.length > 200) return { valid: false, error: 'Email is too long.' };

  const subject = typeof b['subject'] === 'string' ? b['subject'].replace(CONTROL_CHARS, '').trim() : '';
  if (!subject) return { valid: false, error: 'Please add a short summary of the problem.' };
  if (subject.length > 160) return { valid: false, error: 'Summary is too long.' };

  const message = typeof b['message'] === 'string' ? b['message'].trim() : '';
  if (!message) return { valid: false, error: 'Please describe what is happening.' };
  if (message.length > 6000) return { valid: false, error: 'Description is too long.' };

  return {
    valid: true,
    data: {
      product,
      name,
      email,
      subject,
      message,
      page_url: optionalText(b['page_url'], 500),
      app_version: optionalText(b['app_version'], 60),
      user_agent: optionalText(userAgent, 400),
    },
  };
}

/** Inserts the ticket and returns its customer-facing number. */
export async function saveTicket(
  ticket: SupportRequest,
  config: SupabaseConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const headers = authHeaders(config.serviceRoleKey);
  headers['Prefer'] = 'return=representation';
  const response = await fetchImpl(`${config.url}/rest/v1/support_tickets?select=number`, {
    method: 'POST',
    headers,
    body: JSON.stringify(ticket),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Supabase insert failed (${response.status}): ${detail}`);
  }
  const rows = (await response.json()) as { number: number }[];
  return rows[0].number;
}

export function ticketLabel(number: number | null): string {
  return number ? `#${number}` : '';
}

export interface SupportEmailConfig {
  apiKey: string;
  from: string;
  to: string;
}

export function getSupportEmailConfig(env: NodeJS.ProcessEnv = process.env): SupportEmailConfig | null {
  const apiKey = env['RESEND_API_KEY'];
  const from = env['SUPPORT_FROM_EMAIL'] || env['CONTACT_FROM_EMAIL'];
  const to = env['SUPPORT_TO_EMAIL'] || env['CONTACT_TO_EMAIL'];
  return apiKey && from && to ? { apiKey, from, to } : null;
}

/** Emails Jeremy the new ticket, and sends the customer a short receipt. */
export async function sendSupportEmails(
  ticket: SupportRequest,
  number: number | null,
  config: SupportEmailConfig,
  resend: Pick<Resend, 'emails'> = new Resend(config.apiKey),
): Promise<void> {
  const label = ticketLabel(number);
  const product = PRODUCT_NAMES[ticket.product];
  const context = [
    ticket.page_url && `Page: ${ticket.page_url}`,
    ticket.app_version && `App version: ${ticket.app_version}`,
    ticket.user_agent && `Browser: ${ticket.user_agent}`,
  ].filter(Boolean);

  const toJeremy = await resend.emails.send({
    from: config.from,
    to: config.to,
    replyTo: ticket.email,
    subject: `[${product}] Support ${label}: ${ticket.subject}`.replace(/\s+/g, ' '),
    text:
      `From: ${ticket.name} <${ticket.email}>\nProduct: ${product}\n\n${ticket.message}` +
      (context.length ? `\n\n---\n${context.join('\n')}` : ''),
  });
  if (toJeremy.error) throw toJeremy.error;

  // The receipt is a courtesy; a failure here should not fail the request.
  const receipt = await resend.emails.send({
    from: config.from,
    to: ticket.email,
    replyTo: config.to,
    subject: `We got your ${product} support request${label ? ` (${label})` : ''}`,
    text:
      `Hi ${ticket.name},\n\nThanks for reaching out. I got your request about "${ticket.subject}" ` +
      `and I'll get back to you as soon as I can, usually within one business day.\n\n` +
      `If you have anything to add, like a screenshot or steps to reproduce it, just reply to this email` +
      `${label ? ` and mention ticket ${label}` : ''}.\n\nJeremy\nInfinity Services`,
  });
  if (receipt.error) console.error('Support receipt email failed:', receipt.error);
}

/** Origins allowed to post tickets from inside the product apps (CORS). */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const defaults = ['https://infinityservicesmn.com', 'https://www.infinityservicesmn.com', 'https://infinitrack.app', 'https://www.infinitrack.app'];
  const extra = (env['SUPPORT_ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return [...defaults, ...extra];
}
