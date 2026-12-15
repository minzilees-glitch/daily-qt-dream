"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  Group,
  MonthlyAward,
  QtCompletion,
  QtEntry,
  QtEntryFields,
  User,
} from "@/types";
import { getMockData, TEST_USER_ID } from "@/lib/mock-data";
import {
  earnsLightFromCreatedAt,
  isFutureDate,
  resolveEarnsLightOnSave,
} from "@/lib/dates";
import { loadJson, removeKey, saveJson, trySaveJson } from "@/lib/storage";
import {
  entryHasQtContent,
  normalizeEntry,
  trimFields,
  validationMessage,
} from "@/lib/qt-entry";
import {
  blobToDataUrl,
  compressAvatarImage,
  isPrecompressedAvatarJpeg,
} from "@/lib/avatar-image";
import {
  clearAvatar,
  dataUrlToBlob,
  fetchProfileAvatarMap,
  uploadAndSaveAvatar,
} from "@/lib/supabase/avatar-repo";
import {
  parseShareTextLayout,
  type ShareTextLayout,
} from "@/lib/qt-share";
import {
  applyCommunityVerification,
  ensureKakaoProfile,
  fetchAssignedMemberProfiles,
  fetchDisplayName,
  fetchGroupMemberProfiles,
  fetchProfileGroupId,
  isCommunityVerified,
  submitCommunityException,
  updateDisplayName,
  updateProfileGroupId,
  updateShareTextLayout,
  type CommunityStatus,
  type ProfileRow,
} from "@/lib/supabase/profile-repo";
import {
  getAuthSession,
  signOutAuth,
} from "@/lib/supabase/auth";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import {
  deleteQtEntry,
  fetchQtPresence,
  fetchUserQtEntries,
  isSupabaseConfigured,
  upsertQtEntry,
  type QtUpsertResult,
} from "@/lib/supabase/qt-repo";
import type { User as AuthUser } from "@supabase/supabase-js";

interface AppState {
  ready: boolean;
  currentUser: User | null;
  groups: Group[];
  users: User[];
  completions: QtCompletion[];
  reflections: QtEntry[];
  awards: MonthlyAward[];
  /** True when NEXT_PUBLIC_SUPABASE_* is set. */
  supabaseEnabled: boolean;
  /** Kakao community gate: pending | verified | exception */
  communityStatus: CommunityStatus;
  /** After `/auth/callback` — sync session + profile into app state. */
  hydrateFromAuthUser: (
    authUser: AuthUser,
    profile: ProfileRow,
  ) => Promise<void>;
  applyRosterVerification: (input: {
    legalName: string;
    groupId: string | null;
    role: "admin" | "leader" | "member";
  }) => Promise<{ ok: boolean; message: string }>;
  submitVerificationException: (
    legalName: string,
    note: string,
  ) => Promise<{ ok: boolean; message: string }>;
  /**
   * Local mock only (no Supabase): start a pending session so `/verify`
   * can be exercised without Kakao.
   */
  startMockCommunitySignup: () => { ok: boolean; message: string };
  logout: () => Promise<void>;
  /** Save QT entry; marks day complete if valid. */
  saveEntry: (
    date: string,
    fields: QtEntryFields,
  ) => Promise<{ ok: boolean; message: string }>;
  /** Clear entry and uncomplete the day. */
  clearEntry: (date: string) => Promise<{ ok: boolean; message: string }>;
  assignUserGroup: (userId: string, groupId: string) => void;
  /** Admin batch assign — membership is admin-managed only. */
  assignUsersToGroup: (userIds: string[], groupId: string) => void;
  setGroupLeader: (groupId: string, userId: string) => void;
  confirmAward: (yearMonth: string, groupId: string, lights: number) => void;
  /**
   * Save profile photo for the current user.
   * Accepts a compressed JPEG `Blob` (preferred) or a data URL.
   * With Supabase: upload Blob → write `profiles.avatar_url` (public URL only);
   * cloud errors hard-fail. Without Supabase: local data URL only.
   */
  setAvatarUrl: (
    image: Blob | string | null,
  ) => Promise<{ ok: boolean; message: string }>;
  /** Update nickname (profiles.display_name when Supabase is on). */
  setDisplayName: (
    name: string,
  ) => Promise<{ ok: boolean; message: string }>;
  /** Current user's QT share/copy layout (default titled). */
  shareTextLayout: ShareTextLayout;
  /** Persist share/copy layout (profiles.share_text_layout + local fallback). */
  setShareTextLayout: (
    layout: ShareTextLayout,
  ) => Promise<{ ok: boolean; message: string }>;
  isCompleted: (userId: string, date: string) => boolean;
  getReflection: (userId: string, date: string) => QtEntry | undefined;
  getEntry: (userId: string, date: string) => QtEntry | undefined;
  /** Date just marked complete — drives one-shot light ray burst. */
  lastEarnedDate: string | null;
}

const AppContext = createContext<AppState | null>(null);

const SESSION_KEY = "session-user-id";
const OVERRIDES_KEY = "qt-overrides-v2";

interface Overrides {
  /** Used when Supabase env is missing (local fallback). */
  completions: QtCompletion[];
  reflections: QtEntry[];
  userGroupMap: Record<string, string>;
  leaderMap: Record<string, string>;
  awards: MonthlyAward[];
  /**
   * Profile photo keyed by user id.
   * Local-only mode: data URLs. Supabase mode: public Storage URLs only.
   */
  avatarMap: Record<string, string>;
  /** Nickname overrides keyed by user id (profiles.display_name). */
  nameMap?: Record<string, string>;
  /** QT share/copy layout keyed by user id (profiles.share_text_layout). */
  shareTextLayoutMap?: Record<string, ShareTextLayout>;
  /**
   * Completions that do not earn lights (past-date backfills).
   * Keys: `userId|YYYY-MM-DD`. Persists for both local + Supabase saves.
   */
  noLightKeys?: string[];
  /**
   * QT days waiting for a successful cloud upsert.
   * Keys: `userId|YYYY-MM-DD`.
   * `baseUpdatedAt` is the last known cloud timestamp when the edit started
   * (`null` = never synced / new row). Prevents delete-resurrection flushes.
   */
  pendingSync?: Record<string, { baseUpdatedAt: string | null }>;
  /**
   * Local-mock auth profile (pending/verified/exception) when Supabase is off.
   * Lets `/verify` survive reload without Kakao.
   */
  mockProfile?: ProfileRow | null;
}

/** Session id for mock-only community signup walkthrough. */
const MOCK_PENDING_USER_ID = "mock-pending-user";

const emptyOverrides = (): Overrides => ({
  completions: [],
  reflections: [],
  userGroupMap: {},
  leaderMap: {},
  awards: [],
  avatarMap: {},
  nameMap: {},
  shareTextLayoutMap: {},
  noLightKeys: [],
  pendingSync: {},
});

function qtOverrideKey(userId: string, date: string): string {
  return `${userId}|${date}`;
}

/**
 * Align local noLightKeys with cloud `created_at` for known rows.
 * Days without `createdAt` (pending local drafts) keep prior sticky flags.
 */
function syncNoLightKeysFromEntries(
  noLightKeys: string[],
  userId: string,
  entries: QtEntry[],
): string[] {
  const cloudEarn = new Map<string, boolean>();
  for (const e of entries) {
    if (e.userId !== userId || !e.createdAt) continue;
    const earns = earnsLightFromCreatedAt(e.createdAt, e.date);
    if (earns !== null) cloudEarn.set(e.date, earns);
  }
  const next = noLightKeys.filter((k) => {
    if (!k.startsWith(`${userId}|`)) return true;
    const date = k.slice(userId.length + 1);
    if (!cloudEarn.has(date)) return true;
    return cloudEarn.get(date) === false;
  });
  for (const [date, earns] of cloudEarn) {
    if (!earns) {
      const key = qtOverrideKey(userId, date);
      if (!next.includes(key)) next.push(key);
    }
  }
  return next;
}

function presenceFromEntry(entry: QtEntry): QtCompletion {
  const fromCreated = earnsLightFromCreatedAt(entry.createdAt, entry.date);
  return {
    userId: entry.userId,
    date: entry.date,
    completed: true,
    ...(typeof fromCreated === "boolean" ? { earnsLight: fromCreated } : {}),
  };
}

/** Drop one user's QT / profile local cache (logout / shared device). */
function stripUserLocalData(overrides: Overrides, userId: string): Overrides {
  const pendingSync = { ...(overrides.pendingSync ?? {}) };
  for (const key of Object.keys(pendingSync)) {
    if (key.startsWith(`${userId}|`)) delete pendingSync[key];
  }
  const nameMap = { ...(overrides.nameMap ?? {}) };
  delete nameMap[userId];
  const avatarMap = { ...(overrides.avatarMap ?? {}) };
  delete avatarMap[userId];
  const shareTextLayoutMap = { ...(overrides.shareTextLayoutMap ?? {}) };
  delete shareTextLayoutMap[userId];
  const userGroupMap = { ...(overrides.userGroupMap ?? {}) };
  delete userGroupMap[userId];
  const mockProfile =
    overrides.mockProfile?.id === userId ? null : overrides.mockProfile ?? null;
  return {
    ...overrides,
    reflections: (overrides.reflections ?? []).filter((r) => r.userId !== userId),
    completions: (overrides.completions ?? []).filter((c) => c.userId !== userId),
    noLightKeys: (overrides.noLightKeys ?? []).filter(
      (k) => !k.startsWith(`${userId}|`),
    ),
    nameMap,
    avatarMap,
    shareTextLayoutMap,
    userGroupMap,
    pendingSync,
    mockProfile,
  };
}

type PendingFlushResult = {
  flushed: QtEntry[];
  prunedDates: string[];
  adopted: QtEntry[];
};

/**
 * Push pending (or legacy newer-than-remote) local QT rows; prune stale mirrors
 * when cloud has no row and the day is not pending (remote delete wins).
 */
async function flushLocalQtToCloud(
  userId: string,
  remoteRows: QtEntry[],
): Promise<PendingFlushResult> {
  const snap = getSnapshot().overrides;
  const pendingSync = { ...(snap.pendingSync ?? {}) };
  const remoteByDate = new Map(remoteRows.map((e) => [e.date, e] as const));
  let reflections = [...(snap.reflections ?? [])];
  let completions = [...(snap.completions ?? [])];
  let noLightKeys = [...(snap.noLightKeys ?? [])];
  const flushed: QtEntry[] = [];
  const prunedDates: string[] = [];
  const adopted: QtEntry[] = [];
  let dirty = false;

  const dropLocalDay = (date: string) => {
    const key = qtOverrideKey(userId, date);
    reflections = reflections.filter(
      (r) => !(r.userId === userId && r.date === date),
    );
    completions = completions.filter(
      (c) => !(c.userId === userId && c.date === date),
    );
    noLightKeys = noLightKeys.filter((k) => k !== key);
    if (pendingSync[key]) {
      delete pendingSync[key];
    }
    prunedDates.push(date);
    dirty = true;
  };

  const replaceLocalDay = (entry: QtEntry) => {
    reflections = [
      ...reflections.filter(
        (r) => !(r.userId === userId && r.date === entry.date),
      ),
      entry,
    ];
    dirty = true;
  };

  const localMine = reflections.filter((r) => r.userId === userId);
  const dates = new Set<string>([
    ...localMine.map((e) => e.date),
    ...Object.keys(pendingSync)
      .filter((k) => k.startsWith(`${userId}|`))
      .map((k) => k.slice(userId.length + 1)),
  ]);

  for (const date of dates) {
    const key = qtOverrideKey(userId, date);
    const entry = reflections.find(
      (r) => r.userId === userId && r.date === date,
    );
    const remote = remoteByDate.get(date);
    const pend = pendingSync[key];

    if (!entry || !entryHasQtContent(entry)) {
      if (pend) {
        delete pendingSync[key];
        dirty = true;
      }
      if (entry && !entryHasQtContent(entry) && !remote) {
        dropLocalDay(date);
      }
      continue;
    }

    // Stale mirror after remote delete: not pending → drop, never resurrect.
    if (!remote && !pend) {
      dropLocalDay(date);
      continue;
    }

    // Legacy unsynced mirror (pre-pendingSync): treat as pending edit on remote.
    let baseUpdatedAt: string | null | undefined = pend?.baseUpdatedAt;
    if (pend == null) {
      if (remote && entry.updatedAt > remote.updatedAt) {
        baseUpdatedAt = remote.updatedAt;
      } else {
        continue;
      }
    }

    const fields = {
      meditation: entry.meditation,
      verse: entry.verse,
      decisionObedience: entry.decisionObedience,
      prayer: entry.prayer,
    };
    let res: QtUpsertResult;
    try {
      res = await upsertQtEntry(userId, date, fields, { baseUpdatedAt });
    } catch {
      // Keep pending for online retry.
      if (!pend && baseUpdatedAt !== undefined) {
        pendingSync[key] = { baseUpdatedAt: baseUpdatedAt ?? null };
        dirty = true;
      }
      continue;
    }

    if (res.ok) {
      flushed.push(res.data);
      replaceLocalDay(res.data);
      if (pendingSync[key]) {
        delete pendingSync[key];
        dirty = true;
      }
      continue;
    }

    if (res.conflict) {
      if (res.remote) {
        adopted.push(res.remote);
        replaceLocalDay(res.remote);
      } else {
        dropLocalDay(date);
      }
      if (pendingSync[key]) {
        delete pendingSync[key];
        dirty = true;
      }
      continue;
    }

    // Soft cloud failure — ensure pending so online / next hydrate retries.
    if (!pend) {
      pendingSync[key] = { baseUpdatedAt: baseUpdatedAt ?? null };
      dirty = true;
    }
  }

  if (dirty || flushed.length > 0 || adopted.length > 0) {
    noLightKeys = syncNoLightKeysFromEntries(noLightKeys, userId, [
      ...flushed,
      ...adopted,
    ]);
    writeOverrides({
      ...getSnapshot().overrides,
      reflections,
      completions,
      noLightKeys,
      pendingSync,
    });
  }

  return { flushed, prunedDates, adopted };
}

type StoreSnapshot = {
  sessionUserId: string | null;
  overrides: Overrides;
  version: number;
};

const SERVER_SNAP: StoreSnapshot = {
  sessionUserId: null,
  overrides: emptyOverrides(),
  version: 0,
};

let clientSnap: StoreSnapshot = SERVER_SNAP;
let version = 0;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

/**
 * Seed roster ids (`u-001`…) must keep legal names from mock data.
 * Drop leftover local nickname overrides (e.g. personal nick 「밍밍이」 on u-001).
 */
function scrubSeedNameOverrides(overrides: Overrides): Overrides {
  const nameMap = overrides.nameMap;
  if (!nameMap) return overrides;
  let changed = false;
  const next: Record<string, string> = { ...nameMap };
  for (const id of Object.keys(next)) {
    if (/^u-\d+$/.test(id)) {
      delete next[id];
      changed = true;
    }
  }
  if (!changed) return overrides;
  return { ...overrides, nameMap: next };
}

function readFresh(): StoreSnapshot {
  version += 1;
  const loaded = loadJson<Overrides>(OVERRIDES_KEY, emptyOverrides());
  const raw = scrubSeedNameOverrides(loaded);
  // Persist scrub so personal nick on seed ids (e.g. 밍밍이 → u-001) does not return.
  if (raw !== loaded) {
    trySaveJson(OVERRIDES_KEY, raw);
  }
  clientSnap = {
    sessionUserId: loadJson<string | null>(SESSION_KEY, null),
    overrides: {
      ...raw,
      reflections: (raw.reflections ?? []).map((r) =>
        normalizeEntry(r as QtEntry & { content?: string }),
      ),
    },
    version,
  };
  return clientSnap;
}

function getSnapshot(): StoreSnapshot {
  return clientSnap;
}

function getServerSnapshot(): StoreSnapshot {
  return SERVER_SNAP;
}

function subscribe(listener: () => void) {
  if (clientSnap === SERVER_SNAP) {
    readFresh();
  }
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key.startsWith("daily-qt:")) {
      readFresh();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function writeSession(id: string | null) {
  if (id) saveJson(SESSION_KEY, id);
  else removeKey(SESSION_KEY);
  readFresh();
  emit();
}

/** Drop base64 data-URL avatars — they blow mobile localStorage quotas. */
function stripDataUrlAvatars(
  map: Record<string, string> | undefined,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [id, url] of Object.entries(map ?? {})) {
    if (url && !url.startsWith("data:")) next[id] = url;
  }
  return next;
}

function writeOverrides(next: Overrides) {
  const persisted = trySaveJson(OVERRIDES_KEY, next);
  if (persisted) {
    readFresh();
  } else {
    // Keep in-memory state even when localStorage quota blocks (large avatars).
    version += 1;
    clientSnap = {
      sessionUserId: clientSnap.sessionUserId,
      overrides: {
        ...next,
        reflections: (next.reflections ?? []).map((r) =>
          normalizeEntry(r as QtEntry & { content?: string }),
        ),
      },
      version,
    };
  }
  emit();
  return persisted;
}

const READY_TRUE = true;
const READY_FALSE = false;

function subscribeReady() {
  return () => {};
}
function getReadySnapshot() {
  return READY_TRUE;
}
function getReadyServerSnapshot() {
  return READY_FALSE;
}

type RemoteQt = {
  /** Full entries for the logged-in user. */
  myEntries: QtEntry[];
  /** Presence for light counts (all users that have rows in Supabase). */
  presence: QtCompletion[];
  /** True when `get_qt_presence` succeeded (same-group / admin scope). */
  groupPresence: boolean;
  loadedFor: string | null;
};

const EMPTY_REMOTE: RemoteQt = {
  myEntries: [],
  presence: [],
  groupPresence: false,
  loadedFor: null,
};

function mapStatus(profile: ProfileRow | null | undefined): CommunityStatus {
  if (!profile) return "pending";
  if (profile.community_status === "verified") return "verified";
  if (profile.community_status === "exception") return "exception";
  if (!profile.community_status && profile.group_id) return "verified";
  return "pending";
}

function profileToUser(profile: ProfileRow, leaderMap: Record<string, string>): User {
  const groupId = profile.group_id ?? "";
  const role = profile.role;
  return {
    id: profile.id,
    name: profile.display_name || profile.legal_name || "드림",
    groupId,
    isAdmin: role === "admin",
    isLeader: role === "leader" || leaderMap[groupId] === profile.id,
    avatarUrl: profile.avatar_url,
  };
}

const PROTOTYPE_SEED_ID = /^u-\d+$/;

function isKakaoProfileId(id: string): boolean {
  return id.includes("-") && !PROTOTYPE_SEED_ID.test(id);
}

function userFromCloudProfile(
  profile: ProfileRow,
  leaderMap: Record<string, string>,
  overrides: Overrides,
  remoteAvatars: Record<string, string>,
  baseGroups: Group[],
): User {
  const user = profileToUser(profile, leaderMap);
  const groupId = overrides.userGroupMap[profile.id] ?? user.groupId;
  const name = overrides.nameMap?.[profile.id]?.trim() || user.name;
  const avatarUrl =
    overrides.avatarMap?.[profile.id] ??
    remoteAvatars[profile.id] ??
    user.avatarUrl ??
    null;
  const isLeader =
    (overrides.leaderMap[groupId] ??
      baseGroups.find((g) => g.id === groupId)?.leaderId) === profile.id ||
    user.isLeader;
  return {
    ...user,
    name,
    groupId,
    isLeader,
    avatarUrl: avatarUrl ?? null,
    isAdmin: profile.role === "admin" || user.isAdmin,
  };
}

export function AppProvider({ children }: { children: ReactNode }) {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const clientReady = useSyncExternalStore(
    subscribeReady,
    getReadySnapshot,
    getReadyServerSnapshot,
  );

  const sessionUserId = snap.sessionUserId;
  const overrides = snap.overrides;
  const base = useMemo(() => getMockData(), []);
  const supabaseEnabled = isSupabaseConfigured();

  const [remoteQt, setRemoteQt] = useState<RemoteQt>(EMPTY_REMOTE);
  const [remoteAvatars, setRemoteAvatars] = useState<Record<string, string>>(
    {},
  );
  const [lastEarnedDate, setLastEarnedDate] = useState<string | null>(null);
  const [remoteTick, setRemoteTick] = useState(0);
  const [authBootstrapped, setAuthBootstrapped] = useState(!supabaseEnabled);
  const [authProfile, setAuthProfile] = useState<ProfileRow | null>(null);
  /**
   * Cloud roster from Postgres (replaces mock u-00N for light totals).
   * Members: same 순. Admins: all assigned 순 (for 「유저별 빛」).
   */
  const [remoteGroupRoster, setRemoteGroupRoster] = useState<ProfileRow[]>([]);
  const [communityStatus, setCommunityStatus] =
    useState<CommunityStatus>("pending");

  /** Bootstrap Kakao / Supabase session on load (replaces local test login). */
  useEffect(() => {
    if (!supabaseEnabled) {
      // Local mock (no NEXT_PUBLIC_SUPABASE_*):
      // - Seed roster ids (u-00N) are already community members → verified.
      // - Persisted mockProfile (가입 체험) restores pending/verified/exception.
      const sid = getSnapshot().sessionUserId;
      const mockProfile = getSnapshot().overrides.mockProfile ?? null;
      if (sid && PROTOTYPE_SEED_ID.test(sid)) {
        setCommunityStatus("verified");
      } else if (sid && mockProfile?.id === sid) {
        setAuthProfile(mockProfile);
        setCommunityStatus(
          isCommunityVerified(mockProfile)
            ? "verified"
            : mapStatus(mockProfile),
        );
      } else {
        setCommunityStatus("pending");
      }
      setAuthBootstrapped(true);
      return;
    }
    let cancelled = false;
    const sb = getSupabaseBrowser();
    if (!sb) {
      setAuthBootstrapped(true);
      return;
    }

    const applySession = async (authUser: AuthUser | null) => {
      if (cancelled) return;
      if (!authUser) {
        writeSession(null);
        setAuthProfile(null);
        setCommunityStatus("pending");
        return;
      }
      const ensured = await ensureKakaoProfile(authUser);
      if (cancelled) return;
      if (!ensured.ok) {
        writeSession(authUser.id);
        setAuthProfile(null);
        setCommunityStatus("pending");
        return;
      }
      writeSession(authUser.id);
      setAuthProfile(ensured.data);
      setCommunityStatus(
        isCommunityVerified(ensured.data) ? "verified" : mapStatus(ensured.data),
      );
      // Hydrate nickname / avatar / group into local overrides.
      const nameMap = { ...(getSnapshot().overrides.nameMap ?? {}) };
      if (ensured.data.display_name?.trim()) {
        nameMap[authUser.id] = ensured.data.display_name.trim();
      }
      const avatarMap = { ...(getSnapshot().overrides.avatarMap ?? {}) };
      if (ensured.data.avatar_url) {
        avatarMap[authUser.id] = ensured.data.avatar_url;
      }
      const userGroupMap = {
        ...(getSnapshot().overrides.userGroupMap ?? {}),
      };
      if (ensured.data.group_id) {
        userGroupMap[authUser.id] = ensured.data.group_id;
      }
      writeOverrides({
        ...getSnapshot().overrides,
        nameMap,
        avatarMap: stripDataUrlAvatars(avatarMap),
        userGroupMap,
      });
    };

    (async () => {
      const session = await getAuthSession();
      await applySession(session?.user ?? null);
      if (!cancelled) setAuthBootstrapped(true);
    })();

    const { data: sub } = sb.auth.onAuthStateChange((_event, session) => {
      void applySession(session?.user ?? null);
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [supabaseEnabled]);

  useEffect(() => {
    if (!supabaseEnabled || !sessionUserId) return;
    let cancelled = false;
    (async () => {
      const [mine, presence, avatars] = await Promise.all([
        fetchUserQtEntries(sessionUserId),
        fetchQtPresence(),
        fetchProfileAvatarMap(),
      ]);
      if (cancelled) return;
      // Keep optimistic rows if fetch fails or returns older data (home save race).
      // Only mark remote hydrate ready (loadedFor) when the owner QT fetch succeeds —
      // a failed select must not look like "cloud returned []" and wipe journals.
      setRemoteQt((prev) => {
        const sameUser = prev.loadedFor === sessionUserId;
        const groupPresence =
          presence.ok && presence.scope === "group";
        if (!mine.ok) {
          return {
            myEntries: sameUser ? prev.myEntries : [],
            presence: presence.ok
              ? presence.data
              : sameUser
                ? prev.presence
                : [],
            groupPresence: groupPresence
              ? true
              : sameUser
                ? prev.groupPresence
                : false,
            // Leave loadedFor unset so remoteReady stays false; local drafts remain.
            loadedFor: sameUser ? prev.loadedFor : null,
          };
        }
        let myEntries = mine.data;
        if (sameUser && prev.myEntries.length > 0) {
          const map = new Map<string, (typeof mine.data)[number]>();
          for (const e of mine.data) map.set(`${e.userId}|${e.date}`, e);
          for (const e of prev.myEntries) {
            const k = `${e.userId}|${e.date}`;
            const remote = map.get(k);
            if (!remote || e.updatedAt > remote.updatedAt) map.set(k, e);
          }
          myEntries = [...map.values()];
        }
        const presenceRows = presence.ok
          ? presence.data
          : sameUser
            ? prev.presence
            : mine.data
                .filter((e) => entryHasQtContent(e))
                .map((e) => presenceFromEntry(e));
        return {
          myEntries,
          presence: presenceRows,
          groupPresence: groupPresence
            ? true
            : sameUser
              ? prev.groupPresence
              : false,
          loadedFor: sessionUserId,
        };
      });
      // Repair local noLightKeys from cloud created_at (fixes next-day edit wipe).
      if (mine.ok) {
        const snap = getSnapshot().overrides;
        const synced = syncNoLightKeysFromEntries(
          snap.noLightKeys ?? [],
          sessionUserId,
          mine.data,
        );
        const prevKeys = snap.noLightKeys ?? [];
        const changed =
          synced.length !== prevKeys.length ||
          synced.some((k) => !prevKeys.includes(k));
        if (changed) {
          writeOverrides({ ...snap, noLightKeys: synced });
        }
      }
      if (avatars.ok) setRemoteAvatars(avatars.data);
      // Supabase mode: never keep data-URL thumbnails in localStorage.
      {
        const cur = getSnapshot().overrides;
        const pruned = stripDataUrlAvatars(cur.avatarMap);
        const before = Object.keys(cur.avatarMap ?? {}).length;
        const after = Object.keys(pruned).length;
        if (before !== after) {
          writeOverrides({ ...cur, avatarMap: pruned });
        }
      }

      // Pending / legacy-newer local → cloud; prune non-pending mirrors when
      // remote row is gone (blocks delete-resurrection across devices).
      if (mine.ok) {
        const sync = await flushLocalQtToCloud(sessionUserId, mine.data);
        if (!cancelled && (sync.flushed.length > 0 || sync.adopted.length > 0)) {
          setRemoteQt((prev) => {
            const map = new Map<string, QtEntry>();
            for (const e of prev.myEntries) {
              map.set(`${e.userId}|${e.date}`, e);
            }
            for (const date of sync.prunedDates) {
              map.delete(`${sessionUserId}|${date}`);
            }
            for (const e of [...sync.flushed, ...sync.adopted]) {
              map.set(`${e.userId}|${e.date}`, e);
            }
            return {
              ...prev,
              myEntries: [...map.values()],
              presence: [
                ...prev.presence.filter(
                  (c) =>
                    !(
                      c.userId === sessionUserId &&
                      sync.prunedDates.includes(c.date)
                    ),
                ),
                ...[...sync.flushed, ...sync.adopted]
                  .filter((e) => entryHasQtContent(e))
                  .map((e) => presenceFromEntry(e)),
              ],
              loadedFor: sessionUserId,
            };
          });
        } else if (!cancelled && sync.prunedDates.length > 0) {
          setRemoteQt((prev) => ({
            ...prev,
            myEntries: prev.myEntries.filter(
              (e) =>
                !(
                  e.userId === sessionUserId &&
                  sync.prunedDates.includes(e.date)
                ),
            ),
            presence: prev.presence.filter(
              (c) =>
                !(
                  c.userId === sessionUserId &&
                  sync.prunedDates.includes(c.date)
                ),
            ),
            loadedFor: sessionUserId,
          }));
        }
      }

      const display = await fetchDisplayName(sessionUserId);
      if (!cancelled && display.ok && display.data) {
        const nameMap = { ...(getSnapshot().overrides.nameMap ?? {}) };
        // Prefer local override if user already edited this session.
        if (!nameMap[sessionUserId]) {
          nameMap[sessionUserId] = display.data;
          writeOverrides({ ...getSnapshot().overrides, nameMap });
        }
      }

      // DQ-693 scaffold: hydrate 순 from profiles.group_id (roster file still pending).
      // Admins need every 순's Kakao UUIDs so 「유저별 빛」 can count all users
      // (get_qt_presence already returns all rows when public.is_admin()).
      const group = await fetchProfileGroupId(sessionUserId);
      if (!cancelled && group.ok && group.data) {
        const userGroupMap = {
          ...(getSnapshot().overrides.userGroupMap ?? {}),
        };
        if (!userGroupMap[sessionUserId]) {
          userGroupMap[sessionUserId] = group.data;
          writeOverrides({ ...getSnapshot().overrides, userGroupMap });
        }
      }

      let rosterOk = false;
      if (authProfile?.role === "admin") {
        const all = await fetchAssignedMemberProfiles();
        if (!cancelled && all.ok) {
          setRemoteGroupRoster(all.data);
          rosterOk = true;
        }
      }
      if (!rosterOk && group.ok && group.data) {
        const roster = await fetchGroupMemberProfiles(group.data);
        if (!cancelled && roster.ok) {
          setRemoteGroupRoster(roster.data);
          rosterOk = true;
        }
      }
      if (!cancelled && !rosterOk) {
        setRemoteGroupRoster([]);
      }
      setRemoteTick((t) => t + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [supabaseEnabled, sessionUserId, authProfile?.role]);

  /** Retry pending cloud upserts when the network returns (no full remount needed). */
  useEffect(() => {
    if (!supabaseEnabled || !sessionUserId) return;
    const onOnline = () => {
      void (async () => {
        const mine = await fetchUserQtEntries(sessionUserId);
        if (!mine.ok) return;
        const sync = await flushLocalQtToCloud(sessionUserId, mine.data);
        if (sync.flushed.length === 0 && sync.adopted.length === 0 && sync.prunedDates.length === 0) {
          return;
        }
        setRemoteQt((prev) => {
          const map = new Map<string, QtEntry>();
          for (const e of prev.myEntries) {
            map.set(`${e.userId}|${e.date}`, e);
          }
          for (const date of sync.prunedDates) {
            map.delete(`${sessionUserId}|${date}`);
          }
          for (const e of [...sync.flushed, ...sync.adopted]) {
            map.set(`${e.userId}|${e.date}`, e);
          }
          return {
            ...prev,
            myEntries: [...map.values()],
            loadedFor: sessionUserId,
          };
        });
        setRemoteTick((t) => t + 1);
      })();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [supabaseEnabled, sessionUserId]);

  const remoteReady =
    supabaseEnabled &&
    !!sessionUserId &&
    remoteQt.loadedFor === sessionUserId;

  const users = useMemo(() => {
    /**
     * Kakao UUID ≠ seed `u-00N`. After verify, injecting the live profile without
     * dropping the seed row for the same legal_name double-counts 우리순
     * (e.g. 김병준 순 6 → 7: seed 「이민지」 + Kakao 「밍밍이」).
     */
    const claimedLegal = authProfile?.legal_name?.trim() || "";
    const seedDoppelgangerIds = new Set<string>();
    if (claimedLegal) {
      for (const u of base.users) {
        if (u.name === claimedLegal) seedDoppelgangerIds.add(u.id);
      }
    }

    const cloudByGroup = new Map<string, ProfileRow[]>();
    for (const p of remoteGroupRoster) {
      if (!p.group_id) continue;
      const list = cloudByGroup.get(p.group_id) ?? [];
      list.push(p);
      cloudByGroup.set(p.group_id, list);
    }

    let mapped: User[] = base.users
      .filter((u) => !seedDoppelgangerIds.has(u.id))
      .map((u) => {
        const groupId = overrides.userGroupMap[u.id] ?? u.groupId;
        const isLeader =
          (overrides.leaderMap[groupId] ??
            base.groups.find((g) => g.id === groupId)?.leaderId) === u.id;
        // Local optimistic / offline → remote profiles.avatar_url → mock
        const avatarUrl =
          overrides.avatarMap?.[u.id] ??
          remoteAvatars[u.id] ??
          u.avatarUrl ??
          null;
        const name = overrides.nameMap?.[u.id]?.trim() || u.name;
        return { ...u, name, groupId, isLeader, avatarUrl };
      });

    // Production: same-순 roster from profiles — drop mock u-00N so lights sum Kakao UUIDs.
    for (const [gid, cloudMembers] of cloudByGroup) {
      if (!cloudMembers.some((p) => isKakaoProfileId(p.id))) continue;
      mapped = mapped.filter(
        (u) => !(u.groupId === gid && PROTOTYPE_SEED_ID.test(u.id)),
      );
      for (const p of cloudMembers) {
        if (mapped.some((u) => u.id === p.id)) continue;
        mapped.push(
          userFromCloudProfile(
            p,
            overrides.leaderMap,
            overrides,
            remoteAvatars,
            base.groups,
          ),
        );
      }
    }

    // Kakao auth user (UUID) is not in mock seed — inject for group / me views.
    if (authProfile && !mapped.some((u) => u.id === authProfile.id)) {
      const injected = profileToUser(authProfile, overrides.leaderMap);
      const groupId =
        overrides.userGroupMap[authProfile.id] ?? injected.groupId;
      const name =
        overrides.nameMap?.[authProfile.id]?.trim() || injected.name;
      const avatarUrl =
        overrides.avatarMap?.[authProfile.id] ??
        remoteAvatars[authProfile.id] ??
        injected.avatarUrl ??
        null;
      const isLeader =
        (overrides.leaderMap[groupId] ??
          base.groups.find((g) => g.id === groupId)?.leaderId) ===
          authProfile.id || injected.isLeader;
      mapped.push({
        ...injected,
        name,
        groupId,
        isLeader,
        avatarUrl,
        isAdmin: authProfile.role === "admin" || injected.isAdmin,
      });
    }

    return mapped;
  }, [
    base,
    overrides.userGroupMap,
    overrides.leaderMap,
    overrides.avatarMap,
    overrides.nameMap,
    remoteAvatars,
    authProfile,
    remoteGroupRoster,
  ]);

  const groups = useMemo(() => {
    return base.groups.map((g) => ({
      ...g,
      leaderId: overrides.leaderMap[g.id] ?? g.leaderId,
    }));
  }, [base.groups, overrides.leaderMap]);

  const completionMap = useMemo(() => {
    const map = new Map<string, boolean>();
    const applySessionPresence = () => {
      const myContentDates = new Set(
        remoteQt.myEntries
          .filter((e) => entryHasQtContent(e))
          .map((e) => e.date),
      );
      for (const r of overrides.reflections) {
        if (r.userId === sessionUserId && entryHasQtContent(r)) {
          myContentDates.add(r.date);
        }
      }
      // Own QT always counts when journal text exists (even if presence/RPC lagged).
      for (const date of myContentDates) {
        map.set(`${sessionUserId}|${date}`, true);
      }
      for (const c of remoteQt.presence) {
        if (c.userId === sessionUserId && !myContentDates.has(c.date)) {
          continue;
        }
        map.set(`${c.userId}|${c.date}`, c.completed);
      }
      for (const c of overrides.completions) {
        if (c.userId === sessionUserId) {
          map.set(`${c.userId}|${c.date}`, c.completed);
        }
      }
    };

    if (supabaseEnabled && sessionUserId && remoteReady) {
      // Cloud path: RPC group presence and/or own-row degrade — never stale mock seed.
      applySessionPresence();
      return map;
    }

    for (const c of base.completions) {
      map.set(`${c.userId}|${c.date}`, c.completed);
    }

    if (supabaseEnabled && sessionUserId) {
      // Logged-in user lights come from qt_entries / presence when hydrated.
      for (const key of [...map.keys()]) {
        if (key.startsWith(`${sessionUserId}|`)) map.delete(key);
      }
      if (remoteReady) {
        applySessionPresence();
      } else {
        // Cloud hydrate failed / still loading — keep local draft completions.
        for (const c of overrides.completions) {
          if (c.userId === sessionUserId) {
            map.set(`${c.userId}|${c.date}`, c.completed);
          }
        }
      }
    } else if (!supabaseEnabled) {
      for (const c of overrides.completions) {
        map.set(`${c.userId}|${c.date}`, c.completed);
      }
    }
    return map;
    // remoteTick forces refresh after optimistic local remote updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    base.completions,
    overrides.completions,
    supabaseEnabled,
    remoteReady,
    remoteQt,
    sessionUserId,
    remoteTick,
  ]);

  const reflectionMap = useMemo(() => {
    const map = new Map<string, QtEntry>();
    for (const r of base.reflections) {
      map.set(`${r.userId}|${r.date}`, normalizeEntry(r));
    }

    if (supabaseEnabled && sessionUserId) {
      // DQ-691: prefer Postgres qt_entries once hydrate succeeds.
      for (const key of [...map.keys()]) {
        if (key.startsWith(`${sessionUserId}|`)) map.delete(key);
      }
      if (remoteReady) {
        for (const r of remoteQt.myEntries) {
          map.set(`${r.userId}|${r.date}`, normalizeEntry(r));
        }
        // Overlay local drafts left after a failed cloud save / partial flush.
        for (const r of overrides.reflections) {
          if (r.userId !== sessionUserId) continue;
          const k = `${r.userId}|${r.date}`;
          const remote = map.get(k);
          if (!remote || r.updatedAt >= remote.updatedAt) {
            map.set(k, normalizeEntry(r));
          }
        }
      } else {
        // Do not treat a failed cloud fetch as empty journals — keep local drafts.
        for (const r of overrides.reflections) {
          if (r.userId === sessionUserId) {
            map.set(`${r.userId}|${r.date}`, normalizeEntry(r));
          }
        }
      }
    } else if (!supabaseEnabled) {
      for (const r of overrides.reflections) {
        map.set(`${r.userId}|${r.date}`, normalizeEntry(r));
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    base.reflections,
    overrides.reflections,
    supabaseEnabled,
    remoteReady,
    remoteQt,
    sessionUserId,
    remoteTick,
  ]);

  const noLightKeySet = useMemo(() => {
    const fromOverrides = new Set(overrides.noLightKeys ?? []);
    // Also honor earnsLight:false stored on local completion rows.
    for (const c of overrides.completions) {
      if (c.completed && c.earnsLight === false) {
        fromOverrides.add(`${c.userId}|${c.date}`);
      }
    }
    return fromOverrides;
  }, [overrides.noLightKeys, overrides.completions]);

  /** Cloud / presence earn flags (first-save). Own local noLightKeys fill gaps. */
  const earnsLightByKey = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const c of remoteQt.presence) {
      if (typeof c.earnsLight === "boolean") {
        map.set(`${c.userId}|${c.date}`, c.earnsLight);
      }
    }
    for (const e of remoteQt.myEntries) {
      const fromCreated = earnsLightFromCreatedAt(e.createdAt, e.date);
      if (fromCreated !== null) {
        map.set(`${e.userId}|${e.date}`, fromCreated);
      }
    }
    for (const key of noLightKeySet) {
      if (!map.has(key)) map.set(key, false);
    }
    for (const c of overrides.completions) {
      const key = `${c.userId}|${c.date}`;
      if (typeof c.earnsLight === "boolean" && !map.has(key)) {
        map.set(key, c.earnsLight);
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    remoteQt.presence,
    remoteQt.myEntries,
    noLightKeySet,
    overrides.completions,
    remoteTick,
  ]);

  const completions = useMemo(() => {
    const list: QtCompletion[] = [];
    for (const [key, completed] of completionMap) {
      const [userId, date] = key.split("|");
      if (!completed || !userId || !date) continue;
      const known = earnsLightByKey.get(key);
      list.push({
        userId,
        date,
        completed: true,
        earnsLight: known !== undefined ? known : !noLightKeySet.has(key),
      });
    }
    return list;
  }, [completionMap, earnsLightByKey, noLightKeySet]);

  const reflections = useMemo(
    () => Array.from(reflectionMap.values()),
    [reflectionMap],
  );

  const awards = useMemo(() => {
    const map = new Map(base.awards.map((a) => [a.yearMonth, a]));
    for (const raw of overrides.awards) {
      const lights =
        typeof (raw as { lights?: number }).lights === "number"
          ? (raw as { lights: number }).lights
          : 0;
      map.set(raw.yearMonth, {
        yearMonth: raw.yearMonth,
        groupId: raw.groupId,
        lights,
        confirmed: raw.confirmed,
      });
    }
    return Array.from(map.values()).sort((a, b) =>
      b.yearMonth.localeCompare(a.yearMonth),
    );
  }, [base.awards, overrides.awards]);

  const currentUser = useMemo(() => {
    if (!sessionUserId) return null;
    return users.find((u) => u.id === sessionUserId) ?? null;
  }, [sessionUserId, users]);

  const hydrateFromAuthUser = useCallback(
    async (authUser: AuthUser, profile: ProfileRow) => {
      writeSession(authUser.id);
      setAuthProfile(profile);
      setCommunityStatus(
        isCommunityVerified(profile) ? "verified" : mapStatus(profile),
      );
      const nameMap = { ...(getSnapshot().overrides.nameMap ?? {}) };
      if (profile.display_name?.trim()) {
        nameMap[authUser.id] = profile.display_name.trim();
      }
      const avatarMap = { ...(getSnapshot().overrides.avatarMap ?? {}) };
      if (profile.avatar_url) {
        avatarMap[authUser.id] = profile.avatar_url;
      }
      const userGroupMap = {
        ...(getSnapshot().overrides.userGroupMap ?? {}),
      };
      if (profile.group_id) {
        userGroupMap[authUser.id] = profile.group_id;
      }
      const shareTextLayoutMap = {
        ...(getSnapshot().overrides.shareTextLayoutMap ?? {}),
        [authUser.id]: parseShareTextLayout(profile.share_text_layout),
      };
      writeOverrides({
        ...getSnapshot().overrides,
        nameMap,
        avatarMap: stripDataUrlAvatars(avatarMap),
        userGroupMap,
        shareTextLayoutMap,
      });
    },
    [],
  );

  const applyRosterVerification = useCallback(
    async (input: {
      legalName: string;
      groupId: string | null;
      role: "admin" | "leader" | "member";
    }) => {
      if (!sessionUserId) {
        return { ok: false, message: "로그인이 필요해요." };
      }
      const res = await applyCommunityVerification({
        userId: sessionUserId,
        legalName: input.legalName,
        groupId: input.groupId,
        role: input.role,
      });
      if (!res.ok) return { ok: false, message: res.error };
      setAuthProfile(res.data);
      setCommunityStatus("verified");
      const snap = getSnapshot().overrides;
      const userGroupMap = {
        ...(snap.userGroupMap ?? {}),
      };
      if (input.groupId) {
        userGroupMap[sessionUserId] = input.groupId;
      } else {
        delete userGroupMap[sessionUserId];
      }
      writeOverrides({
        ...snap,
        userGroupMap,
        // Persist mock gate result so reload keeps verified without Supabase.
        mockProfile: supabaseEnabled ? snap.mockProfile ?? null : res.data,
      });
      return { ok: true, message: "공동체 확인이 완료됐어요." };
    },
    [sessionUserId, supabaseEnabled],
  );

  const submitVerificationException = useCallback(
    async (legalName: string, note: string) => {
      if (!sessionUserId) {
        return { ok: false, message: "로그인이 필요해요." };
      }
      const res = await submitCommunityException(
        sessionUserId,
        legalName,
        note,
      );
      if (!res.ok) return { ok: false, message: res.error };
      setAuthProfile(res.data);
      setCommunityStatus("exception");
      if (!supabaseEnabled) {
        writeOverrides({
          ...getSnapshot().overrides,
          mockProfile: res.data,
        });
      }
      return { ok: true, message: "확인 요청을 남겼어요." };
    },
    [sessionUserId, supabaseEnabled],
  );

  const startMockCommunitySignup = useCallback(() => {
    if (supabaseEnabled) {
      return {
        ok: false,
        message: "Supabase 모드에서는 카카오 로그인을 이용해 주세요.",
      };
    }
    const now = new Date().toISOString();
    const profile: ProfileRow = {
      id: MOCK_PENDING_USER_ID,
      display_name: "체험",
      legal_name: null,
      group_id: null,
      role: "member",
      avatar_url: null,
      community_status: "pending",
      share_text_layout: "titled",
      created_at: now,
      updated_at: now,
    };
    writeSession(MOCK_PENDING_USER_ID);
    setAuthProfile(profile);
    setCommunityStatus("pending");
    writeOverrides({
      ...getSnapshot().overrides,
      mockProfile: profile,
    });
    return { ok: true, message: "공동체 확인 화면으로 이동해요." };
  }, [supabaseEnabled]);

  const logout = useCallback(async () => {
    const uid = getSnapshot().sessionUserId;
    if (supabaseEnabled) {
      await signOutAuth();
    }
    if (uid) {
      writeOverrides(stripUserLocalData(getSnapshot().overrides, uid));
    }
    writeSession(null);
    setAuthProfile(null);
    setCommunityStatus("pending");
    setRemoteGroupRoster([]);
    setRemoteQt(EMPTY_REMOTE);
  }, [supabaseEnabled]);

  const isCompleted = useCallback(
    (userId: string, date: string) =>
      completionMap.get(`${userId}|${date}`) === true,
    [completionMap],
  );

  const getEntry = useCallback(
    (userId: string, date: string) => reflectionMap.get(`${userId}|${date}`),
    [reflectionMap],
  );

  const getReflection = getEntry;

  const notifyEarned = useCallback((date: string) => {
    setLastEarnedDate(date);
    window.setTimeout(() => {
      setLastEarnedDate((cur) => (cur === date ? null : cur));
    }, 1200);
  }, []);

  const saveEntry = useCallback(
    async (date: string, fields: QtEntryFields) => {
      if (!sessionUserId) {
        return { ok: false, message: "로그인이 필요합니다." };
      }
      if (isFutureDate(date)) {
        return { ok: false, message: "미래 날짜에는 저장할 수 없습니다." };
      }
      const key = qtOverrideKey(sessionUserId, date);
      const wasComplete = completionMap.get(key) === true;
      const err = validationMessage(fields);
      if (err) return { ok: false, message: err };

      const trimmed = trimFields(fields);
      const snapForEarn = getSnapshot().overrides;
      const previouslyNoLight =
        (snapForEarn.noLightKeys ?? []).includes(key) ||
        snapForEarn.completions?.some(
          (c) =>
            c.userId === sessionUserId &&
            c.date === date &&
            c.earnsLight === false,
        ) === true;
      const remoteKnownForEarn = remoteQt.myEntries.find(
        (r) => r.userId === sessionUserId && r.date === date,
      );
      const localKnown = (snapForEarn.reflections ?? []).find(
        (r) => r.userId === sessionUserId && r.date === date,
      );
      const cloudCreatedAt =
        remoteKnownForEarn?.createdAt ?? localKnown?.createdAt ?? null;

      // First-save sticky: cloud created_at wins; else keep prior earn; else today===date.
      const earnsLight = resolveEarnsLightOnSave({
        entryDate: date,
        wasComplete,
        previouslyNoLight,
        cloudCreatedAt,
      });

      const entry: QtEntry = {
        userId: sessionUserId,
        date,
        ...trimmed,
        updatedAt: new Date().toISOString(),
        ...(cloudCreatedAt ? { createdAt: cloudCreatedAt } : {}),
      };

      // Only remind on first past-date completion — not on later edits.
      const successMessage =
        !wasComplete && !earnsLight
          ? "지난 큐티를 저장했어요. 빛은 모이지 않아요."
          : "오늘도 주님의 말씀 안에서 살아가시기를 기도합니다";

      /** Always read latest overrides — closure can be stale across await upsert. */
      const persistLocalEntry = (
        cloudEntry?: QtEntry,
        pending?: { baseUpdatedAt: string | null } | "clear",
      ) => {
        const snap = getSnapshot().overrides;
        const saved = cloudEntry ?? entry;
        const resolvedEarn =
          earnsLightFromCreatedAt(saved.createdAt, date) ?? earnsLight;
        const prevNoLight = snap.noLightKeys ?? [];
        const nextNoLight = resolvedEarn
          ? prevNoLight.filter((k) => k !== key)
          : prevNoLight.includes(key)
            ? prevNoLight
            : [...prevNoLight, key];
        const pendingSync = { ...(snap.pendingSync ?? {}) };
        if (pending === "clear") {
          delete pendingSync[key];
        } else if (pending) {
          pendingSync[key] = pending;
        }
        return writeOverrides({
          ...snap,
          reflections: [
            ...(snap.reflections ?? []).filter(
              (r) => !(r.userId === sessionUserId && r.date === date),
            ),
            saved,
          ],
          completions: [
            ...(snap.completions ?? []).filter(
              (c) => !(c.userId === sessionUserId && c.date === date),
            ),
            {
              userId: sessionUserId,
              date,
              completed: true,
              earnsLight: resolvedEarn,
            },
          ],
          noLightKeys: nextNoLight,
          pendingSync,
        });
      };

      if (supabaseEnabled) {
        const snapBefore = getSnapshot().overrides;
        const existingPending = snapBefore.pendingSync?.[key];
        const existingLocal = (snapBefore.reflections ?? []).find(
          (r) => r.userId === sessionUserId && r.date === date,
        );
        const remoteKnown = remoteKnownForEarn;
        // Preserve original base across retries; new rows use null.
        const baseUpdatedAt: string | null =
          existingPending?.baseUpdatedAt !== undefined
            ? existingPending.baseUpdatedAt
            : (remoteKnown?.updatedAt ??
              (existingLocal && entryHasQtContent(existingLocal)
                ? existingLocal.updatedAt
                : null));

        // Local-first: survive tab close before cloud responds.
        const persistedLocal = persistLocalEntry(undefined, {
          baseUpdatedAt,
        });
        setRemoteQt((prev) => {
          const myEntries = [
            ...prev.myEntries.filter(
              (r) => !(r.userId === sessionUserId && r.date === date),
            ),
            entry,
          ];
          const presence = [
            ...prev.presence.filter(
              (c) => !(c.userId === sessionUserId && c.date === date),
            ),
            {
              userId: sessionUserId,
              date,
              completed: true,
              earnsLight,
            },
          ];
          return {
            ...prev,
            myEntries,
            presence,
            loadedFor: sessionUserId,
          };
        });
        setRemoteTick((t) => t + 1);
        if (!wasComplete && earnsLight) notifyEarned(date);

        let res: QtUpsertResult;
        try {
          res = await upsertQtEntry(sessionUserId, date, trimmed, {
            baseUpdatedAt,
          });
        } catch (err) {
          const detail =
            err instanceof Error ? err.message : "네트워크 오류";
          return {
            ok: true,
            message: persistedLocal
              ? `기기에 저장했어요. 클라우드 동기화 대기 중이에요 (${detail}).`
              : `기기에 남기지 못했어요. 네트워크 오류: ${detail}`,
          };
        }

        if (res.ok) {
          persistLocalEntry(res.data, "clear");
          const cloudEarn =
            earnsLightFromCreatedAt(res.data.createdAt, date) ?? earnsLight;
          setRemoteQt((prev) => {
            const myEntries = [
              ...prev.myEntries.filter(
                (r) => !(r.userId === sessionUserId && r.date === date),
              ),
              res.data,
            ];
            return {
              ...prev,
              myEntries,
              presence: [
                ...prev.presence.filter(
                  (c) => !(c.userId === sessionUserId && c.date === date),
                ),
                {
                  userId: sessionUserId,
                  date,
                  completed: true,
                  earnsLight: cloudEarn,
                },
              ],
              loadedFor: sessionUserId,
            };
          });
          setRemoteTick((t) => t + 1);
          if (!persistedLocal) {
            return {
              ok: true,
              message:
                "저장했어요. 이 기기 저장 공간이 부족해 다시 들어오면 클라우드에서 불러와요.",
            };
          }
          // Prefer cloud-resolved toast after first insert (created_at known).
          const cloudMessage =
            !wasComplete && !cloudEarn
              ? "지난 큐티를 저장했어요. 빛은 모이지 않아요."
              : "오늘도 주님의 말씀 안에서 살아가시기를 기도합니다";
          return { ok: true, message: cloudMessage };
        }

        if (res.conflict) {
          if (res.remote) {
            persistLocalEntry(res.remote, "clear");
            setRemoteQt((prev) => ({
              ...prev,
              myEntries: [
                ...prev.myEntries.filter(
                  (r) => !(r.userId === sessionUserId && r.date === date),
                ),
                res.remote!,
              ],
              presence: [
                ...prev.presence.filter(
                  (c) => !(c.userId === sessionUserId && c.date === date),
                ),
                presenceFromEntry(res.remote!),
              ],
              loadedFor: sessionUserId,
            }));
          } else {
            const snap = getSnapshot().overrides;
            const pendingSync = { ...(snap.pendingSync ?? {}) };
            delete pendingSync[key];
            writeOverrides({
              ...snap,
              reflections: (snap.reflections ?? []).filter(
                (r) => !(r.userId === sessionUserId && r.date === date),
              ),
              completions: (snap.completions ?? []).filter(
                (c) => !(c.userId === sessionUserId && c.date === date),
              ),
              noLightKeys: (snap.noLightKeys ?? []).filter((k) => k !== key),
              pendingSync,
            });
            setRemoteQt((prev) => ({
              ...prev,
              myEntries: prev.myEntries.filter(
                (r) => !(r.userId === sessionUserId && r.date === date),
              ),
              presence: prev.presence.filter(
                (c) => !(c.userId === sessionUserId && c.date === date),
              ),
              loadedFor: sessionUserId,
            }));
          }
          setRemoteTick((t) => t + 1);
          return { ok: false, message: res.error };
        }

        return {
          ok: true,
          message: `기기에 저장했어요. 클라우드 동기화 대기 중이에요 (${res.error}).`,
        };
      }

      const persisted = persistLocalEntry();
      if (!persisted) {
        return {
          ok: false,
          message:
            "저장에 실패했어요. 브라우저 저장 공간이 부족할 수 있어요. 프로필 사진을 지운 뒤 다시 시도해 주세요.",
        };
      }
      if (!wasComplete && earnsLight) notifyEarned(date);
      return { ok: true, message: successMessage };
    },
    [
      sessionUserId,
      supabaseEnabled,
      completionMap,
      notifyEarned,
      remoteQt.myEntries,
    ],
  );

  const clearEntry = useCallback(
    async (date: string) => {
      if (!sessionUserId) {
        return { ok: false, message: "로그인이 필요합니다." };
      }
      if (isFutureDate(date)) {
        return { ok: false, message: "미래 날짜는 변경할 수 없습니다." };
      }

      const key = qtOverrideKey(sessionUserId, date);

      const clearLocalDay = (completedFalse: boolean) => {
        const snap = getSnapshot().overrides;
        const pendingSync = { ...(snap.pendingSync ?? {}) };
        delete pendingSync[key];
        writeOverrides({
          ...snap,
          reflections: (snap.reflections ?? []).filter(
            (r) => !(r.userId === sessionUserId && r.date === date),
          ),
          completions: completedFalse
            ? [
                ...(snap.completions ?? []).filter(
                  (c) => !(c.userId === sessionUserId && c.date === date),
                ),
                { userId: sessionUserId, date, completed: false },
              ]
            : (snap.completions ?? []).filter(
                (c) => !(c.userId === sessionUserId && c.date === date),
              ),
          noLightKeys: (snap.noLightKeys ?? []).filter((k) => k !== key),
          pendingSync,
        });
      };

      if (supabaseEnabled) {
        const snapBefore = getSnapshot().overrides;
        const backupEntry = (snapBefore.reflections ?? []).find(
          (r) => r.userId === sessionUserId && r.date === date,
        );
        const backupPending = snapBefore.pendingSync?.[key];
        const backupNoLight = (snapBefore.noLightKeys ?? []).includes(key);

        // Drop pending + local first so a mid-flight hydrate cannot resurrect.
        clearLocalDay(false);
        setRemoteQt((prev) => ({
          ...prev,
          myEntries: prev.myEntries.filter(
            (r) => !(r.userId === sessionUserId && r.date === date),
          ),
          presence: prev.presence.filter(
            (c) => !(c.userId === sessionUserId && c.date === date),
          ),
          loadedFor: sessionUserId,
        }));
        setRemoteTick((t) => t + 1);

        const res = await deleteQtEntry(sessionUserId, date);
        if (!res.ok) {
          // Restore local mirror so a failed delete does not look like success.
          if (backupEntry && entryHasQtContent(backupEntry)) {
            const snap = getSnapshot().overrides;
            const pendingSync = { ...(snap.pendingSync ?? {}) };
            if (backupPending) pendingSync[key] = backupPending;
            const noLightKeys = backupNoLight
              ? (snap.noLightKeys ?? []).includes(key)
                ? (snap.noLightKeys ?? [])
                : [...(snap.noLightKeys ?? []), key]
              : (snap.noLightKeys ?? []).filter((k) => k !== key);
            writeOverrides({
              ...snap,
              reflections: [
                ...(snap.reflections ?? []).filter(
                  (r) => !(r.userId === sessionUserId && r.date === date),
                ),
                backupEntry,
              ],
              completions: [
                ...(snap.completions ?? []).filter(
                  (c) => !(c.userId === sessionUserId && c.date === date),
                ),
                {
                  userId: sessionUserId,
                  date,
                  completed: true,
                  earnsLight: !backupNoLight,
                },
              ],
              noLightKeys,
              pendingSync,
            });
            setRemoteQt((prev) => ({
              ...prev,
              myEntries: [
                ...prev.myEntries.filter(
                  (r) => !(r.userId === sessionUserId && r.date === date),
                ),
                backupEntry,
              ],
              presence: [
                ...prev.presence.filter(
                  (c) => !(c.userId === sessionUserId && c.date === date),
                ),
                {
                  userId: sessionUserId,
                  date,
                  completed: true,
                  earnsLight: !backupNoLight,
                },
              ],
              loadedFor: sessionUserId,
            }));
            setRemoteTick((t) => t + 1);
          }
          return {
            ok: false,
            message: `삭제 실패: ${res.error}`,
          };
        }
        return { ok: true, message: "기록을 지우고 완료를 취소했습니다." };
      }

      clearLocalDay(true);
      return { ok: true, message: "기록을 지우고 완료를 취소했습니다." };
    },
    [sessionUserId, supabaseEnabled],
  );

  const assignUserGroup = useCallback(
    (userId: string, groupId: string) => {
      writeOverrides({
        ...overrides,
        userGroupMap: { ...overrides.userGroupMap, [userId]: groupId },
      });
      // DQ-693 scaffold: profiles.group_id (full roster seed waits for Minzi’s file).
      if (supabaseEnabled) {
        void updateProfileGroupId(userId, groupId);
      }
    },
    [overrides, supabaseEnabled],
  );

  const assignUsersToGroup = useCallback(
    (userIds: string[], groupId: string) => {
      const map = { ...overrides.userGroupMap };
      for (const id of userIds) map[id] = groupId;
      writeOverrides({ ...overrides, userGroupMap: map });
      if (supabaseEnabled) {
        for (const id of userIds) {
          void updateProfileGroupId(id, groupId);
        }
      }
    },
    [overrides, supabaseEnabled],
  );

  const setGroupLeader = useCallback(
    (groupId: string, userId: string) => {
      writeOverrides({
        ...overrides,
        leaderMap: { ...overrides.leaderMap, [groupId]: userId },
      });
    },
    [overrides],
  );

  const confirmAward = useCallback(
    (yearMonth: string, groupId: string, lights: number) => {
      const next = [
        ...overrides.awards.filter((a) => a.yearMonth !== yearMonth),
        { yearMonth, groupId, lights, confirmed: true },
      ];
      writeOverrides({ ...overrides, awards: next });
    },
    [overrides],
  );

  const setAvatarUrl = useCallback(
    async (image: Blob | string | null) => {
      if (!sessionUserId) {
        return { ok: false, message: "로그인이 필요해요." };
      }

      if (!image) {
        if (supabaseEnabled) {
          const res = await clearAvatar(sessionUserId);
          if (!res.ok) {
            return { ok: false, message: res.error };
          }
          setRemoteAvatars((prev) => {
            const next = { ...prev };
            delete next[sessionUserId];
            return next;
          });
        }
        const snap = getSnapshot().overrides;
        const avatarMap = { ...(snap.avatarMap ?? {}) };
        delete avatarMap[sessionUserId];
        writeOverrides({ ...snap, avatarMap });
        return { ok: true, message: "프로필 사진을 삭제했어요." };
      }

      // Prefer an already-compressed JPEG Blob from the picker; otherwise compress.
      // Re-encoding a second time freezes the UI on large phone photos.
      let uploadBlob: Blob | null = null;
      let localDataUrl: string | null = null;
      try {
        if (image instanceof Blob && isPrecompressedAvatarJpeg(image)) {
          uploadBlob = image;
          // Local-only mode needs a data URL; cloud path uploads the Blob as-is.
          if (!supabaseEnabled) {
            localDataUrl = await blobToDataUrl(image);
          }
        } else if (
          image instanceof Blob &&
          image.type.startsWith("image/")
        ) {
          const compressed = await compressAvatarImage(image);
          uploadBlob = compressed.blob;
          localDataUrl = compressed.dataUrl;
        } else if (typeof image === "string") {
          const compressed = await compressAvatarImage(image);
          uploadBlob = compressed.blob;
          localDataUrl = compressed.dataUrl;
        } else {
          return { ok: false, message: "이미지 파일만 업로드할 수 있어요." };
        }
      } catch (err) {
        const detail =
          err instanceof Error ? err.message : "이미지 변환에 실패했어요.";
        return { ok: false, message: detail };
      }

      // Local-only: persist compressed data URL (no Supabase).
      if (!supabaseEnabled) {
        if (!localDataUrl) {
          return { ok: false, message: "이미지 형식을 읽지 못했어요." };
        }
        const snap = getSnapshot().overrides;
        const avatarMap = { ...(snap.avatarMap ?? {}) };
        avatarMap[sessionUserId] = localDataUrl;
        const persisted = writeOverrides({ ...snap, avatarMap });
        if (!persisted) {
          return {
            ok: false,
            message:
              "저장에 실패했어요. 브라우저 저장 공간이 부족할 수 있어요.",
          };
        }
        return { ok: true, message: "저장했어요." };
      }

      // Supabase on: upload Blob first; persist public URL only (never data URL).
      const blob =
        uploadBlob && uploadBlob.type.startsWith("image/")
          ? uploadBlob
          : localDataUrl
            ? dataUrlToBlob(localDataUrl)
            : null;
      if (!blob) {
        return { ok: false, message: "이미지 형식을 읽지 못했어요." };
      }

      let res: Awaited<ReturnType<typeof uploadAndSaveAvatar>>;
      try {
        res = await uploadAndSaveAvatar(sessionUserId, blob);
      } catch (err) {
        const detail =
          err instanceof Error ? err.message : "클라우드 저장에 실패했어요.";
        return { ok: false, message: detail };
      }
      if (!res.ok) {
        return { ok: false, message: res.error };
      }

      const snap = getSnapshot().overrides;
      const avatarMap = stripDataUrlAvatars({
        ...(snap.avatarMap ?? {}),
        [sessionUserId]: res.data,
      });
      writeOverrides({ ...snap, avatarMap });
      setRemoteAvatars((prev) => ({ ...prev, [sessionUserId]: res.data }));
      return { ok: true, message: "프로필 사진을 저장했어요." };
    },
    [sessionUserId, supabaseEnabled],
  );

  const setDisplayName = useCallback(
    async (name: string) => {
      if (!sessionUserId) {
        return { ok: false, message: "로그인이 필요해요." };
      }
      // Seed mock ids (u-001…) always keep roster legal names — scrub would
      // wipe nameMap and make a success toast lie.
      if (PROTOTYPE_SEED_ID.test(sessionUserId)) {
        return {
          ok: false,
          message:
            "데모 계정은 명단 본명을 쓰므로 닉네임을 바꿀 수 없어요.",
        };
      }
      const trimmed = name.trim();
      if (!trimmed) {
        return { ok: false, message: "닉네임을 입력해 주세요." };
      }
      if (trimmed.length > 40) {
        return { ok: false, message: "닉네임은 40자 이내로 입력해 주세요." };
      }

      const snap = getSnapshot().overrides;
      const nameMap = { ...(snap.nameMap ?? {}) };
      nameMap[sessionUserId] = trimmed;
      writeOverrides({ ...snap, nameMap });

      if (!supabaseEnabled) {
        return { ok: true, message: "닉네임을 저장했어요." };
      }

      const res = await updateDisplayName(sessionUserId, trimmed);
      if (!res.ok) {
        return {
          ok: true,
          message: `기기에 저장했어요. 클라우드 동기화 실패: ${res.error}`,
        };
      }
      return { ok: true, message: "닉네임을 저장했어요." };
    },
    [sessionUserId, supabaseEnabled],
  );

  const shareTextLayout = useMemo<ShareTextLayout>(() => {
    if (!sessionUserId) return "titled";
    return parseShareTextLayout(
      overrides.shareTextLayoutMap?.[sessionUserId],
    );
  }, [overrides.shareTextLayoutMap, sessionUserId]);

  const setShareTextLayout = useCallback(
    async (layout: ShareTextLayout) => {
      if (!sessionUserId) {
        return { ok: false, message: "로그인이 필요해요." };
      }
      const next = parseShareTextLayout(layout);
      const snap = getSnapshot().overrides;
      const shareTextLayoutMap = {
        ...(snap.shareTextLayoutMap ?? {}),
        [sessionUserId]: next,
      };
      writeOverrides({ ...snap, shareTextLayoutMap });

      if (!supabaseEnabled) {
        return { ok: true, message: "공유 형식을 저장했어요." };
      }

      const res = await updateShareTextLayout(sessionUserId, next);
      if (!res.ok) {
        return {
          ok: true,
          message: `기기에 저장했어요. 클라우드 동기화 실패: ${res.error}`,
        };
      }
      return { ok: true, message: "공유 형식을 저장했어요." };
    },
    [sessionUserId, supabaseEnabled],
  );

  const value: AppState = {
    ready: clientReady && authBootstrapped,
    currentUser,
    groups,
    users,
    completions,
    reflections,
    awards,
    supabaseEnabled,
    communityStatus,
    hydrateFromAuthUser,
    applyRosterVerification,
    submitVerificationException,
    startMockCommunitySignup,
    logout,
    saveEntry,
    clearEntry,
    assignUserGroup,
    assignUsersToGroup,
    setGroupLeader,
    confirmAward,
    setAvatarUrl,
    setDisplayName,
    shareTextLayout,
    setShareTextLayout,
    isCompleted,
    getReflection,
    getEntry,
    lastEarnedDate,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}

export { TEST_USER_ID };
