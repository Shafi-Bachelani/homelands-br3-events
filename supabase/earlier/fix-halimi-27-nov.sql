-- 27 Nov 2026: Mohammed El Halimi paid £15 cash into the kitty on the night.
-- * His 27 Nov place becomes a kitty place (£15, cash) instead of pay and play £6 cash.
-- * He's in the current kitty, so any later game not yet posted where he hasn't paid becomes a kitty place too.
-- * His two £6 debts (13 Nov and 20 Nov) are written off at the admin's discretion: marked cleared
--   and waived, so they stop showing as owed and no money goes to any fund for them.
-- Safe to run once, before the 27 Nov accounts are posted. Run it in Supabase, SQL Editor.

alter table public.debts add column if not exists waived boolean not null default false;

do $$
declare e events; b bookings; fs fund_state; n int; v_paid text;
begin
  select * into e from events where kind = 'football' and day = '2026-11-27';
  if not found then raise exception 'No football game on 27 Nov.'; end if;
  if e.accounts_posted then raise exception 'The 27 Nov accounts are already posted, so this fix can''t run.'; end if;

  select count(*) into n from bookings where event_id = e.id and status <> 'cancelled' and display_name ilike '%halimi%';
  if n <> 1 then raise exception 'Expected one Mohammed El Halimi on the 27 Nov list, found %.', n; end if;
  select * into b from bookings where event_id = e.id and status <> 'cancelled' and display_name ilike '%halimi%';
  if b.user_id is null then raise exception 'His 27 Nov place isn''t linked to his account.'; end if;

  -- 27 Nov: kitty £15, paid in cash, here.
  update bookings set charge = 'kitty', amount = 15, method = 'cash', paid = true, intro_cover = 0,
                      topup = 0, topup_method = null, checked_in = true
   where id = b.id;
  select * into fs from fund_state where id = 1;
  update profiles set kitty_session = fs.session_no where id = b.user_id;

  -- Later games not posted yet: an unpaid or owed pay-and-play place is covered by the kitty now.
  update bookings x set charge = 'covered', amount = 0, paid = true, method = null, intro_cover = 0
    from events g
   where g.id = x.event_id and g.kind = 'football' and g.day > e.day and not g.accounts_posted
     and x.user_id = b.user_id and x.status <> 'cancelled' and x.charge = 'payg'
     and (not x.paid or x.method = 'owes') and coalesce(x.credit_used, 0) = 0;
  select string_agg(to_char(g.day, 'FMDD Mon') || ' (' || x.method || ' £' || x.amount || ')', ', ') into v_paid
    from bookings x join events g on g.id = x.event_id
   where g.kind = 'football' and g.day > e.day and not g.accounts_posted
     and x.user_id = b.user_id and x.status <> 'cancelled' and x.charge = 'payg';
  if v_paid is not null then
    raise notice 'Mohammed already paid pay and play for: %. Left as it is; tell Claude.', v_paid;
  end if;

  -- 13 Nov and 20 Nov: written off, no money.
  update debts set cleared = true, waived = true
   where user_id = b.user_id and not cleared and on_date in ('2026-11-13', '2026-11-20');
  get diagnostics n = row_count;
  if n <> 2 then raise exception 'Expected his two debts (13 and 20 Nov), found %. Nothing was changed.', n; end if;
end $$;

-- Check: his 27 Nov place and anything he still owes.
select g.day, x.display_name, x.charge, x.amount, x.method, x.paid
  from bookings x join events g on g.id = x.event_id
 where g.kind = 'football' and g.day >= '2026-11-13' and x.display_name ilike '%halimi%' order by g.day;
select d.on_date, d.amount, d.reason, d.cleared, d.waived from debts d join profiles p on p.id = d.user_id
 where p.name ilike '%halimi%' order by d.on_date;
