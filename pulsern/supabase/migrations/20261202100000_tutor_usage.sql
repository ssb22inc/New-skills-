-- AI Tutor: how many tutor messages each student has used per day.
--
-- The daily cap is enforced by api/_tutor.js (the cap itself is the one
-- constant TUTOR_FREE_DAILY_CAP in src/tutor-core.js). This table only counts.
-- `day` is the Eastern calendar day, chosen by the server, so a caller cannot
-- pick which day a message is charged to.
--
-- No client can read or write it: RLS is on with no policies, and the two
-- functions below are granted to the service role only (the API's key).

create table if not exists public.tutor_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day     date not null,
  used    int  not null default 0 check (used >= 0),
  primary key (user_id, day)
);
alter table public.tutor_usage enable row level security;

-- Take one message. Returns the new count, or NULL when the student is already
-- at the cap. One statement, so two requests at once cannot both slip under it.
create or replace function public.tutor_use_message(p_user uuid, p_day date, p_cap int)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v int;
begin
  if p_cap is null or p_cap < 1 then
    return null;
  end if;
  insert into public.tutor_usage as t (user_id, day, used)
  values (p_user, p_day, 1)
  on conflict (user_id, day) do update set used = t.used + 1
    where t.used < p_cap
  returning t.used into v;
  return v;
end;
$$;

-- Give one message back (the model failed). Never goes below zero.
create or replace function public.tutor_refund_message(p_user uuid, p_day date)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.tutor_usage set used = greatest(used - 1, 0)
  where user_id = p_user and day = p_day;
$$;

revoke all on function public.tutor_use_message(uuid, date, int) from public, anon, authenticated;
revoke all on function public.tutor_refund_message(uuid, date) from public, anon, authenticated;
grant execute on function public.tutor_use_message(uuid, date, int) to service_role;
grant execute on function public.tutor_refund_message(uuid, date) to service_role;
