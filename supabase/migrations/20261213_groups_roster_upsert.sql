-- DQ-858: ensure all verify 순 group ids exist (profiles.group_id FK)
-- Paste into Supabase Dashboard → SQL Editor → Run.
-- Safe to re-run. No DELETE / TRUNCATE. Does not touch profiles or qt_entries.
--
-- Why:
--   Prod often only has g-01 from 20261103_qt_storage.sql.
--   /verify 「내가 맞아요」 sets profiles.group_id to g-02…g-33 via
--   sunNameToGroupId() → apply_community_verification. Missing groups rows
--   raise: profiles_group_id_fkey.
--   Do NOT re-run 20261117_sun_roster_seed.sql on prod (it deletes data).
--
-- Ids / names match src/lib/mock-data/sun-roster.ts order (g-01 = index 0).
-- 기타: 미배정·새가족 → group_id null; 어드민 → g-01 (already covered).

insert into public.groups (id, name, leader_id) values
  ('g-01', '김병준 순', 'u-002'),
  ('g-02', '김서경 순', 'u-012'),
  ('g-03', '최다혜 순', 'u-019'),
  ('g-04', '오요섭 순', 'u-027'),
  ('g-05', '문은미 순', 'u-034'),
  ('g-06', '장석인 순', 'u-039'),
  ('g-07', '임인택 순', 'u-052'),
  ('g-08', '이지행 순', 'u-059'),
  ('g-09', '신은영 순', 'u-066'),
  ('g-10', '정현태 순', 'u-073'),
  ('g-11', '한준희 순', 'u-085'),
  ('g-12', '이한지 순', 'u-092'),
  ('g-13', '이유진 순', 'u-099'),
  ('g-14', '박하은 순', 'u-106'),
  ('g-15', '홍승우 순', 'u-111'),
  ('g-16', '최진화 순', 'u-124'),
  ('g-17', '박호수 순', 'u-134'),
  ('g-18', '박영수 순', 'u-138'),
  ('g-19', '김이현 순', 'u-149'),
  ('g-20', '김태희 순', 'u-159'),
  ('g-21', '박마광 순', 'u-164'),
  ('g-22', '양은지 순', 'u-176'),
  ('g-23', '정지현 순', 'u-186'),
  ('g-24', '구현정 순', 'u-195'),
  ('g-25', '김송하 순', 'u-202'),
  ('g-26', '박현수 순', 'u-209'),
  ('g-27', '이성민 순', 'u-220'),
  ('g-28', '한요한 순', 'u-227'),
  ('g-29', '김미림 순', 'u-235'),
  ('g-30', '신의정 순', 'u-241'),
  ('g-31', '우경식 순', 'u-251'),
  ('g-32', '임예진 순', 'u-262'),
  ('g-33', '정봉훈 순', 'u-266')
on conflict (id) do update
set
  name = excluded.name,
  leader_id = coalesce(excluded.leader_id, public.groups.leader_id);

-- Clearer failure if a future client sends an unknown group id.
create or replace function public.apply_community_verification(
  p_legal_name text,
  p_group_id text default null,
  p_role text default 'member'
)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  uid text := auth.uid()::text;
  clean_name text := trim(both from coalesce(p_legal_name, ''));
  next_role text := coalesce(nullif(trim(both from p_role), ''), 'member');
  next_group text := nullif(trim(both from coalesce(p_group_id, '')), '');
  taken boolean;
  row public.profiles;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;
  if clean_name = '' then
    raise exception '본명을 입력해 주세요.';
  end if;
  if next_role not in ('admin', 'leader', 'member') then
    raise exception 'invalid role';
  end if;

  if next_group is not null
     and not exists (select 1 from public.groups g where g.id = next_group)
  then
    raise exception
      '순 그룹(%)이 DB에 없어요. 20261213_groups_roster_upsert.sql 을 적용해 주세요.',
      next_group;
  end if;

  select public.is_legal_name_taken(clean_name) into taken;
  if taken then
    raise exception '이미 인증된 본명이에요. 다른 이름을 선택하거나 예외 신청해 주세요.';
  end if;

  update public.profiles
  set
    legal_name = clean_name,
    group_id = next_group,
    role = next_role,
    community_status = 'verified',
    updated_at = now()
  where id = uid
  returning * into row;

  if not found then
    raise exception '프로필이 없어요. 다시 로그인해 주세요.';
  end if;

  return row;
end;
$$;

revoke all on function public.apply_community_verification(text, text, text) from public;
grant execute on function public.apply_community_verification(text, text, text) to authenticated;

-- Sanity: expect 33
-- select count(*) from public.groups where id ~ '^g-[0-9]{2}$';
