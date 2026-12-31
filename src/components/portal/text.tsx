import Link from "next/link";
import { SignInButton } from "@/components/auth/SignInButton";
import { SignOutButton } from "@/components/auth/SignOutButton";
import type { PortalStatusLabel } from "@/modules/portal/types";

const dateOnly = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Africa/Accra" });
const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Accra" });

export const formatDay = (value: string): string => dateOnly.format(new Date(`${value.slice(0, 10)}T00:00:00Z`));
export const formatMoment = (value: string): string => dateTime.format(new Date(value));
/** Whole pesewas (decimal string) as "GHS 1,234.56". Display only. */
export function ghs(pesewas: string, currency = "GHS"): string {
  const value = BigInt(pesewas);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${currency} ${whole}.${(abs % 100n).toString().padStart(2, "0")}`;
}

/** Status chips carry the word, never colour alone. */
const CHIP: Record<PortalStatusLabel, string> = {
  "Awaiting creative": "border-midnight bg-white",
  "Payment pending": "border-midnight bg-white",
  Confirmed: "border-teal bg-white",
  Scheduled: "border-teal bg-white",
  Live: "border-teal bg-teal text-white",
  Completed: "border-midnight/60 bg-white",
  Cancelled: "border-midnight/60 bg-white",
};

export function StatusChip({ label, testId = "status-chip" }: { label: PortalStatusLabel; testId?: string }) {
  return (
    <span data-testid={testId} className={`inline-block rounded-full border-2 px-3 py-0.5 text-sm font-semibold ${CHIP[label]}`}>
      {label}
    </span>
  );
}

export function PortalSignIn({ callbackURL = "/portal" }: { callbackURL?: string }) {
  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-bold sm:text-4xl">Advertiser portal</h1>
      <p>Sign in with the Google account your invitation was issued for.</p>
      <SignInButton callbackURL={callbackURL} errorCallbackURL="/portal?error=1" />
    </div>
  );
}

export function PortalDenied() {
  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-bold sm:text-4xl">No portal access</h1>
      <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
        This account does not have access to an advertiser portal.
      </p>
      <p>
        If Keryx sent you an invitation link, open it while signed in with the Google account the invitation was issued for. Otherwise ask
        your Keryx contact to check your access.
      </p>
      <SignOutButton redirectTo="/portal" />
    </div>
  );
}

export function PortalNotFound() {
  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-bold sm:text-4xl">Campaign not found</h1>
      <p>We could not find that campaign in your account.</p>
      <Link href="/portal" className="font-semibold underline underline-offset-2 hover:text-teal">
        Back to your campaigns
      </Link>
    </div>
  );
}
