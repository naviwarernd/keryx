import "server-only";
import { revalidatePath } from "next/cache";

/** Refreshes cached public pages after a publish or unpublish. Outside Next (tests, scripts) it is a no-op. */
export function revalidateCatalog(slug?: string): void {
  try {
    revalidatePath("/locations");
    revalidatePath("/sitemap.xml");
    if (slug) revalidatePath(`/locations/${slug}`);
  } catch {
    // Not running inside a Next request. Public reads are gated at query time regardless.
  }
}
