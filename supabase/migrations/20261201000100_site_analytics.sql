-- Cookieless page-view analytics for infinityservicesmn.com.
-- api/track.ts writes one row per page view with the service role key.
-- visitor_id is a salted hash of IP + browser + the day, so it counts unique
-- visitors per day without cookies and can't be traced back to a person.

create table public.page_views (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  path text not null,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  country text,
  region text,
  device text check (device in ('desktop', 'mobile', 'tablet')),
  browser text,
  os text,
  visitor_id text not null
);
create index page_views_created_at_idx on public.page_views (created_at);

alter table public.page_views enable row level security;
create policy "admin read" on public.page_views
  for select to authenticated using (private.is_admin());
create policy "admin delete" on public.page_views
  for delete to authenticated using (private.is_admin());

grant select, delete on public.page_views to authenticated;
grant select, insert, delete on public.page_views to service_role;
revoke all on public.page_views from anon;

-- One call returns everything the admin Analytics page shows for a date
-- range (inclusive, in the given time zone), plus the previous period of the
-- same length for comparison.
create function public.analytics_summary(
  p_from date,
  p_to date,
  p_tz text default 'America/Chicago'
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start timestamptz := (p_from::timestamp at time zone p_tz);
  v_end timestamptz := ((p_to + 1)::timestamp at time zone p_tz);
  v_prev_start timestamptz := ((p_from - (p_to - p_from + 1))::timestamp at time zone p_tz);
  v_result jsonb;
begin
  if not private.is_admin() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_to < p_from or p_to - p_from > 400 then
    raise exception 'Invalid date range' using errcode = '22023';
  end if;

  with v as (
    select * from public.page_views where created_at >= v_start and created_at < v_end
  ),
  prev as (
    select * from public.page_views where created_at >= v_prev_start and created_at < v_start
  ),
  days as (
    select d::date as day from generate_series(p_from, p_to, interval '1 day') d
  ),
  daily as (
    select days.day,
      count(v.id) as views,
      count(distinct v.visitor_id) as visitors
    from days
    left join v on (v.created_at at time zone p_tz)::date = days.day
    group by days.day
  )
  select jsonb_build_object(
    'views', (select count(*) from v),
    'visitors', (select count(distinct (visitor_id, (created_at at time zone p_tz)::date)) from v),
    'prev_views', (select count(*) from prev),
    'prev_visitors', (select count(distinct (visitor_id, (created_at at time zone p_tz)::date)) from prev),
    'leads', (select count(*) from public.leads
              where created_at >= v_start and created_at < v_end and status <> 'spam'),
    'prev_leads', (select count(*) from public.leads
                   where created_at >= v_prev_start and created_at < v_start and status <> 'spam'),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'views', views, 'visitors', visitors)
                        order by day) from daily), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(r) from (
                select path as label, count(*) as views, count(distinct visitor_id) as visitors
                from v group by path order by views desc limit 10) r), '[]'::jsonb),
    'referrers', coalesce((select jsonb_agg(r) from (
                select coalesce(referrer_host, 'Direct or unknown') as label, count(*) as views,
                  count(distinct visitor_id) as visitors
                from v group by 1 order by views desc limit 10) r), '[]'::jsonb),
    'campaigns', coalesce((select jsonb_agg(r) from (
                select concat_ws(' / ', utm_source, utm_medium, utm_campaign) as label, count(*) as views,
                  count(distinct visitor_id) as visitors
                from v where utm_source is not null group by 1 order by views desc limit 10) r), '[]'::jsonb),
    'countries', coalesce((select jsonb_agg(r) from (
                select coalesce(country, '??') as label, count(*) as views,
                  count(distinct visitor_id) as visitors
                from v group by 1 order by visitors desc limit 10) r), '[]'::jsonb),
    'devices', coalesce((select jsonb_agg(r) from (
                select coalesce(device, 'desktop') as label, count(*) as views,
                  count(distinct visitor_id) as visitors
                from v group by 1 order by visitors desc) r), '[]'::jsonb),
    'browsers', coalesce((select jsonb_agg(r) from (
                select coalesce(browser, 'Other') as label, count(*) as views,
                  count(distinct visitor_id) as visitors
                from v group by 1 order by visitors desc limit 6) r), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;
revoke execute on function public.analytics_summary(date, date, text) from public, anon;
grant execute on function public.analytics_summary(date, date, text) to authenticated;
