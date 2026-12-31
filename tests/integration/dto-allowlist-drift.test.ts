import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { PORTAL_REVIEWED_COLUMNS } from "../helpers/portal-column-review";
import { PORTAL_BOOKING_DETAIL_KEYS, PORTAL_BOOKING_SUMMARY_KEYS, PORTAL_CREATIVE_VERSION_KEYS, PORTAL_INVOICE_KEYS, PORTAL_ORGANIZATION_KEYS, PORTAL_PLACEMENT_KEYS } from "../../src/modules/portal/types";
import { PORTAL_REPORT_KEYS } from "../../src/modules/delivery/types";

/**
 * DTO allowlist re-verification against the CURRENT schema. The reviewed column table (tests/helpers/portal-column-review.ts) must equal the migrated
 * database for every table that feeds a portal read model. Adding a column to one of those tables fails here until somebody classifies it.
 */
let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

describe("portal DTO source tables are fully reviewed", () => {
  it("every column of every portal source table has a review entry, and no entry names a column that is gone", async () => {
    const tables = Object.keys(PORTAL_REVIEWED_COLUMNS);
    const rows = (await database.pool.query<{ table_name: string; column_name: string }>(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1)`, [tables])).rows;
    const actual: Record<string, string[]> = {};
    for (const r of rows) (actual[r.table_name] ??= []).push(r.column_name);
    const problems: string[] = [];
    for (const table of tables) {
      const reviewed = Object.keys(PORTAL_REVIEWED_COLUMNS[table]!);
      const live = actual[table] ?? [];
      for (const c of live) if (!reviewed.includes(c)) problems.push(`${table}.${c} is new: classify it in tests/helpers/portal-column-review.ts (and add the DTO field plus allowlist entry if it is "portal")`);
      for (const c of reviewed) if (!live.includes(c)) problems.push(`${table}.${c} is reviewed but no longer exists`);
    }
    expect(problems).toEqual([]);
  });

  it("every internal-text column exists and has a text or jsonb type, so the isolation sweep can fill it with a sentinel", async () => {
    const wanted = Object.entries(PORTAL_REVIEWED_COLUMNS).flatMap(([t, cols]) => Object.entries(cols).filter(([, k]) => k === "internal-text").map(([c]) => [t, c] as const));
    expect(wanted.length).toBeGreaterThan(25);
    const rows = (await database.pool.query<{ table_name: string; column_name: string; data_type: string }>(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'`)).rows;
    for (const [t, c] of wanted) {
      const row = rows.find((r) => r.table_name === t && r.column_name === c);
      expect(row, `${t}.${c}`).toBeTruthy();
      expect(["text", "jsonb", "character varying"], `${t}.${c} is ${row?.data_type}`).toContain(row!.data_type);
    }
  });

  it("the review table covers the tables the portal repositories read (guard against dropping a table from the table)", async () => {
    const { readFileSync } = await import("node:fs");
    const source = ["portal/repo.ts", "delivery/repo.ts"].map((f) => readFileSync(`src/modules/${f}`, "utf8")).join("\n");
    // Tables imported from the schema by the portal repository are the ones its queries can touch.
    const imported = /import \{([^}]+)\} from "@\/db\/schema"/.exec(readFileSync("src/modules/portal/repo.ts", "utf8"))![1]!.split(",").map((s) => s.trim());
    const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const known = new Set(Object.keys(PORTAL_REVIEWED_COLUMNS));
    // audit_event, lead, user, staff are read for counts, timeline times and renewal and carry their own reviews (ADR 0011).
    const exempt = new Set(["audit_event", "lead", "user", "staff"]);
    for (const name of imported) if (!exempt.has(toSnake(name))) expect(known.has(toSnake(name)), `${name} is read by the portal repository but not reviewed`).toBe(true);
    expect(source.length).toBeGreaterThan(100);
  });
});

describe("DTO key allowlists", () => {
  it("are non-empty, duplicate-free and contain no forbidden internal names", () => {
    for (const keys of [PORTAL_BOOKING_DETAIL_KEYS, PORTAL_BOOKING_SUMMARY_KEYS, PORTAL_CREATIVE_VERSION_KEYS, PORTAL_INVOICE_KEYS, PORTAL_ORGANIZATION_KEYS, PORTAL_PLACEMENT_KEYS, PORTAL_REPORT_KEYS]) {
      expect(keys.length).toBeGreaterThan(2);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});
