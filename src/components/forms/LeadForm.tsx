"use client";

import "@/lib/zod-jitless";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import type { CaptchaConfig } from "@/modules/leads/captcha-config";
import {
  buildPayload,
  clearIdempotencyKey,
  emptyValues,
  extractUtm,
  FIELD_ORDER,
  mapResponse,
  needsFreshCaptcha,
  NETWORK_OUTCOME,
  orderErrors,
  payloadFingerprint,
  resolveIdempotencyKey,
  retiresKey,
  validatePayload,
  type FormKind,
  type FormValues,
  type KeyStorage,
  type SubmitOutcome,
  type Utm,
} from "@/modules/leads/form";
import type { FieldErrors } from "@/modules/leads/types";
import { CheckboxField, controlClass, fieldId, SelectField, TextAreaField, TextField } from "./fields";
import { Turnstile } from "./Turnstile";

export type PlacementOption = { id: string; title: string; area: string };

type Props = {
  kind: FormKind;
  captcha: CaptchaConfig;
  initial?: Partial<Record<string, string>>;
  placements?: readonly PlacementOption[];
};

const REQUEST_TIMEOUT_MS = 15_000;

const CHANNELS = [
  ["EMAIL", "Email"],
  ["PHONE", "Phone call"],
  ["WHATSAPP", "WhatsApp"],
] as const;
const INTERESTS = [
  ["WALL", "Wall advertising"],
  ["SCREEN", "Digital screens"],
  ["BOTH", "Both"],
  ["UNSURE", "Not sure yet"],
] as const;
const BUDGETS = [
  ["UNSURE", "Not sure yet"],
  ["UNDER_1000", "Under GHS 1,000"],
  ["FROM_1000_TO_3000", "GHS 1,000 to 3,000"],
  ["FROM_3000_TO_10000", "GHS 3,000 to 10,000"],
  ["OVER_10000", "Over GHS 10,000"],
] as const;
const HOST_TYPES = [
  ["WALL_OWNER", "I have a wall"],
  ["DISPLAY_HOST", "I could host a display indoors"],
  ["BOTH", "Both"],
] as const;
const AUTHORITY = [
  ["YES", "Yes"],
  ["NO", "No"],
  ["UNSURE", "Not sure"],
] as const;

/** sessionStorage when usable, otherwise an in-memory map so retries on the same page still reuse the key. */
function createKeyStorage(): KeyStorage {
  try {
    const probe = "keryx.probe";
    window.sessionStorage.setItem(probe, "1");
    window.sessionStorage.removeItem(probe);
    return window.sessionStorage;
  } catch {
    const memory = new Map<string, string>();
    return { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) };
  }
}

export function LeadForm({ kind, captcha, initial, placements = [] }: Props) {
  const [values, setValues] = useState<FormValues>(() => emptyValues(kind, initial));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [reference, setReference] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [resetCount, setResetCount] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  // The button stays disabled until hydration. A native submit before then would put the fields in the URL.
  const ready = useSyncExternalStore(subscribeNever, () => true, () => false);

  const summaryRef = useRef<HTMLDivElement>(null);
  const successRef = useRef<HTMLDivElement>(null);
  const storageRef = useRef<KeyStorage | null>(null);
  const utmRef = useRef<Utm>({});
  const pendingRef = useRef(false);

  useEffect(() => {
    storageRef.current = createKeyStorage();
    // Query string only, and only the known UTM keys. document.referrer is never read.
    utmRef.current = extractUtm(new URLSearchParams(window.location.search));
  }, []);

  useEffect(() => {
    if (focusTick > 0) summaryRef.current?.focus();
  }, [focusTick]);
  useEffect(() => {
    if (reference) successRef.current?.focus();
  }, [reference]);

  const onToken = useCallback((next: string | null) => {
    setToken(next);
    if (next) setErrors((current) => (current.captchaToken ? omit(current, "captchaToken") : current));
  }, []);

  const change = useCallback((name: string, value: string | boolean) => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => (current[name] ? omit(current, name) : current));
  }, []);
  const changeText = useCallback((name: string, value: string) => change(name, value), [change]);

  const showFailure = (fields: FieldErrors, message: string | null) => {
    setErrors(fields);
    setBanner(message);
    setSummaryOpen(true);
    setFocusTick((n) => n + 1);
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingRef.current) return;

    const payload = buildPayload(kind, values, { captchaToken: token ?? undefined, utm: utmRef.current });
    const fields = validatePayload(payload);
    if (Object.keys(fields).length > 0) {
      showFailure(fields, null);
      return;
    }

    const storage = storageRef.current;
    const key = resolveIdempotencyKey(storage, kind, payloadFingerprint(payload));
    pendingRef.current = true;
    setPending(true);
    setSummaryOpen(false);

    let outcome: SubmitOutcome;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch("/api/v1/leads", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      outcome = mapResponse(response.status, body, response.headers.get("retry-after"));
    } catch {
      outcome = NETWORK_OUTCOME;
    } finally {
      window.clearTimeout(timer);
    }
    pendingRef.current = false;
    setPending(false);

    if (outcome.kind === "success") {
      clearIdempotencyKey(storage, kind);
      setErrors({});
      setBanner(null);
      setSummaryOpen(false);
      setReference(outcome.reference);
      return;
    }
    if (retiresKey(outcome)) clearIdempotencyKey(storage, kind);
    if (needsFreshCaptcha(outcome)) setResetCount((n) => n + 1);
    showFailure(outcome.kind === "invalid" ? outcome.fields : {}, outcome.message);
  }

  const entries = useMemo(() => orderErrors(kind, errors), [kind, errors]);

  if (reference) {
    return (
      <div ref={successRef} tabIndex={-1} role="status" data-testid="form-success" className="rounded-lg border-2 border-teal bg-white p-6">
        <h2 className="text-2xl font-bold">Thanks. Your request has been received.</h2>
        <p className="mt-3">
          Reference{" "}
          <strong data-testid="lead-reference" className="whitespace-nowrap">
            {reference}
          </strong>
        </p>
        <p className="mt-3">We&apos;ll review the details and contact you using the method you provided.</p>
      </div>
    );
  }

  const advertiser = kind === "ADVERTISER";
  const placementChosen = advertiser && values.placementId !== "";
  const common = { onChange: changeText };
  const text = (name: string) => (typeof values[name] === "string" ? (values[name] as string) : "");

  return (
    <form onSubmit={onSubmit} noValidate aria-busy={pending} data-testid={`${kind.toLowerCase()}-form`} className="space-y-6">
      {summaryOpen && (entries.length > 0 || banner) ? (
        <div
          ref={summaryRef}
          tabIndex={-1}
          role="alert"
          data-testid="error-summary"
          className="rounded-lg border-2 border-red-800 bg-white p-4"
        >
          <h2 className="text-lg font-bold text-red-800">There is a problem</h2>
          {banner ? <p className="mt-1">{banner}</p> : null}
          {entries.length > 0 ? (
            <ul className="mt-2 list-disc space-y-1 pl-6">
              {entries.map(({ name, message }) => (
                <li key={name}>
                  {FIELD_ORDER[kind].includes(name) ? (
                    <a
                      href={`#${fieldId(name)}`}
                      className="touch-target inline-flex items-center font-semibold text-red-800 underline underline-offset-4"
                      onClick={(e) => {
                        const target = document.getElementById(fieldId(name));
                        if (target) {
                          e.preventDefault();
                          target.focus();
                        }
                      }}
                    >
                      {message}
                    </a>
                  ) : (
                    message
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <fieldset className="space-y-5">
        <legend className="mb-2 text-xl font-bold">Your details</legend>
        <TextField {...common} name="name" label="Your name" value={text("name")} required autoComplete="name" error={errors.name} />
        <TextField
          {...common}
          name="organization"
          label={advertiser ? "Business or brand" : "Property or venue name"}
          value={text("organization")}
          required
          autoComplete="organization"
          error={errors.organization}
        />
        <TextField
          {...common}
          name="email"
          type="email"
          inputMode="email"
          label="Email"
          value={text("email")}
          autoComplete="email"
          hint="Give an email address, a phone number, or both."
          error={errors.email}
        />
        <TextField
          {...common}
          name="phone"
          type="tel"
          inputMode="tel"
          label="Phone"
          value={text("phone")}
          autoComplete="tel"
          hint="Include the country code, for example +233."
          error={errors.phone}
        />
        <SelectField
          {...common}
          name="channel"
          label="How should we contact you?"
          value={text("channel")}
          placeholder="No preference"
          options={CHANNELS}
          hint="We need the matching email or phone number for the method you choose."
          error={errors.channel}
        />
      </fieldset>

      {advertiser ? (
        <fieldset className="space-y-5">
          <legend className="mb-2 text-xl font-bold">Your campaign</legend>
          <SelectField
            {...common}
            name="interest"
            label="Media format"
            value={text("interest")}
            placeholder="Choose a format"
            options={INTERESTS}
            required
            error={errors.interest}
          />
          {placements.length > 0 ? (
            <SelectField
              {...common}
              name="placementId"
              label="Location"
              value={text("placementId")}
              placeholder="No specific location"
              options={placements.map((p) => [p.id, `${p.title} (${p.area})`] as const)}
              hint="Optional. Choose one of the locations we currently list."
              error={errors.placementId}
            />
          ) : null}
          <TextField
            {...common}
            name="area"
            label="Area"
            value={text("area")}
            required={!placementChosen}
            maxLength={100}
            hint={placementChosen ? "Optional when you choose a location." : "Where in Greater Accra would you like to advertise?"}
            error={errors.area}
          />
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField
              {...common}
              name="preferredStart"
              type="date"
              label="Preferred start date"
              value={text("preferredStart")}
              hint="Optional. Give both dates or neither."
              error={errors.preferredStart}
            />
            <TextField
              {...common}
              name="preferredEndExclusive"
              type="date"
              label="Preferred end date"
              value={text("preferredEndExclusive")}
              hint="The first day after your campaign finishes."
              error={errors.preferredEndExclusive}
            />
          </div>
          <SelectField
            {...common}
            name="budgetRange"
            label="Indicative budget"
            value={text("budgetRange")}
            placeholder="Prefer not to say"
            options={BUDGETS}
            error={errors.budgetRange}
          />
          <TextAreaField {...common} name="brief" label="Message" value={text("brief")} maxLength={1500} hint="Anything that helps us understand your campaign. Up to 1500 characters." error={errors.brief} />
        </fieldset>
      ) : (
        <fieldset className="space-y-5">
          <legend className="mb-2 text-xl font-bold">Your wall or venue</legend>
          <SelectField
            {...common}
            name="hostType"
            label="What can you offer?"
            value={text("hostType")}
            placeholder="Choose one"
            options={HOST_TYPES}
            required
            error={errors.hostType}
          />
          <TextField {...common} name="venueCategory" label="Venue category" value={text("venueCategory")} required maxLength={80} hint="For example shop, restaurant, office building or compound wall." error={errors.venueCategory} />
          <TextField {...common} name="area" label="Area" value={text("area")} required maxLength={100} hint="The neighbourhood or town. Please do not give a home address." error={errors.area} />
          <TextAreaField
            {...common}
            name="equipmentHoursDescription"
            label="About the wall or display"
            value={text("equipmentHoursDescription")}
            maxLength={500}
            hint="Size, condition, any screen you have and opening hours. Up to 500 characters."
            error={errors.equipmentHoursDescription}
          />
          <SelectField
            {...common}
            name="authority"
            label="Do you own or control the wall or venue?"
            value={text("authority")}
            placeholder="Prefer not to say"
            options={AUTHORITY}
            hint="Your own answer. We do not ask for documents here."
            error={errors.authority}
          />
        </fieldset>
      )}

      <fieldset className="space-y-4">
        <legend className="mb-2 text-xl font-bold">Consent</legend>
        <CheckboxField name="privacyAcknowledged" checked={values.privacyAcknowledged === true} onChange={change} error={errors.privacyAcknowledged}>
          I acknowledge the privacy notice (required)
        </CheckboxField>
        <p className="text-sm">
          Read the{" "}
          <Link href="/privacy" target="_blank" rel="noopener" className="touch-target inline-block py-3 font-semibold text-midnight underline underline-offset-4">
            privacy notice (draft, opens in a new tab)
          </Link>
          .
        </p>
        <CheckboxField name="marketingOptIn" checked={values.marketingOptIn === true} onChange={change}>
          Send me occasional news from Keryx (optional)
        </CheckboxField>
      </fieldset>

      {/* Honeypot: invisible and unreachable for people and assistive technology. Bots that fill it are rejected. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", top: "auto", width: 1, height: 1, overflow: "hidden" }}>
        <label htmlFor="f-honeypot">Leave this field empty</label>
        <input
          id="f-honeypot"
          name="company_website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={text("honeypot")}
          onChange={(e) => change("honeypot", e.target.value)}
          className={controlClass}
        />
      </div>

      <div className="space-y-1">
        <div id={fieldId("captchaToken")} tabIndex={-1}>
          <Turnstile config={captcha} resetCount={resetCount} onToken={onToken} />
        </div>
        {errors.captchaToken ? (
          <p className="text-sm font-semibold text-red-800">
            <span className="sr-only">Error: </span>
            {errors.captchaToken}
          </p>
        ) : null}
      </div>

      <div>
        <button
          type="submit"
          disabled={pending || !ready}
          className="touch-target inline-flex items-center justify-center gap-3 rounded-md border-2 border-teal bg-teal px-6 py-3 font-semibold text-white hover:border-midnight hover:bg-midnight disabled:cursor-not-allowed disabled:opacity-70"
        >
          {pending ? (
            <>
              <span aria-hidden="true" className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
              Sending...
            </>
          ) : advertiser ? (
            "Send request"
          ) : (
            "Send enquiry"
          )}
        </button>
        <p role="status" className="sr-only">
          {pending ? "Sending your details" : ""}
        </p>
      </div>
    </form>
  );
}

const subscribeNever = () => () => undefined;

function omit(record: FieldErrors, name: string): FieldErrors {
  const next = { ...record };
  delete next[name];
  return next;
}
