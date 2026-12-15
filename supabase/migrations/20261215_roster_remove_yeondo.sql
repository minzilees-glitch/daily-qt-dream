-- DQ-863: remove 연도의 (임인택 순) from seed roster.
-- Paste into Supabase Dashboard → SQL Editor → Run (prod-safe).
--
-- Safe to re-run. No TRUNCATE / no mass DELETE.
-- Targets only the seed row by (id, display_name) — wrong-name rows
-- are left alone. Does not renumber other u-xxx or touch g-xx / leader_id.
--
-- Context:
--   Seed id from 20261117_sun_roster_seed.sql:
--     u-051 연도의 → g-07 (임인택 순)
--   Leader stays u-052 (임인택).
--   App verify dropdown source: darakbang-roster.ts (name removed there).
--   Do NOT re-run 20261117_sun_roster_seed.sql on prod (it deletes data).
--
-- Note: roster has no exact 「연도」; confirmed target is 「연도의」 only.
--
-- Kakao-verified profiles use auth UUID ids (not u-051). This script
-- only removes the seed roster row. If someone already verified under that
-- legal name, inspect with the optional SELECT below and decide separately.

-- ---------------------------------------------------------------------------
-- 1) Preview (optional) — seed target + any Kakao verify with same 본명
-- ---------------------------------------------------------------------------
-- select id, display_name, legal_name, group_id, role, community_status
-- from public.profiles
-- where (id in ('u-051'))
--    or trim(both from coalesce(legal_name, '')) in ('연도의')
--    or trim(both from coalesce(display_name, '')) in ('연도의');

-- ---------------------------------------------------------------------------
-- 2) Delete seed roster row only (qt_entries cascade via FK on delete)
-- ---------------------------------------------------------------------------
delete from public.profiles
where (id, display_name) in (
  ('u-051', '연도의')
);

-- ---------------------------------------------------------------------------
-- 3) Confirm (optional) — expect 0 rows
-- ---------------------------------------------------------------------------
-- select id, display_name, group_id
-- from public.profiles
-- where id in ('u-051');
