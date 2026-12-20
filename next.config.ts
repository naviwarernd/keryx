import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // The end-to-end suite builds a second, leads-enabled copy (NEXT_PUBLIC_* values are inlined at build time).
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
