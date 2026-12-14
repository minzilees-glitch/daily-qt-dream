"use client";

import { useEffect, useMemo, useState } from "react";
import { useApp } from "@/lib/app-context";
import { rankingScopeDays } from "@/lib/dates";
import {
  computeGroupRanking,
  computeGroupRankingFromStats,
  groupsEligibleForRanking,
  RANKING_EXCLUDED_GROUP_ID,
  type RankingGroupStat,
} from "@/lib/stats";
import { fetchRankingGroupStats } from "@/lib/supabase/qt-repo";
import type { GroupRankRow } from "@/types";

/**
 * Public 순 ranking used by both `/ranking` and 「우리순 순위」.
 * Same exclusion (김병준 순), sort, and tie rules; prefers cloud RPC when available.
 */
export function usePublicGroupRanking(yearMonth: string): {
  rows: GroupRankRow[];
  ready: boolean;
  rowForGroup: (groupId: string) => GroupRankRow | undefined;
  /** Place label for 우리순 / ranking — excluded 순 always 「-」. */
  rankLabelForGroup: (groupId: string) => string;
} {
  const { groups, users, completions, currentUser, supabaseEnabled } = useApp();
  const [cloudStats, setCloudStats] = useState<RankingGroupStat[] | null>(
    null,
  );
  const [cloudReady, setCloudReady] = useState(!supabaseEnabled);

  useEffect(() => {
    if (!supabaseEnabled) {
      setCloudStats(null);
      setCloudReady(true);
      return;
    }

    let cancelled = false;
    setCloudReady(false);

    const days = rankingScopeDays(yearMonth);
    if (days.length === 0) {
      setCloudStats([]);
      setCloudReady(true);
      return;
    }

    const from = days[0]!;
    const to = days[days.length - 1]!;

    void (async () => {
      const res = await fetchRankingGroupStats(from, to);
      if (cancelled) return;
      setCloudStats(res.ok ? res.data : null);
      setCloudReady(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [supabaseEnabled, yearMonth]);

  const rows = useMemo(() => {
    const myGroupId = currentUser?.groupId;
    if (supabaseEnabled && cloudReady && cloudStats) {
      return computeGroupRankingFromStats(
        groups,
        cloudStats,
        yearMonth,
        myGroupId,
      );
    }
    return computeGroupRanking(
      groupsEligibleForRanking(groups),
      users,
      completions,
      yearMonth,
      myGroupId,
    );
  }, [
    supabaseEnabled,
    cloudReady,
    cloudStats,
    groups,
    users,
    completions,
    yearMonth,
    currentUser?.groupId,
  ]);

  const rowForGroup = (groupId: string) =>
    rows.find((r) => r.groupId === groupId);

  const rankLabelForGroup = (groupId: string) => {
    if (groupId === RANKING_EXCLUDED_GROUP_ID) return "-";
    const row = rowForGroup(groupId);
    if (!row || row.lights <= 0) return "-";
    return `${row.rank}위`;
  };

  return {
    rows,
    ready: !supabaseEnabled || cloudReady,
    rowForGroup,
    rankLabelForGroup,
  };
}
