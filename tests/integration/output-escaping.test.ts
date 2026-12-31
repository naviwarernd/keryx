import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";
import { statementBooking, statementSite, verifiedPayment } from "./helpers/settlements";
import { renderReportCsv, renderReportHtml } from "../../src/modules/delivery/render";
import type { PortalReportDto } from "../../src/modules/delivery/types";
import { toCsv } from "../../src/modules/leads/csv";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as settlementsRoute from "../../src/app/api/v1/admin/settlements/route";
import * as approveRoute from "../../src/app/api/v1/admin/settlements/[id]/approve/route";
import * as downloadRoute from "../../src/app/api/v1/admin/settlements/[id]/download/route";
import * as agreementsRoute from "../../src/app/api/v1/admin/sites/[id]/agreements/route";

/** CSV and HTML output escaping across every generated download: formula injection and HTML injection in names, notes and references. */
const HOSTILE = [
  '=HYPERLINK("http://evil.example","x")',
  "+cmd|' /C calc'!A0",
  "-2+3+cmd",
  "@SUM(1+1)",
  "\t=1+1",
  "<script>alert(1)</script>",
  '"><img src=x onerror=alert(1)>',
  "<svg/onload=alert(1)>",
  "';DROP TABLE site;--",
  "</td></tr><tr><td>injected",
];

/** Minimal RFC 4180 parser, enough to check cells independently of the writer. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const FORMULA = /^[=+\-@\t\r]/;
function expectNoLiveFormula(csv: string, label: string): void {
  for (const row of parseCsv(csv)) for (const cell of row) expect(FORMULA.test(cell), `${label}: live formula cell ${JSON.stringify(cell)}`).toBe(false);
}
function expectNoLiveHtml(html: string, label: string): void {
  // Every hostile tag must have lost its angle brackets. The page's own tags are fixed by the renderer, so scan for hostile ones.
  for (const needle of ["<script>alert", "<img src=x", "<svg/onload", "</td></tr><tr><td>injected", 'onerror=alert(1)>']) expect(html, `${label}: ${needle}`).not.toContain(needle);
}

describe("pure renderers neutralize hostile values", () => {
  const snapshot = { schemaVersion: 1 as const, kind: "WALL" as const, inputs: { loopSeconds: null, operatingWindows: [], vendorAggregate: null }, screen: null, wall: { postedOn: HOSTILE[0]!, inspectionDates: [HOSTILE[1]!], removedOn: HOSTILE[5]!, daysCovered: { status: "KNOWN" as const, value: 3, unit: "days", basis: HOSTILE[6]! }, incidents: [] }, notes: HOSTILE };
  const dto = { id: "r", revision: 1, current: true, periodStart: HOSTILE[2]!, periodEnd: HOSTILE[3]!, generatedAt: HOSTILE[4]!, publishedAt: HOSTILE[7]!, sourceCoverage: null, snapshot } as unknown as PortalReportDto;
  for (const reference of HOSTILE) {
    it(`report CSV and HTML with booking reference ${JSON.stringify(reference).slice(0, 30)}`, () => {
      const csv = renderReportCsv(dto, reference);
      expectNoLiveFormula(csv, "report csv");
      const html = renderReportHtml(dto, reference);
      expectNoLiveHtml(html, "report html");
      // Escaping is applied, not just dropped: the escaped form of the script tag is present.
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(html).not.toMatch(/<script/i);
    });
  }
  it("the shared CSV writer neutralizes every hostile value in every column", () => {
    expectNoLiveFormula(toCsv(HOSTILE, [HOSTILE, HOSTILE.map((h) => `x${h}`)]), "toCsv");
  });
  it("a negative number is shown as text, never as a formula", () => {
    expect(toCsv(["a"], [["-500"]])).toContain("'-500");
  });
});

describe("generated host statement downloads through the route", () => {
  let database: TestDatabase;
  let admin: TestStaff;
  beforeAll(async () => {
    database = await createMigratedDatabase();
    configureAppEnv(database);
    Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true" });
    admin = await makeStaff(database);
  });
  afterAll(async () => {
    delete process.env.ENABLE_PILOT_PORTAL;
    await closeAppDb();
    await database.drop();
  });

  let reached = 0;
  for (const [index, hostile] of HOSTILE.entries()) {
    it(`site name, agreement terms and payment reference ${index + 1}: ${JSON.stringify(hostile).slice(0, 28)}`, async () => {
      const c = { cookie: admin.cookie };
      const site = await statementSite(database.pool);
      await database.pool.query(`UPDATE site SET internal_name = $2 WHERE id = $1`, [site.siteId, hostile]);
      const b = await statementBooking(database.pool, { staffId: admin.id }, [{ placementId: site.screenId, media: 10_001 }]);
      // The masked reference keeps only the last four characters, which here are hostile.
      await verifiedPayment(database.pool, b.invoiceId, admin.id, 10_001, "2024-03-10T09:00:00Z", `REF${index}-${hostile.slice(-4).padStart(4, "<")}`);
      const ag = await callRoute(agreementsRoute.POST, "POST", "/x", { ...c, body: { shareBps: 2500, effectiveFrom: "2024-01-01", agreementReference: hostile, signedOn: hostile, signedConfirmed: true, allocationMethod: hostile } }, { id: site.siteId });
      // Validation may refuse some hostile text outright (also acceptable); the rest must be escaped on output.
      if (ag.status !== 201) return expect(ag.status).toBe(422);
      reached++;
      const made = await callRoute(settlementsRoute.POST, "POST", "/x", { ...c, body: { siteId: site.siteId, period: "2024-03" } });
      expect(made.status).toBe(201);
      const st = ((await made.json()) as { data: { settlement: { id: string; version: number; inputHash: string } } }).data.settlement;
      for (const [format, type] of [["csv", "text/csv"], ["html", "text/html"]] as const) {
        const r = await callRoute(downloadRoute.GET, "GET", `/x?format=${format}`, c, { id: st.id });
        expect(r.status).toBe(200);
        expect(r.headers.get("content-type")).toContain(type);
        expect(r.headers.get("x-content-type-options")).toBe("nosniff");
        expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="host-statement-[0-9a-z-]+\.(csv|html)"$/);
        const body = await r.text();
        if (format === "csv") expectNoLiveFormula(body, "statement csv");
        else expectNoLiveHtml(body, "statement html");
      }
      void approveRoute;
    });
  }

  it("most hostile values got through validation, so the downloads above were really exercised", () => {
    expect(reached).toBeGreaterThanOrEqual(7);
  });
});
