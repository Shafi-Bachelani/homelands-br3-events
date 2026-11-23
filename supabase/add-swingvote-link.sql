-- The Big Debate and SwingVote (debate.ourhomelands.co.uk). Safe to run more than once.
-- Each event can have up to 5 vetting questions of its own (A to E), shown on its Jotform on top of the
-- usual questions. An event with a SwingVote room code asks applicants for their SwingVote ID: the admin
-- sees whose ID it is before approving, and the door scan puts them "in the room" on SwingVote.
-- Nothing else changes: events without these settings work exactly as before.

alter table public.events add column if not exists vet_questions text[];   -- A to E; '' = not used
alter table public.events add column if not exists swing_room text;        -- e.g. BIGDEBATE-12DEC
alter table public.events drop constraint if exists events_vet_questions_check;
alter table public.events add constraint events_vet_questions_check check (vet_questions is null or cardinality(vet_questions) <= 5);

alter table public.bookings add column if not exists swing_id text;              -- e.g. SV-4821, from the application form
alter table public.bookings add column if not exists swing_name text;            -- their name on SwingVote
alter table public.bookings add column if not exists swing_found boolean;
alter table public.bookings add column if not exists swing_checked_at timestamptz;
alter table public.bookings add column if not exists swing_admitted_at timestamptz;  -- put in the room by the door scan
