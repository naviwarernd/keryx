import { serializeJsonLd } from "@/lib/structured-data";

/** Renders structured data with `<`, `>`, `&`, U+2028 and U+2029 escaped so values cannot break out of the script. */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}
