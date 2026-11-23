-- "Coming soon" events: members can't apply yet, but can send a message of support
-- asking for it to be put on sooner. Admins get it in the bell (and on their phone).
-- Safe to run more than once.

create table if not exists public.event_support (
  id bigserial primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  message text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists event_support_event on public.event_support(event_id);
alter table public.event_support enable row level security;
revoke all on public.event_support from anon, authenticated;

-- How many different members have asked for this event.
create or replace function public.event_support_count(p_event uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(distinct user_id)::int from event_support where event_id = p_event
$$;

-- Send a message of support. One a day per member per event. Returns the new count.
create or replace function public.event_support_send(p_event uuid, p_msg text) returns int
language plpgsql security definer set search_path = public as $$
declare e events; p profiles; m text := left(trim(coalesce(p_msg, '')), 500);
begin
  select * into p from profiles where id = auth.uid();
  if p.id is null then raise exception 'Sign in to send a message of support.'; end if;
  if p.approved = false then raise exception 'You can send this once your membership is approved.'; end if;
  select * into e from events where id = p_event;
  if e.id is null then raise exception 'Event not found.'; end if;
  if exists (select 1 from event_support where event_id = p_event and user_id = p.id and created_at > now() - interval '1 day') then
    raise exception 'Thanks, you''ve already sent your support today.';
  end if;
  insert into event_support (event_id, user_id, message) values (p_event, p.id, m);
  begin
    perform queue_notice(array(select id from profiles where role = 'admin'), 'events',
      '💬 ' || p.name || ' wants ' || e.title || ' sooner',
      case when m = '' then 'A message of support from ' || p.name || '.' else m end,
      '#events', 'support-' || e.id || '-' || p.id);
  exception when others then null;
  end;
  return event_support_count(p_event);
end $$;

revoke all on function public.event_support_count(uuid) from public;
revoke all on function public.event_support_send(uuid, text) from public;
grant execute on function public.event_support_count(uuid) to anon, authenticated;
grant execute on function public.event_support_send(uuid, text) to authenticated;
