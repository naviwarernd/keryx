"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { NAV_LINKS } from "./nav";

export function SiteHeader() {
  const pathname = usePathname();
  // The menu is open only for the page it was opened on, so navigating closes it.
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === pathname;
  const setOpen = (next: boolean | ((value: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(open) : next;
    setOpenPath(value ? pathname : null);
  };
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Escape closes the menu and returns focus to the toggle.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenPath(null);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const isCurrent = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

  const linkClass = (href: string) =>
    `touch-target flex items-center px-3 font-semibold hover:underline underline-offset-4 ${isCurrent(href) ? "underline decoration-gold decoration-2" : ""}`;

  return (
    <header className="relative border-b border-midnight/10 bg-cream">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-4 py-2 sm:px-6 lg:px-8">
        <Link href="/" className="touch-target flex items-center" aria-label="Keryx home">
          <Image
            src="/brand/keryx-horizontal-primary.svg"
            alt="Keryx"
            width={520}
            height={128}
            priority
            unoptimized
            className="h-auto w-36 sm:w-44"
          />
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
          <ul className="flex items-center gap-1">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className={linkClass(link.href)} aria-current={isCurrent(link.href) ? "page" : undefined}>
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          <Link
            href="/request-quote"
            className="touch-target ml-2 inline-flex items-center rounded-md bg-teal px-5 font-semibold text-white hover:bg-midnight"
          >
            Get a quote
          </Link>
        </nav>

        <button
          ref={buttonRef}
          type="button"
          className="touch-target inline-flex items-center rounded-md border-2 border-midnight px-4 font-semibold md:hidden"
          aria-expanded={open}
          aria-controls="mobile-menu"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Close" : "Menu"}
          <span className="sr-only"> navigation</span>
        </button>
      </div>

      {open ? (
        <nav id="mobile-menu" aria-label="Mobile" className="border-t border-midnight/10 bg-cream px-4 pb-4 md:hidden">
          <ul>
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className={linkClass(link.href)} aria-current={isCurrent(link.href) ? "page" : undefined}>
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          <Link
            href="/request-quote"
            className="touch-target mt-2 flex items-center justify-center rounded-md bg-teal px-5 font-semibold text-white"
          >
            Get a quote
          </Link>
        </nav>
      ) : null}
    </header>
  );
}
