-- 드림 매일큐티 — community verify self-service (DQ-856)
-- Paste into Supabase Dashboard → SQL Editor → Run after
-- 20261117_kakao_community_verify.sql + 20261117_claimed_legal_names.sql.
-- Safe to re-run. Works with or without 20261118_rls_security_harden.sql.
--
-- Why:
--   Client UPDATE of profiles.group_id / role is blocked by
--   protect_profile_privileged_cols once harden is applied, so
--   /verify 「내가 맞아요」 cannot finish. Also harden drops open insert
--   policies, so new Kakao users need profiles_insert_own.
--
-- Fix:
--   1) Allow one-time self verify in the privileged-column trigger.
--   2) SECURITY DEFINER RPCs for verify + exception (auth.uid only).
--   3) Authenticated insert of own profile row for ensureKakaoProfile.

-- ---------------------------------------------------------------------------
-- Trigger: allow pending/exception → verified (or exception) for self
-- ---------------------------------------------------------------------------

create or replace function public.protect_profile_privileged_cols()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_admin() then
    return new;
  end if;

  if new.id is distinct from old.id then
    raise exception 'profiles.id is immutable';
  end if;

  -- First-time community gate: the signed-in user may set role / group_id
  -- while leaving pending|exception for verified|exception.
  if old.id = auth.uid()::text
     and coalesce(old.community_status, 'pending') in ('pending', 'exception')
     and new.community_status in ('verified', 'exception')
  then
    return new;
  end if;

  if new.role is distinct from old.role then
    raise exception 'profiles.role can only be changed by admin or service_role';
  end if;

  if new.group_id is distinct from old.group_id then
    raise exception 'profiles.group_id can only be changed by admin or service_role';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_profile_privileged_cols on public.profiles;
create trigger trg_protect_profile_privileged_cols
  before update on public.profiles
  for each row
  execute function public.protect_profile_privileged_cols();

-- ---------------------------------------------------------------------------
-- Own-row insert (Kakao ensureKakaoProfile under harden RLS)
-- ---------------------------------------------------------------------------

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (id = auth.uid()::text);

grant insert on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- apply_community_verification — roster match success
-- ---------------------------------------------------------------------------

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

  select public.is_legal_name_taken(clean_name) into taken;
  if taken then
    raise exception '이미 인증된 본명이에요. 다른 이름을 선택하거나 예외 신청해 주세요.';
  end if;

  update public.profiles
  set
    legal_name = clean_name,
    group_id = nullif(trim(both from coalesce(p_group_id, '')), ''),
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

-- ---------------------------------------------------------------------------
-- submit_community_exception — manual admin review path
-- ---------------------------------------------------------------------------

create or replace function public.submit_community_exception(
  p_legal_name text,
  p_note text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  uid text := auth.uid()::text;
  clean_name text := trim(both from coalesce(p_legal_name, ''));
  note text := trim(both from coalesce(p_note, ''));
  row public.profiles;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;
  if clean_name = '' then
    raise exception '본명을 입력해 주세요.';
  end if;

  update public.profiles
  set
    legal_name = clean_name,
    community_status = 'exception',
    display_name = case
      when note <> '' then clean_name || ' · 확인요청'
      else clean_name
    end,
    updated_at = now()
  where id = uid
  returning * into row;

  if not found then
    raise exception '프로필이 없어요. 다시 로그인해 주세요.';
  end if;

  return row;
end;
$$;

revoke all on function public.submit_community_exception(text, text) from public;
grant execute on function public.submit_community_exception(text, text) to authenticated;
