"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PhoneShell } from "@/components/layout/PhoneShell";
import { BrandMark } from "@/components/ui/BrandMark";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { PrimaryButton } from "@/components/ui/PrimaryButton";
import { useApp } from "@/lib/app-context";
import {
  DARAKBANGS,
  findRosterMember,
  getSunsForDarakbang,
  isNewFamilySun,
  isUnassignedSun,
  roleFromRosterMember,
  sunNameToGroupId,
  usesFreeTextLegalName,
} from "@/lib/community/darakbang-roster";
import {
  fetchClaimedLegalNames,
  isLegalNameTaken,
} from "@/lib/supabase/profile-repo";

type Step = "darakbang" | "sun" | "name";

const NAME_TAKEN_MSG =
  "이미 인증된 본명이에요. 다른 이름을 선택하거나 예외 신청해 주세요.";

const fieldClassName =
  "w-full rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--color-mint)_35%,white)] px-3 py-3 type-body font-semibold text-text-main outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-sky)_55%,transparent)]";

const chipClassName = (active: boolean) =>
  `rounded-[var(--radius-sm)] px-3 py-3 text-left type-body font-semibold transition-colors ${
    active
      ? "bg-[var(--cta)] text-white"
      : "bg-[color-mix(in_srgb,var(--color-mint)_35%,white)] text-text-main"
  }`;

export default function CommunityVerifyPage() {
  const router = useRouter();
  const {
    ready,
    currentUser,
    communityStatus,
    applyRosterVerification,
    submitVerificationException,
    logout,
  } = useApp();

  const [step, setStep] = useState<Step>("darakbang");
  const [darakbangId, setDarakbangId] = useState<string>("");
  const [sunName, setSunName] = useState<string>("");
  const [legalName, setLegalName] = useState("");
  const [exceptionNote, setExceptionNote] = useState("");
  const [showException, setShowException] = useState(false);
  /** Exception / empty-roster path needs free-text 본명 (dropdown alone cannot). */
  const [exceptionNameMode, setExceptionNameMode] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [claimedNames, setClaimedNames] = useState<Set<string>>(new Set());
  const nameSectionRef = useRef<HTMLDivElement>(null);
  const exceptionSectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ready) return;
    if (!currentUser) {
      router.replace("/login");
      return;
    }
    if (communityStatus === "verified") {
      router.replace("/home");
    }
  }, [ready, currentUser, communityStatus, router]);

  // Load verified 본명 set so dropdown / 새가족 can block duplicates.
  useEffect(() => {
    if (!ready || !currentUser) return;
    let cancelled = false;
    void (async () => {
      const res = await fetchClaimedLegalNames();
      if (cancelled) return;
      if (!res.ok) {
        // Soft-fail UX: submit path still re-checks via is_legal_name_taken.
        return;
      }
      setClaimedNames(new Set(res.data));
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, currentUser]);

  const suns = useMemo(
    () => (darakbangId ? getSunsForDarakbang(darakbangId) : []),
    [darakbangId],
  );

  const selectedDarakbang = DARAKBANGS.find((d) => d.id === darakbangId);
  const selectedSun = suns.find((s) => s.groupName === sunName);
  const memberNames = selectedSun?.members.map((m) => m.name) ?? [];
  const availableMemberNames = useMemo(
    () => memberNames.filter((name) => !claimedNames.has(name.trim())),
    [memberNames, claimedNames],
  );
  const hiddenClaimedCount = memberNames.length - availableMemberNames.length;
  const rosterFreeText = Boolean(sunName && usesFreeTextLegalName(sunName));
  const unassigned = Boolean(sunName && isUnassignedSun(sunName));
  const newFamily = Boolean(sunName && isNewFamilySun(sunName));
  const rosterEmptyClaimed =
    Boolean(sunName) &&
    !rosterFreeText &&
    memberNames.length > 0 &&
    availableMemberNames.length === 0;
  /** Free-text 본명: 미배정/새가족, empty claimed roster, or user opened 예외. */
  const freeTextName = rosterFreeText || exceptionNameMode || rosterEmptyClaimed;

  // 미배정: open exception path once 순 is chosen.
  // Also open exception when every roster 본명 is already claimed.
  useEffect(() => {
    if (!sunName) return;
    if (unassigned) {
      setShowException(true);
      setExceptionNameMode(true);
      return;
    }
    if (rosterEmptyClaimed) {
      setShowException(true);
      setExceptionNameMode(true);
    }
  }, [sunName, unassigned, rosterEmptyClaimed]);

  // Clear selection if the chosen 본명 becomes unavailable (claimed).
  useEffect(() => {
    if (!legalName.trim()) return;
    if (claimedNames.has(legalName.trim())) {
      setLegalName("");
    }
  }, [claimedNames, legalName]);

  // After 순 pick, bring step 3 into view inside .phone-scroll (iOS often
  // leaves new content below the fold with no automatic scroll).
  useEffect(() => {
    if (!sunName || !nameSectionRef.current) return;
    const el = nameSectionRef.current;
    const id = window.requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => window.cancelAnimationFrame(id);
  }, [sunName]);

  // When exception opens (empty roster / 명단에 없어요), keep the form reachable.
  useEffect(() => {
    if (!showException || !exceptionSectionRef.current) return;
    const el = exceptionSectionRef.current;
    const id = window.requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return () => window.cancelAnimationFrame(id);
  }, [showException, exceptionNameMode]);

  const pickSun = (next: string) => {
    setSunName(next);
    setLegalName("");
    setShowException(false);
    setExceptionNameMode(false);
    setStep("name");
    setError(null);
  };

  const openExceptionPath = () => {
    setShowException(true);
    setExceptionNameMode(true);
    setLegalName("");
    setError(null);
  };

  const onConfirmName = async () => {
    setError(null);
    const name = legalName.trim();
    if (!sunName) {
      setError("순을 먼저 선택해 주세요.");
      return;
    }
    if (!name) {
      setError(freeTextName ? "본명을 입력해 주세요." : "본명을 선택해 주세요.");
      return;
    }

    // Free-text paths (새가족 / 예외 mode / empty roster): reject claimed names.
    if (newFamily || freeTextName) {
      const taken = await isLegalNameTaken(name);
      if (!taken.ok) {
        setError(taken.error);
        return;
      }
      if (taken.data) {
        setError(NAME_TAKEN_MSG);
        return;
      }
    } else if (claimedNames.has(name)) {
      setError(NAME_TAKEN_MSG);
      return;
    }

    // Exception-only free-text (명단에 없어요 / all claimed): do not auto-verify.
    if (exceptionNameMode && !newFamily && !unassigned) {
      setShowException(true);
      setError(
        "명단 자동 확인 대신 아래 예외 신청으로 관리자 확인을 요청해 주세요.",
      );
      return;
    }

    // 새가족: free-text → verified member, no 순 yet.
    if (newFamily) {
      setBusy(true);
      const res = await applyRosterVerification({
        legalName: name,
        groupId: null,
        role: "member",
      });
      setBusy(false);
      if (!res.ok) {
        setError(res.message);
        return;
      }
      router.replace("/home");
      return;
    }

    const member = findRosterMember(sunName, name);
    if (!member) {
      setError(
        "명단에서 본명을 찾지 못했어요. 아래 예외 신청을 이용해 주세요.",
      );
      setShowException(true);
      return;
    }
    const groupId = sunNameToGroupId(sunName);
    if (!groupId) {
      setError("순 정보를 찾지 못했어요. 관리자에게 문의해 주세요.");
      return;
    }
    setBusy(true);
    const res = await applyRosterVerification({
      legalName: name,
      groupId,
      role: roleFromRosterMember(member),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    router.replace("/home");
  };

  const onException = async () => {
    setError(null);
    if (!legalName.trim()) {
      setError("예외 신청에도 본명을 적어 주세요.");
      return;
    }
    setBusy(true);
    const res = await submitVerificationException(
      legalName,
      exceptionNote ||
        [selectedDarakbang?.name, sunName].filter(Boolean).join(" · "),
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setError(null);
    alert(
      "확인 요청을 남겼어요. 관리자 승인 전까지 앱 이용이 제한될 수 있어요.",
    );
  };

  if (!ready || !currentUser) {
    return (
      <PhoneShell scroll="page">
        <main className="phone-scroll">
          <div className="flex min-h-full items-center justify-center bg-white">
            <BrandMark size={56} className="animate-soft-pulse" />
          </div>
        </main>
      </PhoneShell>
    );
  }

  return (
    <PhoneShell scroll="page">
      {/*
        Long chip lists (#92) exceed the viewport. Nested .phone-scroll inside
        overflow:hidden + transform shell fails touch pan in some iOS/Kakao
        WebViews — shell page-scroll is the single scroller.
      */}
      <main className="phone-scroll">
        <div className="relative flex min-h-full flex-col bg-white px-6 pb-[calc(2.5rem+var(--safe-bottom))] pt-[calc(2.5rem+var(--safe-top))]">
          <div className="mb-6 text-center">
            <BrandMark size={56} className="mx-auto mb-4" />
            <h1 className="type-display-xl text-text-main">공동체 확인</h1>
            <p className="type-body-lg mt-2 text-text-main">
              다락방 → 순 → 본명 순으로
              <br />
              드림 명단과 맞춰 주세요.
            </p>
            {communityStatus === "exception" ? (
              <p className="mt-3 type-caption font-semibold text-[var(--color-ink-blue)]">
                예외 확인 요청이 접수된 상태예요.
              </p>
            ) : null}
          </div>

          {/* No flex-1: size to content so the shell scroller's scrollHeight is real. */}
          <div className="soft-card space-y-5 p-[var(--space-card)]">
            {/* Step 1: 다락방 */}
            <div>
              <p className="qt-field-title mb-2">1. 다락방</p>
              <div className="grid grid-cols-2 gap-2">
                {DARAKBANGS.map((d) => {
                  const active = darakbangId === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => {
                        setDarakbangId(d.id);
                        setSunName("");
                        setLegalName("");
                        setShowException(false);
                        setExceptionNameMode(false);
                        setStep("sun");
                        setError(null);
                      }}
                      className={chipClassName(active)}
                    >
                      {d.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 2: 순 — buttons (not native <select>): iOS/Kakao WebView
                select change often fails to surface step 3 / leaves it off-screen. */}
            {step !== "darakbang" && darakbangId ? (
              <div>
                <p className="qt-field-title mb-2">2. 순</p>
                <div className="grid grid-cols-2 gap-2">
                  {suns.map((s) => {
                    const active = sunName === s.groupName;
                    return (
                      <button
                        key={s.groupName}
                        type="button"
                        onClick={() => pickSun(s.groupName)}
                        className={chipClassName(active)}
                      >
                        {s.groupName}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Step 3: 본명 — chips (not native <select>): same mobile WebView
                reliability as 순. Gate on sunName only. */}
            {sunName ? (
              <div ref={nameSectionRef}>
                <p className="qt-field-title mb-2">3. 본명</p>
                {freeTextName ? (
                  <>
                    <input
                      type="text"
                      value={legalName}
                      maxLength={40}
                      autoComplete="name"
                      placeholder="본명을 입력해 주세요"
                      onChange={(e) => setLegalName(e.target.value)}
                      className={fieldClassName}
                    />
                    {unassigned ? (
                      <p className="mt-2 type-caption text-text-secondary">
                        미배정은 명단이 없어요. 본명을 적고 예외 신청해 주세요.
                      </p>
                    ) : null}
                    {newFamily ? (
                      <p className="mt-2 type-caption text-text-secondary">
                        새가족은 본명을 직접 입력해 주세요.
                      </p>
                    ) : null}
                    {rosterEmptyClaimed ? (
                      <p className="mt-2 type-caption font-semibold text-text-secondary">
                        이 순의 본명이 모두 인증되었어요. 본명을 적고 예외
                        신청해 주세요.
                      </p>
                    ) : null}
                    {exceptionNameMode &&
                    !rosterFreeText &&
                    !rosterEmptyClaimed ? (
                      <p className="mt-2 type-caption text-text-secondary">
                        명단에 없는 본명이에요. 아래에 예외 신청해 주세요.
                      </p>
                    ) : null}
                  </>
                ) : availableMemberNames.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2">
                    {availableMemberNames.map((name) => {
                      const active = legalName === name;
                      return (
                        <button
                          key={name}
                          type="button"
                          onClick={() => {
                            setLegalName(name);
                            setExceptionNameMode(false);
                            setError(null);
                          }}
                          className={chipClassName(active)}
                        >
                          {name}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="type-caption font-semibold text-text-secondary">
                    이 순의 본명이 모두 인증되었어요. 아래 예외 신청을 이용해
                    주세요.
                  </p>
                )}
                {hiddenClaimedCount > 0 && !rosterFreeText ? (
                  <p className="mt-2 type-caption text-text-secondary">
                    이미 인증된 본명 {hiddenClaimedCount}개는 목록에서 빼
                    두었어요.
                  </p>
                ) : null}
                {/* Gap below 본명 control; helpers share one caption style (only first sentence bold). */}
                <div className="mt-5 space-y-1.5">
                  <p className="type-caption font-normal text-text-secondary">
                    <span className="font-bold">
                      반드시 본인 이름만 선택하여 주세요.
                    </span>{" "}
                    저희는 믿음으로 운영합니다.
                  </p>
                  <p className="type-caption font-normal text-text-secondary">
                    입장 후에, 별명과 썸네일을 재 설정할 수 있습니다.
                  </p>
                  <p className="type-caption font-normal text-text-secondary">
                    가입에 문제가 생긴 경우, 순장님께 문의 주시거나 이민지
                    다락방장의 갠톡으로 연락주세요.
                  </p>
                </div>
                {!unassigned &&
                !exceptionNameMode &&
                (newFamily || availableMemberNames.length > 0) ? (
                  <PrimaryButton
                    type="button"
                    className="mt-3 w-full"
                    disabled={busy || !legalName.trim()}
                    onClick={() => {
                      setError(null);
                      if (!legalName.trim()) {
                        setError(
                          freeTextName
                            ? "본명을 입력해 주세요."
                            : "본명을 선택해 주세요.",
                        );
                        return;
                      }
                      setConfirmOpen(true);
                    }}
                  >
                    {busy ? "확인 중…" : "내가 맞아요"}
                  </PrimaryButton>
                ) : null}
                {!rosterFreeText && !showException ? (
                  <button
                    type="button"
                    className="mt-3 w-full type-caption font-semibold text-text-secondary underline-offset-2 hover:underline"
                    onClick={openExceptionPath}
                  >
                    명단에 내 이름이 없어요
                  </button>
                ) : null}
              </div>
            ) : null}

            {error ? (
              <p className="type-caption font-semibold text-red-600">{error}</p>
            ) : null}

            {showException ? (
              <div
                ref={exceptionSectionRef}
                className="space-y-2 border-t border-[var(--color-divider,#e5eaf0)] pt-4"
              >
                <p className="qt-field-title">명단에 없나요? 예외 신청</p>
                <p className="type-caption text-text-secondary">
                  위의 본명을 확인한 뒤, 필요하면 메모를 남기고 요청해 주세요.
                </p>
                <textarea
                  value={exceptionNote}
                  onChange={(e) => setExceptionNote(e.target.value)}
                  rows={3}
                  placeholder="소속·상황 메모 (선택)"
                  className="w-full rounded-[var(--radius-sm)] bg-[color-mix(in_srgb,var(--color-mint)_35%,white)] px-3 py-3 type-body text-text-main outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--color-sky)_55%,transparent)]"
                />
                <PrimaryButton
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={busy || !legalName.trim()}
                  onClick={() => void onException()}
                >
                  관리자 확인 요청
                </PrimaryButton>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="mt-6 type-caption text-text-secondary underline-offset-2 hover:underline"
            onClick={() => {
              void logout();
              router.replace("/login");
            }}
          >
            다른 계정으로 로그인
          </button>
        </div>
      </main>

      <ConfirmModal
        open={confirmOpen}
        title={`${legalName.trim()}님이 맞나요?`}
        description={
          <>
            본인 이름이 맞는지{" "}
            <span className="font-bold">한번 더 확인</span>
            해 주세요. 지금 이 이름으로 입장하시면, 다른 사람이 동일한 이름으로
            로그인할 수 없습니다.
          </>
        }
        confirmLabel="네, 맞아요"
        cancelLabel="다시 선택"
        confirmTone="primary"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={async () => {
          setConfirmOpen(false);
          await onConfirmName();
        }}
      />
    </PhoneShell>
  );
}
