"use client";

import { AuthGate } from "@/components/layout/AuthGate";
import { BottomNav } from "@/components/layout/BottomNav";
import { PhoneShell } from "@/components/layout/PhoneShell";
import { usePathname } from "next/navigation";

export default function MainLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const hideNav = pathname === "/admin";

  return (
    <PhoneShell>
      <AuthGate>
        <main className="phone-scroll">
          <div className={hideNav ? "pb-[var(--space-section-pb)]" : "pb-[calc(72px+var(--safe-bottom))]"}>
            {children}
          </div>
        </main>
        {!hideNav ? <BottomNav /> : null}
      </AuthGate>
    </PhoneShell>
  );
}
