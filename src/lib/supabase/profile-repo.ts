import type { User as AuthUser } from "@supabase/supabase-js";
import {
  parseShareTextLayout,
  type ShareTextLayout,
} from "@/lib/qt-share";
import { extractKakaoMeta } from "@/lib/supabase/auth";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { Database } from "@/lib/supabase/database.types";

export type ProfileRepoResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type CommunityStatus = "pending" | "verified" | "exception";

export type ProfileRow = Database["public"]["Tables"]["profiles"]["Row"];

/**
 * Profile row helpers (Postgres `profiles`, not Storage).
 *
 * Kakao (DQ-17 / DQ-792):
 * - `profiles.id` = `auth.uid()` (UUID text).
 * - Nickname from Kakao metadata on first upsert; user can edit later.
 * - Avatar: temporary Kakao CDN URL may be written when empty; login sync
 *   (`/api/auth/kakao/sync-avatar`) downloads → Storage `avatars` and replaces
 *   `avatar_url`. Skips overwrite when URL already points at Storage.
 * - Community verify: 다락방 → 순 → 본명 (roster), not phone.
 *
 * Security (20261118_rls_security_harden — apply only after Kakao works / DQ-699):
 * - Members update own `display_name` / `avatar_url` only (trigger blocks role/group_id).
 * - `group_id` / role / roster membership: admin JWT or service_role seed.
 */

function mapCommunityStatus(raw: string | null | undefined): CommunityStatus {
  if (raw === "verified" || raw === "exception") return raw;
  return "pending";
}

/** Map Postgres / PostgREST errors from community verify into Korean UX copy. */
function friendlyVerifyError(message: string): string {
  if (/profiles_group_id_fkey|group_id.*foreign key|violates foreign key constraint.*group/i.test(message)) {
    return "순 그룹이 DB에 없어요. supabase/migrations/20261213_groups_roster_upsert.sql 을 Supabase SQL Editor에서 실행해 주세요.";
  }
  if (/순 그룹\(.*\)이 DB에 없어요/i.test(message)) {
    return message;
  }
  return message;
}

/** Read display_name for one profile (nickname). */
export async function fetchDisplayName(
  userId: string,
): Promise<ProfileRepoResult<string | null>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { data, error } = await sb
    .from("profiles")
    .select("display_name")
    .eq("id", userId)
    .maybeSingle();

  if (error) return { ok: false, error: error.message };
  const name = data?.display_name?.trim() || null;
  return { ok: true, data: name };
}

/** Persist nickname → profiles.display_name. */
export async function updateDisplayName(
  userId: string,
  displayName: string,
): Promise<ProfileRepoResult<string>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const name = displayName.trim();
  if (!name) return { ok: false, error: "닉네임을 입력해 주세요." };
  if (name.length > 40) {
    return { ok: false, error: "닉네임은 40자 이내로 입력해 주세요." };
  }

  const { error } = await sb
    .from("profiles")
    .update({
      display_name: name,
      updated_at: new Date().toISOString(),
    })
    .eq("id", userId);

  if (error) return { ok: false, error: error.message };
  return { ok: true, data: name };
}

/** Persist QT share/copy layout → profiles.share_text_layout. */
export async function updateShareTextLayout(
  userId: string,
  layout: ShareTextLayout,
): Promise<ProfileRepoResult<ShareTextLayout>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const next = parseShareTextLayout(layout);
  const { error } = await sb
    .from("profiles")
    .update({
      share_text_layout: next,
      updated_at: new Date().toISOString(),
    })
    .eq("id", userId);

  if (error) {
    if (/share_text_layout|42703|PGRST204/i.test(error.message)) {
      return {
        ok: false,
        error:
          "공유 형식 설정 컬럼이 아직 DB에 없어요. 20261118_profiles_share_text_layout.sql 을 적용해 주세요.",
      };
    }
    return { ok: false, error: error.message };
  }
  return { ok: true, data: next };
}

const PROFILE_SELECT_FULL =
  "id, display_name, group_id, role, avatar_url, legal_name, community_status, created_at, updated_at" as const;

type LeanProfileRow = {
  id: string;
  display_name: string;
  group_id: string | null;
  role: ProfileRow["role"];
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
};

function mapLeanProfiles(rows: LeanProfileRow[]): ProfileRow[] {
  return rows.map((row) => ({
    ...row,
    legal_name: null,
    community_status: row.group_id ? "verified" : "pending",
    share_text_layout: "titled" as const,
  })) as ProfileRow[];
}

/**
 * Same-순 roster from Postgres `profiles` (Kakao UUIDs).
 * RLS (`profiles_select_same_group`) should scope to the signed-in user's group.
 * Admins also pass `profiles_select_admin` for any single group.
 */
export async function fetchGroupMemberProfiles(
  groupId: string,
): Promise<ProfileRepoResult<ProfileRow[]>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };
  const gid = groupId.trim();
  if (!gid) return { ok: true, data: [] };

  const first = await sb
    .from("profiles")
    .select(PROFILE_SELECT_FULL)
    .eq("group_id", gid);
  if (!first.error) {
    return { ok: true, data: (first.data ?? []) as ProfileRow[] };
  }
  if (/legal_name|community_status|42703|PGRST204/i.test(first.error.message)) {
    const second = await sb
      .from("profiles")
      .select("id, display_name, group_id, role, avatar_url, created_at, updated_at")
      .eq("group_id", gid);
    if (second.error) return { ok: false, error: second.error.message };
    return {
      ok: true,
      data: mapLeanProfiles((second.data ?? []) as LeanProfileRow[]),
    };
  }
  return { ok: false, error: first.error.message };
}

/**
 * All 순-assigned profiles (group_id set). For admin 「유저별 빛」 / full roster hydrate.
 * Requires admin SELECT (`profiles_select_admin`); non-admins only see their own 순 via RLS.
 */
export async function fetchAssignedMemberProfiles(): Promise<
  ProfileRepoResult<ProfileRow[]>
> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const first = await sb
    .from("profiles")
    .select(PROFILE_SELECT_FULL)
    .not("group_id", "is", null)
    .order("group_id", { ascending: true })
    .order("display_name", { ascending: true });
  if (!first.error) {
    return { ok: true, data: (first.data ?? []) as ProfileRow[] };
  }
  if (/legal_name|community_status|42703|PGRST204/i.test(first.error.message)) {
    const second = await sb
      .from("profiles")
      .select("id, display_name, group_id, role, avatar_url, created_at, updated_at")
      .not("group_id", "is", null)
      .order("group_id", { ascending: true })
      .order("display_name", { ascending: true });
    if (second.error) return { ok: false, error: second.error.message };
    return {
      ok: true,
      data: mapLeanProfiles((second.data ?? []) as LeanProfileRow[]),
    };
  }
  return { ok: false, error: first.error.message };
}

/** Read profiles.group_id for one user (순 membership). */
export async function fetchProfileGroupId(
  userId: string,
): Promise<ProfileRepoResult<string | null>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { data, error } = await sb
    .from("profiles")
    .select("group_id")
    .eq("id", userId)
    .maybeSingle();

  if (error) return { ok: false, error: error.message };
  return { ok: true, data: data?.group_id ?? null };
}

/**
 * Persist 순 membership → profiles.group_id.
 * Prefer `applyCommunityVerification` for post-login roster match.
 */
export async function updateProfileGroupId(
  userId: string,
  groupId: string | null,
): Promise<ProfileRepoResult<string | null>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { error } = await sb
    .from("profiles")
    .update({
      group_id: groupId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", userId);

  if (error) return { ok: false, error: error.message };
  return { ok: true, data: groupId };
}

/** Full profile row (or null if missing). */
export async function fetchProfile(
  userId: string,
): Promise<ProfileRepoResult<ProfileRow | null>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { data, error } = await sb
    .from("profiles")
    .select(
      "id, display_name, group_id, role, avatar_url, legal_name, community_status, share_text_layout, created_at, updated_at",
    )
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    // Columns may be missing until migration is applied — retry lean select.
    if (
      /legal_name|community_status|share_text_layout|42703|PGRST204/i.test(
        error.message,
      )
    ) {
      const mid = await sb
        .from("profiles")
        .select(
          "id, display_name, group_id, role, avatar_url, legal_name, community_status, created_at, updated_at",
        )
        .eq("id", userId)
        .maybeSingle();
      if (!mid.error && mid.data) {
        return {
          ok: true,
          data: {
            ...mid.data,
            share_text_layout: "titled",
          } as ProfileRow,
        };
      }
      const lean = await sb
        .from("profiles")
        .select("id, display_name, group_id, role, avatar_url, created_at, updated_at")
        .eq("id", userId)
        .maybeSingle();
      if (lean.error) return { ok: false, error: lean.error.message };
      if (!lean.data) return { ok: true, data: null };
      return {
        ok: true,
        data: {
          ...lean.data,
          legal_name: null,
          community_status: lean.data.group_id ? "verified" : "pending",
          share_text_layout: "titled",
        } as ProfileRow,
      };
    }
    return { ok: false, error: error.message };
  }
  return {
    ok: true,
    data: data
      ? ({
          ...data,
          share_text_layout: parseShareTextLayout(data.share_text_layout),
        } as ProfileRow)
      : null,
  };
}

/**
 * Ensure a `profiles` row for the Kakao auth user (`id = auth.uid()`).
 * Fills nickname/avatar from Kakao metadata when the row is new or empty.
 */
export async function ensureKakaoProfile(
  authUser: AuthUser,
): Promise<ProfileRepoResult<ProfileRow>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const existing = await fetchProfile(authUser.id);
  if (!existing.ok) return existing;
  const meta = extractKakaoMeta(authUser);

  if (existing.data) {
    const patch: Database["public"]["Tables"]["profiles"]["Update"] = {
      updated_at: new Date().toISOString(),
    };
    let needsUpdate = false;
    if (!existing.data.display_name?.trim() && meta.nickname) {
      patch.display_name = meta.nickname;
      needsUpdate = true;
    }
    if (!existing.data.avatar_url && meta.avatarUrl) {
      patch.avatar_url = meta.avatarUrl;
      needsUpdate = true;
    }
    if (needsUpdate) {
      const { error } = await sb
        .from("profiles")
        .update(patch)
        .eq("id", authUser.id);
      if (error) return { ok: false, error: error.message };
      const refreshed = await fetchProfile(authUser.id);
      if (!refreshed.ok) return refreshed;
      if (!refreshed.data) {
        return { ok: false, error: "프로필을 다시 읽지 못했어요." };
      }
      return { ok: true, data: refreshed.data };
    }
    return { ok: true, data: existing.data };
  }

  const insertRow = {
    id: authUser.id,
    display_name: meta.nickname || "드림",
    avatar_url: meta.avatarUrl,
    group_id: null,
    role: "member" as const,
    legal_name: null,
    community_status: "pending" as const,
    updated_at: new Date().toISOString(),
  };

  const { error: insertError } = await sb.from("profiles").insert(insertRow);
  if (insertError) {
    // Migration not applied yet — try without new columns.
    if (/legal_name|community_status|42703|PGRST204/i.test(insertError.message)) {
      const { error: leanErr } = await sb.from("profiles").insert({
        id: authUser.id,
        display_name: insertRow.display_name,
        avatar_url: insertRow.avatar_url,
        group_id: null,
        role: "member",
        updated_at: insertRow.updated_at,
      });
      if (leanErr) return { ok: false, error: leanErr.message };
    } else {
      return { ok: false, error: insertError.message };
    }
  }

  const created = await fetchProfile(authUser.id);
  if (!created.ok) return created;
  if (!created.data) {
    return {
      ok: true,
      data: {
        id: authUser.id,
        display_name: insertRow.display_name,
        avatar_url: insertRow.avatar_url,
        group_id: null,
        role: "member",
        legal_name: null,
        community_status: "pending",
        share_text_layout: "titled",
        created_at: new Date().toISOString(),
        updated_at: insertRow.updated_at,
      },
    };
  }
  return { ok: true, data: created.data };
}

export type CommunityVerificationInput = {
  userId: string;
  legalName: string;
  /** Null for 새가족 (no 순 yet). */
  groupId: string | null;
  role: "admin" | "leader" | "member";
  /** Keep existing Kakao nickname unless empty. */
  displayNameFallback?: string;
};

function mockVerifiedProfile(
  input: CommunityVerificationInput,
  updatedAt: string,
): ProfileRow {
  return {
    id: input.userId,
    display_name: input.displayNameFallback?.trim() || input.legalName.trim(),
    legal_name: input.legalName.trim(),
    group_id: input.groupId,
    role: input.role,
    avatar_url: null,
    community_status: "verified",
    share_text_layout: "titled",
    created_at: updatedAt,
    updated_at: updatedAt,
  };
}

function mockExceptionProfile(
  userId: string,
  legalName: string,
  note: string,
  updatedAt: string,
): ProfileRow {
  const name = legalName.trim();
  return {
    id: userId,
    display_name: note.trim() ? `${name} · 확인요청` : name,
    legal_name: name,
    group_id: null,
    role: "member",
    avatar_url: null,
    community_status: "exception",
    share_text_layout: "titled",
    created_at: updatedAt,
    updated_at: updatedAt,
  };
}

function normalizeRpcProfile(
  row: ProfileRow,
  fallback: Partial<ProfileRow>,
): ProfileRow {
  return {
    ...row,
    community_status: mapCommunityStatus(
      row.community_status ?? fallback.community_status ?? "pending",
    ),
    legal_name: row.legal_name ?? fallback.legal_name ?? null,
    group_id: row.group_id ?? fallback.group_id ?? null,
    share_text_layout: parseShareTextLayout(row.share_text_layout),
  };
}

/** Verified profiles' 본명 set (excludes current auth user). RLS-safe RPC. */
export async function fetchClaimedLegalNames(): Promise<
  ProfileRepoResult<string[]>
> {
  const sb = getSupabaseBrowser();
  // Mock / no env: empty set so verify chips stay usable locally.
  if (!sb) return { ok: true, data: [] };

  const { data, error } = await sb.rpc("claimed_legal_names");
  if (error) {
    if (/claimed_legal_names|42883|PGRST202/i.test(error.message)) {
      // Soft-fail: UI still works; submit path re-checks when RPC exists.
      return { ok: true, data: [] };
    }
    return { ok: false, error: error.message };
  }

  const names = (data ?? [])
    .map((row: { legal_name?: string | null } | string) =>
      typeof row === "string" ? row.trim() : (row.legal_name ?? "").trim(),
    )
    .filter(Boolean);
  return { ok: true, data: Array.from(new Set(names)) };
}

/** True when another verified profile already owns this 본명. */
export async function isLegalNameTaken(
  candidate: string,
): Promise<ProfileRepoResult<boolean>> {
  const sb = getSupabaseBrowser();
  const name = candidate.trim();
  if (!name) return { ok: true, data: false };
  // Mock / no env: never block local verify on missing cloud.
  if (!sb) return { ok: true, data: false };

  const { data, error } = await sb.rpc("is_legal_name_taken", {
    candidate: name,
  });
  if (error) {
    if (/is_legal_name_taken|42883|PGRST202/i.test(error.message)) {
      // Missing RPC must not freeze signup — allow submit; DB/RPC later enforces.
      return { ok: true, data: false };
    }
    return { ok: false, error: error.message };
  }
  return { ok: true, data: Boolean(data) };
}

/** Roster match success → set 본명, 순, role, community_status=verified. */
export async function applyCommunityVerification(
  input: CommunityVerificationInput,
): Promise<ProfileRepoResult<ProfileRow>> {
  const legalName = input.legalName.trim();
  if (!legalName) return { ok: false, error: "본명을 입력해 주세요." };

  const sb = getSupabaseBrowser();
  if (!sb) {
    // Local mock (no NEXT_PUBLIC_SUPABASE_*): finish gate in-memory.
    return {
      ok: true,
      data: mockVerifiedProfile(
        { ...input, legalName },
        new Date().toISOString(),
      ),
    };
  }

  const taken = await isLegalNameTaken(legalName);
  if (!taken.ok) return { ok: false, error: taken.error };
  if (taken.data) {
    return {
      ok: false,
      error: "이미 인증된 본명이에요. 다른 이름을 선택하거나 예외 신청해 주세요.",
    };
  }

  // Prefer SECURITY DEFINER RPC (works under privileged-column trigger / harden).
  const rpc = await sb.rpc("apply_community_verification", {
    p_legal_name: legalName,
    p_group_id: input.groupId,
    p_role: input.role,
  });
  if (!rpc.error && rpc.data) {
    return {
      ok: true,
      data: normalizeRpcProfile(rpc.data as ProfileRow, {
        legal_name: legalName,
        group_id: input.groupId,
        community_status: "verified",
      }),
    };
  }
  if (
    rpc.error &&
    !/apply_community_verification|42883|PGRST202/i.test(rpc.error.message)
  ) {
    return { ok: false, error: friendlyVerifyError(rpc.error.message) };
  }

  const patch: Database["public"]["Tables"]["profiles"]["Update"] = {
    legal_name: legalName,
    group_id: input.groupId,
    role: input.role,
    community_status: "verified",
    updated_at: new Date().toISOString(),
  };
  if (input.displayNameFallback?.trim()) {
    const current = await fetchDisplayName(input.userId);
    if (current.ok && !current.data) {
      patch.display_name = input.displayNameFallback.trim();
    }
  }

  const { error } = await sb
    .from("profiles")
    .update(patch)
    .eq("id", input.userId);

  if (error) {
    if (/legal_name|community_status|42703|PGRST204/i.test(error.message)) {
      const { error: leanErr } = await sb
        .from("profiles")
        .update({
          group_id: input.groupId,
          role: input.role,
          display_name: legalName,
          updated_at: patch.updated_at,
        })
        .eq("id", input.userId);
      if (leanErr) return { ok: false, error: friendlyVerifyError(leanErr.message) };
    } else if (/profiles_group_id_fkey|group_id.*foreign key|violates foreign key constraint.*group/i.test(error.message)) {
      return { ok: false, error: friendlyVerifyError(error.message) };
    } else if (/group_id|role can only be changed|protect_profile/i.test(error.message)) {
      return {
        ok: false,
        error:
          "공동체 확인 RPC가 필요해요. supabase/migrations/20261213_community_verify_rpc.sql 을 적용해 주세요.",
      };
    } else {
      return { ok: false, error: friendlyVerifyError(error.message) };
    }
  }

  const refreshed = await fetchProfile(input.userId);
  if (!refreshed.ok) return refreshed;
  if (!refreshed.data) {
    return {
      ok: true,
      data: mockVerifiedProfile(
        { ...input, legalName },
        patch.updated_at ?? new Date().toISOString(),
      ),
    };
  }
  return {
    ok: true,
    data: {
      ...refreshed.data,
      community_status: mapCommunityStatus(
        refreshed.data.community_status ?? "verified",
      ),
      legal_name: refreshed.data.legal_name ?? legalName,
      group_id: refreshed.data.group_id ?? input.groupId,
      share_text_layout: parseShareTextLayout(
        refreshed.data.share_text_layout,
      ),
    },
  };
}

/** Manual exception path when roster match fails — pending admin review. */
export async function submitCommunityException(
  userId: string,
  legalName: string,
  note: string,
): Promise<ProfileRepoResult<ProfileRow>> {
  const name = legalName.trim();
  if (!name) return { ok: false, error: "본명을 입력해 주세요." };

  const sb = getSupabaseBrowser();
  if (!sb) {
    return {
      ok: true,
      data: mockExceptionProfile(
        userId,
        name,
        note,
        new Date().toISOString(),
      ),
    };
  }

  const rpc = await sb.rpc("submit_community_exception", {
    p_legal_name: name,
    p_note: note.trim() || null,
  });
  if (!rpc.error && rpc.data) {
    return {
      ok: true,
      data: normalizeRpcProfile(rpc.data as ProfileRow, {
        legal_name: name,
        community_status: "exception",
      }),
    };
  }
  if (
    rpc.error &&
    !/submit_community_exception|42883|PGRST202/i.test(rpc.error.message)
  ) {
    return { ok: false, error: rpc.error.message };
  }

  const { error } = await sb
    .from("profiles")
    .update({
      legal_name: name,
      community_status: "exception",
      // Park note in display until admin tooling exists (no secrets).
      display_name:
        note.trim().length > 0
          ? `${name} · 확인요청`
          : name,
      updated_at: new Date().toISOString(),
    })
    .eq("id", userId);

  if (error) {
    if (/legal_name|community_status|42703|PGRST204/i.test(error.message)) {
      return {
        ok: false,
        error:
          "본명·예외 컬럼이 아직 DB에 없어요. supabase/migrations/20261117_kakao_community_verify.sql 을 적용해 주세요.",
      };
    }
    return { ok: false, error: error.message };
  }

  const refreshed = await fetchProfile(userId);
  if (!refreshed.ok) return refreshed;
  if (!refreshed.data) {
    return { ok: false, error: "예외 신청 후 프로필을 읽지 못했어요." };
  }
  return { ok: true, data: refreshed.data };
}

export function isCommunityVerified(profile: ProfileRow | null | undefined): boolean {
  if (!profile) return false;
  if (profile.community_status === "verified") return true;
  // Pre-migration fallback: group_id set implies verified.
  if (!profile.community_status && profile.group_id) return true;
  return false;
}

/**
 * Admin: all verified 본명 values (for roster join / 가입 여부).
 * Requires admin SELECT (profiles_select_admin).
 */
export async function fetchVerifiedLegalNames(): Promise<
  ProfileRepoResult<string[]>
> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { data, error } = await sb
    .from("profiles")
    .select("legal_name")
    .eq("community_status", "verified")
    .not("legal_name", "is", null);

  if (error) {
    if (/legal_name|community_status|42703|PGRST204/i.test(error.message)) {
      return {
        ok: false,
        error:
          "본명·상태 컬럼이 없어요. 20261117_kakao_community_verify.sql 을 적용해 주세요.",
      };
    }
    return { ok: false, error: error.message };
  }

  const names = (data ?? [])
    .map((row) => (row.legal_name ?? "").trim())
    .filter(Boolean);
  return { ok: true, data: Array.from(new Set(names)) };
}

/**
 * Admin queue: 새가족 (verified, no 순) + 미배정/예외 (exception, usually no 순).
 * Requires admin SELECT (profiles_select_admin).
 */
export async function fetchPlacementQueueProfiles(): Promise<
  ProfileRepoResult<ProfileRow[]>
> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { data, error } = await sb
    .from("profiles")
    .select(
      "id, display_name, group_id, role, avatar_url, legal_name, community_status, created_at, updated_at",
    )
    .is("group_id", null)
    .or("community_status.eq.verified,community_status.eq.exception")
    .order("updated_at", { ascending: false });

  if (error) {
    if (/legal_name|community_status|42703|PGRST204/i.test(error.message)) {
      return {
        ok: false,
        error:
          "본명·상태 컬럼이 없어요. 20261117_kakao_community_verify.sql 을 적용해 주세요.",
      };
    }
    return { ok: false, error: error.message };
  }

  return { ok: true, data: (data ?? []) as ProfileRow[] };
}

/**
 * Admin: assign 미배정/새가족 to a real 순.
 * Sets group_id, role=member, community_status=verified.
 */
export async function adminAssignProfileToGroup(
  userId: string,
  groupId: string,
): Promise<ProfileRepoResult<ProfileRow>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };
  if (!groupId.trim()) {
    return { ok: false, error: "배정할 순을 선택해 주세요." };
  }

  const { error } = await sb
    .from("profiles")
    .update({
      group_id: groupId,
      role: "member",
      community_status: "verified",
      updated_at: new Date().toISOString(),
    })
    .eq("id", userId);

  if (error) return { ok: false, error: error.message };

  const refreshed = await fetchProfile(userId);
  if (!refreshed.ok) return refreshed;
  if (!refreshed.data) {
    return { ok: false, error: "배정 후 프로필을 읽지 못했어요." };
  }
  return { ok: true, data: refreshed.data };
}
