import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicSettings } from "../../src/db/schema";
import { AdminError } from "../../src/modules/admin/errors";
import { REQUIRED_REQUIREMENTS } from "../../src/modules/catalog/constants";
import * as catalog from "../../src/modules/catalog/service";
import * as inv from "../../src/modules/inventory/service";
import { getAvailability } from "../../src/modules/quotes/availability";
import * as quotes from "../../src/modules/quotes/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { deactivate, makeStaff, unverify, type TestStaff } from "./helpers/admin";
import { expectPgError, insertLead, PG } from "./helpers/fixtures";
import { acceptQuote, insertBookingFixture, insertHold, insertOrganization, insertRow } from "./helpers/release-b";

let database: TestDatabase;
let admin: TestStaff;
let orgId: string;
const db = () => database.db as never;
const ctx = () => ({ userId: admin.id });
const NOW = new Date("2030-06-01T12:00:00Z");
const deps = { now: NOW, photoExists: async () => true };
const qd = { now: NOW };
const VALID_UNTIL = "2030-07-01T00:00:00Z";
let seq = 0;

beforeAll(async () => {
  database = await createMigratedDatabase();
  admin = await makeStaff(database);
  await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
  orgId = await insertOrganization(database.pool);
});
afterAll(async () => {
  await database.drop();
});

const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AdminError;
  }
  throw new Error("expected AdminError");
};

/** A published, fully approved synthetic placement (approvals valid through 2030-12-31). */
async function eligible(format: "WALL" | "SCREEN" = "WALL", validUntil = "2030-12-31") {
  const n = ++seq;
  const s = await catalog.createSite(db(), ctx(), { internalName: "SYNTHETIC internal", publicTitle: "SYNTHETIC site", slug: `q-site-${n}-${randomUUID().slice(0, 6)}`, typeContext: "SYNTHETIC context", area: "SYNTHETIC Area", city: "SYNTHETIC City" });
  const common = { publicSlug: `q-p-${n}-${randomUUID().slice(0, 6)}`, publicTitle: "SYNTHETIC placement", photoAssetRef: "placements/synthetic.jpg" };
  const p = await catalog.createPlacement(
    db(),
    ctx(),
    s.id,
    format === "WALL"
      ? { ...common, format, widthMm: 3000, heightMm: 2000 }
      : { ...common, format, resolutionWidthPx: 1920, resolutionHeightPx: 1080, orientation: "LANDSCAPE", operatingHoursSpec: { summary: "SYNTHETIC hours" }, capacity: 4 },
  );
  for (const requirementType of REQUIRED_REQUIREMENTS) {
    await catalog.upsertReadiness(db(), ctx(), s.id, { requirementType, status: "VERIFIED", validUntil }, undefined, deps);
  }
  await catalog.publishPlacement(db(), ctx(), p.id, { expectedVersion: p.version, reason: "Checked documents" }, undefined, deps);
  return { siteId: s.id, placementId: p.id };
}

/** Synthetic, founder-style entered amounts. These are test arithmetic, not rates. */
const PRICE = { unitRatePesewas: 5000, mediaPesewas: 5000, productionPesewas: 700, discountPesewas: 200, taxPesewas: 300 };
const AMOUNT = 5000 + 700 - 200 + 300;
const line = (placementId: string | null, extra: Record<string, unknown> = {}) => ({
  placementId,
  format: "WALL",
  startDate: "2031-01-01",
  endDate: "2031-01-08",
  quantity: 1,
  ...PRICE,
  taxLabel: "SYNTHETIC levy",
  ...(placementId ? {} : { scopeNote: "SYNTHETIC prospect wall, not yet approved" }),
  ...extra,
});
const create = (lines: unknown[], extra: Record<string, unknown> = {}) => quotes.createQuote(db(), ctx(), { organizationId: orgId, lines, ...extra }, "req_test", qd);
const send = (id: string, v: number, d = qd) => quotes.sendQuote(db(), ctx(), id, { expectedVersion: v }, "req_test", d);
const draftWith = async (extra: Record<string, unknown> = {}) => {
  const f = await eligible("WALL");
  const q = await create([line(f.placementId)], { validUntil: VALID_UNTIL, ...extra });
  return { f, q };
};
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);

describe("create and price", () => {
  it("stores founder entered prices exactly, totals add up, money is a string, and nothing is conditional for an eligible placement", async () => {
    const f = await eligible("WALL");
    const second = await eligible("WALL");
    const created = await create([line(f.placementId), line(second.placementId, { taxPesewas: 0, amountPesewas: 5500 })]);
    expect(created.quote.status).toBe("DRAFT");
    expect(created.quote.reference).toMatch(/^QT-[A-HJ-NP-Z2-9]{8}$/);
    expect(created.quote.holdDurationHours).toBe(48);
    expect(created.quote.conditional).toBe(false);
    expect(created.quote.conditionalLabel).toBeNull();
    expect(created.lines).toHaveLength(2);
    expect(created.lines[0]!.amountPesewas).toBe(String(AMOUNT));
    expect(created.lines[1]!.amountPesewas).toBe("5500");
    expect(created.quote.taxPesewas).toBe("300");
    expect(created.quote.totalPesewas).toBe(String(AMOUNT + 5500));
    expect(BigInt(created.quote.subtotalPesewas) + BigInt(created.quote.taxPesewas)).toBe(BigInt(created.quote.totalPesewas));
    expect(created.quote.currency).toBe("GHS");
    expect(created.lines[0]!.taxLabel).toBe("SYNTHETIC levy");
    expect(created.lines[0]!.scopeSnapshot).toMatchObject({ placement: { title: "SYNTHETIC placement", format: "WALL" }, site: { title: "SYNTHETIC site" } });
  });

  it("accepts pesewas as strings and refuses any missing, fractional or inconsistent amount without writing", async () => {
    const f = await eligible("WALL");
    const before = (await q(`SELECT count(*)::int AS n FROM quote`)).rows[0].n;
    const ok = await create([line(f.placementId, { mediaPesewas: "5000" })]);
    expect(ok.lines[0]!.mediaPesewas).toBe("5000");
    const noTax = { ...line(f.placementId) } as Record<string, unknown>;
    delete noTax.taxPesewas;
    for (const bad of [noTax, line(f.placementId, { mediaPesewas: 10.5 }), line(f.placementId, { amountPesewas: 1 }), line(f.placementId, { discountPesewas: 99999 }), line(f.placementId, { format: "SCREEN" }), line(f.placementId, { quantity: 2 }), line(randomUUID()), line(f.placementId, { endDate: "2031-01-01" })]) {
      const e = await errOf(create([bad]));
      expect(e.code).toBe("VALIDATION_ERROR");
      expect(Object.keys(e.fields ?? {})[0]).toMatch(/^lines\.0\./);
    }
    expect((await q(`SELECT count(*)::int AS n FROM quote`)).rows[0].n).toBe(before + 1);
  });

  it("requires an existing active organization and an existing lead", async () => {
    const suspended = await insertOrganization(database.pool, { lifecycle: "SUSPENDED" });
    expect((await errOf(quotes.createQuote(db(), ctx(), { organizationId: suspended }, undefined, qd))).fields).toHaveProperty("organizationId");
    expect((await errOf(quotes.createQuote(db(), ctx(), { organizationId: randomUUID() }, undefined, qd))).fields).toHaveProperty("organizationId");
    expect((await errOf(quotes.createQuote(db(), ctx(), { organizationId: orgId, leadId: randomUUID() }, undefined, qd))).fields).toHaveProperty("leadId");
  });

  it("a prospect line and an ineligible placement make the quote conditional with the required label", async () => {
    const prospect = await create([line(null)]);
    expect(prospect.quote.conditional).toBe(true);
    expect(prospect.quote.conditionalLabel).toBe("subject to approvals and site availability");
    expect(prospect.lines[0]).toMatchObject({ placementId: null, conditional: true });

    const f = await eligible("WALL");
    await q(`UPDATE placement SET state = 'PAUSED' WHERE id = $1`, [f.placementId]);
    const paused = await create([line(f.placementId)]);
    expect(paused.quote.conditional).toBe(true);
    expect(paused.lines[0]!.conditional).toBe(true);
  });

  it("writes a PII-free audit event in the same transaction", async () => {
    const lead = await insertLead(database.pool, { name: "Zed Quartz", organization: "PiiCo Ltd", normalized_email: "zed.quartz@pii-check.test", brief: "private brief text" });
    const created = await create([line(null, { scopeNote: "SYNTHETIC private scope note", allocationRationale: "SYNTHETIC rationale text" })], { leadId: lead.id });
    const rows = (await q(`SELECT action, actor_id, metadata FROM audit_event WHERE entity_type = 'quote' AND entity_id = $1`, [created.quote.id])).rows;
    expect(rows.map((r) => r.action)).toEqual(["QUOTE_CREATED"]);
    expect(rows[0].actor_id).toBe(admin.id);
    const text = JSON.stringify(rows);
    for (const needle of ["Zed", "Quartz", "PiiCo", "pii-check", "private", "SYNTHETIC", "levy", "rationale"]) expect(text).not.toContain(needle);
    expect(Object.keys(rows[0].metadata).sort()).toEqual(["conditional", "leadId", "lines", "organizationId", "revision", "totalPesewas"]);
  });
});

describe("edit, send and the draft only rule", () => {
  it("replaces lines, recomputes totals, and rejects a stale version", async () => {
    const { f, q: created } = await draftWith();
    const edited = await quotes.updateQuote(db(), ctx(), created.quote.id, { expectedVersion: created.quote.version, holdDurationHours: 72, lines: [line(f.placementId, { mediaPesewas: 9000, taxPesewas: 0 })] }, "req_test", qd);
    expect(edited.quote.holdDurationHours).toBe(72);
    expect(edited.quote.version).toBe(created.quote.version + 1);
    expect(edited.quote.totalPesewas).toBe(String(9000 + 700 - 200));
    expect(edited.lines).toHaveLength(1);
    const stale = await errOf(quotes.updateQuote(db(), ctx(), created.quote.id, { expectedVersion: created.quote.version, holdDurationHours: 24 }, undefined, qd));
    expect(stale.code).toBe("VERSION_CONFLICT");
  });

  it("send needs lines, a future validity and a real future line range; then the quote is frozen", async () => {
    const empty = await create([]);
    const e1 = await errOf(send(empty.quote.id, empty.quote.version));
    expect(e1.fields).toHaveProperty("lines");
    expect(e1.fields).toHaveProperty("validUntil");
    const f = await eligible("WALL");
    const past = await create([line(f.placementId, { startDate: "2030-01-01", endDate: "2030-01-08" })], { validUntil: VALID_UNTIL });
    expect((await errOf(send(past.quote.id, past.quote.version))).fields).toHaveProperty("lines.0.endDate");

    const { q: ok } = await draftWith();
    const sent = await send(ok.quote.id, ok.quote.version);
    expect(sent.quote.status).toBe("SENT");
    expect(sent.quote.sentAt).toBeTruthy();
    expect(sent.allowedTransitions).toEqual(["ACCEPTED", "DECLINED", "EXPIRED", "WITHDRAWN"]);
    expect((await q(`SELECT count(*)::int AS n FROM reservation`)).rows[0].n).toBe(0);
    expect((await errOf(send(ok.quote.id, sent.quote.version))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(quotes.updateQuote(db(), ctx(), ok.quote.id, { expectedVersion: sent.quote.version, holdDurationHours: 10 }, undefined, qd))).code).toBe("INVALID_TRANSITION");
    // The database refuses the same edits from any other writer.
    await expectPgError(q(`UPDATE quote_line SET quantity = 2 WHERE quote_id = $1`, [ok.quote.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM quote_line WHERE quote_id = $1`, [ok.quote.id]), PG.integrity);
    await expectPgError(q(`UPDATE quote SET total_pesewas = 1, subtotal_pesewas = 1, tax_pesewas = 0 WHERE id = $1`, [ok.quote.id]), PG.integrity);
  });

  it("send re-evaluates eligibility: an approval that lapsed since drafting makes the quote conditional", async () => {
    const { f, q: drafted } = await draftWith();
    expect(drafted.quote.conditional).toBe(false);
    await q(`UPDATE placement SET state = 'PAUSED' WHERE id = $1`, [f.placementId]);
    const sent = await send(drafted.quote.id, drafted.quote.version);
    expect(sent.quote.conditional).toBe(true);
    expect(sent.quote.conditionalLabel).toBe("subject to approvals and site availability");
    expect(sent.lines[0]!.conditional).toBe(true);
  });
});

describe("database state machine", () => {
  async function sentQuote() {
    const { q: d } = await draftWith();
    return send(d.quote.id, d.quote.version);
  }
  const accept = (id: string) => q(`UPDATE quote SET status = 'ACCEPTED', accepted_at = now(), accepted_by = $2, terms_version = 't', contract_ref = 'SYNTHETIC-PROOF' WHERE id = $1`, [id, admin.id]);

  it("DECLINED, EXPIRED and WITHDRAWN quotes can never become ACCEPTED", async () => {
    for (const [status, extra] of [["DECLINED", "closed_reason = 'SYNTHETIC reason',"], ["EXPIRED", ""], ["WITHDRAWN", "closed_reason = 'SYNTHETIC reason',"]] as const) {
      const s = await sentQuote();
      await q(`UPDATE quote SET status = '${status}', ${extra} closed_at = now() WHERE id = $1`, [s.quote.id]);
      await expectPgError(accept(s.quote.id), PG.integrity);
      await expectPgError(q(`UPDATE quote SET status = 'SENT' WHERE id = $1`, [s.quote.id]), PG.integrity);
      await expectPgError(q(`UPDATE quote SET status = 'DRAFT', closed_at = NULL, closed_reason = NULL WHERE id = $1`, [s.quote.id]), PG.integrity);
      expect((await q(`SELECT status FROM quote WHERE id = $1`, [s.quote.id])).rows[0].status).toBe(status);
    }
  });

  it("DRAFT cannot jump to ACCEPTED, DECLINED or EXPIRED, and SENT cannot go back to DRAFT", async () => {
    const { q: d } = await draftWith();
    await expectPgError(accept(d.quote.id), PG.integrity);
    await expectPgError(q(`UPDATE quote SET status = 'DECLINED', closed_at = now(), closed_reason = 'x' WHERE id = $1`, [d.quote.id]), PG.integrity);
    await expectPgError(q(`UPDATE quote SET status = 'EXPIRED', closed_at = now() WHERE id = $1`, [d.quote.id]), PG.integrity);
    const s = await send(d.quote.id, d.quote.version);
    await expectPgError(q(`UPDATE quote SET status = 'DRAFT', sent_at = NULL WHERE id = $1`, [s.quote.id]), PG.integrity);
    await accept(s.quote.id);
  });

  it("closed states need a close time, and declined or withdrawn need a reason", async () => {
    const s = await sentQuote();
    await expectPgError(q(`UPDATE quote SET status = 'EXPIRED' WHERE id = $1`, [s.quote.id]), PG.check, "quote_closed_check");
    await expectPgError(q(`UPDATE quote SET status = 'WITHDRAWN', closed_at = now() WHERE id = $1`, [s.quote.id]), PG.check, "quote_closed_check");
    await expectPgError(q(`UPDATE quote SET closed_at = now() WHERE id = $1`, [s.quote.id]), PG.check, "quote_closed_check");
  });

  it("a revision chain cannot fork and the hold duration is bounded", async () => {
    const s = await sentQuote();
    const next = await quotes.amendQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, undefined, qd);
    await expectPgError(
      q(`INSERT INTO quote (organization_id, reference, created_by, subtotal_pesewas, total_pesewas, revision, supersedes_quote_id) VALUES ($1, 'QT-FORKTEST', $2, 0, 0, 2, $3)`, [orgId, admin.id, s.quote.id]),
      PG.unique,
      "quote_supersedes_key",
    );
    await expectPgError(q(`UPDATE quote SET hold_duration_hours = 0 WHERE id = $1`, [next.quote.id]), PG.check, "quote_hold_duration_check");
  });
});

describe("amendments and revisions", () => {
  it("amending a SENT quote creates revision + 1 as a draft, withdraws the old one and keeps its totals", async () => {
    const { q: d } = await draftWith();
    const s = await send(d.quote.id, d.quote.version);
    const next = await quotes.amendQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, "req_test", qd);
    expect(next.quote).toMatchObject({ status: "DRAFT", revision: 2, supersedesQuoteId: s.quote.id, reference: `${s.quote.reference}-R2`, validUntil: null, holdDurationHours: s.quote.holdDurationHours });
    expect(next.lines).toHaveLength(1);
    expect(next.lines[0]!.amountPesewas).toBe(s.lines[0]!.amountPesewas);
    expect(next.quote.totalPesewas).toBe(s.quote.totalPesewas);
    const old = await quotes.getQuote(db(), ctx(), s.quote.id, qd);
    expect(old.quote).toMatchObject({ status: "WITHDRAWN", totalPesewas: s.quote.totalPesewas, supersededByQuoteId: next.quote.id });
    // Only one successor per revision.
    expect((await errOf(quotes.amendQuote(db(), ctx(), s.quote.id, { expectedVersion: old.quote.version }, undefined, qd))).code).toBe("INVALID_TRANSITION");
    // A draft is edited, not amended.
    expect((await errOf(quotes.amendQuote(db(), ctx(), next.quote.id, { expectedVersion: next.quote.version }, undefined, qd))).code).toBe("INVALID_TRANSITION");
    // Third revision keeps a single -R suffix.
    const s2 = await quotes.updateQuote(db(), ctx(), next.quote.id, { expectedVersion: next.quote.version, validUntil: VALID_UNTIL }, undefined, qd).then((x) => send(x.quote.id, x.quote.version));
    const third = await quotes.amendQuote(db(), ctx(), s2.quote.id, { expectedVersion: s2.quote.version }, undefined, qd);
    expect(third.quote.reference).toBe(`${s.quote.reference}-R3`);
    expect(third.quote.revision).toBe(3);
  });

  it("an accepted quote keeps its totals and lines; amending it creates revision + 1 and leaves it ACCEPTED", async () => {
    const { q: d } = await draftWith();
    const s = await send(d.quote.id, d.quote.version);
    await q(`UPDATE quote SET status = 'ACCEPTED', accepted_at = now(), accepted_by = $2, terms_version = 't', contract_ref = 'SYNTHETIC-PROOF' WHERE id = $1`, [s.quote.id, admin.id]);
    await expectPgError(q(`UPDATE quote SET total_pesewas = 5, subtotal_pesewas = 5, tax_pesewas = 0 WHERE id = $1`, [s.quote.id]), PG.integrity);
    await expectPgError(q(`UPDATE quote_line SET media_pesewas = 1 WHERE quote_id = $1`, [s.quote.id]), PG.integrity);
    const current = await quotes.getQuote(db(), ctx(), s.quote.id, qd);
    expect((await errOf(quotes.updateQuote(db(), ctx(), s.quote.id, { expectedVersion: current.quote.version, holdDurationHours: 5 }, undefined, qd))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(quotes.closeQuote(db(), ctx(), s.quote.id, { expectedVersion: current.quote.version, status: "WITHDRAWN", reason: "x" }, undefined, qd))).code).toBe("INVALID_TRANSITION");
    const next = await quotes.amendQuote(db(), ctx(), s.quote.id, { expectedVersion: current.quote.version }, undefined, qd);
    expect(next.quote.revision).toBe(2);
    const after = await quotes.getQuote(db(), ctx(), s.quote.id, qd);
    expect(after.quote).toMatchObject({ status: "ACCEPTED", totalPesewas: s.quote.totalPesewas, supersededByQuoteId: next.quote.id });
    expect(after.lines[0]!.amountPesewas).toBe(s.lines[0]!.amountPesewas);
  });

  it("two concurrent amendments of one quote create exactly one revision", async () => {
    const { q: d } = await draftWith();
    const s = await send(d.quote.id, d.quote.version);
    const results = await Promise.allSettled([1, 2].map(() => quotes.amendQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, undefined, qd)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await q(`SELECT count(*)::int AS n FROM quote WHERE supersedes_quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
  });
});

describe("decline, withdraw and holds", () => {
  it("withdraw needs a reason, releases HELD rows, audits without the reason, and is final", async () => {
    const { f, q: d } = await draftWith();
    const s = await send(d.quote.id, d.quote.version);
    const unit = await insertRow(database.pool, "inventory_unit", { placement_id: f.placementId, unit_key: "WALL-1" });
    const lineId = s.lines[0]!.id;
    await insertHold(database.pool, unit, lineId, "2031-01-01", "2031-01-08");
    expect((await quotes.getQuote(db(), ctx(), s.quote.id, qd)).holds).toHaveLength(1);
    expect((await errOf(quotes.closeQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version, status: "WITHDRAWN", reason: " " }, undefined, qd))).code).toBe("VALIDATION_ERROR");
    const closed = await quotes.closeQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version, status: "WITHDRAWN", reason: "SYNTHETIC private withdrawal reason" }, "req_test", qd);
    expect(closed.quote).toMatchObject({ status: "WITHDRAWN", closedReason: "SYNTHETIC private withdrawal reason" });
    expect(closed.quote.closedAt).toBeTruthy();
    expect(closed.holds).toHaveLength(0);
    expect((await q(`SELECT state FROM reservation WHERE quote_line_id = $1`, [lineId])).rows.map((r) => r.state)).toEqual(["RELEASED"]);
    const audit = JSON.stringify((await q(`SELECT metadata FROM audit_event WHERE entity_id = $1 AND action = 'QUOTE_WITHDRAWN'`, [s.quote.id])).rows);
    expect(audit).toContain("releasedHolds");
    expect(audit).not.toContain("private");
    expect((await errOf(quotes.closeQuote(db(), ctx(), s.quote.id, { expectedVersion: closed.quote.version, status: "DECLINED", reason: "x" }, undefined, qd))).code).toBe("INVALID_TRANSITION");
  });

  it("DRAFT can be withdrawn but not declined; SENT can be declined", async () => {
    const { q: d } = await draftWith();
    expect((await errOf(quotes.closeQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version, status: "DECLINED", reason: "x" }, undefined, qd))).code).toBe("INVALID_TRANSITION");
    expect((await quotes.closeQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version, status: "WITHDRAWN", reason: "SYNTHETIC" }, undefined, qd)).quote.status).toBe("WITHDRAWN");
    const { q: d2 } = await draftWith();
    const s = await send(d2.quote.id, d2.quote.version);
    expect((await quotes.closeQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version, status: "DECLINED", reason: "SYNTHETIC" }, undefined, qd)).quote.status).toBe("DECLINED");
  });
});

describe("expiry", () => {
  it("a SENT quote past its validity becomes EXPIRED on read, releases holds and audits as SYSTEM; DRAFT is untouched", async () => {
    const { f, q: d } = await draftWith({ validUntil: "2030-06-01T13:00:00Z" });
    const s = await send(d.quote.id, d.quote.version);
    const unit = await insertRow(database.pool, "inventory_unit", { placement_id: f.placementId, unit_key: "WALL-1" });
    await insertHold(database.pool, unit, s.lines[0]!.id, "2031-02-01", "2031-02-08");
    const draft = await create([]);
    const later = { now: new Date("2030-06-01T14:00:00Z") };
    const read = await quotes.getQuote(db(), ctx(), s.quote.id, later);
    expect(read.quote.status).toBe("EXPIRED");
    expect(read.quote.closedAt).toBeTruthy();
    expect(read.holds).toHaveLength(0);
    expect((await q(`SELECT state FROM reservation WHERE quote_line_id = $1`, [s.lines[0]!.id])).rows[0].state).toBe("RELEASED");
    expect((await q(`SELECT actor_type, actor_id FROM audit_event WHERE entity_id = $1 AND action = 'QUOTE_EXPIRED'`, [s.quote.id])).rows).toEqual([{ actor_type: "SYSTEM", actor_id: null }]);
    expect((await quotes.getQuote(db(), ctx(), draft.quote.id, later)).quote.status).toBe("DRAFT");
    await expectPgError(q(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1`, [s.quote.id]), PG.integrity);
  });

  it("the sweep is bounded and concurrent sweeps do not collide", async () => {
    const f = await eligible("WALL");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const d = await create([line(f.placementId)], { validUntil: "2030-06-01T13:00:00Z" });
      ids.push((await send(d.quote.id, d.quote.version)).quote.id);
    }
    const later = new Date("2030-06-01T14:00:00Z");
    const one = await quotes.expireDueQuotes(db(), later, 1);
    expect(one.expired).toBe(1);
    const [a, b] = await Promise.all([quotes.expireDueQuotes(db(), later, 50), quotes.expireDueQuotes(db(), later, 50)]);
    expect(a.expired + b.expired).toBeGreaterThanOrEqual(2);
    const states = (await q(`SELECT status FROM quote WHERE id = ANY($1)`, [ids])).rows.map((r) => r.status);
    expect(states).toEqual(["EXPIRED", "EXPIRED", "EXPIRED"]);
  });
});

describe("lead and organization links", () => {
  it("links and unlinks a lead as explicit audited actions, never by contact details", async () => {
    const lead = await insertLead(database.pool, { name: "SYNTHETIC Lead", normalized_email: "same@contact.test" });
    const { q: d } = await draftWith();
    expect(d.quote.leadId).toBeNull();
    const linked = await quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version, leadId: lead.id }, "req_test");
    expect(linked.quote.leadId).toBe(lead.id);
    const same = await quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: linked.quote.version, leadId: lead.id });
    expect(same.quote.version).toBe(linked.quote.version);
    const unlinked = await quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: linked.quote.version, leadId: null });
    expect(unlinked.quote.leadId).toBeNull();
    const actions = (await q(`SELECT action, metadata FROM audit_event WHERE entity_id = $1 ORDER BY occurred_at, id`, [d.quote.id])).rows;
    expect(actions.map((a) => a.action)).toEqual(["QUOTE_CREATED", "QUOTE_LEAD_LINKED", "QUOTE_LEAD_UNLINKED"]);
    expect(JSON.stringify(actions)).not.toContain("contact.test");
    expect((await errOf(quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: unlinked.quote.version, leadId: randomUUID() }))).fields).toHaveProperty("leadId");
    expect((await errOf(quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: 1, leadId: lead.id }))).code).toBe("VERSION_CONFLICT");
  });

  it("re-points the organization only on a draft and only to an active organization", async () => {
    const other = await insertOrganization(database.pool);
    const { q: d } = await draftWith();
    const moved = await quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version, organizationId: other });
    expect(moved.quote.organizationId).toBe(other);
    expect(moved.organization.id).toBe(other);
    const suspended = await insertOrganization(database.pool, { lifecycle: "SUSPENDED" });
    expect((await errOf(quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: moved.quote.version, organizationId: suspended }))).fields).toHaveProperty("organizationId");
    const s = await send(d.quote.id, moved.quote.version);
    expect((await errOf(quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: s.quote.version, organizationId: orgId }))).code).toBe("INVALID_TRANSITION");
    // The lead link can still move while SENT, but not once accepted.
    const lead = await insertLead(database.pool, {});
    const withLead = await quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: s.quote.version, leadId: lead.id });
    expect(withLead.quote.leadId).toBe(lead.id);
    await acceptQuote(database.pool, { quoteId: d.quote.id, staffId: admin.id });
    const accepted = await quotes.getQuote(db(), ctx(), d.quote.id, qd);
    expect((await errOf(quotes.linkQuote(db(), ctx(), d.quote.id, { expectedVersion: accepted.quote.version, leadId: null }))).code).toBe("INVALID_TRANSITION");
  });
});

describe("list and read", () => {
  it("filters by status, organization and reference, and bounds the page", async () => {
    const other = await insertOrganization(database.pool, { display_name: "SYNTHETIC Filter Org" });
    const mine = await quotes.createQuote(db(), ctx(), { organizationId: other }, undefined, qd);
    const byOrg = await quotes.listQuotes(db(), ctx(), { organizationId: other }, qd);
    expect(byOrg.map((x) => x.id)).toEqual([mine.quote.id]);
    expect(byOrg[0]).toMatchObject({ organizationName: "SYNTHETIC Filter Org", lineCount: 0, status: "DRAFT" });
    expect((await quotes.listQuotes(db(), ctx(), { q: mine.quote.reference.toLowerCase() }, qd)).map((x) => x.id)).toEqual([mine.quote.id]);
    expect(await quotes.listQuotes(db(), ctx(), { organizationId: other, status: "SENT" }, qd)).toEqual([]);
    expect((await quotes.listQuotes(db(), ctx(), { limit: 1 }, qd)).length).toBe(1);
    expect((await errOf(quotes.listQuotes(db(), ctx(), { limit: 101 }, qd))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(quotes.listQuotes(db(), ctx(), { status: "BOOKED" }, qd))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(quotes.getQuote(db(), ctx(), "not-a-uuid", qd))).code).toBe("NOT_FOUND");
    expect((await errOf(quotes.getQuote(db(), ctx(), randomUUID(), qd))).code).toBe("NOT_FOUND");
  });

  it("shows an audit timeline and the revision chain", async () => {
    const { q: d } = await draftWith();
    const s = await send(d.quote.id, d.quote.version);
    const read = await quotes.getQuote(db(), ctx(), s.quote.id, qd);
    expect(read.timeline.map((t) => t.action)).toEqual(["QUOTE_CREATED", "QUOTE_SENT"]);
    expect(read.organization.displayName).toMatch(/SYNTHETIC/);
  });
});

describe("authorization on every method", () => {
  it("denies non-staff, inactive, unverified and anonymous callers and changes nothing", async () => {
    const { q: d } = await draftWith();
    const nonStaff = await makeStaff(database, { asStaff: false });
    const inactive = await makeStaff(database, { active: false });
    const revoked = await makeStaff(database);
    await deactivate(database, revoked.id);
    const unverified = await makeStaff(database);
    await unverify(database, unverified.id);
    const before = (await q(`SELECT (SELECT count(*) FROM quote)::int AS q, (SELECT count(*) FROM audit_event)::int AS a`)).rows[0];
    const id = d.quote.id;
    const calls = (c: { userId: string }) => [
      () => quotes.createQuote(db(), c, { organizationId: orgId }),
      () => quotes.listQuotes(db(), c, {}),
      () => quotes.getQuote(db(), c, id),
      () => quotes.updateQuote(db(), c, id, { expectedVersion: 1, holdDurationHours: 5 }),
      () => quotes.sendQuote(db(), c, id, { expectedVersion: 1 }),
      () => quotes.closeQuote(db(), c, id, { expectedVersion: 1, status: "WITHDRAWN", reason: "x" }),
      () => quotes.amendQuote(db(), c, id, { expectedVersion: 1 }),
      () => quotes.linkQuote(db(), c, id, { expectedVersion: 1, leadId: null }),
      () => getAvailability(db(), c, { placementId: randomUUID(), startDate: "2031-01-01", endDate: "2031-01-02" }),
    ];
    for (const who of [{ userId: nonStaff.id }, { userId: inactive.id }, { userId: revoked.id }, { userId: unverified.id }, { userId: "" }, {} as { userId: string }]) {
      for (const run of calls(who)) expect((await errOf(run())).code).toBe("FORBIDDEN");
    }
    expect((await q(`SELECT (SELECT count(*) FROM quote)::int AS q, (SELECT count(*) FROM audit_event)::int AS a`)).rows[0]).toEqual(before);
  });

  it("does not leak whether a foreign id exists to a caller who is not staff", async () => {
    const { q: d } = await draftWith();
    const nonStaff = await makeStaff(database, { asStaff: false });
    const known = await errOf(quotes.getQuote(db(), { userId: nonStaff.id }, d.quote.id));
    const unknown = await errOf(quotes.getQuote(db(), { userId: nonStaff.id }, randomUUID()));
    expect([known.code, known.message]).toEqual([unknown.code, unknown.message]);
  });
});

describe("indicative availability", () => {
  const range = { startDate: "2031-03-01", endDate: "2031-03-08" };

  it("counts free units, ignores lapsed holds, counts live holds and commitments, and treats adjacent ranges as free", async () => {
    const f = await eligible("SCREEN");
    await inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: (await inv.getCapacity(db(), ctx(), f.placementId, qd)).placement.version, paidCount: 3, hostCount: 1, activeFrom: null, activeLastDay: null }, undefined, qd);
    const open = await getAvailability(db(), ctx(), { placementId: f.placementId, ...range }, NOW);
    expect(open).toMatchObject({ indicative: true, eligible: true, sellableUnits: 3, availableUnits: 3, heldUnits: 0, committedUnits: 0, format: "SCREEN" });
    expect(JSON.stringify(open)).not.toContain("HOST");

    const units = (await q(`SELECT id, unit_key FROM inventory_unit WHERE placement_id = $1 AND sellable ORDER BY unit_key`, [f.placementId])).rows;
    const d = await create([line(f.placementId, { format: "SCREEN", quantity: 3 })]);
    const lineId = d.lines[0]!.id;
    await insertHold(database.pool, units[0].id, lineId, "2031-03-01", "2031-03-08");
    // A lapsed hold (expiry before now) does not block.
    await insertRow(database.pool, "reservation", { inventory_unit_id: units[1].id, quote_line_id: lineId, start_date: "2031-03-01", end_date: "2031-03-08", state: "HELD", hold_expires_at: "2030-05-01T00:00:00Z" });
    const b = await insertBookingFixture(database.pool);
    await insertRow(database.pool, "reservation", { inventory_unit_id: units[2].id, booking_line_id: b.bookingLineId, start_date: "2031-03-01", end_date: "2031-03-08", state: "COMMITTED" });

    const busy = await getAvailability(db(), ctx(), { placementId: f.placementId, ...range }, NOW);
    expect(busy).toMatchObject({ sellableUnits: 3, availableUnits: 1, heldUnits: 1, committedUnits: 1 });
    const adjacent = await getAvailability(db(), ctx(), { placementId: f.placementId, startDate: "2031-03-08", endDate: "2031-03-15" }, NOW);
    expect(adjacent.availableUnits).toBe(3);
    const overlap = await getAvailability(db(), ctx(), { placementId: f.placementId, startDate: "2031-03-07", endDate: "2031-03-09" }, NOW);
    expect(overlap.availableUnits).toBe(1);
  });

  it("respects unit active windows, reports an ineligible placement as unavailable, and bounds input", async () => {
    const f = await eligible("WALL");
    await inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: (await inv.getCapacity(db(), ctx(), f.placementId, qd)).placement.version, activeFrom: "2031-03-03", activeLastDay: null }, undefined, qd);
    expect((await getAvailability(db(), ctx(), { placementId: f.placementId, ...range }, NOW)).availableUnits).toBe(0);
    expect((await getAvailability(db(), ctx(), { placementId: f.placementId, startDate: "2031-03-03", endDate: "2031-03-08" }, NOW)).availableUnits).toBe(1);
    await q(`UPDATE placement SET state = 'PAUSED' WHERE id = $1`, [f.placementId]);
    expect(await getAvailability(db(), ctx(), { placementId: f.placementId, startDate: "2031-03-03", endDate: "2031-03-08" }, NOW)).toMatchObject({ eligible: false, availableUnits: 0 });

    for (const bad of [{ placementId: f.placementId, startDate: "2031-03-08", endDate: "2031-03-08" }, { placementId: f.placementId, startDate: "2031-01-01", endDate: "2034-01-01" }, { placementId: "nope", startDate: "2031-01-01", endDate: "2031-01-02" }, { placementId: f.placementId, startDate: "2031-01-01" }, { placementId: f.placementId, startDate: "2031-01-01", endDate: "2031-01-02", extra: "1" }]) {
      expect((await errOf(getAvailability(db(), ctx(), bad, NOW))).code).toBe("VALIDATION_ERROR");
    }
    expect((await errOf(getAvailability(db(), ctx(), { placementId: randomUUID(), startDate: "2031-01-01", endDate: "2031-01-02" }, NOW))).code).toBe("NOT_FOUND");
  });
});
