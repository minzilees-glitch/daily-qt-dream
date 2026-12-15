import type { QtCompletion, QtEntry, QtEntryFields } from "@/types";
import { earnsLightFromCreatedAt } from "@/lib/dates";
import { getAuthSession } from "@/lib/supabase/auth";
import { getSupabaseBrowser, isSupabaseConfigured } from "@/lib/supabase/client";

export type QtRepoResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

/** Whether presence rows cover the whole 순 (RPC) or own rows only (legacy anon). */
export type QtPresenceScope = "group" | "own";

const ENTRY_SELECT_FULL =
  "user_id, entry_date, meditation, verse, decision_obedience, prayer, created_at, updated_at" as const;
const ENTRY_SELECT_LEGACY =
  "user_id, entry_date, meditation, verse, prayer, created_at, updated_at" as const;

/**
 * Prod may lag migration `20261104_qt_decision_obedience.sql`.
 * Cache the working shape after the first successful probe so we do not
 * keep failing SELECT/UPSERT with PGRST204 / missing-column errors.
 */
type QtSchemaMode = "full" | "legacy";
let qtSchemaMode: QtSchemaMode | null = null;

function isMissingDecisionObedienceError(error: {
  message?: string;
  code?: string;
}): boolean {
  return (
    /decision_obedience/i.test(error.message ?? "") ||
    error.code === "PGRST204" ||
    error.code === "42703"
  );
}

type EntryRow = {
  user_id: string;
  entry_date: string;
  meditation: string;
  verse: string;
  decision_obedience?: string | null;
  prayer: string;
  created_at?: string | null;
  updated_at: string;
};

function mapEntry(row: EntryRow): QtEntry {
  return {
    userId: row.user_id,
    date: row.entry_date,
    meditation: row.meditation ?? "",
    verse: row.verse ?? "",
    decisionObedience: row.decision_obedience ?? "",
    prayer: row.prayer ?? "",
    updatedAt: row.updated_at,
    ...(row.created_at ? { createdAt: row.created_at } : {}),
  };
}

type PresenceRow = {
  user_id: string;
  entry_date: string;
  created_at?: string | null;
  earns_light?: boolean | null;
};

function mapPresenceRows(rows: PresenceRow[]): QtCompletion[] {
  return rows.map((r) => {
    let earnsLight: boolean | undefined;
    if (typeof r.earns_light === "boolean") {
      earnsLight = r.earns_light;
    } else {
      const fromCreated = earnsLightFromCreatedAt(r.created_at, r.entry_date);
      if (fromCreated !== null) earnsLight = fromCreated;
    }
    return {
      userId: r.user_id,
      date: r.entry_date,
      completed: true,
      ...(typeof earnsLight === "boolean" ? { earnsLight } : {}),
    };
  });
}

/** Full QT text for one user (owner). */
export async function fetchUserQtEntries(
  userId: string,
): Promise<QtRepoResult<QtEntry[]>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const selectFull = () =>
    sb
      .from("qt_entries")
      .select(ENTRY_SELECT_FULL)
      .eq("user_id", userId)
      .order("entry_date", { ascending: false });

  const selectLegacy = () =>
    sb
      .from("qt_entries")
      .select(ENTRY_SELECT_LEGACY)
      .eq("user_id", userId)
      .order("entry_date", { ascending: false });

  if (qtSchemaMode === "legacy") {
    const cached = await selectLegacy();
    if (cached.error) return { ok: false, error: cached.error.message };
    return {
      ok: true,
      data: (cached.data ?? []).map((row) => mapEntry(row as EntryRow)),
    };
  }

  if (qtSchemaMode === "full") {
    const cached = await selectFull();
    if (cached.error) return { ok: false, error: cached.error.message };
    return {
      ok: true,
      data: (cached.data ?? []).map((row) => mapEntry(row as EntryRow)),
    };
  }

  const first = await selectFull();
  if (!first.error) {
    qtSchemaMode = "full";
    return {
      ok: true,
      data: (first.data ?? []).map((row) => mapEntry(row as EntryRow)),
    };
  }

  if (!isMissingDecisionObedienceError(first.error)) {
    return { ok: false, error: first.error.message };
  }

  const second = await selectLegacy();
  if (second.error) return { ok: false, error: second.error.message };
  qtSchemaMode = "legacy";
  return {
    ok: true,
    data: (second.data ?? []).map((row) => mapEntry(row as EntryRow)),
  };
}

/**
 * Presence rows for light counts (no QT journal text).
 * Prefers SECURITY DEFINER RPC `get_qt_presence` (same-group / admin).
 * Falls back to presence view, then user_id+entry_date select (own rows under RLS).
 */
export async function fetchQtPresence(): Promise<
  QtRepoResult<QtCompletion[]> & { scope?: QtPresenceScope }
> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const viaRpc = await sb.rpc("get_qt_presence");
  if (!viaRpc.error) {
    return {
      ok: true,
      scope: "group",
      data: mapPresenceRows((viaRpc.data ?? []) as PresenceRow[]),
    };
  }

  const session = await getAuthSession();
  const rpcError = viaRpc.error.message;

  /**
   * Hardened RLS: only own rows from direct SELECT — never label that as group scope.
   * When `get_qt_presence` is missing/failing, still return own rows so the signed-in
   * user's lights never disappear (prod regression after #96 returned ok:false → []).
   */
  if (session?.user) {
    const ownId = session.user.id;
    const viaTable = await sb
      .from("qt_entries")
      .select("user_id, entry_date, created_at")
      .eq("user_id", ownId);

    if (!viaTable.error) {
      return {
        ok: true,
        scope: "own",
        data: mapPresenceRows((viaTable.data ?? []) as PresenceRow[]),
      };
    }

    const viaView = await sb
      .from("qt_entry_presence")
      .select("user_id, entry_date, created_at, earns_light")
      .eq("user_id", ownId);

    if (!viaView.error) {
      return {
        ok: true,
        scope: "own",
        data: mapPresenceRows((viaView.data ?? []) as PresenceRow[]),
      };
    }

    // Older view without earns_light / created_at — degrade gracefully.
    const viaViewLegacy = await sb
      .from("qt_entry_presence")
      .select("user_id, entry_date")
      .eq("user_id", ownId);
    if (!viaViewLegacy.error) {
      return {
        ok: true,
        scope: "own",
        data: mapPresenceRows((viaViewLegacy.data ?? []) as PresenceRow[]),
      };
    }

    return {
      ok: false,
      error: rpcError || viaTable.error.message,
    };
  }

  const viaView = await sb
    .from("qt_entry_presence")
    .select("user_id, entry_date, created_at, earns_light");

  if (!viaView.error) {
    return {
      ok: true,
      scope: "own",
      data: mapPresenceRows((viaView.data ?? []) as PresenceRow[]),
    };
  }

  const viaViewLegacy = await sb
    .from("qt_entry_presence")
    .select("user_id, entry_date");
  if (!viaViewLegacy.error) {
    return {
      ok: true,
      scope: "own",
      data: mapPresenceRows((viaViewLegacy.data ?? []) as PresenceRow[]),
    };
  }

  const viaTable = await sb
    .from("qt_entries")
    .select("user_id, entry_date, created_at");

  if (viaTable.error) {
    return {
      ok: false,
      error: viaRpc.error.message || viaTable.error.message,
    };
  }
  return {
    ok: true,
    scope: "own",
    data: mapPresenceRows((viaTable.data ?? []) as PresenceRow[]),
  };
}

/** Per-순 light totals for the ranking tab (SECURITY DEFINER RPC). */
export type RankingGroupStatRow = {
  groupId: string;
  lights: number;
  memberCount: number;
};

export async function fetchRankingGroupStats(
  from: string,
  to: string,
): Promise<QtRepoResult<RankingGroupStatRow[]>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { data, error } = await sb.rpc("get_ranking_group_stats", {
    p_from: from,
    p_to: to,
  });

  if (error) return { ok: false, error: error.message };

  type RpcRow = {
    group_id: string;
    lights: number | string;
    member_count: number | string;
  };

  return {
    ok: true,
    data: ((data ?? []) as RpcRow[]).map((r) => ({
      groupId: r.group_id,
      lights: Number(r.lights) || 0,
      memberCount: Number(r.member_count) || 0,
    })),
  };
}

type FullUpsertRow = {
  user_id: string;
  entry_date: string;
  meditation: string;
  verse: string;
  decision_obedience: string;
  prayer: string;
  updated_at: string;
};

export type QtUpsertOptions = {
  /**
   * Last known cloud `updated_at` for this day.
   * - `null`: create — remote row must not exist yet.
   * - `string`: update — remote must still match this timestamp (no newer write).
   * - omit: legacy last-write-wins (avoid for interactive saves).
   */
  baseUpdatedAt?: string | null;
};

export type QtUpsertResult =
  | { ok: true; data: QtEntry }
  | {
      ok: false;
      error: string;
      /** Remote is newer, or row was deleted / created against expectation. */
      conflict?: boolean;
      /** Winning remote row when present; null when remotely deleted. */
      remote?: QtEntry | null;
    };

/** One QT journal row for the owner (or null when missing). */
export async function fetchQtEntry(
  userId: string,
  date: string,
): Promise<QtRepoResult<QtEntry | null>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const selectFull = () =>
    sb
      .from("qt_entries")
      .select(ENTRY_SELECT_FULL)
      .eq("user_id", userId)
      .eq("entry_date", date)
      .maybeSingle();

  const selectLegacy = () =>
    sb
      .from("qt_entries")
      .select(ENTRY_SELECT_LEGACY)
      .eq("user_id", userId)
      .eq("entry_date", date)
      .maybeSingle();

  if (qtSchemaMode === "legacy") {
    const cached = await selectLegacy();
    if (cached.error) return { ok: false, error: cached.error.message };
    return {
      ok: true,
      data: cached.data ? mapEntry(cached.data as EntryRow) : null,
    };
  }

  if (qtSchemaMode === "full") {
    const cached = await selectFull();
    if (cached.error) return { ok: false, error: cached.error.message };
    return {
      ok: true,
      data: cached.data ? mapEntry(cached.data as EntryRow) : null,
    };
  }

  const first = await selectFull();
  if (!first.error) {
    qtSchemaMode = "full";
    return {
      ok: true,
      data: first.data ? mapEntry(first.data as EntryRow) : null,
    };
  }
  if (!isMissingDecisionObedienceError(first.error)) {
    return { ok: false, error: first.error.message };
  }

  const second = await selectLegacy();
  if (second.error) return { ok: false, error: second.error.message };
  qtSchemaMode = "legacy";
  return {
    ok: true,
    data: second.data ? mapEntry(second.data as EntryRow) : null,
  };
}

/**
 * Persist QT text to Postgres `qt_entries` (not Storage).
 * Columns: meditation, verse, decision_obedience, prayer.
 * Falls back to legacy columns when decision_obedience is missing on prod.
 * When `baseUpdatedAt` is passed, refuses to overwrite a newer (or unexpected) remote row.
 */
export async function upsertQtEntry(
  userId: string,
  date: string,
  fields: QtEntryFields,
  opts?: QtUpsertOptions,
): Promise<QtUpsertResult> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  if (opts && "baseUpdatedAt" in opts) {
    const current = await fetchQtEntry(userId, date);
    if (!current.ok) return { ok: false, error: current.error };
    const remote = current.data;
    const base = opts.baseUpdatedAt;

    if (remote) {
      if (base === null) {
        return {
          ok: false,
          conflict: true,
          remote,
          error:
            "다른 기기에서 이미 저장된 기록이 있어요. 최신 내용을 불러왔어요.",
        };
      }
      if (base != null && remote.updatedAt > base) {
        return {
          ok: false,
          conflict: true,
          remote,
          error:
            "다른 기기에서 더 최근에 수정했어요. 최신 내용을 불러왔어요.",
        };
      }
    } else if (base != null) {
      return {
        ok: false,
        conflict: true,
        remote: null,
        error: "다른 기기에서 이 날의 기록을 삭제했어요.",
      };
    }
  }

  const updatedAt = new Date().toISOString();
  const fullRow: FullUpsertRow = {
    user_id: userId,
    entry_date: date,
    meditation: fields.meditation,
    verse: fields.verse,
    decision_obedience: fields.decisionObedience,
    prayer: fields.prayer,
    updated_at: updatedAt,
  };
  const legacyRow = {
    user_id: userId,
    entry_date: date,
    meditation: fields.meditation,
    verse: fields.verse,
    prayer: fields.prayer,
    updated_at: updatedAt,
  };

  const upsertFull = () =>
    sb
      .from("qt_entries")
      .upsert(fullRow, { onConflict: "user_id,entry_date" })
      .select(ENTRY_SELECT_FULL)
      .single();

  const upsertLegacy = () =>
    sb
      .from("qt_entries")
      // Legacy schema without decision_obedience — cast for Typed client.
      .upsert(legacyRow as FullUpsertRow, {
        onConflict: "user_id,entry_date",
      })
      .select(ENTRY_SELECT_LEGACY)
      .single();

  if (qtSchemaMode === "legacy") {
    const cached = await upsertLegacy();
    if (cached.error) return { ok: false, error: cached.error.message };
    return {
      ok: true,
      data: mapEntry({
        ...(cached.data as EntryRow),
        decision_obedience: fields.decisionObedience,
      }),
    };
  }

  // Prefer full schema (cached "full" or first probe).
  const first = await upsertFull();
  if (!first.error) {
    qtSchemaMode = "full";
    return { ok: true, data: mapEntry(first.data as EntryRow) };
  }
  if (!isMissingDecisionObedienceError(first.error)) {
    return { ok: false, error: first.error.message };
  }

  const second = await upsertLegacy();
  if (second.error) return { ok: false, error: second.error.message };
  qtSchemaMode = "legacy";
  return {
    ok: true,
    data: mapEntry({
      ...(second.data as EntryRow),
      decision_obedience: fields.decisionObedience,
    }),
  };
}

export async function deleteQtEntry(
  userId: string,
  date: string,
): Promise<QtRepoResult<null>> {
  const sb = getSupabaseBrowser();
  if (!sb) return { ok: false, error: "Supabase not configured" };

  const { error } = await sb
    .from("qt_entries")
    .delete()
    .eq("user_id", userId)
    .eq("entry_date", date);

  if (error) return { ok: false, error: error.message };
  return { ok: true, data: null };
}

export { isSupabaseConfigured };
