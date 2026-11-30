-- Additive roster members (Minzi, 2026-11-30 Asia/Seoul).
-- Does not renumber existing u-001…u-272 seed rows.
-- Verify UI source of truth: src/lib/community/darakbang-roster.ts
--
-- 배윤주: role=admin, 김병준 순 / 어드민 verify path.
-- Preferred human title if shown: 교역자 (not 다락방장).
-- App currently has no per-person title field; badge remains 「관리자」.

insert into public.profiles (id, display_name, group_id, role) values
  ('u-273', '배윤주', 'g-01', 'admin'),
  ('u-274', '윤성제', 'g-03', 'member'),
  ('u-275', '김재훈', 'g-05', 'member'),
  ('u-276', '안상률', 'g-12', 'member'),
  ('u-277', '김다올', 'g-15', 'member'),
  ('u-278', '이홍경', 'g-27', 'member'),
  ('u-279', '손지희', 'g-29', 'member')
on conflict (id) do update
set
  display_name = excluded.display_name,
  group_id = excluded.group_id,
  role = excluded.role;
