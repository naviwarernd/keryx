import Image from "next/image";
import Link from "next/link";
import { getPublicEnv } from "@/lib/public-env";
import { NAV_LINKS } from "./nav";

export function SiteFooter() {
  const { NEXT_PUBLIC_CONTACT_EMAIL: email } = getPublicEnv();
  const link = "touch-target inline-flex items-center underline underline-offset-4 hover:text-turquoise";
  return (
    <footer className="on-dark bg-midnight text-cream">
      <div className="mx-auto grid max-w-[1200px] gap-8 px-4 py-12 sm:px-6 md:grid-cols-3 lg:px-8">
        <div className="space-y-3">
          <Image
            src="/brand/keryx-horizontal-for-dark.svg"
            alt="Keryx"
            width={520}
            height={128}
            unoptimized
            className="h-auto w-40"
          />
          <p>Make your message seen.</p>
          <p className="text-sm">Keryx is preparing wall and indoor screen advertising in Greater Accra.</p>
        </div>
        <nav aria-label="Footer">
          <h2 className="mb-2 text-lg font-bold">Explore</h2>
          <ul>
            {NAV_LINKS.map((item) => (
              <li key={item.href}>
                <Link href={item.href} className={link}>
                  {item.label}
                </Link>
              </li>
            ))}
            <li>
              <Link href="/contact" className={link}>
                Contact
              </Link>
            </li>
          </ul>
        </nav>
        <nav aria-label="Legal">
          <h2 className="mb-2 text-lg font-bold">Legal</h2>
          <ul>
            <li>
              <Link href="/privacy" className={link}>
                Privacy (draft)
              </Link>
            </li>
            <li>
              <Link href="/terms" className={link}>
                Terms (draft)
              </Link>
            </li>
          </ul>
          {email ? (
            <p className="mt-3 text-sm">
              <a href={`mailto:${email}`} className={link}>
                {email}
              </a>
            </p>
          ) : null}
        </nav>
      </div>
      <div className="border-t border-cream/20">
        <p className="mx-auto max-w-[1200px] px-4 py-4 text-sm sm:px-6 lg:px-8">&copy; {new Date().getFullYear()} Keryx</p>
      </div>
    </footer>
  );
}
