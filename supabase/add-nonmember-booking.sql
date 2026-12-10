-- =====================================================================
--  Friday football: booking by QR code for people who aren't members.
--   * Each game has its own link (#play:<game>). Anyone can ask to play
--     with just a name, a 16-or-over tick and the own-risk tick. No email,
--     no phone number, no account.
--   * Their booking waits in a waiting area (not on the roster). They're told
--     to check back at 6pm on match day. The admin ticks who gets a spot
--     (usually once the second pitch is confirmed), then publishes the
--     updated roster: only then do they show on it.
--   * They can't pay in advance: £6 at the pitch only. Ticking them in at the
--     pitch makes them a normal pay-and-play place, so they can pay by the
--     organisers' QR, and can win (not cast) award votes.
--   * They can unbook from the same phone any time before the game.
--   * Admin alerts when paid bookings reach the second pitch target (25 in
--     kitty weeks 1, 2, 4; 20 in weeks 3, 5) and if they drop back below.
--   * Roster order: 1) paid members, in the order they paid (kitty included);
--     2) unpaid members, who must pay by Thu 11pm (or within 30 minutes if
--     booked later) or lose the place; 3) non-members the admin has published.
--     Non-members still in the waiting area aren't on the roster at all.
--  Statuses used: nm_wait (waiting area), standby (published on the roster,
--  not yet ticked in), declined. None of them count as 'booked', so member
--  capacity, accounts, the Thu 11pm release and credits are unchanged.
--  Run once in Supabase → SQL Editor → New query → Run. Safe to run again.
-- =====================================================================

alter table public.bookings drop constraint if exists bookings_status_check;
alter table public.bookings add constraint bookings_status_check
  check (status in ('booked', 'waitlist', 'cancelled', 'pending', 'declined', 'nm_wait', 'standby'));
alter table public.bookings add column if not exists nonmember boolean not null default false;
alter table public.bookings add column if not exists paid_at timestamptz;
alter table public.bookings add column if not exists nm_pick boolean not null default false; -- ticked by the admin, not yet published

-- When a place was paid, for the roster's "listed in order of payment".
update public.bookings b set paid_at = coalesce(
    (select min(s.paid_at) from public.square_payments s where s.booking_id = b.id and s.status = 'COMPLETED'), b.created_at)
 where b.paid and b.paid_at is null;

create or replace function public.stamp_paid_at() returns trigger
language plpgsql as $$
begin
  if new.paid and (tg_op = 'INSERT' or not coalesce(old.paid, false)) then new.paid_at := coalesce(new.paid_at, now());
  elsif not new.paid then new.paid_at := null; end if;
  -- A non-member ticked in at the pitch becomes a normal pay-and-play place; unticked, back to the list.
  if new.nonmember then
    if new.checked_in and new.status = 'standby' then new.status := 'booked'; end if;
    if tg_op = 'UPDATE' and not new.checked_in and old.checked_in and new.status = 'booked' and not new.paid then new.status := 'standby'; end if;
  end if;
  return new;
end $$;
drop trigger if exists bookings_paid_at on public.bookings;
create trigger bookings_paid_at before insert or update on public.bookings
  for each row execute function public.stamp_paid_at();

-- Ask to play. Returns the booking code, which the phone keeps.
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
      v_name || E'\nApprove or disallow on the Football page.');
  exception when others then null;
  end;
  return b.code;
end $$;
revoke execute on function public.nm_book(uuid, text, boolean, boolean, text) from public;
grant execute on function public.nm_book(uuid, text, boolean, boolean, text) to anon, authenticated;

-- Unbook from the same phone, any time before the game (not once ticked in).
create or replace function public.nm_cancel(p_code text, p_token text) returns text
language plpgsql security definer set search_path = public as $$
declare b bookings; e events;
begin
  select * into b from bookings where code = upper(trim(p_code)) and nonmember and guest_key = md5(coalesce(p_token, ''));
  if not found then raise exception 'Booking not found on this phone.'; end if;
  select * into e from events where id = b.event_id;
  if b.checked_in or b.paid then raise exception 'You''re already ticked in for this game. Speak to the organiser.'; end if;
  delete from bookings where id = b.id;
  return 'Unbooked. Thanks for letting us know.';
end $$;
revoke execute on function public.nm_cancel(text, text) from public;
grant execute on function public.nm_cancel(text, text) to anon, authenticated;

-- Admin, step 1: tick (or untick) people in the waiting area. Nothing changes on the roster yet.
drop function if exists public.nm_decide(uuid, boolean);
drop function if exists public.nm_decide(uuid, text);
create or replace function public.nm_pick(p_id uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the admin can allocate spots to non-members.'; end if;
  update bookings set nm_pick = coalesce(p_on, false) where id = p_id and nonmember and status = 'nm_wait';
  if not found then raise exception 'That booking has changed. Refresh the page.'; end if;
end $$;
revoke execute on function public.nm_pick(uuid, boolean) from public, anon;
grant execute on function public.nm_pick(uuid, boolean) to authenticated;

-- Admin, step 2: publish the updated roster. Everyone ticked moves from the waiting area onto the roster.
create or replace function public.nm_publish(p_event uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_admin() then raise exception 'Only the admin can publish the roster.'; end if;
  update bookings set status = 'standby', nm_pick = false where event_id = p_event and nonmember and status = 'nm_wait' and nm_pick;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.nm_publish(uuid) from public, anon;
grant execute on function public.nm_publish(uuid) to authenticated;

-- Admin: take someone off the roster again, back to the waiting area.
create or replace function public.nm_unpublish(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the admin can change the roster.'; end if;
  update bookings set status = 'nm_wait', nm_pick = false where id = p_id and nonmember and status = 'standby' and not checked_in;
  if not found then raise exception 'That booking has changed. Refresh the page.'; end if;
end $$;
revoke execute on function public.nm_unpublish(uuid) from public, anon;
grant execute on function public.nm_unpublish(uuid) to authenticated;

-- Second pitch milestone alerts to the admin: when paid bookings for the next game reach the target
-- (25 in kitty weeks 1, 2 and 4; 20 in weeks 3 and 5), and again if they drop back below it.
create table if not exists public.pitch_alerts (event_id uuid primary key references public.events(id) on delete cascade, reached_at timestamptz not null default now());
alter table public.pitch_alerts enable row level security;
create or replace function public.pitch_milestone() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_event uuid := coalesce(new.event_id, old.event_id); e events; fs fund_state; v_week int; v_target int; v_paid int;
begin
  select * into e from events where id = v_event and kind = 'football';
  if not found or e.day is null or e.accounts_posted or now() > ((e.day + e.time) at time zone 'Europe/London') then return null; end if;
  -- only the next game counts as this kitty week
  if exists (select 1 from events x where x.kind = 'football' and x.day is not null and x.day < e.day and not x.accounts_posted
              and now() < ((x.day + x.time) at time zone 'Europe/London')) then return null; end if;
  select * into fs from fund_state where id = 1;
  v_week := coalesce(fs.games_played, 0) + 1;
  v_target := case when v_week in (3, 5) then 20 else 25 end;
  select count(*) into v_paid from bookings where event_id = v_event and status = 'booked' and paid;
  if v_paid >= v_target then
    insert into pitch_alerts (event_id) values (v_event) on conflict do nothing;
    if found then
      begin perform send_admin_alert('⚽ Second pitch: ' || v_paid || ' paid for ' || to_char(e.day, 'Dy FMDD Mon'),
        'Week ' || v_week || ' target of ' || v_target || ' paid reached. Hire the second pitch, then allocate spots from the waiting area on the Football page.');
      exception when others then null; end;
    end if;
  elsif exists (select 1 from pitch_alerts where event_id = v_event) then
    delete from pitch_alerts where event_id = v_event;
    begin perform send_admin_alert('⚠️ Second pitch: down to ' || v_paid || ' paid for ' || to_char(e.day, 'Dy FMDD Mon'),
      'Below the week ' || v_week || ' target of ' || v_target || ' paid. Cancel the second pitch booking unless more pay by 6pm.');
    exception when others then null; end;
  end if;
  return null;
exception when others then
  return null; -- never block a booking or payment
end $$;
drop trigger if exists zz_pitch_milestone on public.bookings;
create trigger zz_pitch_milestone after insert or update of paid, status or delete on public.bookings
  for each row execute function public.pitch_milestone();

-- The roster, readable without signing in: names and tags only.
-- Members first (paid, in the order they paid; then unpaid), then approved non-members.
-- mine = the booking made on this phone (p_token).
create or replace function public.football_roster(p_event uuid, p_token text default null)
returns table (pos int, name text, nonmember boolean, paid boolean, kitty boolean, here boolean, mine boolean, status text, code text)
language sql stable security definer set search_path = public as $$
  with r as (
    select b.*, (b.guest_key is not null and b.guest_key = md5(coalesce(p_token, ''))) as is_mine
      from bookings b join events e on e.id = b.event_id
     where b.event_id = p_event and e.kind = 'football'
       and (b.status = 'booked' or b.status = 'standby'
            or (b.status in ('nm_wait', 'declined') and b.guest_key = md5(coalesce(p_token, ''))))
  )
  select (row_number() over (order by case when status in ('nm_wait', 'declined') then 3 when nonmember and not checked_in then 2 when paid then 0 else 1 end,
                                      case when paid and not (nonmember and not checked_in) then paid_at end, created_at))::int,
         display_name, nonmember, paid, charge in ('covered', 'kitty'), checked_in, is_mine, status,
         case when is_mine then r.code end
    from r
   order by 1
$$;
revoke execute on function public.football_roster(uuid, text) from public;
grant execute on function public.football_roster(uuid, text) to anon, authenticated;

-- Admin: no second pitch could be hired. Shows "Only 1 pitch this week, max 18" on the Football and
-- booking pages, and caps the game at 18 places (pressing it again undoes it, back to 36).
alter table public.events add column if not exists one_pitch boolean not null default false;
create or replace function public.set_one_pitch(p_event uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the admin can set the number of pitches.'; end if;
  update events set one_pitch = coalesce(p_on, false), capacity = case when coalesce(p_on, false) then 18 else 36 end
   where id = p_event and kind = 'football';
  if not found then raise exception 'That game no longer exists.'; end if;
end $$;
revoke execute on function public.set_one_pitch(uuid, boolean) from public, anon;
grant execute on function public.set_one_pitch(uuid, boolean) to authenticated;
