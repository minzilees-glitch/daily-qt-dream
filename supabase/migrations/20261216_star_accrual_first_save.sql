-- DQ-864: 빛/별 = first successful save (created_at Seoul date === entry_date).
-- Edits bump updated_at only; created_at stays → light stays.
-- Safe / idempotent. Paste in Supabase Dashboard → SQL Editor → Run if needed.

-- Presence: expose earns_light for calendar / group sky (no journal text).
-- DROP required: return type gains earns_light (OR REPLACE cannot change OUT columns).
drop function if exists public.get_qt_presence();

create function public.get_qt_presence()
returns table (
  user_id text,
  entry_date date,
  earns_light boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    e.user_id,
    e.entry_date,
    (
      (e.created_at at time zone 'Asia/Seoul')::date = e.entry_date
    ) as earns_light
  from public.qt_entries e
  join public.profiles owner on owner.id = e.user_id
  where auth.uid() is not null
    and (
      public.is_admin()
      or e.user_id = auth.uid()::text
      or (
        owner.group_id is not null
        and owner.group_id = public.my_group_id()
      )
    );
$$;

revoke all on function public.get_qt_presence() from public;
grant execute on function public.get_qt_presence() to authenticated;

-- Ranking: count only first-save (same-day) lights.
create or replace function public.get_ranking_group_stats(
  p_from date,
  p_to date
)
returns table (
  group_id text,
  lights bigint,
  member_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with members as (
    select p.group_id, count(*)::bigint as member_count
    from public.profiles p
    where p.group_id is not null
    group by p.group_id
  ),
  lights as (
    select owner.group_id, count(*)::bigint as lights
    from public.qt_entries e
    join public.profiles owner on owner.id = e.user_id
    where auth.uid() is not null
      and owner.group_id is not null
      and e.entry_date >= p_from
      and e.entry_date <= p_to
      and (e.created_at at time zone 'Asia/Seoul')::date = e.entry_date
    group by owner.group_id
  )
  select
    m.group_id,
    coalesce(l.lights, 0)::bigint as lights,
    m.member_count
  from members m
  left join lights l on l.group_id = m.group_id;
$$;

revoke all on function public.get_ranking_group_stats(date, date) from public;
grant execute on function public.get_ranking_group_stats(date, date) to authenticated;

-- Fallback view for own-row degrade path (RLS still applies).
create or replace view public.qt_entry_presence
with (security_invoker = true)
as
select
  user_id,
  entry_date,
  updated_at,
  created_at,
  ((created_at at time zone 'Asia/Seoul')::date = entry_date) as earns_light
from public.qt_entries;

grant select on public.qt_entry_presence to authenticated;
