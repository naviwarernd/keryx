import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // The end-to-end suite builds a second, leads-enabled copy (NEXT_PUBLIC_* values are inlined at build time).
  // Private pages must never be stored by a browser or shared cache.
  async headers() {
    const privateHeaders = [{ key: "Cache-Control", value: "private, no-store" }];
    // Outside production every response also carries noindex (fails closed: only APP_ENV=production indexes).
    const nonProduction = process.env.APP_ENV !== "production" ? [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }] : [];
    return [
      ...nonProduction,
      { source: "/admin", headers: privateHeaders },
      { source: "/admin/:path*", headers: privateHeaders },
      { source: "/login", headers: privateHeaders },
    ];
  },
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
