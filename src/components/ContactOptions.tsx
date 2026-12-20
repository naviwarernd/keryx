import { getPublicEnv } from "@/lib/public-env";

/** Renders confirmed contact channels only. Returns null when none are configured. */
export function ContactOptions() {
  const { NEXT_PUBLIC_CONTACT_EMAIL: email, NEXT_PUBLIC_WHATSAPP_NUMBER: whatsapp } = getPublicEnv();
  if (!email && !whatsapp) return null;
  const link = "touch-target inline-flex items-center font-semibold text-teal underline underline-offset-4";
  return (
    <ul className="space-y-1">
      {email ? (
        <li>
          Email:{" "}
          <a href={`mailto:${email}`} className={link}>
            {email}
          </a>
        </li>
      ) : null}
      {whatsapp ? (
        <li>
          WhatsApp:{" "}
          <a href={`https://wa.me/${whatsapp}`} className={link}>
            Message us on WhatsApp
          </a>
        </li>
      ) : null}
    </ul>
  );
}
