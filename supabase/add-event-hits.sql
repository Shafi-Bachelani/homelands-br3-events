-- Events hits (December 2026). Run once in the Supabase SQL Editor. Safe to run again.
--
-- "Tell us what you want us to do": on the Events tab, approved members tap "Send my support" on a kind of event
-- (Quran, Speed Chess, The Big Debate, Games Night...). One per person per kind. Once an event of that kind
-- has been run, its count starts again from zero (old votes are kept, they just stop counting).
-- When a date is set, the people who sent support get their own phone notification.
-- Also: a "How it works" text per event (Learn more), and a Games Night template.
-- The admin sees it all under More > Admin > Analytics > Events hits.

-- The same "kind of event" as the app's typeKey(): the title without dates, numbers or punctuation.
create or replace function public.event_kind_key(p_kind text, p_group text, p_title text) returns text
language sql immutable set search_path = public as $$
  select case when p_kind = 'football' then 'football' when p_group is not null then 'g:' || p_group
    else btrim(regexp_replace(regexp_replace(lower(coalesce(p_title, '')),
      '\y(19|20)\d\d\y|\y(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\y|#?\d+(st|nd|rd|th)?\y|[^a-z ]', ' ', 'g'),
      '\s+', ' ', 'g')) end
$$;

create table if not exists public.event_votes (
  id bigserial primary key,
  kind_key text not null,
  event_id uuid references public.events(id) on delete set null,
  title text not null default '',
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists event_votes_key on public.event_votes(kind_key, created_at);
create index if not exists event_votes_user on public.event_votes(user_id);
alter table public.event_votes enable row level security;
revoke all on public.event_votes from anon, authenticated;

-- When this kind of event was last run: the end (start + 3 hours, as in the app) of the latest one
-- that has finished. Votes from before then don't count any more.
create or replace function public.event_hits_since(p_key text) returns timestamptz
language sql stable security definer set search_path = public as $$
  select coalesce(max(e.ends), '-infinity'::timestamptz) from (
    select ((day + time) at time zone 'Europe/London') + interval '3 hours' as ends
      from events
     where kind = 'event' and not weekly and day is not null
       and event_kind_key(kind, group_id, title) = p_key
  ) e where e.ends < now()
$$;

-- Votes that still count, one per person.
create or replace function public.event_hits_live(p_key text)
returns table (user_id uuid, voted_at timestamptz)
language sql stable security definer set search_path = public as $$
  select v.user_id, min(v.created_at) from event_votes v
   where v.kind_key = p_key and v.created_at > event_hits_since(p_key)
   group by v.user_id
$$;

-- For the Events tab: one row per kind of event that people can vote for, with every event id of
-- that kind (so the app can match its tiles), how many are in, and whether I am.
create or replace function public.event_hits_board() returns json
language sql stable security definer set search_path = public as $$
  with k as (
    select event_kind_key(kind, group_id, title) as kind_key, array_agg(id) as ids
      from events where kind = 'event'
     group by 1
  )
  select coalesce(json_agg(json_build_object('ids', k.ids,
           'n', (select count(*) from event_hits_live(k.kind_key)),
           'mine', exists (select 1 from event_hits_live(k.kind_key) l where l.user_id = auth.uid()))), '[]')
    from k
$$;

-- Tap "I'm in" (p_in true) or take it back (false). Returns how many are in now.
create or replace function public.event_im_in(p_event uuid, p_in boolean) returns int
language plpgsql security definer set search_path = public as $$
declare e events; p profiles; k text; s timestamptz;
begin
  select * into p from profiles where id = auth.uid();
  if p.id is null then raise exception 'Sign in to say you''re in.'; end if;
  if p.approved = false then raise exception 'You can say you''re in once your membership is approved.'; end if;
  select * into e from events where id = p_event;
  if e.id is null then raise exception 'Event not found.'; end if;
  if e.kind <> 'event' then raise exception 'Football has its own tab.'; end if;
  k := event_kind_key(e.kind, e.group_id, e.title);
  s := event_hits_since(k);
  if coalesce(p_in, false) then
    if not exists (select 1 from event_votes where kind_key = k and user_id = p.id and created_at > s) then
      insert into event_votes (kind_key, event_id, title, user_id) values (k, e.id, e.title, p.id);
    end if;
  else
    delete from event_votes where kind_key = k and user_id = p.id and created_at > s;
  end if;
  return (select count(*) from event_hits_live(k));
end $$;

-- Admin: Events hits. For every kind of event anyone has voted for (or that exists), votes that still
-- count, how many of those came in the past 7 and 30 days, when it was last run, and who's in.
create or replace function public.event_hits_admin() returns json
language sql stable security definer set search_path = public as $$
  with keys as (
    select distinct kind_key from event_votes
    union
    select distinct event_kind_key(kind, group_id, title) from events where kind = 'event'
  ), latest as (
    select distinct on (event_kind_key(kind, group_id, title)) event_kind_key(kind, group_id, title) as kind_key, id, title
      from events where kind = 'event'
     order by event_kind_key(kind, group_id, title), (day is null) desc, day desc nulls last, created_at desc
  ), rows as (
    select k.kind_key,
           coalesce(l.title, (select v.title from event_votes v where v.kind_key = k.kind_key order by v.created_at desc limit 1)) as title,
           l.id as event_id,
           nullif(event_hits_since(k.kind_key), '-infinity'::timestamptz) as last_run,
           (select count(*) from event_hits_live(k.kind_key))::int as live,
           (select count(*) from event_hits_live(k.kind_key) x where x.voted_at > now() - interval '7 days')::int as week,
           (select count(*) from event_hits_live(k.kind_key) x where x.voted_at > now() - interval '30 days')::int as month,
           (select coalesce(json_agg(json_build_object('name', p.name, 'at', x.voted_at) order by x.voted_at desc), '[]')
              from event_hits_live(k.kind_key) x join profiles p on p.id = x.user_id) as voters
      from keys k left join latest l on l.kind_key = k.kind_key
     where public.is_admin()
  )
  select coalesce(json_agg(r order by r.live desc, r.month desc, r.title), '[]') from rows r
$$;

revoke all on function public.event_kind_key(text, text, text) from public;
revoke all on function public.event_hits_since(text) from public;
revoke all on function public.event_hits_live(text) from public;
revoke all on function public.event_hits_board() from public;
revoke all on function public.event_im_in(uuid, boolean) from public;
revoke all on function public.event_hits_admin() from public;
grant execute on function public.event_kind_key(text, text, text) to anon, authenticated;
grant execute on function public.event_hits_board() to anon, authenticated;
grant execute on function public.event_im_in(uuid, boolean) to authenticated;
grant execute on function public.event_hits_admin() to authenticated;

-- New events, or a date set for one: as before everyone gets "New event" / "Date set", except the
-- people who sent support for this kind, who get their own "X is on! You sent your support" notice instead.
create or replace function public.notify_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  head text;
  line text;
  fans uuid[] := '{}';
begin
  if new.kind <> 'event' then return new; end if;
  if tg_op = 'UPDATE' and not (old.day is null and new.day is not null) then return new; end if;
  line := case when new.day is null then 'Date to be confirmed'
               else to_char(new.day, 'FMDay FMDD FMMonth') || ' at ' || to_char(new.time, 'HH24:MI') end
          || case when new.location <> '' then ', ' || new.location else '' end
          || case when new.price > 0 then ' · £' || replace(to_char(new.price, 'FM999990.00'), '.00', '') else ' · Free' end;
  if new.day is not null and not new.weekly and new.group_id is null then
    begin
      select coalesce(array_agg(user_id), '{}') into fans from event_hits_live(event_kind_key(new.kind, new.group_id, new.title));
    exception when others then fans := '{}';
    end;
    if cardinality(fans) > 0 then
      perform queue_notice(fans, 'events', '🙋 ' || new.title || ' is on!',
        line || '. You sent your support, so book your place now.', '#events:' || new.id, 'event-' || new.id);
    end if;
  end if;
  head := case when tg_op = 'INSERT' then '📅 New event: ' else '📅 Date set: ' end || new.title;
  perform queue_notice(array(select id from profiles where not (id = any(fans))), 'events', head, line, '#events', 'event-' || new.id);
  return new;
exception when others then
  return new;
end $$;
drop trigger if exists zz_notify_event on public.events;
create trigger zz_notify_event after insert or update of day on public.events
  for each row execute function public.notify_event();

-- "How it works", shown under Learn more. Edit it in Admin > Events and bookings.
alter table public.events add column if not exists how_it_works text;

update public.events set how_it_works = $t$Every week we meet to recite the Qur'an together, help each other improve, and take on a weekly challenge (pinned in the Quran chat).
• All levels welcome, from beginners to those who've memorised a lot.
• Join the Quran chat to see the time, the link and this week's challenge.
• Free, members only.$t$
 where kind = 'event' and group_id = 'quran' and coalesce(how_it_works, '') = '';

update public.events set how_it_works = $t$The Ultimate Speed Chess Gauntlet: no draws, total aggression.
• Round 1: knockout, 24 players down to 12. Round 2: 12 down to 6. 30-minute games on a fixed countdown clock.
• Stockfish knockout: while the clock gap is 3 minutes or less, reach the evaluation target (Round 1 +6.0, Round 2 +5.0) and you win instantly.
• No draws: stalemate or threefold repetition is a loss for the player who caused it.
• Top 6: everyone plays everyone, 20 minutes max. Positions are scored by Stockfish.
• The top 2 play the final at Dessert Hub, Penge.
• Everyone is vetted first: apply, get approved (usually a day), then pay and your QR ticket appears. Players £6 (hall hire only); prize is accolade only.$t$
 where kind = 'event' and title ilike '%chess%' and coalesce(how_it_works, '') = '';

update public.events set how_it_works = $t$A big night of live debate on a question that matters to our community.
• Speakers for each side make their case, then the floor opens for questions.
• The audience votes on their phones with SwingVote before and after, and we see who changed the most minds.
• Everyone is vetted first: apply, get approved, then book and your QR ticket appears.
• Respectful disagreement only: please read About Us and Welcome & Our Agreement first.$t$
 where kind = 'event' and title ilike '%debate%' and coalesce(how_it_works, '') = '';

-- Games Night: a new dateless template (it only shows in "Tell us what you want us to do" until it has a date).
-- No phone notification for adding it.
alter table public.events disable trigger zz_notify_event;
insert into public.events (kind, title, day, time, location, details, price, capacity, access, how_it_works)
select 'event', 'Games Night', null, '19:00', '',
  $t$An evening of board games, card games and friendly competition. Bring your mates, meet new people and see who comes out on top.$t$,
  0, 30, 'members',
  $t$• Tables of board and card games, from quick party games to longer strategy ones.
• Come on your own or with friends; we'll get you into a game.
• Bring a favourite game if you like.
• Refreshments, and a small prize for the night's champion.
• Price, venue and date to be set once enough members send their support.$t$
 where not exists (select 1 from public.events where kind = 'event' and title ilike 'games night%');
alter table public.events enable trigger zz_notify_event;
