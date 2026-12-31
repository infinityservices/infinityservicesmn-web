# Infinity Services Marketing Site

The public marketing website for Infinity Services MN — built with Angular 20.

## Running locally

```bash
npm install
npm start          # ng serve, http://localhost:4200
```

## Testing

```bash
npm run test:ci    # Angular component specs, single run for CI
npm test           # Angular component specs, watch mode
npm run test:api   # Vitest specs for the /api/contact function
```

## Contact form configuration

`/api/contact` sends email via [Resend](https://resend.com). **Before this goes live, complete this checklist:**

1. Create a Resend account and verify a sending domain.
2. In the Vercel project, set these environment variables:
   - `RESEND_API_KEY`
   - `CONTACT_TO_EMAIL` — inbox that receives submissions
   - `CONTACT_FROM_EMAIL` — verified sending address
3. Submit a live test through the deployed `/contact` page and confirm the email arrives.

### Saving leads to Supabase

Each submission is also saved to the `leads` table in the **Infinity Services Business** Supabase project (shared later by `/admin` and a client portal), for the upcoming `/admin` area. The schema lives in `supabase/migrations/`.

- `SUPABASE_URL` — the project's API URL
- `SUPABASE_SERVICE_ROLE_KEY` — the project's **secret** key (`sb_secret_...`, under Project Settings → API Keys); a legacy `service_role` key also works. Server-side only; never expose it to the browser

Email and the database save run side by side. The visitor sees success if either one works, so an outage in one never loses an inquiry. With neither email nor Supabase configured, `/api/contact` returns a 500.

## Business admin (`/admin`)

A private admin area for leads, clients, projects and billing, lazy-loaded so public visitors never download it. Data lives in the **Infinity Services Business** Supabase project; schema in `supabase/migrations/`.

**Access.** Only emails listed in `private.admin_users` can read or change anything (enforced by row-level security). To sign in:

1. In Supabase → Authentication → Users, **Add user** with your email and a password (auto-confirm).
2. If that email isn't `jeremy@infinityservicesmn.com`, add it: `insert into private.admin_users (email) values ('you@example.com');`
3. In Supabase → Authentication → Sign In / Providers, turn **off** "Allow new users to sign up".
4. Visit `/admin` and sign in.

**Billing sync.** Stripe stays the source of truth; its webhook mirrors status into the admin. (Square is Infinity Farm's, not used here since Dec 2026; older Square invoice rows keep their `square_*` IDs.)

| Webhook | Endpoint | Events | Vercel env vars |
| --- | --- | --- | --- |
| Stripe | `/api/stripe-webhook` | `customer.created`, `customer.updated`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.created`, `invoice.updated`, `invoice.finalized`, `invoice.sent`, `invoice.paid`, `invoice.payment_succeeded`, `invoice.voided`, `invoice.marked_uncollectible`, `invoice.deleted` | `STRIPE_WEBHOOK_SECRET` |

- Stripe job invoices are saved when the admin created them or their customer is linked to a client, and attach to the client with the same Stripe customer ID. Subscription invoices are skipped.
- Stripe subscriptions are saved only for customers linked to a client, so InfiniTrack/InfiniHerd subscriptions on the same Stripe account are ignored. A new Stripe customer whose email matches a client is linked automatically; otherwise paste the `cus_…` ID on the client page.

**Invoicing a project.** On a client page, a project's **Invoice** button creates *draft* Stripe invoices (`/api/project-invoice`) for the quoted amount. Jobs of $500 or more are split into two invoices: a 50% deposit and a 50% balance, each with its own due date and **Send** button, so the balance can go out when the work is done. It finds or creates the client's Stripe customer by email and saves the `cus_…` ID on the client. Nothing reaches the client until **Send** is pressed, which finalizes the invoice so Stripe emails it with a pay link (card or bank). Needs `STRIPE_SECRET_KEY` (a restricted key with write access to Customers, Invoices and Invoice items is enough; use a sandbox key for testing).

## Database migrations

Schema changes live in `supabase/migrations/` and are applied by GitHub Actions (`.github/workflows/supabase-migrations.yml`):

- **Pull requests** run every migration plus the checks in `supabase/tests/` on a throwaway Postgres.
- **Merging to `main`** runs `supabase db push`, which applies only the migrations the live database hasn't had yet.

File names must keep the `<version>_<name>.sql` format, and new ones need a version later than the newest one already there (e.g. `20261105090000_add_x.sql`). Don't apply migrations by hand in the SQL editor any more, or the history gets out of step.

**One-time setup:** add a repository secret named `SUPABASE_DB_URL` (GitHub → Settings → Secrets and variables → Actions). Its value is the **Session pooler** connection string from Supabase (Connect button at the top of the project → Session pooler), with your database password in place of `[YOUR-PASSWORD]`. If you don't know the password, reset it under Project Settings → Database. The session pooler is needed because GitHub's runners can't reach Supabase's direct (IPv6) address.

## Client portal (`/portal`)

Clients sign in with a magic link (no password) and see their own projects, invoices (drafts hidden) and support plan, with Stripe "Pay now" links. They never see notes, hosting notes, the activity log or other clients. Lazy-loaded like `/admin`.

**How access works.** `public.portal_members` lists which emails can see which client. Clients can't read any table directly; the page calls `portal_overview()`, a database function that returns only client-safe columns for the clients the signed-in email belongs to. Checks live in `supabase/tests/portal_access.sql`.

**Giving a client access.** On the client's admin page, use **Client portal → Give portal access**. `/api/portal-invite` (admin only) records the email and sends Supabase's invite email, or a sign-in link if that email already has a login. Remove someone and they lose access immediately.

**One-time setup in Supabase** (Authentication settings):

1. **Emails → SMTP settings:** turn on custom SMTP (e.g. Resend: host `smtp.resend.com`, port 465, user `resend`, password = a Resend API key, sender on the verified domain). Supabase's built-in mailer only delivers to the project's team members and a few emails an hour, so clients won't get links without this.
2. **URL configuration → Redirect URLs:** add `https://infinityservicesmn.com/portal`, `https://www.infinityservicesmn.com/portal`, your Vercel preview domain with `/portal` (e.g. `https://*.vercel.app/portal`, to test previews) and `http://localhost:4200/portal`.
3. **Email templates:** optionally reword "Invite user" and "Magic link" to mention Infinity Services.

Sign-ups stay off: the portal never creates logins, only `/api/portal-invite` does.

## Deployment

`vercel.json` builds this app (`framework: angular`,
`dist/infinity-services/browser`) and is what Vercel deploys to
production, at infinityservicesmn.com.

## Docs

- Design spec: `docs/superpowers/specs/2026-09-14-marketing-site-design.md`
- Implementation plan: `docs/superpowers/plans/2026-09-14-marketing-site.md`
