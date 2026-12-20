import { z } from "zod";
import { MEMBERSHIP_ROLES } from "@/db/schema/tenancy";
import { zodFields } from "@/modules/leads/admin-schema";

export { zodFields };

const text = (max: number) => z.string().trim().min(1).max(max);
const version = z.number().int().min(1).max(2_000_000_000);

export const organizationCreateSchema = z.strictObject({
  displayName: text(160),
  billingName: z.string().trim().max(160).nullable().optional(),
  billingContact: z.string().trim().max(200).nullable().optional(),
});

export const inviteSchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  role: z.enum(MEMBERSHIP_ROLES),
});

export const revokeMembershipSchema = z.strictObject({ expectedVersion: version });

export const acceptSchema = z.strictObject({ token: z.string().min(1).max(200) });
