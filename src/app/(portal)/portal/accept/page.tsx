import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AcceptInvitation } from "@/components/portal/AcceptInvitation";
import { isPilotPortalEnabled } from "@/lib/env";

export const metadata: Metadata = {
  title: "Accept invitation",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

/** The token is in the URL fragment, which the server never receives. The client component reads and strips it. */
export default function AcceptPage() {
  if (!isPilotPortalEnabled()) notFound();
  return <AcceptInvitation />;
}
