-- ---------- race spectators (run once in the Supabase SQL Editor, after add-race-engine.sql) ----------
-- Every signed-in member can follow a race: the live map and the leaderboard.
-- Taking part (teams, selfies, photos) stays for people booked on it and race staff.
-- Secret spots and a team's position before its reveal stay hidden from spectators, as from other teams.
-- Safe to run more than once.

create or replace function public.race_view(p_event uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select race_can(p_event) or exists (select 1 from profiles where id = auth.uid() and coalesce(approved, true))
$$;
revoke execute on function public.race_view(uuid) from public, anon;
grant execute on function public.race_view(uuid) to authenticated;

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
   where race_view(p_event)
     -- Before a team's reveal its position would give its spot away: only the team and supervisors see it.
     and (is_supervising(p_event) or l.team_id = race_my_team(p_event) or race_revealed(l.team_id))
$$;

create or replace function public.race_trails(p_event uuid) returns table (team_id uuid, pts jsonb)
language sql stable security definer set search_path = public as $$
  select team_id, jsonb_agg(jsonb_build_array(round(lat::numeric, 5), round(lng::numeric, 5)) order by b)
    from (select distinct on (team_id, floor(extract(epoch from at) / 20)) team_id, floor(extract(epoch from at) / 20) b, lat, lng
            from race_positions r where event_id = p_event and coalesce(acc, 0) <= 60
              and at >= coalesce((select race_reveal_at from events where id = p_event), '-infinity')
            order by team_id, floor(extract(epoch from at) / 20), at) x
   where race_view(p_event) and (is_supervising(p_event) or team_id = race_my_team(p_event) or race_revealed(team_id))
   group by team_id
$$;

create or replace function public.race_state(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare e events; mine uuid := race_my_team(p_event); org boolean := race_staff(p_event); sup boolean := is_supervising(p_event);
begin
  if not race_view(p_event) then raise exception 'Sign in as a member to follow the race.'; end if;
  select * into e from events where id = p_event;
  return jsonb_build_object(
    'now', now(),
    'admin', org,
    'entrant', race_can(p_event),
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
