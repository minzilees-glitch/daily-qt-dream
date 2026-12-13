-- DQ-860: remove 염호성 (오요섭 순) + 최유진 (임인택 순) from seed roster.
-- Paste into Supabase Dashboard → SQL Editor → Run (prod-safe).
--
-- Safe to re-run. No TRUNCATE / no mass DELETE.
-- Targets only the two seed rows by (id, display_name) — wrong-name rows
-- are left alone. Does not renumber other u-xxx or touch g-xx / leader_id.
--
-- Context:
--   Seed ids from 20261117_sun_roster_seed.sql:
--     u-024 염호성 → g-04 (오요섭 순)
--     u-053 최유진 → g-07 (임인택 순)
--   Leaders stay u-027 (오요섭) / u-052 (임인택).
--   App verify dropdown source: darakbang-roster.ts (names removed there).
--   Do NOT re-run 20261117_sun_roster_seed.sql on prod (it deletes data).
--
-- Note: 동명이인 없음. 「김유진」(양은지 순 / u-179) is a different person —
-- this script never touches that name.
--
-- Kakao-verified profiles use auth UUID ids (not u-024 / u-053). This script
-- only removes seed roster rows. If someone already verified under those
-- legal names, inspect with the optional SELECT below and decide separately.

-- ---------------------------------------------------------------------------
-- 1) Preview (optional) — seed targets + any Kakao verify with same 본명
-- ---------------------------------------------------------------------------
-- select id, display_name, legal_name, group_id, role, community_status
-- from public.profiles
-- where (id in ('u-024', 'u-053'))
--    or trim(both from coalesce(legal_name, '')) in ('염호성', '최유진')
--    or trim(both from coalesce(display_name, '')) in ('염호성', '최유진');

-- ---------------------------------------------------------------------------
-- 2) Delete seed roster rows only (qt_entries cascade via FK on delete)
-- ---------------------------------------------------------------------------
delete from public.profiles
where (id, display_name) in (
  ('u-024', '염호성'),
  ('u-053', '최유진')
);

-- ---------------------------------------------------------------------------
-- 3) Confirm (optional) — expect 0 rows
-- ---------------------------------------------------------------------------
-- select id, display_name, group_id
-- from public.profiles
-- where id in ('u-024', 'u-053');
