import type { Metadata } from "next";
import localFont from "next/font/local";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { HideOnPortal } from "@/components/HideOnPortal";
import { SkipLink } from "@/components/SkipLink";
import { getAppEnv } from "@/lib/env";
import { JsonLd } from "@/components/JsonLd";
import { getPublicEnv } from "@/lib/public-env";
import { DEFAULT_DESCRIPTION, DEFAULT_TITLE, SITE_NAME, resolveSiteOrigin, robotsFor } from "@/lib/seo";
import { organizationJsonLd, websiteJsonLd } from "@/lib/structured-data";
import "./globals.css";

// Self-hosted (OFL-1.1) variable fonts from pinned @fontsource-variable packages, so builds need no network.
const spaceGrotesk = localFont({
  src: "../../node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2",
  variable: "--font-space-grotesk",
  weight: "300 700",
  display: "swap",
});

const inter = localFont({
  src: "../../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

// The origin comes only from NEXT_PUBLIC_SITE_URL (https is required in production), never from the Host header.
const origin = resolveSiteOrigin(getPublicEnv().NEXT_PUBLIC_SITE_URL, getAppEnv());

export const metadata: Metadata = {
  metadataBase: new URL(origin),
  title: { default: DEFAULT_TITLE, template: `%s | ${SITE_NAME}` },
  description: DEFAULT_DESCRIPTION,
  openGraph: { type: "website", siteName: SITE_NAME, locale: "en_GH", title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION, url: "/" },
  twitter: { card: "summary_large_image", title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION },
  // Indexing is allowed only when APP_ENV is production.
  robots: robotsFor(getAppEnv()),
  icons: {
    icon: [
      { url: "/icons/favicon.svg", type: "image/svg+xml" },
      { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/favicon-16.png", sizes: "16x16", type: "image/png" },
      { url: "/icons/favicon.ico" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png" }],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${spaceGrotesk.variable} ${inter.variable}`}>
      <body className="flex min-h-screen flex-col">
        <JsonLd data={organizationJsonLd(origin, getPublicEnv().NEXT_PUBLIC_CONTACT_EMAIL)} />
        <JsonLd data={websiteJsonLd(origin)} />
        <SkipLink />
        <HideOnPortal><SiteHeader /></HideOnPortal>
        <main id="main" tabIndex={-1} className="flex-1">
          {children}
        </main>
        <HideOnPortal><SiteFooter /></HideOnPortal>
      </body>
    </html>
  );
}
