-- Speed Chess Tournament: footballing members pay £1 for their own player ticket, and £5 is drawn
-- from the Footballing Events fund (was £3 off, so £3). Shafi, 3 Dec 2026. Safe to run more than once.
--
-- The app already handles this through events.fund_cover (the £ the fund pays off a footballer's own
-- player ticket). This sets it to 5 on the chess event, so £6 - £5 = £1. Audience tickets (£10) are unchanged.

-- 1. The chess event: £5 from the Footballing Events fund (only if it is linked to that fund, as now).
update public.events
   set fund_cover = 5
 where kind = 'event' and title ilike '%chess%' and fund = 'events' and price >= 5
   and fund_cover < 5;

-- 2. Footballers who already applied or booked but have NOT paid yet were priced at £3. Bring them down
--    to £1 too, so their payment link asks for £1. Paid tickets are left exactly as they are.
update public.bookings b
   set amount = b.amount - (5 - b.fund_cover),
       fund_cover = 5
  from public.events e
 where b.event_id = e.id
   and e.kind = 'event' and e.title ilike '%chess%' and e.fund_cover = 5
   and b.fund_cover > 0 and b.fund_cover < 5
   and b.paid = false
   and b.status in ('pending', 'booked', 'waitlist')
   and b.amount - (5 - b.fund_cover) >= coalesce(b.credit_used, 0);

-- 3. Check: the event, and every footballer's player ticket on it.
select e.title, e.price, e.fund_cover, e.fund from public.events e where e.kind = 'event' and e.title ilike '%chess%';
select b.display_name, b.status, b.paid, b.amount, b.fund_cover
  from public.bookings b join public.events e on e.id = b.event_id
 where e.kind = 'event' and e.title ilike '%chess%' and b.fund_cover > 0
 order by b.created_at;
