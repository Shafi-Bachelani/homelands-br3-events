-- Parents' consent is now asked of EVERYONE under 18 (was 16 to 18).
-- Under 16s still also name the adult (18+, with parental responsibility) who will attend.
-- Run this in the Supabase SQL Editor right after the app update goes live. Safe to run more than once.
create or replace function public.apply_event(p_event uuid, p_type text, p_name text, p_age int, p_email text,
  p_linked text default '', p_adult text default '', p_consent boolean default null, p_handle text default '')
returns table (id uuid, code text, status text)
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); e events; p profiles; b bookings; taken int; type_taken int; cap int; v_price numeric;
begin
  select * into e from events where events.id = p_event and kind = 'event';
  if not found then raise exception 'That event no longer exists.'; end if;
  if e.day is not null and now() > ((e.day + e.time) at time zone 'Europe/London') then raise exception 'This event has already started.'; end if;
  if p_type not in ('player', 'audience') then raise exception 'Choose Player or Audience.'; end if;
  if coalesce(trim(p_name), '') = '' or p_age is null or p_age < 1 then raise exception 'Enter your full name and age.'; end if;
  if p_type = 'audience' and coalesce(trim(p_linked), '') = '' then
    raise exception 'Audience places are for people coming with an applicant. Enter their name.';
  end if;
  if p_age < 16 and coalesce(trim(p_adult), '') = '' then
    raise exception 'Under 16s must come with a parent or responsible adult (as a player or audience). Enter their name.';
  end if;
  if p_age < 18 and p_consent is not true then
    raise exception 'Applicants under 18 need their parents'' consent.';
  end if;
  cap := case when p_type = 'player' then e.player_places else e.audience_places end;
  v_price := case when p_type = 'audience' then coalesce(e.audience_price, e.price) else e.price end;
  select coalesce(sum(places), 0) into taken from bookings where event_id = p_event and bookings.status = 'booked';
  select coalesce(sum(places), 0) into type_taken from bookings where event_id = p_event and bookings.status = 'booked' and coalesce(ticket_type, 'player') = p_type;
  if cap is not null and type_taken >= cap or taken >= e.capacity then
    raise exception 'Sorry, all % places are taken.', case when p_type = 'player' then 'player' else 'audience' end;
  end if;

  if uid is not null then select * into p from profiles where profiles.id = uid; end if;
  if uid is not null and p.approved is not false then
    if exists (select 1 from bookings where event_id = p_event and user_id = uid and bookings.status <> 'cancelled') then
      raise exception 'You have already booked this event.';
    end if;
    insert into bookings (event_id, user_id, display_name, handle, places, charge, amount, paid, status, code, ticket_type, linked_to, adult_name, age, parent_ok, seen_at)
    values (p_event, uid, coalesce(nullif(trim(p_name), ''), p.name), nullif(left(trim(p_handle), 40), ''), 1, 'ticket', v_price, v_price = 0, 'pending', new_code('AA-'),
            p_type, nullif(trim(p_linked), ''), nullif(trim(p_adult), ''), p_age, case when p_age < 18 then coalesce(p_consent, false) end, now())
    returning * into b;
    perform send_admin_alert('🎟️ Member applying: ' || e.title, b.display_name || ' (' || p_type || E')\nApprove or decline it in Admin → Events and bookings.');
  else
    if e.access <> 'open' then raise exception 'This event is not open to the public.'; end if;
    insert into bookings (event_id, display_name, handle, places, charge, amount, paid, status, code, ticket_type, linked_to, adult_name, age, parent_ok, seen_at)
    values (p_event, trim(p_name), nullif(left(trim(p_handle), 40), ''), 1, 'ticket', v_price, v_price = 0, 'pending', new_code('AA-'),
            p_type, nullif(trim(p_linked), ''), nullif(trim(p_adult), ''), p_age, case when p_age < 18 then coalesce(p_consent, false) end, now())
    returning * into b;
    insert into guests (booking_id, full_name, age, email) values (b.id, trim(p_name), p_age, '');
  end if;
  return query select b.id, b.code, b.status;
end $$;
revoke execute on function public.apply_event(uuid, text, text, int, text, text, text, boolean, text) from public;
grant execute on function public.apply_event(uuid, text, text, int, text, text, text, boolean, text) to anon, authenticated;
