-- ---------- race engine (run once in the Supabase SQL Editor) ----------
-- One engine for photo check-in races: car (Not So Fast, Not So Furious), London Underground,
-- mosque tour and cycling. Only people booked on the race (and the admin) can see or use it.
--
-- How a race runs:
-- 1. Before the day each team sets a secret spot (name + map pin). Only that team and the event's supervisors see it.
--    The spot must be inside the race area: within race_area_miles of the meeting point.
-- 2. "Open reveals": each team takes a live selfie at its own spot. That selfie reveals the spot to everyone.
-- 3. "Start race" (GO): teams visit every other team's spot and take a selfie there, then a finish selfie.
-- Every selfie is taken in the app's camera (no uploads), stamped with the server's date and time and
-- checked against GPS: inside the boundary = medal at once, otherwise the medal is held for the admin.
-- Live positions come from Traccar Client (through the Supabase function "traccar") or from the app itself.
-- Safe to run more than once.

-- ---------- race settings on the event ----------
alter table public.events add column if not exists race_mode text;
alter table public.events drop constraint if exists events_race_mode_check;
alter table public.events add constraint events_race_mode_check check (race_mode in ('car', 'tube', 'mosque', 'bike'));
alter table public.events add column if not exists race_home_name text;         -- meeting point, e.g. Tesco Superstore, Elmers End
alter table public.events add column if not exists race_home_lat double precision;
alter table public.events add column if not exists race_home_lng double precision;
alter table public.events add column if not exists race_area_miles numeric(6,2); -- secret spots must be this close to the meeting point
alter table public.events add column if not exists race_max_drive_min int;     -- car: spots must be this many minutes' drive from the meeting point
alter table public.events add column if not exists race_radius_m int;            -- check-in boundary around each spot
alter table public.events add column if not exists race_speed_cap int;           -- mph; empty = no speed rule
alter table public.events add column if not exists race_finish_name text;
alter table public.events add column if not exists race_finish_lat double precision;
alter table public.events add column if not exists race_finish_lng double precision;
alter table public.events add column if not exists race_reveal_at timestamptz;   -- reveals opened
alter table public.events add column if not exists race_start_at timestamptz;    -- GO
alter table public.events add column if not exists race_end_at timestamptz;

-- ---------- teams ----------
create table if not exists public.race_teams (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 40),
  color text not null default '#e3a548',
  spot_name text check (length(spot_name) <= 120),
  spot_lat double precision,
  spot_lng double precision,
  spot_radius_m int,                                   -- admin can widen one spot (e.g. a big park)
  spot_drive_min numeric(5,1),                         -- drive time from the meeting point, from the route planner
  track_code text not null unique default upper(substr(md5(gen_random_uuid()::text), 1, 8)),  -- Traccar device identifier
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists race_teams_name on public.race_teams (event_id, lower(name));

create table if not exists public.race_members (
  team_id uuid not null references public.race_teams(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('driver', 'navigator', 'member')),
  primary key (team_id, user_id),
  unique (event_id, user_id)
);

create table if not exists public.race_checkins (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  team_id uuid not null references public.race_teams(id) on delete cascade,
  kind text not null check (kind in ('reveal', 'visit', 'finish')),
  target_team uuid references public.race_teams(id) on delete cascade,   -- whose spot (visits)
  photo text not null,                    -- jpeg data URL with the stamp burned in
  thumb text not null,
  taken_at timestamptz not null default now(),   -- server time, never the phone's
  lat double precision, lng double precision, acc real, gps_at timestamptz,
  dist_m int,                             -- metres from the spot (null = no GPS)
  status text not null check (status in ('ok', 'held', 'revoked')),
  note text check (length(note) <= 300),
  by_user uuid references public.profiles(id) on delete set null,
  reviewed_by uuid references public.profiles(id) on delete set null
);
create index if not exists race_checkins_event on public.race_checkins (event_id, taken_at);
create unique index if not exists race_checkins_once on public.race_checkins (team_id, kind, coalesce(target_team, team_id)) where status <> 'revoked';

create table if not exists public.race_positions (
  id bigserial primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  team_id uuid not null references public.race_teams(id) on delete cascade,
  at timestamptz not null default now(),
  lat double precision not null, lng double precision not null,
  speed_mph real, acc real, batt real,
  source text not null default 'app' check (source in ('app', 'traccar'))
);
create index if not exists race_positions_team on public.race_positions (team_id, at);

create table if not exists public.race_adjustments (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.race_teams(id) on delete cascade,
  minutes int not null check (minutes between -600 and 600 and minutes <> 0),
  reason text not null check (length(trim(reason)) between 1 and 200),
  by_user uuid references public.profiles(id) on delete set null,
  at timestamptz not null default now()
);

-- Everything goes through the functions below; nobody reads or writes the tables directly.
alter table public.race_teams enable row level security;
alter table public.race_members enable row level security;
alter table public.race_checkins enable row level security;
alter table public.race_positions enable row level security;
alter table public.race_adjustments enable row level security;
revoke all on public.race_teams, public.race_members, public.race_checkins, public.race_positions, public.race_adjustments from anon, authenticated;

-- ---------- helpers ----------
create or replace function public.race_dist_m(a_lat double precision, a_lng double precision, b_lat double precision, b_lng double precision)
returns double precision language sql immutable as $$
  select case when a_lat is null or b_lat is null then null else
    2 * 6371000 * asin(sqrt(power(sin(radians(b_lat - a_lat) / 2), 2) + cos(radians(a_lat)) * cos(radians(b_lat)) * power(sin(radians(b_lng - a_lng) / 2), 2))) end
$$;

-- Race staff run the race: the admin/organisers and the event's supervisors (needs add-event-supervisors.sql).
create or replace function public.race_staff(p_event uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select is_organiser() or is_supervising(p_event)
$$;
revoke execute on function public.race_staff(uuid) from public, anon;
grant execute on function public.race_staff(uuid) to authenticated;

-- Can the signed-in person use this race? Booked on it, or race staff.
create or replace function public.race_can(p_event uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select race_staff(p_event) or exists (select 1 from bookings where event_id = p_event and user_id = auth.uid() and status = 'booked')
$$;
revoke execute on function public.race_can(uuid) from public, anon;
grant execute on function public.race_can(uuid) to authenticated;

create or replace function public.race_my_team(p_event uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select team_id from race_members where event_id = p_event and user_id = auth.uid()
$$;
revoke execute on function public.race_my_team(uuid) from public, anon, authenticated;

-- A spot is public once its team's reveal selfie is in (and not revoked).
create or replace function public.race_revealed(p_team uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from race_checkins where team_id = p_team and kind = 'reveal' and status <> 'revoked')
$$;
revoke execute on function public.race_revealed(uuid) from public, anon, authenticated;

-- ---------- teams: create, join, leave ----------
create or replace function public.race_create_team(p_event uuid, p_name text, p_role text) returns uuid
language plpgsql security definer set search_path = public as $$
declare e events; t uuid; colors text[] := array['#e3a548','#6aa8ef','#c88be8','#ef7c6a','#3fb98c','#f2d16b','#7ad3e0','#f29bc0','#a3d977','#f0a36b','#9aa8ff','#e8e8e8'];
begin
  select * into e from events where id = p_event;
  if e.race_mode is null then raise exception 'This event isn''t a race.'; end if;
  if not race_can(p_event) then raise exception 'Only people booked on this race can join a team.'; end if;
  if e.race_start_at is not null then raise exception 'The race has started, so teams are fixed. Ask the admin.'; end if;
  if race_my_team(p_event) is not null then raise exception 'You''re already in a team. Leave it first.'; end if;
  insert into race_teams (event_id, name, color) values (p_event, trim(p_name),
    colors[1 + (select count(*) from race_teams where event_id = p_event) % 12]) returning id into t;
  insert into race_members (team_id, event_id, user_id, role) values (t, p_event, auth.uid(), coalesce(p_role, 'member'));
  return t;
exception when unique_violation then raise exception 'There''s already a team called %.', trim(p_name);
end $$;

create or replace function public.race_join_team(p_team uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare t race_teams; e events;
begin
  select * into t from race_teams where id = p_team;
  if not found then raise exception 'That team no longer exists.'; end if;
  select * into e from events where id = t.event_id;
  if not race_can(t.event_id) then raise exception 'Only people booked on this race can join a team.'; end if;
  if e.race_start_at is not null then raise exception 'The race has started, so teams are fixed. Ask the admin.'; end if;
  if race_my_team(t.event_id) is not null then raise exception 'You''re already in a team. Leave it first.'; end if;
  if p_role in ('driver', 'navigator') and exists (select 1 from race_members where team_id = p_team and role = p_role) then
    raise exception 'This team already has a %.', p_role; end if;
  insert into race_members (team_id, event_id, user_id, role) values (p_team, t.event_id, auth.uid(), coalesce(p_role, 'member'));
end $$;

-- Leave your team (or, for the admin, take someone out). An empty team is removed.
create or replace function public.race_leave(p_event uuid, p_user uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare who uuid := coalesce(p_user, auth.uid()); t uuid;
begin
  if who <> auth.uid() and not race_staff(p_event) then raise exception 'Only the admin or a supervisor can take someone out of a team.'; end if;
  if who = auth.uid() and not race_staff(p_event) and (select race_start_at from events where id = p_event) is not null then
    raise exception 'The race has started. Ask the admin.'; end if;
  delete from race_members where event_id = p_event and user_id = who returning team_id into t;
  delete from race_teams where id = t and not exists (select 1 from race_members where team_id = t);
end $$;

create or replace function public.race_delete_team(p_team uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not race_staff((select event_id from race_teams where id = p_team)) then raise exception 'Only the admin or a supervisor can remove a team.'; end if;
  delete from race_teams where id = p_team;
end $$;

-- ---------- the secret spot ----------
alter table public.race_teams add column if not exists spot_drive_min numeric(5,1);
drop function if exists public.race_set_spot(uuid, text, double precision, double precision, uuid);
create or replace function public.race_set_spot(p_event uuid, p_name text, p_lat double precision, p_lng double precision, p_drive_min numeric default null, p_team uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare e events; t uuid := coalesce(p_team, race_my_team(p_event)); miles double precision;
begin
  select * into e from events where id = p_event;
  -- Before the reveal only the team and the event's supervisors know a spot, so only a supervisor can set another team's.
  if p_team is not null and not is_supervising(p_event) then raise exception 'Only a supervisor of this event can set another team''s spot.'; end if;
  if t is null then raise exception 'Join or start a team first.'; end if;
  if race_revealed(t) and not race_staff(p_event) then raise exception 'Your spot has been revealed, so it can''t change now.'; end if;
  if length(trim(coalesce(p_name, ''))) = 0 then raise exception 'Give the spot a name, e.g. the landmark or shop sign.'; end if;
  if p_lat is null or p_lng is null then raise exception 'Drop a pin on the map.'; end if;
  if e.race_home_lat is not null and e.race_area_miles is not null then
    miles := race_dist_m(e.race_home_lat, e.race_home_lng, p_lat, p_lng) / 1609.344;
    if miles > e.race_area_miles and not is_supervising(p_event) then
      raise exception 'That spot is % miles from %. It has to be within % miles.', round(miles::numeric, 1), coalesce(e.race_home_name, 'the meeting point'), e.race_area_miles;
    end if;
  end if;
  if e.race_max_drive_min is not null and p_drive_min > e.race_max_drive_min and not is_supervising(p_event) then
    raise exception 'That spot is about % minutes'' drive away. It has to be within % minutes.', round(p_drive_min), e.race_max_drive_min;
  end if;
  update race_teams set spot_name = left(trim(p_name), 120), spot_lat = p_lat, spot_lng = p_lng, spot_drive_min = p_drive_min where id = t and event_id = p_event;
end $$;

-- ---------- selfie check-in ----------
-- kind: reveal (own spot), visit (another team's spot), finish. Returns the new check-in.
create or replace function public.race_checkin(p_event uuid, p_kind text, p_target uuid, p_photo text, p_thumb text,
  p_lat double precision, p_lng double precision, p_acc real, p_gps_age_s int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e events; t race_teams; tgt race_teams; tlat double precision; tlng double precision; rad int; d double precision;
        st text; c race_checkins; gps_ok boolean; place text; others int; done int;
begin
  select * into e from events where id = p_event;
  if e.race_mode is null then raise exception 'This event isn''t a race.'; end if;
  select * into t from race_teams where id = race_my_team(p_event);
  if not found then raise exception 'Join a team first.'; end if;
  if p_photo is null or p_photo !~ '^data:image/jpeg;base64,' or length(p_photo) > 900000 then raise exception 'The photo didn''t come through. Try again.'; end if;
  if e.race_end_at is not null then raise exception 'The race has ended.'; end if;
  rad := coalesce(e.race_radius_m, 150);
  if p_kind = 'reveal' then
    if e.race_reveal_at is null then raise exception 'Reveals aren''t open yet. Wait for the admin.'; end if;
    if t.spot_lat is null then raise exception 'Set your secret spot first.'; end if;
    tlat := t.spot_lat; tlng := t.spot_lng; rad := coalesce(t.spot_radius_m, rad); place := t.spot_name;
  elsif p_kind = 'visit' then
    if e.race_start_at is null then raise exception 'The race hasn''t started yet.'; end if;
    select * into tgt from race_teams where id = p_target and event_id = p_event;
    if not found or tgt.id = t.id then raise exception 'Pick another team''s spot.'; end if;
    if not race_revealed(tgt.id) then raise exception 'That spot hasn''t been revealed yet.'; end if;
    tlat := tgt.spot_lat; tlng := tgt.spot_lng; rad := coalesce(tgt.spot_radius_m, rad); place := tgt.spot_name;
  elsif p_kind = 'finish' then
    if e.race_start_at is null then raise exception 'The race hasn''t started yet.'; end if;
    select count(*) into others from race_teams x where x.event_id = p_event and x.id <> t.id and race_revealed(x.id);
    select count(distinct target_team) into done from race_checkins where team_id = t.id and kind = 'visit' and status <> 'revoked';
    if done < others then raise exception 'Visit every other team''s spot first (% of % done).', done, others; end if;
    tlat := e.race_finish_lat; tlng := e.race_finish_lng; place := coalesce(e.race_finish_name, 'the finish');
  else raise exception 'Unknown check-in.'; end if;

  gps_ok := p_lat is not null and coalesce(p_gps_age_s, 0) <= case when e.race_mode = 'mosque' then 300 else 120 end;
  d := case when gps_ok then race_dist_m(p_lat, p_lng, tlat, tlng) end;
  st := case when d is not null and d <= rad + least(coalesce(p_acc, 0), 50) then 'ok' else 'held' end;
  if tlat is null then st := 'ok'; end if;   -- e.g. no finish pin set: nothing to check against
  insert into race_checkins (event_id, team_id, kind, target_team, photo, thumb, lat, lng, acc, gps_at, dist_m, status, by_user)
  values (p_event, t.id, p_kind, case when p_kind = 'visit' then p_target end, p_photo, coalesce(p_thumb, p_photo), p_lat, p_lng, p_acc,
          case when p_lat is not null then now() - make_interval(secs => coalesce(p_gps_age_s, 0)) end, round(d), st, auth.uid())
  returning * into c;
  if p_kind = 'finish' then update race_teams set finished_at = c.taken_at where id = t.id; end if;
  -- Tell the admin about a held medal (needs add-phone-notifications.sql; skipped quietly if not there).
  if st = 'held' then begin
    perform queue_notice(array(select id from profiles where role = 'admin'), 'events', '🏁 Medal to check: ' || t.name,
      t.name || ' at ' || coalesce(place, '?') || ': ' || case when d is null then 'no GPS' else round(d) || ' m away' end || '. Open the race photos to approve or revoke.');
  exception when others then null; end; end if;
  return jsonb_build_object('id', c.id, 'status', c.status, 'dist_m', c.dist_m, 'taken_at', c.taken_at, 'place', place);
exception when unique_violation then
  raise exception '%', case p_kind when 'reveal' then 'Your spot is already revealed.' when 'finish' then 'You''ve already finished.' else 'You''ve already checked in there.' end;
end $$;

-- Admin: approve a held medal, revoke one (with a reason), or restore it.
create or replace function public.race_review(p_checkin uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c race_checkins;
begin
  if not race_staff((select event_id from race_checkins where id = p_checkin)) then raise exception 'Only the admin or a supervisor can review check-ins.'; end if;
  if p_status not in ('ok', 'revoked', 'held') then raise exception 'Unknown status.'; end if;
  update race_checkins set status = p_status, note = nullif(left(trim(coalesce(p_note, '')), 300), ''), reviewed_by = auth.uid()
   where id = p_checkin returning * into c;
  if c.kind = 'finish' then
    update race_teams set finished_at = case when p_status = 'revoked' then null else c.taken_at end where id = c.team_id;
  end if;
exception when unique_violation then raise exception 'That team already has another check-in there. Revoke that one first.';
end $$;

create or replace function public.race_photo(p_checkin uuid) returns text
language sql stable security definer set search_path = public as $$
  select photo from race_checkins c where id = p_checkin and race_can(c.event_id)
$$;

create or replace function public.race_thumbs(p_ids uuid[]) returns table (id uuid, thumb text)
language sql stable security definer set search_path = public as $$
  select c.id, c.thumb from race_checkins c where c.id = any(p_ids) and race_can(c.event_id)
$$;

-- ---------- admin: settings, phases, time adjustments, spot boundary ----------
create or replace function public.race_phase(p_event uuid, p_phase text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not race_staff(p_event) then raise exception 'Only the admin or a supervisor can run the race.'; end if;
  update events set
    race_reveal_at = case p_phase when 'reveal' then coalesce(race_reveal_at, now()) when 'start' then coalesce(race_reveal_at, now()) when 'reset' then null else race_reveal_at end,
    race_start_at = case p_phase when 'start' then coalesce(race_start_at, now()) when 'reset' then null when 'reveal' then null else race_start_at end,
    race_end_at = case p_phase when 'end' then coalesce(race_end_at, now()) else null end
  where id = p_event;
end $$;

create or replace function public.race_adjust(p_team uuid, p_minutes int, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not race_staff((select event_id from race_teams where id = p_team)) then raise exception 'Only the admin or a supervisor can adjust times.'; end if;
  insert into race_adjustments (team_id, minutes, reason, by_user) values (p_team, p_minutes, trim(p_reason), auth.uid());
end $$;

create or replace function public.race_unadjust(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not race_staff((select t.event_id from race_adjustments a join race_teams t on t.id = a.team_id where a.id = p_id)) then raise exception 'Only the admin or a supervisor can adjust times.'; end if;
  delete from race_adjustments where id = p_id;
end $$;

create or replace function public.race_spot_radius(p_team uuid, p_m int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not race_staff((select event_id from race_teams where id = p_team)) then raise exception 'Only the admin or a supervisor can change a boundary.'; end if;
  update race_teams set spot_radius_m = case when p_m > 0 then least(p_m, 5000) end where id = p_team;
end $$;

-- ---------- live positions ----------
-- From the app (navigator's phone with the race screen open).
create or replace function public.race_ping(p_event uuid, p_lat double precision, p_lng double precision, p_speed_mph real, p_acc real) returns void
language plpgsql security definer set search_path = public as $$
declare t uuid := race_my_team(p_event);
begin
  if t is null then return; end if;
  if exists (select 1 from race_positions where team_id = t and at > now() - interval '3 seconds') then return; end if;
  insert into race_positions (event_id, team_id, lat, lng, speed_mph, acc, source)
  values (p_event, t, p_lat, p_lng, case when p_speed_mph between 0 and 150 then p_speed_mph end, p_acc, 'app');
end $$;

-- From Traccar Client, through the Supabase Edge Function "traccar" (service role only).
create or replace function public.race_traccar(p_code text, p_lat double precision, p_lng double precision, p_speed_mph real,
  p_acc real, p_batt real, p_at timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
declare t race_teams;
begin
  select * into t from race_teams where track_code = upper(trim(p_code));
  if not found or p_lat is null or p_lng is null then return false; end if;
  insert into race_positions (event_id, team_id, at, lat, lng, speed_mph, acc, batt, source)
  values (t.event_id, t.id, least(coalesce(p_at, now()), now()), p_lat, p_lng, case when p_speed_mph between 0 and 150 then p_speed_mph end, p_acc, p_batt, 'traccar');
  return true;
end $$;
revoke execute on function public.race_traccar(text, double precision, double precision, real, real, real, timestamptz) from public, anon, authenticated;
grant execute on function public.race_traccar(text, double precision, double precision, real, real, real, timestamptz) to service_role;

-- Per-team live stats: latest fix, distance so far, speed now / max / average.
-- Counts from reveals opening (or the first fix). Fixes worse than 60 m are left out of distance.
create or replace function public.race_stats(p_event uuid) returns table (team_id uuid, at timestamptz, lat double precision, lng double precision,
  speed_mph real, batt real, source text, km numeric, max_mph real, avg_mph real)
language sql stable security definer set search_path = public as $$
  with e as (select * from events where id = p_event),
  p as (select r.*, lag(lat) over w plat, lag(lng) over w plng, lag(at) over w pat
          from race_positions r, e where r.event_id = p_event and r.at >= coalesce(e.race_reveal_at, '-infinity') and coalesce(r.acc, 0) <= 60
          window w as (partition by r.team_id order by r.at)),
  seg as (select team_id, case when pat is null then 0 else race_dist_m(plat, plng, lat, lng) end m,
                 case when pat is not null and at > pat then race_dist_m(plat, plng, lat, lng) / extract(epoch from at - pat) * 2.23694 end v, speed_mph from p),
  agg as (select team_id, sum(case when v is null or v < 150 then m else 0 end) m,
                 max(case when coalesce(speed_mph, v) < 150 then coalesce(speed_mph, v) end) mx from seg group by team_id),
  last as (select distinct on (team_id) team_id, at, lat, lng, speed_mph, batt, source from race_positions where event_id = p_event order by team_id, at desc),
  span as (select r.team_id, min(r.at) t0, max(r.at) t1 from race_positions r, e where r.event_id = p_event and r.at >= coalesce(e.race_reveal_at, '-infinity') group by r.team_id)
  select l.team_id, l.at, l.lat, l.lng, l.speed_mph, l.batt, l.source, round((coalesce(a.m, 0) / 1000)::numeric, 1), a.mx::real,
         case when extract(epoch from s.t1 - s.t0) > 60 then (coalesce(a.m, 0) / extract(epoch from s.t1 - s.t0) * 2.23694)::real end
    from last l left join agg a using (team_id) left join span s using (team_id)
   where race_can(p_event)
     -- Before a team's reveal its position would give its spot away: only the team and supervisors see it.
     and (is_supervising(p_event) or l.team_id = race_my_team(p_event) or race_revealed(l.team_id))
$$;

-- A thinned trail for the map: one point every 20 seconds per team.
create or replace function public.race_trails(p_event uuid) returns table (team_id uuid, pts jsonb)
language sql stable security definer set search_path = public as $$
  select team_id, jsonb_agg(jsonb_build_array(round(lat::numeric, 5), round(lng::numeric, 5)) order by b)
    from (select distinct on (team_id, floor(extract(epoch from at) / 20)) team_id, floor(extract(epoch from at) / 20) b, lat, lng
            from race_positions r where event_id = p_event and coalesce(acc, 0) <= 60
              and at >= coalesce((select race_reveal_at from events where id = p_event), '-infinity')
            order by team_id, floor(extract(epoch from at) / 20), at) x
   where race_can(p_event) and (is_supervising(p_event) or team_id = race_my_team(p_event) or race_revealed(team_id))
   group by team_id
$$;

-- ---------- everything the race screen needs, in one call ----------
-- Secret spots (and a team's live position) stay hidden until the team's reveal, from everyone except
-- that team and the event's supervisors. Admins who aren't supervisors of the event don't see them either. Photos load separately (race_thumbs, race_photo).
create or replace function public.race_state(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare e events; mine uuid := race_my_team(p_event); org boolean := race_staff(p_event); sup boolean := is_supervising(p_event);
begin
  if not race_can(p_event) then raise exception 'The race is only for people booked on it.'; end if;
  select * into e from events where id = p_event;
  return jsonb_build_object(
    'now', now(),
    'admin', org,
    'sees_spots', sup,
    'my_team', mine,
    'me', auth.uid(),
    'event', jsonb_build_object('id', e.id, 'title', e.title, 'day', e.day, 'time', e.time, 'mode', e.race_mode,
      'home_name', e.race_home_name, 'max_drive_min', e.race_max_drive_min, 'home_lat', e.race_home_lat, 'home_lng', e.race_home_lng, 'area_miles', e.race_area_miles,
      'radius_m', coalesce(e.race_radius_m, 150), 'speed_cap', e.race_speed_cap,
      'finish_name', e.race_finish_name, 'finish_lat', e.race_finish_lat, 'finish_lng', e.race_finish_lng,
      'reveal_at', e.race_reveal_at, 'start_at', e.race_start_at, 'end_at', e.race_end_at),
    'teams', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'color', t.color, 'finished_at', t.finished_at,
        'revealed', race_revealed(t.id),
        'has_spot', t.spot_lat is not null,
        'spot_name', case when sup or t.id = mine or race_revealed(t.id) then t.spot_name end,
        'spot_lat', case when sup or t.id = mine or race_revealed(t.id) then t.spot_lat end,
        'spot_lng', case when sup or t.id = mine or race_revealed(t.id) then t.spot_lng end,
        'radius_m', coalesce(t.spot_radius_m, e.race_radius_m, 150),
        'drive_min', case when sup or t.id = mine or race_revealed(t.id) then t.spot_drive_min end,
        'track_code', case when org or t.id = mine then t.track_code end,
        'adjust_min', (select coalesce(sum(minutes), 0) from race_adjustments a where a.team_id = t.id),
        'adjustments', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'minutes', a.minutes, 'reason', a.reason, 'at', a.at) order by a.at), '[]') from race_adjustments a where a.team_id = t.id),
        'members', (select coalesce(jsonb_agg(jsonb_build_object('id', m.user_id, 'name', p.name, 'role', m.role) order by case m.role when 'driver' then 0 when 'navigator' then 1 else 2 end, p.name), '[]')
                      from race_members m join profiles p on p.id = m.user_id where m.team_id = t.id)
      ) order by t.created_at) from race_teams t where t.event_id = p_event), '[]'),
    'checkins', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'team_id', c.team_id, 'kind', c.kind, 'target', c.target_team,
        'taken_at', c.taken_at, 'dist_m', c.dist_m, 'gps', c.lat is not null, 'status', c.status, 'note', c.note) order by c.taken_at desc)
      from race_checkins c where c.event_id = p_event), '[]'),
    'live', coalesce((select jsonb_agg(to_jsonb(s)) from race_stats(p_event) s), '[]'),
    'booked', case when org then (select coalesce(jsonb_agg(jsonb_build_object('id', b.user_id, 'name', b.display_name)), '[]')
       from bookings b where b.event_id = p_event and b.status = 'booked' and b.user_id is not null
        and not exists (select 1 from race_members m where m.event_id = p_event and m.user_id = b.user_id)) end
  );
end $$;

do $$ declare f text; begin
  foreach f in array array['race_create_team(uuid, text, text)', 'race_join_team(uuid, text)', 'race_leave(uuid, uuid)', 'race_delete_team(uuid)',
    'race_set_spot(uuid, text, double precision, double precision, numeric, uuid)',
    'race_checkin(uuid, text, uuid, text, text, double precision, double precision, real, int)', 'race_review(uuid, text, text)',
    'race_photo(uuid)', 'race_thumbs(uuid[])', 'race_phase(uuid, text)', 'race_adjust(uuid, int, text)', 'race_unadjust(uuid)',
    'race_spot_radius(uuid, int)', 'race_staff(uuid)', 'race_ping(uuid, double precision, double precision, real, real)', 'race_stats(uuid)', 'race_trails(uuid)', 'race_state(uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
