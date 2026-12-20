import "server-only";
import { notFound } from "next/navigation";
import { isPilotPortalEnabled } from "@/lib/env";

/** Call first in every organizations page and action: with the portal flag off the page is a plain 404 and nothing is read. */
export function requirePortalFlag(): void {
  if (!isPilotPortalEnabled()) notFound();
}
