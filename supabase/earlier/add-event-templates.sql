-- Event templates for "What we do" on the Events tab (Shafi, 22 Nov 2026).
-- Adds three kinds of event with no date: Not So Fast, Not So Furious; Film Night; Debate Night.
-- Events without a date show only in the "What we do" row as "Coming soon", not in the list of events.
-- To run one: Events tab > What we do > tap it > "Run this again (new date)".
-- Members are NOT sent a "New event" notice for these. Safe to run more than once: it skips any that already exist.
-- Change the wording any time in Organiser tools > Events and bookings.

begin;
alter table public.events disable trigger zz_notify_event;

insert into public.events (kind, title, day, time, location, price, capacity, access, details)
select 'event', t.title, null, t.time::time, '', 0, t.cap, 'members', t.details
from (values
  ('Not So Fast, Not So Furious', '20:00', 30, $nsf$A driving treasure-hunt race in teams of Driver + Navigator. Every team secretly picks a start point, then races to visit every other team's start point and get back first. It's about choosing the best route, not speed: over 40mph and you're out.

BEFORE THE DAY
• Research a start location you think is excellent, no more than 25 minutes' drive from Tesco Superstore, Elmers End. Don't reveal it to anyone.
• Download Life360 from your app store, allow location "all of the time", and sign up to the free trial for driving alerts (so we can check top speed).

ON THE DAY
• Drivers: come with a full tank.
• Meet at Tesco Superstore, Elmers End, 2nd floor car park.
• Teams are formed at the meeting. Ready-made Driver–Navigator teams are allowed, but mixing it up is more fun. A team can be more than 2 people. Only go with a driver you feel comfortable and safe with.
• Navigators get a quick tutorial from the organiser.
• Each team agrees its secret start location.
• Navigators post a photo of the car's trip reading reset to zero, announce the team name, and start the team's chain-form on the WhatsApp group:
  "Team Oblivion (for example)
  Start location: …
  We have visited the following
  1-
  2- …"
• Navigators log in to Life360 under their team name and turn on the driving statistics trial.

GETTING TO YOUR START POINT
• Countdown from 10 to GO. Each team then has 25 minutes to reach its start location.
• Take a team selfie with a landmark or shop sign behind you. Don't post it yet.
• Half an hour after leaving, a roll call goes out in random order. When called, each team must: 1) confirm they're at their start, 2) post the selfie, 3) send their location on WhatsApp, 4) update and repost their chain-form, 5) join the Life360 group with the code given. Miss the roll call and the team is disqualified.
• Navigators screenshot every other team's location on Life360. Drivers may use SatNav.

THE RACE
• Starts only when the organiser counts down from 10. Don't move off before GO.
• Visit every other team's start location. At each one, all get out of the car for a team selfie with the landmark or sign in view, and repost your chain-form with the new place added, while you're there.
• First team to visit every location and get back to the finish (Biters, Elmers End) wins. Post photos of the odometer and trip counter with the street in the background, plus a screenshot of where you've parked. That's your finish time.
• Also recognised: shortest round-trip distance, and funniest photo pose (by vote). The winning team doesn't chip in for the joint meal.

PENALTIES AND REWARDS
• Moving off before the countdown ends: +10 minutes.
• Going offline on Life360: +20 minutes. Twice: disqualified.
• Top speed over 40mph in your end statistics: disqualified.
• Pass another team going the opposite way and prove it with screenshots before, during and after: 5 minutes off. Post a high five or a fist bump 👊🏽 on WhatsApp.

RULES
1. No more than 10 cars. Drivers chosen first come, first served.
2. This is for fun and no liability is accepted. Drivers must be insured and drive safely. You take part at your own risk; passengers freely choose the driver they go with.
3. Ages 17 and over.

Don't take risks. Drive safe, and be wary and respectful of others. You can delete Life360 after the event.$nsf$),
  ('Film Night', '19:00', 40, $f$A film night on the big screen, with a film chosen by members, snacks, and a chat about it afterwards.$f$),
  ('Debate Night', '19:30', 40, $d$A friendly, structured debate on a topic chosen by members in Let's Debate, followed by tea and a chat. Everyone gets a fair say, and we keep it respectful.$d$)
) as t(title, time, cap, details)
where not exists (select 1 from public.events e where lower(e.title) = lower(t.title));

alter table public.events enable trigger zz_notify_event;
commit;
