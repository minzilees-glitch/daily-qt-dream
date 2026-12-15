import type { Group, User } from "@/types";
import { SUN_ROSTERS } from "./sun-roster";

/**
 * Build users from DQ-694 sun roster.
 * - 김병준 순: 7 admins (role=admin), 순장 김병준; 이민지 = u-001 (legal name only — no personal nick).
 *   배윤주 is admin (preferred human title 교역자 if shown; app badge remains 「관리자」).
 * - Other 순: full members; leader = name matching 순 title; not admin.
 *
 * Retired mock seq slots (removed from roster, not renumbered):
 * - 26 = former 염호성 (오요섭 순)
 * - 54 = former 연도의 (임인택 순)
 * - 56 = former 최유진 (임인택 순)
 * Skip so later u-xxx / leaderId stay stable. Prod seed ids for the same
 * people were u-024 / u-051 / u-053 (see 20261117_sun_roster_seed.sql + remove SQL).
 */
const RETIRED_MOCK_SEQ = new Set([26, 54, 56]);

export function buildUsers(groups: Group[]): User[] {
  const users: User[] = [];
  let seq = 1;
  const byName = new Map(SUN_ROSTERS.map((r) => [r.groupName, r]));

  for (const group of groups) {
    const roster = byName.get(group.name);
    if (!roster) {
      throw new Error(`Missing sun roster for group: ${group.name}`);
    }

    for (const member of roster.members) {
      while (RETIRED_MOCK_SEQ.has(seq)) seq += 1;
      const id = `u-${String(seq).padStart(3, "0")}`;
      users.push({
        id,
        name: member.name,
        groupId: group.id,
        isAdmin: member.isAdmin,
        isLeader: member.isLeader,
      });
      if (member.isLeader) {
        group.leaderId = id;
      }
      seq += 1;
    }
  }

  return users;
}
