"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** The advertiser portal has no public site navigation or footer. */
export function HideOnPortal({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/portal" || pathname.startsWith("/portal/")) return null;
  return <>{children}</>;
}
