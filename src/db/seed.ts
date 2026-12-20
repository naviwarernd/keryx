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
