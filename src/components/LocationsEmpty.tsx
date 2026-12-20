import { ButtonLink } from "./ui";

export function LocationsEmpty() {
  return (
    <div data-testid="locations-empty">
      <p className="text-lg">
        We&apos;re assessing our first locations in Greater Accra. Tell us where you&apos;d like your campaign to appear.
      </p>
      <div className="mt-6">
        <ButtonLink href="/request-quote">Tell us where</ButtonLink>
      </div>
    </div>
  );
}
