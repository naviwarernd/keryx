import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { call, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";
import { insertLead } from "./helpers/fixtures";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as leadsRoute from "../../src/app/api/v1/admin/leads/route";
import * as leadRoute from "../../src/app/api/v1/admin/leads/[id]/route";
import * as notesRoute from "../../src/app/api/v1/admin/leads/[id]/notes/route";
import * as exportRoute from "../../src/app/api/v1/admin/leads/export/route";

let database: TestDatabase;
let admin: TestStaff;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
});
afterAll(async () => {
  await closeAppDb();
  await database.drop();
});

describe("admin flows write no personal data to logs", () => {
  it("keeps names, emails, phones, briefs and notes out of every console line", async () => {
    const pii = { name: "Zed Pii-Name", organization: "Pii-Org Ltd", normalized_email: "pii-person@example.test", phone_e164: "+233209990001", brief: "pii-brief-text" };
    const l = await insertLead(database.pool, pii);
    const lines: string[] = [];
    const capture = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(capture));
    try {
      const noteText = "pii-note-text";
      await call(leadsRoute.GET, "GET", "/api/v1/admin/leads?q=pii-person", { cookie: admin.cookie });
      await call(leadRoute.GET, "GET", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie }, l.id);
      await call(notesRoute.POST, "POST", `/api/v1/admin/leads/${l.id}/notes`, { cookie: admin.cookie, body: { body: noteText } }, l.id);
      await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: 1, state: "CONTACTED" } }, l.id);
      await call(exportRoute.GET, "GET", "/api/v1/admin/leads/export?q=pii-person", { cookie: admin.cookie });
      // Failure paths: unknown id, bad filter, anonymous.
      await call(leadRoute.GET, "GET", "/api/v1/admin/leads/00000000-0000-4000-8000-000000000000", { cookie: admin.cookie }, "00000000-0000-4000-8000-000000000000");
      await call(exportRoute.GET, "GET", "/api/v1/admin/leads/export?state=BOGUS", { cookie: admin.cookie });
      await call(leadsRoute.GET, "GET", "/api/v1/admin/leads?q=pii-person");
      const joined = lines.join("\n");
      for (const secret of [pii.name, pii.organization, pii.normalized_email, pii.phone_e164, pii.brief, noteText, admin.cookie]) {
        expect(joined, `log line contains ${secret}`).not.toContain(secret);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
