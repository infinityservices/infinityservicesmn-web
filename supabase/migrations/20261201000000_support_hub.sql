-- Support hub: one inbox for help requests across every product
-- (InfiniTrack, InfiniHerd, InfiniMarket, client websites), plus reusable
-- troubleshooting notes. Tickets are written by api/support.ts with the
-- service role key; only the admin can read or change them.

create table public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  -- Short number shown to customers ("Ticket #1001").
  number bigint generated always as identity (start with 1001) unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  product text not null
    check (product in ('infinitrack', 'infiniherd', 'infinimarket', 'website', 'other')),
  name text not null,
  email text not null,
  subject text not null,
  message text not null,
  status text not null default 'new'
    check (status in ('new', 'in_progress', 'waiting', 'resolved', 'closed')),
  priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high', 'urgent')),
  -- Where the request came from: the page or app screen, and the app version.
  page_url text,
  app_version text,
  user_agent text,
  -- Matched to a client by email when one exists.
  client_id uuid references public.clients (id) on delete set null,
  notes text,
  resolved_at timestamptz
);
create index support_tickets_status_idx on public.support_tickets (status, created_at desc);
create index support_tickets_product_idx on public.support_tickets (product, created_at desc);
create index support_tickets_client_id_idx on public.support_tickets (client_id);

create trigger support_tickets_set_updated_at before update on public.support_tickets
  for each row execute function public.set_updated_at();

-- Link new tickets to a client with the same email, and stamp resolved_at.
create function public.support_ticket_defaults() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.client_id is null then
    select c.id into new.client_id from public.clients c
    where lower(c.email) = lower(new.email)
    order by c.created_at
    limit 1;
  end if;
  if new.status in ('resolved', 'closed') then
    if tg_op = 'INSERT' or old.status not in ('resolved', 'closed') then
      new.resolved_at = now();
    end if;
  else
    new.resolved_at = null;
  end if;
  return new;
end;
$$;
revoke execute on function public.support_ticket_defaults() from public, anon, authenticated;

create trigger support_tickets_defaults before insert or update of status on public.support_tickets
  for each row execute function public.support_ticket_defaults();

-- Troubleshooting notes: known issues and fixes, written once and reused.
create table public.support_articles (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  product text not null
    check (product in ('infinitrack', 'infiniherd', 'infinimarket', 'website', 'other')),
  title text not null,
  body text not null default '',
  pinned boolean not null default false
);
create index support_articles_product_idx on public.support_articles (product);

create trigger support_articles_set_updated_at before update on public.support_articles
  for each row execute function public.set_updated_at();

-- Access: admin only --------------------------------------------------

alter table public.support_tickets enable row level security;
alter table public.support_articles enable row level security;

create policy "admin full access" on public.support_tickets
  for all to authenticated using (private.is_admin()) with check (private.is_admin());
create policy "admin full access" on public.support_articles
  for all to authenticated using (private.is_admin()) with check (private.is_admin());

grant select, insert, update, delete on public.support_tickets, public.support_articles
  to authenticated, service_role;
revoke all on public.support_tickets, public.support_articles from anon;
