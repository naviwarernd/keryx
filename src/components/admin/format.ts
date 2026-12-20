const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Accra" });
const dateOnly = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Africa/Accra" });

export const formatDateTime = (value: Date | null | undefined): string => (value ? dateTime.format(value) : "Not set");
export const formatDate = (value: Date | null | undefined): string => (value ? dateOnly.format(value) : "Not set");
/** yyyy-mm-dd for a date input. Africa/Accra is UTC+0, so the UTC date is the local date. */
export const toDateInput = (value: Date | null | undefined): string => (value ? value.toISOString().slice(0, 10) : "");

const WORDS: Record<string, string> = {
  NEW: "New",
  CONTACTED: "Contacted",
  QUALIFIED: "Qualified",
  WON: "Won",
  LOST: "Lost",
  INVALID: "Invalid",
  DUPLICATE: "Duplicate",
  ADVERTISER: "Advertiser",
  HOST: "Host",
  EMAIL: "Email",
  PHONE: "Phone",
  WHATSAPP: "WhatsApp",
  WALL: "Wall",
  SCREEN: "Screen",
  BOTH: "Wall and screen",
  UNSURE: "Not sure",
};
export const label = (value: string | null | undefined): string => (value ? (WORDS[value] ?? value) : "Not provided");
