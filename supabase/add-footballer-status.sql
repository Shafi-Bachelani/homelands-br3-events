-- Footballing members are earned, and footballers who have played get a discount on chosen events.
-- 1. New members join as ordinary members (Football unticked). Any approved member can still book football
--    (and gets the £1 first game). Once they have a paid football game that they turned up to (checked in),
--    they become a footballing member automatically: football chats, footballers' events, discounts.
-- 2. An event can give footballers a discount met by the Footballing Events fund (events.fund_cover, e.g. £3
--    on the Speed Chess Tournament). Only footballing members who have actually paid and played football
--    through the app get it, only on their own player ticket, and only when the event is linked to the
--    Footballing Events fund. They pay the rest (e.g. £3 of £6); the fund bears the difference through the
--    event's accounts.
-- Existing members are NOT changed by this file. See list-unplayed-footballers.sql to review them.
-- Safe to run more than once.

-- ---------- 1. ordinary members by default ----------
alter table public.profiles alter column football set default false;

-- Anyone approved can book football now; being a footballer is about chats, socials and discounts.
drop trigger if exists bookings_football_members_only on public.bookings;

-- Has this person paid for, and turned up to, a football game booked in the app?
create or replace function public.has_played_football(u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from bookings b join events e on e.id = b.event_id
                  where e.kind = 'football' and b.user_id = u and b.booked_by is null
                    and b.status = 'booked' and b.checked_in and b.paid and coalesce(b.method, '') <> 'owes')
$$;
revoke execute on function public.has_played_football(uuid) from public, anon;
grant execute on function public.has_played_football(uuid) to authenticated;

-- Paid and checked in at a football game: becomes a footballing member (once; an organiser can untick it later
-- and it won't be ticked again until their next paid game that they turn up to).
create or replace function public.promote_footballer() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id is null or new.booked_by is not null or not new.checked_in or not new.paid
     or coalesce(new.method, '') = 'owes' or new.status <> 'booked' then return new; end if;
  if tg_op = 'UPDATE' and old.checked_in and old.paid and coalesce(old.method, '') <> 'owes' and old.status = 'booked' then return new; end if;
  if not exists (select 1 from events where id = new.event_id and kind = 'football') then return new; end if;
  update profiles set football = true where id = new.user_id and not football;
  return new;
exception when others then
  return new; -- never block a check-in or payment
end $$;
revoke execute on function public.promote_footballer() from public, anon, authenticated;
drop trigger if exists zz_promote_footballer on public.bookings;
create trigger zz_promote_footballer after insert or update of checked_in, paid, method, status on public.bookings
  for each row execute function public.promote_footballer();

-- ---------- 2. footballers' discount on an event, met by the Footballing Events fund ----------
alter table public.events add column if not exists fund_cover numeric(8,2) not null default 0;
alter table public.bookings add column if not exists fund_cover numeric(8,2) not null default 0;

-- How much the signed-in member would get off this event's player ticket (0 if none).
create or replace function public.footballer_discount(p_event uuid, u uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case when e.kind = 'event' and e.fund = 'events' and e.fund_cover > 0 and e.price > 0
               and exists (select 1 from profiles p where p.id = u and p.approved is not false and (p.football or p.family))
               and has_played_football(u)
              then least(e.fund_cover, e.price) else 0 end
    from events e where e.id = p_event
$$;
revoke execute on function public.footballer_discount(uuid, uuid) from public, anon, authenticated;

create or replace function public.my_footballer_discount(p_event uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(footballer_discount(p_event, auth.uid()), 0)
$$;
revoke execute on function public.my_footballer_discount(uuid) from public, anon;
grant execute on function public.my_footballer_discount(uuid) to authenticated;

-- Every member booking or application for an event goes through here: one place, the member's own, player ticket.
create or replace function public.apply_fund_cover() returns trigger
language plpgsql security definer set search_path = public as $$
declare c numeric;
begin
  if new.user_id is null or new.booked_by is not null or coalesce(new.charge, '') <> 'ticket'
     or coalesce(new.ticket_type, 'player') <> 'player' or new.amount <= 0 then return new; end if;
  c := coalesce(footballer_discount(new.event_id, new.user_id), 0);
  if c <= 0 then return new; end if;
  c := least(c, new.amount);
  new.fund_cover := c;
  new.amount := new.amount - c;
  if new.amount = 0 then new.paid := true; end if;
  return new;
end $$;
revoke execute on function public.apply_fund_cover() from public, anon, authenticated;
drop trigger if exists bookings_zz_fund_cover on public.bookings;
create trigger bookings_zz_fund_cover before insert on public.bookings
  for each row execute function public.apply_fund_cover();

-- Only the admin and organisers set the discount (the app's event editor), as with every other event field.

-- Every event starts at £0 (no discount); the admin changes it per event in Admin → Events and bookings.
-- The Speed Chess Tournament starts at £3 off a footballer's own player ticket. It only applies once the
-- event is linked to the Footballing Events fund. Only set if it is still 0, so a later change isn't undone.
update public.events set fund_cover = 3 where kind = 'event' and title ilike '%chess%' and fund_cover = 0;
