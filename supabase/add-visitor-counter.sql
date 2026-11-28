-- Visitor counter for the admin (More > Admin > Visitor counter).
-- Run once in Supabase > SQL Editor. Safe to run again.
--
-- Nothing personal is kept: no IP address, no name, no member ID, no device ID.
-- Each row is just a running total for one day, one screen and one place, e.g.
-- "28 Nov, Events screen, not signed in, GB / England / Bromley: 14 views, 9 visitors".
-- Only the Netlify function (with the secret key) can add to it, and only the admin can read it.

create table if not exists public.site_visits (
  day           date    not null,                 -- UK date
  page          text    not null,                 -- screen name, e.g. events, about, event
  event_id      text    not null default '',      -- for page 'event': which event was opened
  via           text    not null default 'app',   -- 'link' = opened from a shared link or QR code
  member        boolean not null,                 -- signed in or not
  country       text    not null default '',      -- 2-letter country code, e.g. GB
  region        text    not null default '',      -- e.g. England
  city          text    not null default '',      -- e.g. Bromley
  views         integer not null default 0,       -- every time the screen was opened
  page_visitors integer not null default 0,       -- each phone counted once a day per screen
  visitors      integer not null default 0,       -- each phone counted once a day for the whole app
  primary key (day, page, event_id, via, member, country, region, city)
);

alter table public.site_visits enable row level security;
drop policy if exists "admin reads visits" on public.site_visits;
create policy "admin reads visits" on public.site_visits for select using (public.is_admin());
revoke insert, update, delete on public.site_visits from anon, authenticated;

-- Adds one view. Called only by the Netlify function "visit".
create or replace function public.count_visit(p_page text, p_event text, p_via text, p_member boolean,
  p_country text, p_region text, p_city text, p_new_page boolean, p_new_day boolean)
returns void language sql security definer set search_path = public as $$
  insert into site_visits as s (day, page, event_id, via, member, country, region, city, views, page_visitors, visitors)
  values ((now() at time zone 'Europe/London')::date, left(p_page, 20), left(coalesce(p_event, ''), 40),
    case when p_via = 'link' then 'link' else 'app' end, coalesce(p_member, false),
    left(coalesce(p_country, ''), 2), left(coalesce(p_region, ''), 60), left(coalesce(p_city, ''), 60),
    1, case when p_new_page then 1 else 0 end, case when p_new_day then 1 else 0 end)
  on conflict (day, page, event_id, via, member, country, region, city) do update
    set views = s.views + 1, page_visitors = s.page_visitors + excluded.page_visitors, visitors = s.visitors + excluded.visitors;
$$;
revoke execute on function public.count_visit(text, text, text, boolean, text, text, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.count_visit(text, text, text, boolean, text, text, text, boolean, boolean) to service_role;

-- The admin's summary for the last p_days UK days (1 = today, 7, 30, 365).
create or replace function public.visit_stats(p_days integer) returns json
language sql stable security definer set search_path = public as $$
  with v as (
    select * from site_visits
    where public.is_admin() and day > (now() at time zone 'Europe/London')::date - greatest(p_days, 1)
  )
  select json_build_object(
    'days', (select coalesce(json_agg(d order by d.day), '[]') from (
      select day, sum(views)::int views, sum(visitors)::int visitors, (sum(visitors) filter (where not member))::int guests
      from v group by day) d),
    'pages', (select coalesce(json_agg(p order by p.views desc), '[]') from (
      select page, sum(views)::int views, sum(page_visitors)::int visitors, (sum(page_visitors) filter (where not member))::int guests
      from v where page <> 'event' group by page) p),
    'events', (select coalesce(json_agg(e order by e.views desc), '[]') from (
      select event_id, sum(views)::int views, sum(page_visitors)::int visitors, (sum(page_visitors) filter (where not member))::int guests,
        (sum(views) filter (where via = 'link'))::int link_views
      from v where page = 'event' group by event_id) e),
    'countries', (select coalesce(json_agg(c order by c.visitors desc, c.views desc), '[]') from (
      select country, sum(visitors)::int visitors, sum(views)::int views from v group by country) c),
    'uk', (select coalesce(json_agg(u order by u.visitors desc, u.views desc), '[]') from (
      select region, city, sum(visitors)::int visitors, sum(views)::int views from v where country = 'GB' group by region, city) u)
  );
$$;
revoke execute on function public.visit_stats(integer) from public, anon;
grant execute on function public.visit_stats(integer) to authenticated;
