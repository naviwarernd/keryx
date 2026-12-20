import { z } from "zod";
import { INVENTORY_OPERATIONAL_STATES } from "@/db/schema/inventory";
import { zodFields } from "@/modules/leads/admin-schema";
import { isValidDateString } from "./dates";
import { MAX_HOST_UNITS, MAX_PAID_UNITS } from "./types";

export { zodFields };

const version = z.number().int().min(1).max(2_000_000_000);
const day = z.string().refine(isValidDateString, "Use a real date as YYYY-MM-DD");

/**
 * Counts are the founder's actual approved numbers and are never defaulted. The dates are planned local
 * dates (Africa/Accra): the first active day and the last active day, both inclusive. Null leaves that side open.
 */
const windowFields = {
  activeFrom: day.nullable().optional(),
  activeLastDay: day.nullable().optional(),
};

const windowOrder = (v: { activeFrom?: string | null; activeLastDay?: string | null }) =>
  !v.activeFrom || !v.activeLastDay || v.activeLastDay >= v.activeFrom;
const windowOrderIssue = { message: "The last active day cannot be before the first active day", path: ["activeLastDay"] };

export const setCapacitySchema = z
  .strictObject({
    expectedVersion: version,
    /** Screens only: the approved number of sellable paid units. */
    paidCount: z.number().int().min(1).max(MAX_PAID_UNITS).optional(),
    /** Screens only: the number of host reserved units. They are never sellable. Zero is a valid explicit answer. */
    hostCount: z.number().int().min(0).max(MAX_HOST_UNITS).optional(),
    ...windowFields,
  })
  .refine(windowOrder, windowOrderIssue);

export const updateUnitSchema = z
  .strictObject({
    expectedVersion: version,
    operationalState: z.enum(INVENTORY_OPERATIONAL_STATES).optional(),
    sellable: z.boolean().optional(),
    ...windowFields,
  })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), { message: "Nothing to change" })
  .refine(windowOrder, windowOrderIssue);

export const expiringQuerySchema = z.object({ days: z.number().int().min(1).max(365) });
