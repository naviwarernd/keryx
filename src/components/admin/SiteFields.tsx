import { inputClass, labelClass } from "@/components/admin/styles";

type SiteValues = {
  internalName?: string;
  publicTitle?: string;
  slug?: string;
  typeContext?: string;
  area?: string;
  city?: string;
  privateAddress?: string | null;
  privateContact?: string | null;
  publicAddress?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  agreementStatus?: string | null;
};

function Text({ name, label, value, required, hint, maxLength = 120 }: { name: string; label: string; value?: string | number | null; required?: boolean; hint?: string; maxLength?: number }) {
  const id = `site-${name}`;
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}{required ? "" : " (optional)"}</label>
      <input id={id} name={name} defaultValue={value ?? ""} required={required} maxLength={maxLength} aria-describedby={hint ? `${id}-hint` : undefined} className={inputClass} />
      {hint ? <p id={`${id}-hint`} className="mt-1 text-sm">{hint}</p> : null}
    </div>
  );
}

/** Shared by the new site form and the site editor. Private fields are labelled as staff only. */
export function SiteFields({ values = {} }: { values?: SiteValues }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Text name="internalName" label="Internal name" value={values.internalName} required hint="Staff only. Never shown publicly." />
      <Text name="publicTitle" label="Public title" value={values.publicTitle} required />
      <Text name="slug" label="Site slug" value={values.slug} required hint="Lowercase letters, numbers and hyphens. Cannot change after publication." maxLength={80} />
      <Text name="typeContext" label="Type of site" value={values.typeContext} required hint="For example: building wall, mall, roadside." maxLength={80} />
      <Text name="area" label="Area" value={values.area} required maxLength={80} />
      <Text name="city" label="City" value={values.city} required maxLength={80} />
      <Text name="publicAddress" label="Public address" value={values.publicAddress} hint="Shown on the public page. Leave blank to show area only." maxLength={200} />
      <Text name="agreementStatus" label="Agreement status" value={values.agreementStatus} hint="Staff only." maxLength={80} />
      <Text name="privateAddress" label="Private address" value={values.privateAddress} hint="Staff only. Never published." maxLength={300} />
      <Text name="privateContact" label="Private contact" value={values.privateContact} hint="Staff only. Never published." maxLength={300} />
      <Text name="latitude" label="Latitude" value={values.latitude} hint="Real coordinates only, with longitude, or leave both blank." maxLength={20} />
      <Text name="longitude" label="Longitude" value={values.longitude} maxLength={20} />
    </div>
  );
}
