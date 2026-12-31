"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/leads", label: "Leads" },
  { href: "/admin/outbox", label: "Outbox" },
  { href: "/admin/locations", label: "Locations" },
  { href: "/admin/inventory", label: "Inventory", portalOnly: true },
  { href: "/admin/organizations", label: "Organizations", portalOnly: true },
  { href: "/admin/quotes", label: "Quotes", portalOnly: true },
  { href: "/admin/bookings", label: "Bookings", portalOnly: true },
  { href: "/admin/creatives", label: "Creatives", portalOnly: true },
  { href: "/admin/incidents", label: "Incidents", portalOnly: true },
  { href: "/admin/delivery", label: "Delivery", portalOnly: true },
  { href: "/admin/settlements", label: "Settlements", portalOnly: true },
  { href: "/admin/settings", label: "Settings" },
] as const satisfies ReadonlyArray<{ href: string; label: string; portalOnly?: boolean }>;

/** The Inventory, Organizations, Quotes, Bookings, Creatives, Incidents, Delivery and Settlements entries are shown only when the pilot portal flag is on. */
export function AdminNav({ showPortalPages = false }: { showPortalPages?: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Admin">
      <ul className="flex flex-wrap gap-2 lg:flex-col">
        {ITEMS.filter((item) => !("portalOnly" in item) || showPortalPages).map((item) => {
          const active = item.href === "/admin" ? pathname === "/admin" : pathname.startsWith(item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`touch-target flex items-center rounded-md border-2 px-4 py-2 font-semibold ${
                  active ? "border-midnight bg-midnight text-cream" : "border-midnight/30 hover:border-midnight"
                }`}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
