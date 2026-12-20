import type { NextConfig } from "next";
import { buildHeaderRules } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Security headers, CSP and no-store rules live in src/lib/security-headers.ts (unit tested).
  async headers() {
    return buildHeaderRules({ appEnv: process.env.APP_ENV, development: process.env.NODE_ENV === "development" });
  },
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
