import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Container } from "@/components/ui";
import { isPilotPortalEnabled } from "@/lib/env";

export const metadata: Metadata = {
  title: "Advertiser portal",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export const dynamic = "force-dynamic";

/**
 * Shell for every /portal page. The flag is checked first: with it off the whole subtree is a plain 404 and
 * no session or data is read. Access itself is decided per page and per request (membership is re-read each time).
 */
export default function PortalLayout({ children }: { children: React.ReactNode }) {
  if (!isPilotPortalEnabled()) notFound();
  return (
    <>
      <header className="border-b border-midnight/10 bg-cream">
        <Container className="py-3">
          <p className="text-lg font-bold">Keryx advertiser portal</p>
        </Container>
      </header>
      <Container className="py-8 sm:py-12">{children}</Container>
    </>
  );
}
