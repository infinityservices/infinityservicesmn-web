-- Checks the support hub and site analytics: tickets link to clients and are
-- admin-only, and analytics_summary works for the admin and nobody else.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/support_analytics.sql
-- Everything runs in a transaction that is rolled back.

begin;

insert into public.clients (id, name, email) values
  ('00000000-0000-0000-0000-0000000000c1', 'Carol', 'carol@example.com');

insert into public.support_tickets (product, name, email, subject, message) values
  ('infinitrack', 'Carol', 'CAROL@example.com', 'Sync broken', 'Help'),
  ('infiniherd', 'Dan', 'dan@example.com', 'Login', 'Help');

do $$
declare t record;
begin
  select * into t from public.support_tickets where name = 'Carol';
  assert t.client_id = '00000000-0000-0000-0000-0000000000c1', 'ticket should link to client by email';
  assert t.number >= 1001, 'ticket numbers start at 1001';
  assert t.status = 'new' and t.resolved_at is null, 'new ticket is open';
  update public.support_tickets set status = 'resolved' where id = t.id;
  select * into t from public.support_tickets where id = t.id;
  assert t.resolved_at is not null, 'resolving stamps resolved_at';
  update public.support_tickets set status = 'in_progress' where id = t.id;
  select * into t from public.support_tickets where id = t.id;
  assert t.resolved_at is null, 'reopening clears resolved_at';
end $$;

insert into public.page_views (created_at, path, referrer_host, device, visitor_id, country) values
  (now(), '/', 'google.com', 'mobile', 'v1', 'US'),
  (now(), '/services', null, 'mobile', 'v1', 'US'),
  (now(), '/', null, 'desktop', 'v2', 'CA'),
  (now() - interval '10 days', '/', null, 'desktop', 'v3', 'US');

do $$ begin
  assert not has_table_privilege('anon', 'public.support_tickets', 'select'), 'anon must not read tickets';
  assert not has_table_privilege('anon', 'public.page_views', 'insert'), 'anon must not write page views';
  assert not has_function_privilege('anon', 'public.analytics_summary(date, date, text)', 'execute'),
    'anon must not call analytics_summary';
end $$;

set local role authenticated;

-- A signed-in non-admin sees nothing and cannot run the summary.
select set_config('request.jwt.claims', '{"email":"stranger@example.com"}', true);
do $$
declare n int;
begin
  select count(*) into n from public.support_tickets;
  assert n = 0, 'non-admin must not see tickets';
  select count(*) into n from public.page_views;
  assert n = 0, 'non-admin must not see page views';
  begin
    perform public.analytics_summary(current_date - 6, current_date);
    assert false, 'non-admin must not get analytics';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claims', '{"email":"jeremy@infinityservicesmn.com"}', true);
do $$
declare s jsonb; n int;
begin
  select count(*) into n from public.support_tickets;
  assert n = 2, 'admin sees all tickets';
  s := public.analytics_summary(current_date - 6, current_date, 'UTC');
  assert (s ->> 'views')::int = 3, format('views in range, got %s', s ->> 'views');
  assert (s ->> 'visitors')::int = 2, format('visitors in range, got %s', s ->> 'visitors');
  assert (s ->> 'prev_views')::int = 1, 'previous period views';
  assert jsonb_array_length(s -> 'daily') = 7, 'one row per day';
  assert s -> 'pages' -> 0 ->> 'label' = '/', 'top page';
  assert (s -> 'referrers') @> '[{"label":"google.com"}]', 'referrer listed';
end $$;

select 'support and analytics checks passed' as result;
rollback;
