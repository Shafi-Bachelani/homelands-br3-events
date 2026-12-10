-- =====================================================================
--  Friday football: booking by QR code for people who aren't members.
--   * Each game has its own link (#play:<game>). Anyone can ask to play
--     with just a name, a 16-or-over tick and the own-risk tick. No email,
--     no phone number, no account.
--   * The admin approves or disallows each one (phone alert as for guests).
--     Approved: they show on the roster BELOW every member, "not guaranteed".
--     They can't pay in advance: £6 at the pitch only. Ticking them in at the
--     pitch makes them a normal pay-and-play place, so they can pay by the
--     organisers' QR, and can win (not cast) award votes.
--   * They can unbook from the same phone any time before the game.
--   * Members are listed in the order they PAID (paid_at), then unpaid
--     members, then non-members.
--  Statuses used: nm_wait (waiting for approval), standby (approved,
--  not yet ticked in), declined. None of them count as 'booked', so member
--  capacity, accounts, the Thu 11pm release and credits are unchanged.
--  Run once in Supabase → SQL Editor → New query → Run. Safe to run again.
-- =====================================================================

alter table public.bookings drop constraint if exists bookings_status_check;
alter table public.bookings add constraint bookings_status_check
  check (status in ('booked', 'waitlist', 'cancelled', 'pending', 'declined', 'nm_wait', 'standby'));
alter table public.bookings add column if not exists nonmember boolean not null default false;
alter table public.bookings add column if not exists paid_at timestamptz;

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

-- Admin: approve (onto the roster) or disallow.
create or replace function public.nm_decide(p_id uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the admin can approve non-member bookings.'; end if;
  update bookings set status = case when p_ok then 'standby' else 'declined' end
   where id = p_id and nonmember and status in ('nm_wait', 'standby', 'declined');
  if not found then raise exception 'That booking is no longer waiting.'; end if;
end $$;
revoke execute on function public.nm_decide(uuid, boolean) from public, anon;
grant execute on function public.nm_decide(uuid, boolean) to authenticated;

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
