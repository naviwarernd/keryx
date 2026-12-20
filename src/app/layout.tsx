import type { Metadata } from "next";
import localFont from "next/font/local";
import { getAppEnv } from "@/lib/env";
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

const isProduction = getAppEnv() === "production";

export const metadata: Metadata = {
  title: "Keryx",
  description: "Keryx wall and indoor screen advertising. Website coming soon.",
  // Indexing is allowed only when APP_ENV is production.
  robots: isProduction ? { index: true, follow: true } : { index: false, follow: false },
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
      <body>{children}</body>
    </html>
  );
}
