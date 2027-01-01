import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { MIGRATIONS_FOLDER, runMigrations } from "./migrate";

/**
 * Migration upgrade and backup/restore rehearsal against disposable databases. Used by
 * `pnpm db:rehearse` and tests/integration/migration-upgrade.test.ts. It never prints connection strings.
 * Release A has two migrations: 0000 (schema) and 0001 (append-only and immutability triggers); together they are
 * the v0.11.0 schema. Release B adds 0002 (tables), 0003 (btree_gist, exclusion constraint, triggers), 0004 (inventory unit guard trigger) and 0005 (quote columns, state machine and draft-only line triggers). The
 * rehearsal covers (a) a full apply to an empty database, (b) 0000 to the latest with synthetic rows, and
 * (c) the real v0.11.0 upgrade (0000+0001 to latest, which now includes migrations 0002 to 0012) with synthetic Release A rows,
 * then synthetic Release B rows beside them with constraint checks, followed by backup and restore when pg_dump exists.
 */

export type RehearsalStep = { name: string; status: "ok" | "NOT VERIFIED"; detail?: string };

/** Release A triggers (migration 0001). The v0.11.0 schema is migrations 0000 + 0001. */
export const RELEASE_A_TRIGGERS = ["audit_event_append_only", "audit_event_no_truncate", "lead_immutable_fields", "lead_note_append_only", "lead_note_no_truncate"];
/** Release B triggers (migration 0003, plus inventory_unit_guard from 0004, the quote state machine from 0005 and the billing guards from 0006, the booking operations guards from 0007, the delivery guards from 0011, the host statement guards from 0012). */
export const RELEASE_B_TRIGGERS = [
  "booking_activation_append_only",
  "booking_cancellation_append_only",
  "booking_gate_record_append_only",
  "booking_immutable_fields",
  "booking_line_guard",
  "booking_line_immutable",
  "booking_requires_accepted_quote",
  "booking_schedule_immutable",
  "booking_state_machine",
  "creative_version_immutable",
  "delivery_coverage_append_only",
  "delivery_creative_map_deactivate_only",
  "delivery_device_map_deactivate_only",
  "evidence_final_immutable",
  "evidence_no_delete",
  "evidence_review_fields_only",
  "host_agreement_append_only",
  "incident_no_delete",
  "incident_resolved_final",
  "ingestion_batch_append_only",
  "inventory_unit_guard",
  "invoice_immutable",
  "invoice_totals_match_quote",
  "invoice_void_final",
  "invoice_void_requires_no_live_payments",
  "payment_adjustment_guard",
  "payment_adjustment_immutable",
  "payment_record_immutable",
  "payment_record_insert_guard",
  "payment_record_state_machine",
  "quote_accepted_immutable",
  "quote_line_draft_only",
  "quote_line_frozen_when_accepted",
  "quote_state_machine",
  "report_published_immutable",
  "reservation_unit_guard",
  "settlement_guard",
  "settlement_payout_append_only",
];
export const EXPECTED_TRIGGERS = [...RELEASE_A_TRIGGERS, ...RELEASE_B_TRIGGERS].sort();
/** Release B tables added by migration 0002 (additive; empty after an upgrade). */
export const RELEASE_B_TABLES = [
  "booking",
  "booking_activation",
  "booking_cancellation",
  "booking_gate_record",
  "booking_line",
  "booking_schedule",
  "creative_version",
  "delivery_coverage",
  "delivery_creative_map",
  "delivery_device_map",
  "delivery_event",
  "evidence",
  "file_asset",
  "incident",
  "ingestion_batch",
  "inventory_unit",
  "invitation",
  "invoice",
  "membership",
  "organization",
  "payment_adjustment",
  "payment_record",
  "quote",
  "quote_line",
  "report",
  "reservation",
  "settlement",
];

/** Copies the first `count` migrations (by journal order) into a temp folder usable as a migrationsFolder. */
export function migrationsPrefix(count: number, source = MIGRATIONS_FOLDER): { folder: string; cleanup: () => void } {
  const journal = JSON.parse(readFileSync(join(source, "meta", "_journal.json"), "utf8")) as { entries: Array<{ tag: string }> };
  if (count < 1 || count > journal.entries.length) throw new Error(`Migration count must be between 1 and ${journal.entries.length}.`);
  const folder = mkdtempSync(join(tmpdir(), "keryx-migrations-"));
  mkdirSync(join(folder, "meta"));
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(source, "meta", "_journal.json"), "utf8")), entries: journal.entries.slice(0, count) }));
  for (const entry of journal.entries.slice(0, count)) copyFileSync(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return { folder, cleanup: () => rmSync(folder, { recursive: true, force: true }) };
}

export function withDatabaseName(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

/**
 * Idle clients can receive 57P01 when the scratch database is force-dropped. Without a listener the pool
 * re-emits that as an unhandled error (which also serializes the client, including its password).
 */
function ignorePoolError(): void {}

/** Creates an empty scratch database on the admin connection, runs `fn`, and always drops it. */
export async function withScratchDatabase<T>(adminUrl: string, fn: (url: string, pool: Pool) => Promise<T>): Promise<T> {
  const name = `keryx_rehearse_${randomBytes(6).toString("hex")}`;
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  admin.on("error", ignorePoolError);
  let pool: Pool | undefined;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const url = withDatabaseName(adminUrl, name);
    pool = new Pool({ connectionString: url, max: 2 });
    pool.on("error", ignorePoolError);
    return await fn(url, pool);
  } finally {
    await pool?.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
    await admin.end();
  }
}

export async function listTables(pool: Pool): Promise<string[]> {
  const result = await pool.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`);
  return result.rows.map((r) => r.table_name);
}

export async function listTriggers(pool: Pool): Promise<string[]> {
  const result = await pool.query<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname`);
  return result.rows.map((r) => r.tgname);
}

export async function rowCounts(pool: Pool): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await listTables(pool)) {
    counts[table] = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0]!.n;
  }
  return counts;
}

/** Synthetic rows written at the "previous release" point (before 0001). */
export async function insertSyntheticRows(pool: Pool): Promise<void> {
  const lead = await pool.query<{ id: string }>(
    `INSERT INTO lead (reference, type, name, organization, normalized_email, consent_version, consent_ack_at)
     VALUES ('KX-REHEARS1', 'ADVERTISER', 'SYNTHETIC Rehearsal', 'SYNTHETIC Org', 'rehearsal@example.test', 'v1', now()) RETURNING id`,
  );
  const leadId = lead.rows[0]!.id;
  await pool.query(`INSERT INTO "user" (id, name, email, email_verified) VALUES ('u_rehearsal', 'SYNTHETIC Staff', 'staff.rehearsal@example.test', true)`);
  await pool.query(`INSERT INTO staff (user_id, role) VALUES ('u_rehearsal', 'ADMIN')`);
  await pool.query(`INSERT INTO lead_note (lead_id, author_staff_id, body) VALUES ($1, 'u_rehearsal', 'SYNTHETIC note')`, [leadId]);
  await pool.query(`INSERT INTO audit_event (actor_type, entity_type, entity_id, action) VALUES ('SYSTEM', 'lead', $1, 'rehearsal.created')`, [leadId]);
}

/** Counts of the synthetic Release B rows written by insertSyntheticReleaseBRows. */
export const SYNTHETIC_B_ROWS = { organization: 1, site: 1, placement: 1, inventory_unit: 1, quote: 1, quote_line: 2, reservation: 1 } as const;

/**
 * Synthetic Release B rows, written after the upgrade from v0.11.0 (raw SQL, labelled SYNTHETIC, no real data).
 * Requires the staff user written by insertSyntheticRows. Returns the ids the constraint checks need.
 */
export async function insertSyntheticReleaseBRows(pool: Pool): Promise<{ unitId: string; lineIds: [string, string] }> {
  const one = async (sql: string, params: unknown[] = []) => (await pool.query<{ id: string }>(sql, params)).rows[0]!.id;
  const orgId = await one(`INSERT INTO organization (display_name) VALUES ('SYNTHETIC Rehearsal Org') RETURNING id`);
  const siteId = await one(`INSERT INTO site (internal_name, public_title, slug, type_context, area, city) VALUES ('SYNTHETIC', 'SYNTHETIC', 'rehearsal-site', 'venue', 'Area', 'City') RETURNING id`);
  const placementId = await one(`INSERT INTO placement (site_id, public_slug, format, public_title, capacity) VALUES ($1, 'rehearsal-placement', 'WALL', 'SYNTHETIC', 1) RETURNING id`, [siteId]);
  const unitId = await one(`INSERT INTO inventory_unit (placement_id, unit_key, sellable) VALUES ($1, 'WALL-1', true) RETURNING id`, [placementId]);
  const quoteId = await one(`INSERT INTO quote (organization_id, reference, created_by, subtotal_pesewas, tax_pesewas, total_pesewas) VALUES ($1, 'Q-REHEARS1', 'u_rehearsal', 2000, 0, 2000) RETURNING id`, [orgId]);
  const line = `INSERT INTO quote_line (quote_id, placement_id, format, start_date, end_date, quantity, unit_rate_pesewas, media_pesewas, production_pesewas, discount_pesewas, tax_pesewas, amount_pesewas, scope_snapshot)
    VALUES ($1, $2, 'WALL', '2031-01-01', '2031-01-08', 1, 1000, 1000, 0, 0, 0, 1000, '{"note":"SYNTHETIC"}') RETURNING id`;
  const lineA = await one(line, [quoteId, placementId]);
  const lineB = await one(line, [quoteId, placementId]);
  await pool.query(
    `INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, '2031-01-01', '2031-01-08', 'HELD', '2099-01-01T00:00:00Z')`,
    [unitId, lineA],
  );
  return { unitId, lineIds: [lineA, lineB] };
}

async function hasReservationExclusion(pool: Pool): Promise<boolean> {
  const result = await pool.query(`SELECT 1 FROM pg_constraint WHERE conname = 'reservation_active_exclusion' AND contype = 'x'`);
  return result.rowCount === 1;
}

function sqlState(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => "succeeded",
    (error: { code?: string }) => error.code ?? "unknown",
  );
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Rehearsal check failed: ${message}`);
}

/** Looks for a PostgreSQL client tool on PATH, then in the embedded-postgres native bin directories. */
export function findPgTool(name: "pg_dump" | "pg_restore"): string | null {
  const onPath = spawnSync(name, ["--version"], { stdio: "ignore" });
  if (!onPath.error && onPath.status === 0) return name;
  const root = join(process.cwd(), "node_modules", ".pnpm");
  if (existsSync(root)) {
    for (const dir of readdirSync(root).filter((d) => d.startsWith("@embedded-postgres+"))) {
      const candidate = join(root, dir, "node_modules", "@embedded-postgres", dir.slice("@embedded-postgres+".length).replace(/@.*$/, ""), "native", "bin", name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Connection parts passed through PG* variables so the URL never appears in arguments or output. */
function pgEnv(url: string): NodeJS.ProcessEnv {
  const parsed = new URL(url);
  return {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || "5432",
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: parsed.pathname.slice(1),
  };
}

function runTool(tool: string, args: string[], url: string): void {
  const result = spawnSync(tool, args, { env: pgEnv(url), stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  if (result.error || result.status !== 0) throw new Error(`${tool} failed${result.stderr ? `: ${result.stderr.split("\n")[0]}` : ""}`);
}

/** Dumps `sourceUrl` and restores into `targetUrl`. Returns false when pg_dump or pg_restore is unavailable. */
export function dumpAndRestore(sourceUrl: string, targetUrl: string): boolean {
  const dump = findPgTool("pg_dump");
  const restore = findPgTool("pg_restore");
  if (!dump || !restore) return false;
  const dir = mkdtempSync(join(tmpdir(), "keryx-dump-"));
  const file = join(dir, "backup.dump");
  try {
    runTool(dump, ["--format=custom", "--no-owner", "--no-privileges", `--file=${file}`], sourceUrl);
    // pg_restore ignores PGDATABASE; without --dbname it prints a script instead of restoring.
    // Only the database name is passed as an argument. Host, user and password stay in PG* variables.
    const targetDb = decodeURIComponent(new URL(targetUrl).pathname.slice(1));
    runTool(restore, ["--no-owner", "--no-privileges", "--exit-on-error", `--dbname=${targetDb}`, file], targetUrl);
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function rehearseMigrations(adminUrl: string): Promise<RehearsalStep[]> {
  const steps: RehearsalStep[] = [];

  // (a) All migrations onto an empty database.
  await withScratchDatabase(adminUrl, async (url, pool) => {
    assert((await listTables(pool)).length === 0, "scratch database must start empty");
    await runMigrations(url);
    const tables = await listTables(pool);
    assert(tables.includes("lead") && tables.includes("audit_event") && tables.includes("rate_limit_window"), "expected Release A tables after a full apply");
    for (const table of RELEASE_B_TABLES) assert(tables.includes(table), `expected Release B table ${table} after a full apply`);
    assert(await hasReservationExclusion(pool), "expected reservation_active_exclusion after a full apply");
    assert(JSON.stringify(await listTriggers(pool)) === JSON.stringify(EXPECTED_TRIGGERS), "expected append-only and immutability triggers after a full apply");
    steps.push({ name: "apply all migrations to an empty database", status: "ok", detail: `${tables.length} tables, ${EXPECTED_TRIGGERS.length} triggers` });
  });

  // (b) Upgrade from the previous point (0000 only), with data present.
  await withScratchDatabase(adminUrl, async (url, pool) => {
    const previous = migrationsPrefix(1);
    try {
      await runMigrations(url, previous.folder);
    } finally {
      previous.cleanup();
    }
    assert((await listTriggers(pool)).length === 0, "the 0000 point must not have the 0001 triggers yet");
    await insertSyntheticRows(pool);
    const before = await rowCounts(pool);
    const beforeLead = (await pool.query(`SELECT reference, name, normalized_email FROM lead`)).rows;

    await runMigrations(url);
    const afterCounts = await rowCounts(pool);
    for (const [table, count] of Object.entries(before)) assert(afterCounts[table] === count, `row count of ${table} changed during the upgrade`);
    assert(JSON.stringify((await pool.query(`SELECT reference, name, normalized_email FROM lead`)).rows) === JSON.stringify(beforeLead), "lead values changed during the upgrade");
    assert(JSON.stringify(await listTriggers(pool)) === JSON.stringify(EXPECTED_TRIGGERS), "triggers missing after the upgrade");
    assert((await sqlState(pool.query(`UPDATE audit_event SET action = 'tampered'`))) === "23000", "audit_event must be append-only after the upgrade");
    assert((await sqlState(pool.query(`DELETE FROM lead_note`))) === "23000", "lead_note must be append-only after the upgrade");
    steps.push({ name: "upgrade 0000 to the latest migration with synthetic rows", status: "ok", detail: "rows preserved, triggers now block UPDATE and DELETE" });
  });

  // (c) The v0.11.0 schema (0000 + 0001) upgraded to the Release B migrations, with data present, then backup and restore.
  await withScratchDatabase(adminUrl, async (url, pool) => {
    const v011 = migrationsPrefix(2);
    try {
      await runMigrations(url, v011.folder);
    } finally {
      v011.cleanup();
    }
    assert(JSON.stringify(await listTriggers(pool)) === JSON.stringify(RELEASE_A_TRIGGERS), "v0.11.0 point must have exactly the Release A triggers");
    assert(!(await listTables(pool)).includes("reservation"), "v0.11.0 point must not have Release B tables");
    await insertSyntheticRows(pool);
    const before = await rowCounts(pool);
    const beforeLead = (await pool.query(`SELECT reference, name, normalized_email FROM lead`)).rows;

    await runMigrations(url);
    const after = await rowCounts(pool);
    for (const [table, count] of Object.entries(before)) assert(after[table] === count, `row count of ${table} changed during the Release B upgrade`);
    for (const table of RELEASE_B_TABLES) assert(after[table] === 0, `${table} must exist and start empty after the upgrade`);
    assert(JSON.stringify((await pool.query(`SELECT reference, name, normalized_email FROM lead`)).rows) === JSON.stringify(beforeLead), "lead values changed during the Release B upgrade");
    assert(JSON.stringify(await listTriggers(pool)) === JSON.stringify(EXPECTED_TRIGGERS), "triggers missing after the Release B upgrade");
    assert((await sqlState(pool.query(`UPDATE audit_event SET action = 'tampered'`))) === "23000", "audit_event must stay append-only after the Release B upgrade");
    assert(await hasReservationExclusion(pool), "reservation_active_exclusion missing after the Release B upgrade");
    steps.push({ name: "upgrade v0.11.0 (0000+0001) to Release B with synthetic rows", status: "ok", detail: `rows preserved, ${RELEASE_B_TABLES.length} new tables empty, exclusion constraint and triggers present` });

    // Re-running the migrator on an up-to-date database is a no-op, and Release B rows can then be written beside the Release A rows.
    await runMigrations(url);
    assert(JSON.stringify(await rowCounts(pool)) === JSON.stringify(after), "a second migrator run changed row counts");
    const { unitId, lineIds } = await insertSyntheticReleaseBRows(pool);
    const withB = await rowCounts(pool);
    for (const [table, count] of Object.entries(before)) {
      if (table in SYNTHETIC_B_ROWS) continue; // site and placement are Release A tables that the synthetic B fixture also writes to
      assert(withB[table] === count, `Release A table ${table} changed while Release B rows were written`);
    }
    for (const [table, count] of Object.entries(SYNTHETIC_B_ROWS)) assert(withB[table] === count, `expected ${count} synthetic ${table} row(s)`);
    assert(JSON.stringify((await pool.query(`SELECT reference, name, normalized_email FROM lead`)).rows) === JSON.stringify(beforeLead), "lead values changed after Release B rows were written");
    assert((await sqlState(pool.query(`INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, '2031-01-05', '2031-01-12', 'HELD', '2099-01-01T00:00:00Z')`, [unitId, lineIds[1]]))) === "23P01", "an overlapping hold must violate reservation_active_exclusion (btree_gist)");
    assert((await sqlState(pool.query(`UPDATE quote SET status = 'ACCEPTED' WHERE reference = 'Q-REHEARS1'`))) === "23000", "quote state machine must refuse DRAFT to ACCEPTED");
    assert((await sqlState(pool.query(`UPDATE lead SET reference = 'KX-CHANGED'`))) === "23000", "lead immutability trigger must still hold");
    steps.push({ name: "seed synthetic Release B rows after the upgrade and verify constraints", status: "ok", detail: "Release A rows unchanged, btree_gist exclusion, quote state machine and lead immutability enforced" });

    // (d) Backup and restore.
    const restored = await withScratchDatabase(adminUrl, async (targetUrl, targetPool) => {
      if (!dumpAndRestore(url, targetUrl)) return null;
      const counts = await rowCounts(targetPool);
      const source = await rowCounts(pool);
      const triggers = await listTriggers(targetPool);
      return { same: JSON.stringify(counts) === JSON.stringify(source), triggers, exclusion: await hasReservationExclusion(targetPool) };
    });
    if (restored === null) {
      steps.push({ name: "backup and restore (pg_dump to pg_restore)", status: "NOT VERIFIED", detail: "pg_dump and pg_restore are not on PATH and the embedded-postgres package ships only initdb, pg_ctl and postgres" });
    } else {
      assert(restored.same, "row counts differ after restore");
      assert(JSON.stringify(restored.triggers) === JSON.stringify(EXPECTED_TRIGGERS), "triggers missing after restore");
      assert(restored.exclusion, "reservation_active_exclusion missing after restore");
      steps.push({ name: "backup and restore (pg_dump to pg_restore)", status: "ok", detail: "Release A and synthetic Release B row counts, triggers and exclusion constraint match" });
    }
  });

  return steps;
}
