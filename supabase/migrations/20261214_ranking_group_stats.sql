-- Ranking tab: per-순 light totals for all groups (no journal text).
-- Fixes prod ranking stuck at 0: client only hydrates same-순 Kakao roster,
-- while other 순 still used mock u-00N ids that never match qt_entries.user_id.
--
-- Safe / idempotent. Paste in Supabase Dashboard → SQL Editor → Run if needed.
-- Does not change table RLS policies.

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
