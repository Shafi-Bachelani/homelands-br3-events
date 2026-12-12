-- Switching someone to "Kitty £15" when they're already in this kitty now covers their place
-- instead of charging £15 again; anything they paid for it becomes credit (a family member's
-- automatic "transfer" isn't money, so it doesn't). A family member's automatic transfer places
-- in later games are covered too when they join the kitty. SQL only, no app update needed.
-- Run once in Supabase, SQL Editor. Safe to run again.

create or replace function public.set_booking_charge(p_id uuid, p_charge text) returns public.bookings
language plpgsql security definer set search_path = public as $$
declare b bookings; e events; fs fund_state;
begin
  if not is_admin() then raise exception 'Only the admin can change this.'; end if;
  if p_charge not in ('payg', 'kitty') then raise exception 'Choose pay and play or the kitty.'; end if;
  select * into b from bookings where id = p_id and status = 'booked' for update;
  if not found then raise exception 'That place no longer exists.'; end if;
  select * into e from events where id = b.event_id and kind = 'football';
  if not found then raise exception 'That isn''t a football place.'; end if;
  if e.accounts_posted then raise exception 'The accounts for this game are already posted.'; end if;
  if b.user_id is null then raise exception 'Only members can be in the kitty.'; end if;
  select * into fs from fund_state where id = 1;

  if p_charge = 'kitty' then
    if b.charge = 'kitty' then return b; end if;
    if b.charge <> 'payg' then raise exception '% is already covered by the kitty.', b.display_name; end if;
    -- Already in this kitty: the place is covered. Money paid for it becomes their credit, as if cancelled
    -- (a family member's automatic "transfer" isn't money, so it doesn't).
    if (select kitty_session from profiles where id = b.user_id) = fs.session_no then
      if b.paid and b.method in ('card', 'cash', 'transfer', 'credit')
         and not (b.method = 'transfer' and coalesce((select family from profiles where id = b.user_id), false)) then
        perform set_config('app.credit_reason', 'football ' || to_char(e.day, 'FMDD Mon') || ': already in the kitty, payment kept as credit', true);
        update profiles set credit = credit + b.amount - b.topup where id = b.user_id;
        perform set_config('app.credit_reason', '', true);
        if b.method = 'credit' then delete from bookings where id = b.id;
        else update bookings set status = 'cancelled', charge = 'payg', amount = b.amount - b.topup,
                                 topup = 0, topup_method = null, topup_fee = 0, intro_cover = 0 where id = b.id;
        end if;
        insert into bookings (event_id, user_id, display_name, charge, amount, paid, checked_in, risk_ok, code)
        values (b.event_id, b.user_id, b.display_name, 'covered', 0, true, b.checked_in, b.risk_ok, new_code('AA-')) returning * into b;
      else
        if b.credit_used > 0 then
          perform set_config('app.credit_reason', 'football ' || to_char(e.day, 'FMDD Mon') || ': already in the kitty, credit given back', true);
          update profiles set credit = credit + b.credit_used where id = b.user_id;
          perform set_config('app.credit_reason', '', true);
        end if;
        update bookings set charge = 'covered', amount = 0, paid = true, method = null, intro_cover = 0, credit_used = 0
         where id = b.id returning * into b;
      end if;
      return b;
    end if;
    if b.paid and b.method = 'card' then
      -- the card payment stays as it is; the rest is owed until the admin says how it was paid
      update bookings set charge = 'kitty', amount = 15, intro_cover = 0, topup = 15 - b.amount, topup_method = 'owes'
       where id = b.id returning * into b;
    else
      -- cash, transfer, credit or not paid: the whole £15 is paid one way (credit already used stays)
      update bookings set charge = 'kitty', amount = 15, intro_cover = 0,
                          credit_used = case when b.paid and b.method = 'credit' then b.amount else b.credit_used end,
                          method = case when b.paid and b.method in ('cash', 'transfer') then b.method else 'owes' end,
                          paid = b.paid and b.method in ('cash', 'transfer')
       where id = b.id returning * into b;
    end if;
    update profiles set kitty_session = fs.session_no where id = b.user_id;
    -- later games not posted yet: an unpaid pay-and-play place is covered by the kitty now
    update bookings x set charge = 'covered', amount = 0, paid = true, method = null, intro_cover = 0
      from events g
     where g.id = x.event_id and g.kind = 'football' and g.day > e.day and not g.accounts_posted
       and x.user_id = b.user_id and x.status = 'booked' and x.charge = 'payg'
       and (not x.paid or x.method = 'owes'
            or (x.method = 'transfer' and coalesce((select family from profiles where id = b.user_id), false)))
       and coalesce(x.credit_used, 0) = 0;
  else
    if b.charge = 'payg' then return b; end if;
    if b.charge <> 'kitty' then raise exception '% is covered by the kitty from an earlier game.', b.display_name; end if;
    if b.topup > 0 then
      update bookings set charge = 'payg', amount = b.amount - b.topup, topup = 0, topup_method = null, topup_fee = 0
       where id = b.id returning * into b;
    else
      update bookings set charge = 'payg', amount = greatest(e.price, 6) where id = b.id returning * into b;
    end if;
    update profiles set kitty_session = null where id = b.user_id and kitty_session = fs.session_no;
    update bookings x set charge = 'payg', amount = 6, paid = false, method = 'owes'
      from events g
     where g.id = x.event_id and g.kind = 'football' and g.day > e.day and not g.accounts_posted
       and x.user_id = b.user_id and x.status = 'booked' and x.charge = 'covered';
  end if;
  return b;
end $$;
revoke execute on function public.set_booking_charge(uuid, text) from public, anon;
grant execute on function public.set_booking_charge(uuid, text) to authenticated;
