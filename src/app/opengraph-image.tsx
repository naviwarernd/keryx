import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { OG_IMAGE_ALT } from "@/lib/seo";

// Built from the approved logo in public/brand (keryx-stacked-for-dark.svg) on the brand midnight colour.
// No text is drawn, so no extra font or claim is involved. Rendered once at build time.
export const alt = OG_IMAGE_ALT;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function OpengraphImage() {
  const svg = await readFile(path.join(process.cwd(), "public/brand/keryx-stacked-for-dark.svg"));
  const src = `data:image/svg+xml;base64,${svg.toString("base64")}`;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: "#101C29" }}>
        <img src={src} width={588} height={549} alt="" />
      </div>
    ),
    size,
  );
}
