import { type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

/**
 * Synthetic development data. Policy: seeding is allowed ONLY when APP_ENV is exactly
 * "development". Preview, test, production and an unset APP_ENV are all refused, because
 * previews can share infrastructure with real data. Everything seeded is clearly fake:
 * example.test addresses, SYNTHETIC names, no prices, nothing published.
 */
export class SeedRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeedRefusedError";
  }
}

export function assertSeedAllowed(env: Record<string, string | undefined>): void {
  const appEnv = env.APP_ENV;
  if (appEnv !== "development") {
    throw new SeedRefusedError(
      `Refusing to seed: APP_ENV must be exactly "development" (got ${appEnv ? `"${appEnv}"` : "unset"}). Synthetic seed data is never written to other environments.`,
    );
  }
  if (env.NODE_ENV === "production") {
    throw new SeedRefusedError("Refusing to seed: NODE_ENV is production.");
  }
}

const PREVIEW_NAME_ALLOWED = /(preview|test|dev)/i;
const PREVIEW_NAME_FORBIDDEN = /prod/i;

/** Extracts the database name and host without ever echoing the connection string. */
function describeDatabase(databaseUrl: string | undefined): { name: string; host: string } | null {
  if (!databaseUrl) return null;
  try {
    const parsed = new URL(databaseUrl);
    return { name: decodeURIComponent(parsed.pathname.replace(/^\//, "")), host: parsed.hostname };
  } catch {
    return null;
  }
}

/**
 * Guard for the preview seed (db:seed:preview). Every condition must hold, and messages never contain
 * the connection string:
 *  - APP_ENV is exactly "preview"
 *  - SEED_CONFIRM_SYNTHETIC is exactly "yes"
 *  - an explicit database label is given and equals the database name or host in DATABASE_URL
 *  - that database name contains "preview", "test" or "dev" and neither the name nor the host contains "prod"
 */
export function assertPreviewSeedAllowed(env: Record<string, string | undefined>, databaseLabel: string | undefined): void {
  if (env.APP_ENV !== "preview") {
    throw new SeedRefusedError(`Refusing to seed: APP_ENV must be exactly "preview" (got ${env.APP_ENV ? `"${env.APP_ENV}"` : "unset"}).`);
  }
  if (env.SEED_CONFIRM_SYNTHETIC !== "yes") {
    throw new SeedRefusedError('Refusing to seed: set SEED_CONFIRM_SYNTHETIC=yes to confirm the data is synthetic.');
  }
  const label = databaseLabel?.trim();
  if (!label) {
    throw new SeedRefusedError("Refusing to seed: pass --database-label=<name> (or SEED_DATABASE_LABEL) naming the target database.");
  }
  const target = describeDatabase(env.DATABASE_URL);
  if (!target || !target.name) {
    throw new SeedRefusedError("Refusing to seed: DATABASE_URL is missing or has no database name.");
  }
  if (label !== target.name && label !== target.host) {
    throw new SeedRefusedError("Refusing to seed: the database label does not match the database name or host in DATABASE_URL.");
  }
  if (PREVIEW_NAME_FORBIDDEN.test(target.name) || PREVIEW_NAME_FORBIDDEN.test(target.host) || PREVIEW_NAME_FORBIDDEN.test(label)) {
    throw new SeedRefusedError('Refusing to seed: the target database name or host contains "prod".');
  }
  if (!PREVIEW_NAME_ALLOWED.test(target.name)) {
    throw new SeedRefusedError('Refusing to seed: the database name must contain "preview", "test" or "dev".');
  }
}

/** Reads --database-label=<value> or --database-label <value>, falling back to SEED_DATABASE_LABEL. */
export function parseDatabaseLabel(argv: readonly string[], env: Record<string, string | undefined>): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--database-label=")) return arg.slice("--database-label=".length);
    if (arg === "--database-label") return argv[i + 1];
  }
  return env.SEED_DATABASE_LABEL;
}

export type SeedDb = NodePgDatabase<typeof schema>;

const SYNTHETIC_SITES = [
  { slug: "synthetic-demo-site-a", internalName: "SYNTHETIC demo site A", publicTitle: "SYNTHETIC demo site A", area: "Demo Area A" },
  { slug: "synthetic-demo-site-b", internalName: "SYNTHETIC demo site B", publicTitle: "SYNTHETIC demo site B", area: "Demo Area B" },
] as const;

const SYNTHETIC_LEADS = [
  {
    reference: "KX-SYNTH001",
    type: "ADVERTISER" as const,
    name: "SYNTHETIC Advertiser Contact",
    organization: "SYNTHETIC Demo Brand",
    normalizedEmail: "advertiser@example.test",
    productInterest: "UNSURE" as const,
    area: "Demo Area A",
  },
  {
    reference: "KX-SYNTH002",
    type: "HOST" as const,
    name: "SYNTHETIC Host Contact",
    organization: "SYNTHETIC Demo Venue",
    normalizedEmail: "host@example.test",
    hostType: "BOTH" as const,
    area: "Demo Area B",
  },
];

/** Idempotent: safe to run repeatedly. The caller must have passed assertSeedAllowed. */
export async function seedDevelopment(db: SeedDb): Promise<void> {
  await db.transaction(async (tx) => {
    for (const s of SYNTHETIC_SITES) {
      await tx
        .insert(schema.site)
        .values({ ...s, typeContext: "SYNTHETIC commercial venue", city: "Demo City", state: "DRAFT" })
        .onConflictDoNothing({ target: schema.site.slug });
    }
    const sites = await tx.select({ id: schema.site.id, slug: schema.site.slug }).from(schema.site);
    const siteId = (slug: string) => {
      const found = sites.find((s) => s.slug === slug);
      if (!found) throw new Error(`Seed site missing: ${slug}`);
      return found.id;
    };

    // Draft, unpublished, unpriced. Screen capacity stays 0 until a real approved capacity exists.
    await tx
      .insert(schema.placement)
      .values([
        {
          siteId: siteId("synthetic-demo-site-a"),
          publicSlug: "synthetic-demo-wall-a",
          format: "WALL",
          publicTitle: "SYNTHETIC demo wall",
          capacity: 1,
          state: "DRAFT",
        },
        {
          siteId: siteId("synthetic-demo-site-b"),
          publicSlug: "synthetic-demo-screen-b",
          format: "SCREEN",
          publicTitle: "SYNTHETIC demo screen",
          capacity: 0,
          state: "DRAFT",
        },
      ])
      .onConflictDoNothing({ target: schema.placement.publicSlug });

    for (const s of SYNTHETIC_SITES) {
      await tx
        .insert(schema.readinessRecord)
        .values({ siteId: siteId(s.slug), requirementType: "RIGHTS", status: "PENDING" })
        .onConflictDoNothing();
    }

    await tx
      .insert(schema.lead)
      .values(SYNTHETIC_LEADS.map((l) => ({ ...l, consentVersion: "synthetic-v0", consentAckAt: new Date("2000-01-01T00:00:00Z") })))
      .onConflictDoNothing({ target: schema.lead.reference });

    await tx.insert(schema.publicSettings).values({ id: 1 }).onConflictDoNothing({ target: schema.publicSettings.id });
  });
}
