"use server";

import { redirect } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { revalidateCatalog } from "@/modules/catalog/revalidate";
import { updateSettings } from "@/modules/catalog/service";

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};
const orNull = (v: string): string | null => (v === "" ? null : v);

/** Public configuration only. There is no field here for credentials, keys or tokens. */
export async function updateSettingsAction(data: FormData): Promise<void> {
  const staff = await requirePageStaff();
  try {
    await updateSettings(getDb(), staff, {
      expectedVersion: Number(text(data, "expectedVersion")),
      allowPriceDisplay: data.get("allowPriceDisplay") === "on",
      contactEmail: orNull(text(data, "contactEmail")),
      contactWhatsapp: orNull(text(data, "contactWhatsapp")),
      termsVersion: orNull(text(data, "termsVersion")),
      founderContent: orNull(text(data, "founderContent")),
    });
    revalidateCatalog();
  } catch (error) {
    if (error instanceof AdminError) {
      const field = error.fields ? Object.keys(error.fields)[0] : undefined;
      const msg = error.fields && field ? error.fields[field] : undefined;
      redirect(`/admin/settings?${new URLSearchParams({ error: error.code, ...(field ? { field } : {}), ...(msg ? { msg: msg.slice(0, 200) } : {}) })}`);
    }
    throw error;
  }
  redirect("/admin/settings?notice=saved");
}
