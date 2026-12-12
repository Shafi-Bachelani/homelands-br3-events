-- 4 Dec 2026 (already posted): Mohammed El Halimi was in kitty 84, so his place was covered.
-- Being ticked as family, his place was saved as £6 pay and play "paid by transfer", and the
-- 4 Dec accounts counted that £6 as money in. No £6 ever came in, so:
-- * his 4 Dec place is marked as covered by his kitty (also stops it counting as bank money held)
-- * £6 is taken off the kitty, with a line in the Funds history.
-- Safe to run once. Run it in Supabase, SQL Editor.

do $$
declare e events; b bookings; v_kitty numeric;
begin
  select * into e from events where kind = 'football' and day = '2026-12-04';
  if not found then raise exception 'No football game on 4 Dec.'; end if;
  select * into b from bookings where event_id = e.id and status = 'booked' and display_name ilike '%halimi%';
  if not found then raise exception 'Mohammed El Halimi isn''t on the 4 Dec list.'; end if;
  if b.charge = 'covered' then raise notice 'Already fixed. Nothing to do.'; return; end if;
  if not (b.charge = 'payg' and b.method = 'transfer' and b.amount = 6) then
    raise exception 'Expected £6 pay and play by transfer, found % £% %. Nothing changed; tell Claude.', b.charge, b.amount, b.method;
  end if;

  update bookings set charge = 'covered', amount = 0, paid = true, method = null where id = b.id;
  update fund_state set kitty = kitty - 6 where id = 1 returning kitty into v_kitty;
  insert into ledger (on_date, fund, what, amount, balance)
  values (current_date, 'kitty', 'Correction for football 4 Dec: Mohammed El Halimi was in the kitty; the £6 transfer counted for him never came in', -6, v_kitty);
end $$;

select kitty from fund_state where id = 1;
