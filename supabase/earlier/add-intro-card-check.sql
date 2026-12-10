-- =====================================================================
--  Stops people making extra accounts to get the £1 new member offer again.
--  1. One £1 first game per bank card. The app keeps each card's Square
--     fingerprint on the booking. A £1 first game paid with a card that
--     already had the offer on another account is refunded, the place goes
--     back to full price, and that account doesn't get the offer again.
--  2. Look-alikes on the approval screen: a new member who shares a phone,
--     email, mobile number or name with another account is flagged for the
--     admin to check before approving. Nobody is blocked automatically.
--  Paste this whole file into Supabase → SQL Editor → New query → Run.
--  Run add-intro-offer.sql and add-membership-approval.sql first. Safe to run more than once.
-- =====================================================================

-- 1. The card that paid, and whether the new member offer was refused for it.
alter table public.bookings add column if not exists card_fingerprint text;   -- '-' when Square gave none
alter table public.bookings add column if not exists intro_refused boolean not null default false;
alter table public.bookings add column if not exists intro_clash text;        -- what the admin sees
create index if not exists bookings_card_fingerprint on public.bookings (card_fingerprint) where card_fingerprint is not null;

-- As in add-intro-offer.sql, plus: not for anyone whose card was refused the offer.
create or replace function public.intro_offer_for(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(fs.intro_offer and p.created_at >= fs.intro_since, false)
     and not exists (select 1 from bookings b join events e on e.id = b.event_id
                      where e.kind = 'football' and b.user_id = p.id and b.status = 'booked'
                        and (b.checked_in or not e.accounts_posted))
     and not exists (select 1 from bookings r where r.user_id = p.id and r.intro_refused)
    from fund_state fs, profiles p where fs.id = 1 and p.id = p_user
$$;
revoke execute on function public.intro_offer_for(uuid) from public, anon, authenticated;

-- 2. Phones each account has been used on. The app makes a random code for each phone and
--    sends it when someone signs in. Kept after an account is removed, so a re-join is spotted too.
create table if not exists public.member_devices (
  device text not null,
  user_id uuid not null,
  name text not null default '',
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (device, user_id)
);
alter table public.member_devices enable row level security; -- no policies: only the functions below use it

create or replace function public.note_device(p_device text) returns void
language sql security definer set search_path = public as $$
  insert into member_devices (device, user_id, name)
    select left(trim(p_device), 64), p.id, p.name from profiles p
     where p.id = auth.uid() and length(trim(coalesce(p_device, ''))) >= 16
  on conflict (device, user_id) do update set last_seen = now(), name = excluded.name
$$;
revoke execute on function public.note_device(text) from public, anon;
grant execute on function public.note_device(text) to authenticated;

-- Emails that reach the same inbox look the same: lower case, no +tag, and Gmail ignores dots.
create or replace function public.norm_email(p text) returns text
language sql immutable as $$
  select case when coalesce(p, '') not like '%@%' then null else
    case when split_part(lower(p), '@', 2) in ('gmail.com', 'googlemail.com')
         then replace(split_part(split_part(lower(p), '@', 1), '+', 1), '.', '') || '@gmail.com'
         else split_part(split_part(lower(p), '@', 1), '+', 1) || '@' || split_part(lower(p), '@', 2) end end
$$;

-- UK mobile numbers in a membership application, as 07xxxxxxxxx.
create or replace function public.mobiles_in(p text) returns text[]
language sql immutable as $$
  select coalesce(array_agg(distinct '0' || right(regexp_replace(m[1], '\D', '', 'g'), 10)), '{}')
    from regexp_matches(coalesce(p, ''), '((?:\+|00)?44[\s-]*(?:\(0\))?[\s-]*7(?:[\s-]*\d){9}|07(?:[\s-]*\d){9})', 'g') as m
$$;

create or replace function public.norm_name(p text) returns text
language sql immutable as $$ select lower(regexp_replace(trim(coalesce(p, '')), '\s+', ' ', 'g')) $$;

-- For the admin's approval screen: other accounts that look like the same person.
create or replace function public.member_lookalikes(p_ids uuid[]) returns table (user_id uuid, other_id uuid, other_name text, reasons text[])
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not is_admin() then raise exception 'Only the admin can see this.'; end if;
  return query
  with who as (
    select p.id, p.name, norm_name(p.name) nm, norm_email(u.email) em, mobiles_in(a.answers) mob,
           nullif(regexp_replace(norm_name(p.name), '^.* ', ''), norm_name(p.name)) sur, replace(pc.postcode, ' ', '') pcode
      from profiles p left join auth.users u on u.id = p.id
      left join applications a on a.user_id = p.id left join member_postcodes pc on pc.user_id = p.id
  ), hits as (
    -- the same phone
    select d1.user_id uid, d2.user_id oid, coalesce(op.name, d2.name || ' (account removed)') oname, 'used on the same phone' why
      from member_devices d1 join member_devices d2 on d2.device = d1.device and d2.user_id <> d1.user_id
      left join profiles op on op.id = d2.user_id
     where d1.user_id = any(p_ids)
    union
    -- the same card on a paid booking
    select b1.user_id, b2.user_id, coalesce(op.name, b2.display_name), 'paid with the same bank card'
      from bookings b1 join bookings b2 on b2.card_fingerprint = b1.card_fingerprint and b2.user_id <> b1.user_id
      left join profiles op on op.id = b2.user_id
     where b1.user_id = any(p_ids) and b1.card_fingerprint not in ('', '-')
    union
    -- the same email inbox, mobile number, name, or surname and postcode
    select w.id, o.id, o.name, x.why
      from who w join who o on o.id <> w.id
      cross join lateral (values
        ('same email inbox', w.em is not null and w.em = o.em),
        ('same mobile number', w.mob && o.mob),
        ('same name', w.nm <> '' and w.nm = o.nm),
        ('same surname and postcode (could be family)', w.sur is not null and w.sur = o.sur and w.nm <> o.nm and w.pcode <> '' and w.pcode = o.pcode)
      ) as x(why, hit)
     where w.id = any(p_ids) and x.hit
  )
  select h.uid, h.oid, max(h.oname), array_agg(distinct h.why order by h.why) from hits h group by h.uid, h.oid;
end $$;
revoke execute on function public.member_lookalikes(uuid[]) from public, anon;
grant execute on function public.member_lookalikes(uuid[]) to authenticated;
