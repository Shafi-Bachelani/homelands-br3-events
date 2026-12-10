-- OPTIONAL. Review first, then decide.
-- Lists members who have Football ticked but have never paid for, and turned up to, a football game in the app.
-- Organisers, the admin and family members are left out.
-- Step 1: run this file as it is. It only LISTS them and changes nothing.
-- Step 2: if you're happy with the list, delete the two dashes in front of each line of the UPDATE at the
--         bottom and run the file again. They become ordinary members: they can still book football, and
--         they become footballers again automatically after their first paid game that they turn up to.
-- Needs add-footballer-status.sql to have been run first.

select p.name, p.created_at::date as joined,
       (select count(*) from bookings b join events e on e.id = b.event_id
         where e.kind = 'football' and b.user_id = p.id and b.booked_by is null and b.status = 'booked') as football_bookings,
       (select count(*) from bookings b join events e on e.id = b.event_id
         where e.kind = 'football' and b.user_id = p.id and b.booked_by is null and b.status = 'booked' and b.checked_in) as turned_up
  from profiles p
 where p.football and not p.family and p.role = 'member'
   and not has_played_football(p.id)
 order by p.name;

-- update profiles set football = false
--  where football and not family and role = 'member' and not has_played_football(id);
