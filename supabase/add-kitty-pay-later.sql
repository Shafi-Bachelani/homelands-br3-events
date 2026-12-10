-- Kitty players who pay later, at the admin's discretion, and writing off what someone owes.
-- * The admin can make someone a kitty player (or let anyone play) and let them pay later ("Owes").
--   Their place is never released for not paying, and it shows under "Owed from earlier games" once posted.
-- * Each debt there can be marked "Paid now" (money in) or "Written off" (no money, just no longer owed).
-- * Kitty money paid later goes to the kitty; other owed money still goes to the events fund.
-- * On the Football Accounts page the admin can switch a player between pay and play and the kitty.
-- Run once in Supabase, SQL Editor. Safe to run again.

alter table public.debts add column if not exists waived boolean not null default false;
alter table public.debts add column if not exists fund text not null default 'events';

-- Never release a place the admin has said can be paid later.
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
  return n;
end $$;

-- The admin can let someone pay later, at the pitch too.
create or replace function public.add_walkin(p_event uuid, p_user uuid, p_name text, p_method text, p_choice text)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare e events; p profiles; b bookings; fs fund_state; v_price numeric;
begin
  if not is_door() and not is_supervising(p_event) then raise exception 'Only organisers and this game''s supervisors can add players.'; end if;
  select * into e from events where id = p_event and kind = 'football';
  if not found then raise exception 'That game no longer exists.'; end if;
  if e.accounts_posted then raise exception 'Accounts for this game are already posted.'; end if;
  if p_method not in ('card', 'transfer', 'cash', 'owes', 'credit', 'link') then raise exception 'Choose how they paid.'; end if;
  if coalesce(p_choice, 'payg') not in ('payg', 'kitty', 'topup') then raise exception 'Choose what they are paying.'; end if;
  if p_user is null and p_choice in ('kitty', 'topup') then raise exception 'Only members can join the kitty.'; end if;
  if p_method = 'owes' and not is_admin() then raise exception 'Only the admin can let someone pay later.'; end if;
  select * into fs from fund_state where id = 1;

  if p_user is not null then
    select * into p from profiles where id = p_user for update;
    if not found then raise exception 'Member not found.'; end if;
    select * into b from bookings where event_id = p_event and user_id = p_user and status <> 'cancelled';

    -- Topping up (or paying £15 when already booked for pay and play): their place becomes a kitty place.
    if p_choice in ('kitty', 'topup') and found and b.charge = 'payg' then
      if p_method = 'credit' then raise exception 'A top-up can be paid by QR, card, transfer or cash.'; end if;
      if p_method = 'owes' and not is_admin() then raise exception 'Only the admin can let someone pay later.'; end if;
      if not b.paid or b.method in ('owes', 'credit') then
        -- nothing paid yet, or paid from credit: that credit stays as credit used, and the rest is paid now
        -- by QR, the place stays unpaid until Square confirms the card payment
        update bookings set charge = 'kitty', amount = 15, intro_cover = 0, method = nullif(p_method, 'link'), paid = p_method not in ('link', 'owes'),
                            credit_used = case when b.paid and b.method = 'credit' then b.amount else b.credit_used end,
                            checked_in = true, status = 'booked', pitch_link = p_method = 'link',
                            square_order_id = case when p_method = 'link' then null else b.square_order_id end
         where id = b.id returning * into b;
      else
        -- by QR, topup_method stays 'link' until Square confirms the card payment; the new Square order replaces the old one
        update bookings set charge = 'kitty', amount = 15, intro_cover = 0, topup = 15 - b.amount, topup_method = p_method,
                            checked_in = true, status = 'booked', pitch_link = b.pitch_link or p_method = 'link',
                            square_order_id = case when p_method = 'link' then null else b.square_order_id end
         where id = b.id returning * into b;
      end if;
      update profiles set kitty_session = fs.session_no where id = p_user;
      return b;
    end if;
    if p_choice = 'topup' then
      if found and b.charge in ('covered', 'kitty') then raise exception '% is already in the kitty.', p.name; end if;
      raise exception '% isn''t on the list. Choose "Join the kitty, £15" instead.', p.name;
    end if;

    if found then
      update bookings set checked_in = true, status = 'booked' where id = b.id returning * into b;
      return b;
    end if;
    if p.kitty_session = fs.session_no then
      insert into bookings (event_id, user_id, display_name, charge, amount, paid, checked_in, code)
      values (p_event, p_user, p.name, 'covered', 0, true, true, new_code('AA-')) returning * into b;
      return b;
    end if;
    v_price := case when p_choice = 'kitty' then 15 else e.price end;
    if p_method = 'credit' then
      if p.credit < v_price then raise exception '% doesn''t have enough credit.', p.name; end if;
      perform set_config('app.credit_reason', 'credit used for football ' || to_char(e.day, 'FMDD Mon')
        || case when p_choice = 'kitty' then ' (kitty)' else '' end, true);
      update profiles set credit = credit - v_price where id = p_user;
      perform set_config('app.credit_reason', '', true);
    end if;
    if p_choice = 'kitty' then update profiles set kitty_session = fs.session_no where id = p_user; end if;
  elsif coalesce(trim(p_name), '') = '' then raise exception 'Choose a member or type their name.';
  elsif p_method = 'credit' then raise exception 'Only members can pay with credit.';
  end if;
  -- offer prices are for members; anyone else pays the full £6
  v_price := case when p_user is null then greatest(e.price, 6) when p_choice = 'kitty' then 15 else e.price end;
  insert into bookings (event_id, user_id, display_name, charge, amount, paid, method, checked_in, code, pitch_link)
  values (p_event, p_user, coalesce(p.name, trim(p_name)), case when p_choice = 'kitty' then 'kitty' else 'payg' end, v_price,
          p_method not in ('owes', 'link'), nullif(p_method, 'link'), true, new_code('AA-'), p_method = 'link')
  returning * into b;
  return b;
end $$;
revoke execute on function public.add_walkin(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.add_walkin(uuid, uuid, text, text, text) to authenticated;

-- Posting: debts paid now or written off, and kitty debts.
drop function if exists public.post_accounts(uuid, text, numeric, numeric, jsonb, uuid[], numeric, jsonb);
create or replace function public.post_accounts(p_event uuid, p_body text, p_hire numeric, p_fees numeric,
  p_methods jsonb, p_cleared uuid[], p_received numeric, p_images jsonb, p_waived uuid[] default '{}') returns public.fund_state
language plpgsql security definer set search_path = public as $$
declare
  e events; fs fund_state; income numeric; v_credit numeric; v_noshow numeric; v_cancel numeric; v_name text;
  v_cleared numeric; v_cleared_kitty numeric; x numeric; k text; v text; d text; v_intro numeric; v_intro_n int;
begin
  if not is_organiser() then raise exception 'Only organisers can post accounts.'; end if;
  select * into e from events where id = p_event and kind = 'football' for update;
  if not found then raise exception 'That game no longer exists.'; end if;
  if e.accounts_posted then raise exception 'Accounts for this game were already posted.'; end if;
  if not exists (select 1 from bookings where event_id = p_event and status = 'booked' and checked_in) then
    raise exception 'Tick who turned up under "Who''s turned up" before posting the accounts.';
  end if;
  d := to_char(e.day, 'FMDD Mon');

  for k, v in select * from jsonb_each_text(coalesce(p_methods, '{}')) loop
    update bookings set method = v, paid = (v <> 'owes')
     where id = k::uuid and event_id = p_event and method is distinct from 'credit';
  end loop;

  -- Moved between funds by this game.
  -- Credit that went into places that count (people who played, and kitty joiners), whole or part paid.
  select coalesce(sum(case when method = 'credit' then amount else credit_used end), 0) into v_credit
    from bookings where event_id = p_event and status = 'booked' and charge in ('payg', 'kitty')
     and (charge = 'kitty' or checked_in) and (method = 'credit' or credit_used > 0);
  -- Money (not credit) from people who paid but didn't play, or cancelled for credit.
  select coalesce(sum(amount - credit_used) filter (where status = 'booked' and method in ('card', 'transfer', 'cash') and not checked_in
                                        and coalesce(user_id, booked_by) is not null), 0),
         coalesce(sum(amount - credit_used) filter (where status = 'cancelled' and method in ('card', 'transfer', 'cash')), 0)
    into v_noshow, v_cancel
    from bookings where event_id = p_event and charge = 'payg' and paid;

  -- Money received: kitty payments, and pay-and-play only for people who played (credit included).
  select coalesce(sum(amount), 0) into income from bookings
   where event_id = p_event and status = 'booked' and paid
     and method in ('card', 'transfer', 'cash', 'credit')
     and (charge = 'kitty' or checked_in);
  -- Paid but didn't turn up: the money becomes credit on their account instead
  -- (for a friend, on the account of the member who booked them). The credits fund follows by trigger.
  perform set_config('app.credit_reason', 'paid but didn''t play at football ' || d || ', credit added', true);
  -- Someone who used part of their credit but never paid the rest and didn't play gets that credit back.
  update profiles p set credit = p.credit + s.amt
    from (select coalesce(user_id, booked_by) user_id, sum(case when paid then amount else credit_used end) amt from bookings
           where event_id = p_event and status = 'booked' and charge = 'payg' and not checked_in
             and ((paid and method in ('card', 'transfer', 'cash', 'credit')) or (not paid and credit_used > 0))
             and coalesce(user_id, booked_by) is not null
           group by coalesce(user_id, booked_by)) s
   where p.id = s.user_id;
  perform set_config('app.credit_reason', '', true);
  -- Only people who played (or joined the kitty) can owe.
  -- A kitty place paid later is a kitty debt: when it's paid, the money goes to the kitty.
  insert into debts (user_id, amount, reason, on_date, fund)
    select coalesce(user_id, booked_by), amount - credit_used - topup,
           'Football ' || d || case when charge = 'kitty' then ' (kitty)' else '' end
             || case when user_id is null then ' (friend: ' || display_name || ')' else '' end, e.day,
           case when charge = 'kitty' then 'kitty' else 'events' end from bookings
     where event_id = p_event and status = 'booked' and method = 'owes' and coalesce(user_id, booked_by) is not null
       and (charge = 'kitty' or checked_in) and amount - topup > credit_used;
  -- A kitty top-up the admin let them pay later.
  insert into debts (user_id, amount, reason, on_date, fund)
    select user_id, topup, 'Football ' || d || ' (kitty top-up)', e.day, 'kitty' from bookings
     where event_id = p_event and status = 'booked' and topup_method = 'owes' and topup > 0 and user_id is not null;
  -- Paid now: kitty debts to the kitty, the rest to the events fund. Written off: no money, just no longer owed.
  select coalesce(sum(amount) filter (where fund <> 'kitty'), 0), coalesce(sum(amount) filter (where fund = 'kitty'), 0)
    into v_cleared, v_cleared_kitty
    from debts where id = any(coalesce(p_cleared, '{}')) and not debts.cleared;
  update debts set cleared = true where id = any(coalesce(p_cleared, '{}'));
  update debts set cleared = true, waived = true where id = any(coalesce(p_waived, '{}')) and not cleared;

  -- p_received is what actually came in by Square, transfer, cash or PayPal (not credit).
  if p_received is not null then
    income := p_received - v_cleared - v_cleared_kitty - v_noshow - v_cancel + v_credit;
  end if;

  select * into fs from fund_state where id = 1 for update;
  fs.kitty := fs.kitty + income;
  insert into ledger (on_date, fund, what, amount, balance) values (e.day, 'kitty', 'Football ' || d || ': money received', income, fs.kitty);
  if v_cleared_kitty > 0 then
    fs.kitty := fs.kitty + v_cleared_kitty;
    insert into ledger (on_date, fund, what, amount, balance) values (e.day, 'kitty', 'Football ' || d || ': kitty money owed, now paid', v_cleared_kitty, fs.kitty);
  end if;
  -- New members who played their first game for £1: the events fund pays the rest of the price into the kitty.
  select coalesce(sum(intro_cover), 0), count(*) into v_intro, v_intro_n from bookings
   where event_id = p_event and status = 'booked' and charge = 'payg' and checked_in and intro_cover > 0;
  if v_intro > 0 then
    fs.kitty := fs.kitty + v_intro;
    fs.events := fs.events - v_intro;
    insert into ledger (on_date, fund, what, amount, balance) values
      (e.day, 'kitty', 'Football ' || d || ': new member offer paid by the events fund (' || v_intro_n || ')', v_intro, fs.kitty),
      (e.day, 'events', 'Football ' || d || ': new member offer, first game for ' || v_intro_n || ' new member' || case when v_intro_n = 1 then '' else 's' end, -v_intro, fs.events);
  end if;
  fs.kitty := fs.kitty - coalesce(p_hire, 0);
  insert into ledger (on_date, fund, what, amount, balance) values (e.day, 'kitty', 'Football ' || d || ': pitch hire', -coalesce(p_hire, 0), fs.kitty);
  if coalesce(p_fees, 0) > 0 then
    fs.kitty := fs.kitty - p_fees;
    insert into ledger (on_date, fund, what, amount, balance) values (e.day, 'kitty', 'Football ' || d || ': card fees', -p_fees, fs.kitty);
  end if;
  if v_cleared > 0 then
    fs.events := fs.events + v_cleared;
    insert into ledger (on_date, fund, what, amount, balance) values (e.day, 'events', 'Football ' || d || ': owed money cleared', v_cleared, fs.events);
  end if;
  fs.games_played := fs.games_played + 1;

  if fs.kitty < 150 or fs.games_played >= 5 then
    x := fs.kitty - 100;
    fs.events := fs.events + x; fs.kitty := 100;
    insert into ledger (on_date, fund, what, amount, balance) values
      (e.day, 'kitty', 'Kitty ' || fs.session_no || ' ends: reset to £100', -x, fs.kitty),
      (e.day, 'events', 'Kitty ' || fs.session_no || ' ends: ' || case when x >= 0 then 'excess moved in' else 'top-up to kitty' end, x, fs.events);
    fs.session_no := fs.session_no + 1; fs.games_played := 0;
  end if;

  update fund_state set kitty = fs.kitty, events = fs.events, session_no = fs.session_no, games_played = fs.games_played,
    credits_posted = credits, posted_at = now() where id = 1;
  update events set accounts_posted = true where id = p_event;
  insert into accounts_posts (event_id, body, created_by, images) values (p_event, p_body, auth.uid(), coalesce(p_images, '[]'));
  -- Keep a copy in the Football Accounts chat, with the receipt photos.
  select name into v_name from profiles where id = auth.uid();
  insert into posts (group_id, user_id, author_name, body, image)
    values ('football-accounts', auth.uid(), coalesce(v_name, 'Organiser'), p_body, coalesce(p_images, '[]')->>0);
  insert into posts (group_id, user_id, author_name, body, image)
    select 'football-accounts', auth.uid(), coalesce(v_name, 'Organiser'), 'More receipts for ' || d, img
      from jsonb_array_elements_text(coalesce(p_images, '[]')) with ordinality as t(img, n) where n > 1;
  return fs;
end $$;
revoke execute on function public.post_accounts(uuid, text, numeric, numeric, jsonb, uuid[], numeric, jsonb, uuid[]) from public, anon;
grant execute on function public.post_accounts(uuid, text, numeric, numeric, jsonb, uuid[], numeric, jsonb, uuid[]) to authenticated;

-- Football Accounts page: the admin switches a player between pay and play and the kitty (£15),
-- for a game whose accounts aren't posted yet. Then they set how it was paid, "Owes" to pay later.
-- Already paid part by card: the rest of the £15 is a top-up they owe until it's set as cash or transfer.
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
       and (not x.paid or x.method = 'owes') and coalesce(x.credit_used, 0) = 0;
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

-- The admin sets how a kitty top-up was paid (cash, transfer, or still owed).
create or replace function public.set_topup_method(p_id uuid, p_method text) returns public.bookings
language plpgsql security definer set search_path = public as $$
declare b bookings;
begin
  if not is_admin() then raise exception 'Only the admin can change this.'; end if;
  if p_method not in ('cash', 'transfer', 'owes') then raise exception 'Choose cash, transfer or owes.'; end if;
  update bookings x set topup_method = p_method from events g
   where x.id = p_id and g.id = x.event_id and not g.accounts_posted and x.topup > 0 and coalesce(x.topup_method, '') <> 'card'
  returning x.* into b;
  if b.id is null then raise exception 'That top-up can''t be changed.'; end if;
  return b;
end $$;
revoke execute on function public.set_topup_method(uuid, text) from public, anon;
grant execute on function public.set_topup_method(uuid, text) to authenticated;
