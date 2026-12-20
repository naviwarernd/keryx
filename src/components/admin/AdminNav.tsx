"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/leads", label: "Leads" },
  { href: "/admin/outbox", label: "Outbox" },
  { href: "/admin/locations", label: "Locations" },
  { href: "/admin/organizations", label: "Organizations", portalOnly: true },
  { href: "/admin/settings", label: "Settings" },
] as const satisfies ReadonlyArray<{ href: string; label: string; portalOnly?: boolean }>;

/** The Organizations entry is passed in as shown only when the pilot portal flag is on. */
export function AdminNav({ showOrganizations = false }: { showOrganizations?: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Admin">
      <ul className="flex flex-wrap gap-2 lg:flex-col">
        {ITEMS.filter((item) => !("portalOnly" in item) || showOrganizations).map((item) => {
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
