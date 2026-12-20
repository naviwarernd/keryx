import type { ChangeEvent, ReactNode } from "react";

export const controlClass =
  "touch-target block w-full rounded-md border-2 border-midnight/50 bg-white px-3 py-2 text-base text-midnight aria-[invalid=true]:border-red-800";

type FieldShellProps = {
  name: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  children: (describedBy: string | undefined) => ReactNode;
};

export const fieldId = (name: string) => `f-${name}`;

/** Label, optional hint and inline error wired to the control with aria-describedby. */
export function FieldShell({ name, label, required, hint, error, children }: FieldShellProps) {
  const id = fieldId(name);
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block font-semibold">
        {label}
        {required ? <span className="text-red-800"> (required)</span> : <span className="font-normal"> (optional)</span>}
      </label>
      {hint ? (
        <p id={`${id}-hint`} className="text-sm">
          {hint}
        </p>
      ) : null}
      {children(describedBy)}
      {error ? (
        <p id={`${id}-error`} className="text-sm font-semibold text-red-800">
          <span className="sr-only">Error: </span>
          {error}
        </p>
      ) : null}
    </div>
  );
}

type Common = {
  name: string;
  label: string;
  value: string;
  onChange: (name: string, value: string) => void;
  required?: boolean;
  hint?: string;
  error?: string;
};

export function TextField({
  type = "text",
  autoComplete = "off",
  inputMode,
  maxLength,
  ...p
}: Common & { type?: string; autoComplete?: string; inputMode?: "text" | "email" | "tel"; maxLength?: number }) {
  return (
    <FieldShell {...p}>
      {(describedBy) => (
        <input
          id={fieldId(p.name)}
          name={p.name}
          type={type}
          value={p.value}
          autoComplete={autoComplete}
          inputMode={inputMode}
          maxLength={maxLength}
          aria-invalid={p.error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e: ChangeEvent<HTMLInputElement>) => p.onChange(p.name, e.target.value)}
          className={controlClass}
        />
      )}
    </FieldShell>
  );
}

export function SelectField({ options, placeholder, ...p }: Common & { options: readonly (readonly [string, string])[]; placeholder: string }) {
  return (
    <FieldShell {...p}>
      {(describedBy) => (
        <select
          id={fieldId(p.name)}
          name={p.name}
          value={p.value}
          aria-invalid={p.error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => p.onChange(p.name, e.target.value)}
          className={controlClass}
        >
          <option value="">{placeholder}</option>
          {options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      )}
    </FieldShell>
  );
}

export function TextAreaField({ maxLength, ...p }: Common & { maxLength: number }) {
  return (
    <FieldShell {...p}>
      {(describedBy) => (
        <textarea
          id={fieldId(p.name)}
          name={p.name}
          value={p.value}
          rows={5}
          maxLength={maxLength}
          aria-invalid={p.error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => p.onChange(p.name, e.target.value)}
          className={controlClass}
        />
      )}
    </FieldShell>
  );
}

export function CheckboxField({
  name,
  checked,
  onChange,
  error,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: (name: string, value: boolean) => void;
  error?: string;
  children: ReactNode;
}) {
  const id = fieldId(name);
  return (
    <div className="space-y-1">
      <div className="flex items-start gap-3">
        <input
          id={id}
          name={name}
          type="checkbox"
          checked={checked}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(name, e.target.checked)}
          className="mt-1 h-6 w-6 shrink-0 accent-teal"
        />
        <label htmlFor={id} className="touch-target flex items-center">
          <span>{children}</span>
        </label>
      </div>
      {error ? (
        <p id={`${id}-error`} className="text-sm font-semibold text-red-800">
          <span className="sr-only">Error: </span>
          {error}
        </p>
      ) : null}
    </div>
  );
}
