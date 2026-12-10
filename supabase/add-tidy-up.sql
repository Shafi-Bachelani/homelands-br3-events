-- Tidy-up (December 2026). Run once in the Supabase SQL Editor. Safe to run again.

-- 1. The new member £1 football offer has ended (Shafi, 10 Dec 2026).
update public.fund_state set intro_offer = false where intro_offer;

-- 2. The non-member waiting area is on Football Supervisors: organisers, admins and this game's
--    football supervisors can allocate spots, publish the roster and set one pitch.
create or replace function public.nm_pick(p_id uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_event uuid;
begin
  select event_id into v_event from bookings where id = p_id;
  if not (is_door() or is_supervising(v_event)) then raise exception 'Only organisers and this game''s supervisors can allocate spots.'; end if;
  update bookings set nm_pick = coalesce(p_on, false) where id = p_id and nonmember and status = 'nm_wait';
  if not found then raise exception 'That booking has changed. Refresh the page.'; end if;
end $$;

create or replace function public.nm_publish(p_event uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not (is_door() or is_supervising(p_event)) then raise exception 'Only organisers and this game''s supervisors can publish the roster.'; end if;
  update bookings set status = 'standby', nm_pick = false where event_id = p_event and nonmember and status = 'nm_wait' and nm_pick;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.nm_unpublish(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_event uuid;
begin
  select event_id into v_event from bookings where id = p_id;
  if not (is_door() or is_supervising(v_event)) then raise exception 'Only organisers and this game''s supervisors can change the roster.'; end if;
  update bookings set status = 'nm_wait', nm_pick = false where id = p_id and nonmember and status = 'standby' and not checked_in;
  if not found then raise exception 'That booking has changed. Refresh the page.'; end if;
end $$;

create or replace function public.set_one_pitch(p_event uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (is_door() or is_supervising(p_event)) then raise exception 'Only organisers and this game''s supervisors can set the number of pitches.'; end if;
  update events set one_pitch = coalesce(p_on, false), capacity = case when coalesce(p_on, false) then 18 else 36 end
   where id = p_event and kind = 'football';
  if not found then raise exception 'That game no longer exists.'; end if;
end $$;

-- The admin's alert for a non-member asking to play now points to Football Supervisors.
-- (nm_book itself is unchanged apart from that wording.)
create or replace function public.nm_book(p_event uuid, p_name text, p_adult boolean, p_risk boolean, p_token text)
returns text language plpgsql security definer set search_path = public as $$
declare e events; v_key text; v_name text; b bookings;
begin
  v_name := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  if length(v_name) < 2 or length(v_name) > 40 then raise exception 'Please type your full name.'; end if;
  if not coalesce(p_adult, false) then raise exception 'Players must be 16 or over.'; end if;
  if not coalesce(p_risk, false) then raise exception 'Please confirm that you play at your own risk.'; end if;
  if length(coalesce(p_token, '')) < 16 then raise exception 'Please reload the page and try again.'; end if;
  v_key := md5(p_token);
  select * into e from events where id = p_event and kind = 'football';
  if not found or e.day is null then raise exception 'That game no longer exists.'; end if;
  if now() < fb_opens(e.day) then raise exception 'Booking for this game opens on Wednesday at 1pm.'; end if;
  if now() > ((e.day + e.time) at time zone 'Europe/London') then raise exception 'This game has already started.'; end if;
  if exists (select 1 from guest_admin where key = v_key and blocked_at is not null) then
    raise exception 'Sorry, you can''t book from this phone. Please speak to the organiser.';
  end if;
  if exists (select 1 from bookings where event_id = p_event and guest_key = v_key and status in ('nm_wait', 'standby', 'booked')) then
    raise exception 'You have already asked to play in this game from this phone.';
  end if;
  if (select count(*) from bookings where event_id = p_event and status = 'nm_wait') >= 30 then
    raise exception 'Too many people are waiting for approval. Please try again later.';
  end if;
  insert into bookings (event_id, display_name, charge, amount, paid, status, code, risk_ok, pitch_link, nonmember, guest_key)
  values (p_event, v_name, 'payg', greatest(e.price, 6), false, 'nm_wait', new_code('AA-'), true, true, true, v_key)
  returning * into b;
  begin
    perform send_admin_alert('⚽ Not a member, asking to play: ' || to_char(e.day, 'Dy FMDD Mon'),
      v_name || E'\nAllocate a spot on Football Supervisors.');
  exception when others then null;
  end;
  return b.code;
end $$;

-- 3. Cash taken at the door or the pitch: who took it and when, so the admin can see who is holding cash.
alter table public.bookings add column if not exists cash_by uuid references public.profiles(id) on delete set null;
alter table public.bookings add column if not exists cash_at timestamptz;

-- Door scans: someone who isn't a member and was put on the football roster (standby) is ticked in when
-- their ticket is scanned, the same as ticking their name. Also returns whether they can pay by QR.
create or replace function public.check_in_details(p_code text) returns json
language plpgsql security definer set search_path = public as $$
declare b bookings; e events; g guests; v_by text; v_was boolean;
begin
  if not is_door() and not exists (select 1 from event_supervisors where user_id = auth.uid()) then
    raise exception 'Only organisers and event supervisors can check people in.';
  end if;
  select * into b from bookings where code = upper(trim(p_code));
  if not found then raise exception 'No ticket found with code %.', upper(trim(p_code)); end if;
  select * into e from events where id = b.event_id;
  if not is_door() and not is_supervising(b.event_id) then
    raise exception 'This ticket is for % on %. You can only check people in at the event you''re supervising.', e.title, coalesce(to_char(e.day, 'FMDD FMMonth'), 'a date to be confirmed');
  end if;
  select * into g from guests where booking_id = b.id;
  select name into v_by from profiles where id = coalesce(g.invited_by, b.booked_by);
  v_was := b.checked_in;
  if b.status in ('booked', 'standby') and not b.checked_in then
    update bookings set checked_in = true where id = b.id returning * into b;
  end if;
  return json_build_object(
    'id', b.id, 'code', b.code, 'name', b.display_name, 'status', b.status, 'places', b.places,
    'already', v_was, 'paid', b.paid, 'amount', b.amount, 'method', b.method, 'charge', b.charge,
    'credit_used', b.credit_used, 'pitch_link', b.pitch_link, 'nonmember', b.nonmember,
    'age', coalesce(b.age, g.age), 'gender', b.gender, 'parent_ok', b.parent_ok,
    'title', e.title, 'day', e.day, 'time', e.time, 'kind', e.kind, 'event_id', e.id,
    'guest', g.booking_id is not null, 'guest_name', g.full_name, 'booked_by', v_by,
    'handle', b.handle, 'ticket_type', b.ticket_type, 'adult_name', b.adult_name, 'linked_to', b.linked_to,
    'seen_at', b.seen_at, 'starts_at', case when e.day is not null then (e.day + e.time) at time zone 'Europe/London' end,
    'app_check', e.apply_form is not null);
end $$;
revoke execute on function public.check_in_details(text) from public, anon;
grant execute on function public.check_in_details(text) to authenticated;

-- "Took cash": any organiser, admin or this event's supervisor records a cash payment for an unpaid place.
-- Football cash goes into the game's accounts as before; event cash into that event's accounts and its linked fund.
create or replace function public.take_cash(p_id uuid) returns public.bookings
language plpgsql security definer set search_path = public as $$
declare b bookings; e events;
begin
  select * into b from bookings where id = p_id;
  if not found then raise exception 'Booking not found.'; end if;
  if not is_door() and not is_supervising(b.event_id) then raise exception 'Only organisers and this event''s supervisors can take cash.'; end if;
  select * into e from events where id = b.event_id;
  if e.accounts_posted then raise exception 'The accounts for this event are already posted.'; end if;
  if b.paid then raise exception 'This place is already paid.'; end if;
  if b.status not in ('booked', 'standby') then raise exception 'This place isn''t booked.'; end if;
  update bookings set paid = true, method = 'cash', cash_by = auth.uid(), cash_at = now() where id = p_id returning * into b;
  return b;
end $$;
revoke execute on function public.take_cash(uuid) from public, anon;
grant execute on function public.take_cash(uuid) to authenticated;

-- Adding someone at the door of an event who didn't book in the app: they're checked in straight away
-- and pay by card on their own phone (a QR) or in cash.
create or replace function public.add_door_guest(p_event uuid, p_name text, p_age int, p_type text, p_method text)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare e events; b bookings; v_price numeric; v_type text;
begin
  if not is_door() and not is_supervising(p_event) then raise exception 'Only organisers and this event''s supervisors can add people at the door.'; end if;
  select * into e from events where id = p_event and kind = 'event';
  if not found then raise exception 'That event no longer exists.'; end if;
  if e.accounts_posted then raise exception 'The accounts for this event are already posted.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Type their full name.'; end if;
  if p_method not in ('link', 'cash') then raise exception 'Choose card (QR) or cash.'; end if;
  v_type := case when e.player_places is null then null when p_type = 'audience' then 'audience' else 'player' end;
  v_price := case when v_type = 'audience' then coalesce(e.audience_price, e.price) else e.price end;
  insert into bookings (event_id, display_name, places, charge, amount, paid, method, status, code, ticket_type, age, checked_in, pitch_link, nonmember, cash_by, cash_at)
  values (p_event, trim(p_name), 1, 'ticket', v_price, v_price = 0 or p_method = 'cash', case when v_price = 0 then null when p_method = 'cash' then 'cash' end,
          'booked', new_code('AA-'), v_type, p_age, true, p_method = 'link' and v_price > 0, true,
          case when p_method = 'cash' and v_price > 0 then auth.uid() end, case when p_method = 'cash' and v_price > 0 then now() end)
  returning * into b;
  return b;
end $$;
revoke execute on function public.add_door_guest(uuid, text, int, text, text) from public, anon;
grant execute on function public.add_door_guest(uuid, text, int, text, text) to authenticated;

-- Event Supervisors: everyone booked for an event, with only what the door needs:
-- name, age, who they are (member, guest and whose, or applied without the app) and payment.
create or replace function public.event_door_list(p_event uuid)
returns table (id uuid, code text, name text, age int, who text, status text, checked_in boolean, paid boolean,
               amount numeric, method text, ticket_type text, places int, pitch_link boolean, credit_used numeric, cash_by_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_door() and not is_supervising(p_event) then raise exception 'Only organisers and this event''s supervisors can see this list.'; end if;
  return query
  select b.id, b.code, coalesce(g.full_name, b.display_name), coalesce(b.age, g.age)::int,
         case when b.user_id is not null then 'Member'
              when coalesce(g.invited_by, b.booked_by) is not null then 'Guest of ' || coalesce(pi.name, 'a member')
              when b.cash_by is not null or (b.pitch_link and b.checked_in and b.created_at > now() - interval '1 day') then 'Added at the door'
              else 'Applied without the app' end,
         b.status, b.checked_in, b.paid, b.amount, b.method, b.ticket_type, b.places, b.pitch_link, b.credit_used, pc.name
    from bookings b
    left join guests g on g.booking_id = b.id
    left join profiles pi on pi.id = coalesce(g.invited_by, b.booked_by)
    left join profiles pc on pc.id = b.cash_by
   where b.event_id = p_event and b.status in ('booked', 'waitlist', 'pending')
   order by coalesce(g.full_name, b.display_name);
end $$;
revoke execute on function public.event_door_list(uuid) from public, anon;
grant execute on function public.event_door_list(uuid) to authenticated;

-- 4. Paid events with applications: once approved, 24 hours to pay. Unpaid after that, the place is
--    released (cancelled) and they can simply apply again. Nobody is blocked.
alter table public.bookings add column if not exists approved_at timestamptz;
create or replace function public.stamp_approved_at() returns trigger
language plpgsql security definer set search_path = public as $$
declare e events;
begin
  if new.status = 'booked' and old.status = 'pending' then
    new.approved_at := now();
    select * into e from events where id = new.event_id;
    if new.user_id is not null and not new.paid and new.amount > 0 then
      begin
        perform queue_notice(array[new.user_id], 'reminders', 'You''re approved: ' || e.title,
          'Please pay within 24 hours to keep your place.', '#events:' || e.id, 'approved-' || new.id);
      exception when others then null;
      end;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.stamp_approved_at() from public, anon, authenticated;
drop trigger if exists stamp_approved_at on public.bookings;
create trigger stamp_approved_at before update of status on public.bookings
  for each row execute function public.stamp_approved_at();

create or replace function public.expire_unpaid_events() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update bookings b set status = 'cancelled'
    from events e
   where e.id = b.event_id and e.kind = 'event' and b.status = 'booked' and not b.paid and b.amount > 0
     and b.approved_at is not null and now() > b.approved_at + interval '24 hours'
     and not b.checked_in and b.method is distinct from 'owes';
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.expire_unpaid_events() from public, anon, authenticated;

-- expire_unpaid (from add-kitty-pay-later.sql) now also releases unpaid approved event places.
create or replace function public.expire_unpaid() returns int
language plpgsql security definer set search_path = public as $$
declare n int; s int;
begin
  select session_no into s from fund_state;
  perform set_config('app.credit_reason', 'credit returned, place released for not paying', true);
  with x as (
    select b.id, b.event_id, b.user_id, b.charge, b.credit_used from bookings b join events e on e.id = b.event_id
     where e.kind = 'football' and not b.paid and b.status = 'booked' and not e.accounts_posted and not b.checked_in
       and b.method is distinct from 'owes'
       and now() > greatest(fb_pay_by(e.day), b.created_at + interval '30 minutes')
  ), k as (
    update profiles p set kitty_session = case when y.kitty and p.kitty_session = s then null else p.kitty_session end,
                          credit = p.credit + y.amt
      from (select user_id, bool_or(charge = 'kitty') kitty, sum(credit_used) amt from x where user_id is not null group by user_id) y
     where y.user_id = p.id
  ), r as (
    insert into football_removed (event_id, user_id) select event_id, user_id from x where user_id is not null on conflict do nothing
  )
  delete from bookings where id in (select id from x);
  get diagnostics n = row_count;
  perform set_config('app.credit_reason', '', true);
  perform add_family_bookings();
  n := n + expire_unpaid_events();
  return n;
end $$;

-- 5. The Events tab in one call instead of seven (quicker on a weak signal). Runs with the caller's own
--    permissions, so everyone sees exactly what they saw before.
create or replace function public.events_screen() returns json
language plpgsql security invoker set search_path = public as $$
declare v json;
begin
  perform expire_unpaid();
  select json_build_object(
    'events', (select coalesce(json_agg(e), '[]'::json) from events e),
    'places', (select coalesce(json_agg(p), '[]'::json) from event_places() p),
    'mine', (select coalesce(json_agg(json_build_object('id', b.id, 'event_id', b.event_id, 'status', b.status, 'code', b.code)), '[]'::json)
               from bookings b where auth.uid() is not null and b.user_id = auth.uid() and b.status <> 'cancelled'),
    'groups', (select coalesce(json_agg(m.group_id), '[]'::json) from group_members m where auth.uid() is not null and m.user_id = auth.uid()),
    'guest_groups', (select coalesce(json_agg(g.id), '[]'::json) from groups g where g.guests_allowed),
    'sup_apps', (select coalesce(json_agg(a), '[]'::json) from supervisor_applications a where auth.uid() is not null and a.user_id = auth.uid())
  ) into v;
  return v;
end $$;
revoke execute on function public.events_screen() from public;
grant execute on function public.events_screen() to anon, authenticated;
