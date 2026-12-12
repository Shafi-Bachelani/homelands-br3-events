-- 11 Dec 2026: Mohammed El Halimi was already in kitty 84 (his £15 cash on 27 Nov covers 13 Nov to 11 Dec).
-- * His £6 card payment for 11 Dec goes on his account as credit (shows in the accounts in brackets).
-- * The £9 kitty top-up he was down as owing is removed.
-- * His 11 Dec place becomes a kitty place covered by his kitty, still marked as here.
-- Safe to run once, before the 11 Dec accounts are posted. Run it in Supabase, SQL Editor.

do $$
declare e events; b bookings; n int;
begin
  select * into e from events where kind = 'football' and day = '2026-12-11';
  if not found then raise exception 'No football game on 11 Dec.'; end if;
  if e.accounts_posted then raise exception 'The 11 Dec accounts are already posted, so this fix can''t run.'; end if;
  select count(*) into n from bookings where event_id = e.id and status <> 'cancelled' and display_name ilike '%halimi%';
  if n <> 1 then raise exception 'Expected one Mohammed El Halimi on the 11 Dec list, found %.', n; end if;
  select * into b from bookings where event_id = e.id and status <> 'cancelled' and display_name ilike '%halimi%';
  if b.charge = 'covered' then raise notice 'Already covered by his kitty. Nothing to do.'; return; end if;
  if not (b.paid and b.method = 'card') then
    raise exception 'Expected his 11 Dec place to be paid by card, but it is % (%). Nothing changed; tell Claude.', b.method, b.charge;
  end if;

  -- The card payment stays in this week's takings as a cancelled place, and becomes his credit.
  update bookings set status = 'cancelled', charge = 'payg', amount = b.amount - b.topup,
                      topup = 0, topup_method = null, topup_fee = 0, intro_cover = 0
   where id = b.id;
  perform set_config('app.credit_reason', 'football 11 Dec: already in kitty 84, card payment kept as credit', true);
  update profiles set credit = credit + (b.amount - b.topup) where id = b.user_id;
  perform set_config('app.credit_reason', '', true);

  -- His place, covered by his kitty.
  insert into bookings (event_id, user_id, display_name, charge, amount, paid, checked_in, risk_ok, code)
  values (e.id, b.user_id, b.display_name, 'covered', 0, true, true, true, new_code('AA-'));
end $$;

select x.status, x.charge, x.amount, x.method, x.paid, x.checked_in, p.credit
  from bookings x join events g on g.id = x.event_id join profiles p on p.id = x.user_id
 where g.kind = 'football' and g.day = '2026-12-11' and x.display_name ilike '%halimi%';
