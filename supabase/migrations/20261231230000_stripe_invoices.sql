-- Job invoices move from Square to Stripe (Square stays with Infinity Farm).
-- Old Square rows keep their square_* IDs; new rows carry stripe_* IDs.

alter table public.invoices alter column square_invoice_id drop not null;
alter table public.invoices add column stripe_invoice_id text unique;
alter table public.invoices add column stripe_customer_id text;
alter table public.invoices add constraint invoices_has_provider_id
  check (square_invoice_id is not null or stripe_invoice_id is not null);
create index invoices_stripe_customer_id_idx on public.invoices (stripe_customer_id);

-- Linking a client's Stripe customer ID now attaches Stripe invoices too.
create or replace function public.link_client_billing() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.square_customer_id is not null then
    update public.invoices set client_id = new.id
    where square_customer_id = new.square_customer_id and client_id is null;
  end if;
  if new.stripe_customer_id is not null then
    update public.invoices set client_id = new.id
    where stripe_customer_id = new.stripe_customer_id and client_id is null;
    update public.subscriptions set client_id = new.id
    where stripe_customer_id = new.stripe_customer_id and client_id is null;
  end if;
  return new;
end;
$$;
revoke execute on function public.link_client_billing() from public, anon, authenticated;
