import "server-only";
import { notFound, redirect } from "next/navigation";
import { requireStaff, StaffAccessError, type StaffContext } from "@/modules/identity/access";

/** requireStaff for pages and actions: sends signed-out visitors to /login and shows 404 to everyone else denied. */
export async function requirePageStaff(): Promise<StaffContext> {
  try {
    return await requireStaff();
  } catch (error) {
    if (error instanceof StaffAccessError) {
      if (error.reason === "NO_SESSION" || error.reason === "SESSION_EXPIRED") redirect("/login");
      notFound();
    }
    throw error;
  }
}
