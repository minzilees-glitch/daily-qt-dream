"use client";

import { useMemo, useState } from "react";
import { MonthPicker } from "@/components/ui/MonthPicker";
import { DayParticipation } from "@/components/groups/DayParticipation";
import { WeekdayParticipation } from "@/components/groups/WeekdayParticipation";
import { SkyWalkers } from "@/components/groups/SkyWalkers";
import { usePublicGroupRanking } from "@/hooks/usePublicGroupRanking";
import { useSeoulToday } from "@/hooks/useSeoulToday";
import { useApp } from "@/lib/app-context";
import { addMonths, yearMonthOf } from "@/lib/dates";
import {
  buildCompletionSet,
  buildLightSet,
  groupDayParticipation,
  groupMonthStats,
  groupThisWeekWeekdayParticipation,
  RANKING_EXCLUDED_GROUP_ID,
} from "@/lib/stats";

export default function GroupPage() {
  const { currentUser, groups, users, completions } = useApp();
  const today = useSeoulToday();
  const todayYm = yearMonthOf(today);
  // null = follow Seoul today; remount on tab enter clears a stale picked month.
  const [pickedYm, setPickedYm] = useState<string | null>(null);
  const ym = pickedYm ?? todayYm;

  const set = useMemo(() => buildCompletionSet(completions), [completions]);
  const lightSet = useMemo(() => buildLightSet(completions), [completions]);
  // Same rows / place numbers as `/ranking` (excludes 김병준 순).
  const { rowForGroup, rankLabelForGroup } = usePublicGroupRanking(ym);

  const members = useMemo(() => {
    if (!currentUser) return [];
    return users
      .filter((u) => u.groupId === currentUser.groupId)
      .sort((a, b) => {
        if (a.isLeader !== b.isLeader) return a.isLeader ? -1 : 1;
        return a.name.localeCompare(b.name, "ko");
      });
  }, [users, currentUser]);

  if (!currentUser) return null;

  const group = groups.find((g) => g.id === currentUser.groupId);
  const publicRow = rowForGroup(currentUser.groupId);
  // Excluded 순 still shows own lights on 우리순; not in public ranking rows.
  const ownStats =
    currentUser.groupId === RANKING_EXCLUDED_GROUP_ID
      ? groupMonthStats(
          currentUser.groupId,
          users,
          ym,
          set,
          lightSet,
        )
      : null;
  const memberCount = publicRow?.memberCount ?? ownStats?.memberCount ?? 0;
  const lights = publicRow?.lights ?? ownStats?.lights ?? 0;
  const dayPart = groupDayParticipation(
    currentUser.groupId,
    users,
    ym,
    set,
    today,
  );
  const weekBars = groupThisWeekWeekdayParticipation(
    currentUser.groupId,
    users,
    set,
    today,
  );

  return (
    <div className="premium-qt-root premium-qt-root--group-sky">
      <header className="premium-tab-header premium-tab-header--group">
        <h1 className="premium-tab-title">
          우리순은 {group?.name ?? "순"}
        </h1>
        {/* Tighter air: title → month → 3 dashboards (was stack-sm + mt-2). */}
        <div className="mt-2">
          <MonthPicker
            value={ym}
            onChange={setPickedYm}
            min={addMonths(todayYm, -2)}
            max={todayYm}
            align="center"
          />
        </div>
        <div className="sky-walkers-bleed mt-0.5 animate-fade-up">
          <SkyWalkers
            members={members}
            memberCount={memberCount}
            lights={lights}
            rankLabel={rankLabelForGroup(currentUser.groupId)}
          />
        </div>
      </header>

      <section className="premium-qt-sheet premium-qt-sheet--group">
        <div className="premium-panel animate-fade-up">
          <div className="mb-3">
            <h2 className="qt-field-title qt-field-title--lg mb-0">
              우리순의 이번주 참여
            </h2>
          </div>
          <WeekdayParticipation
            days={weekBars}
            showPossible={false}
            trackClassName="h-14"
          />
        </div>

        <div className="premium-panel premium-panel--no-divider animate-fade-up">
          <div className="mb-3">
            <h2 className="qt-field-title qt-field-title--lg mb-0">
              우리순의 일별 참여
            </h2>
          </div>
          <DayParticipation days={dayPart} anchorDate={today} />
        </div>
      </section>
    </div>
  );
}
