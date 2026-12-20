const ERRORS: Record<string, string> = {
  VERSION_CONFLICT: "This record changed since you loaded it. Reload the page and try again.",
  VALIDATION_ERROR: "Review the details and try again.",
  INVALID_TRANSITION: "That change is not allowed in the current state.",
  PUBLISH_BLOCKED: "This placement is not ready. See the publish preview for what is missing.",
  FORBIDDEN: "You do not have access to do that.",
};

type Query = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function Notices({ query, notices }: { query: Query; notices: Record<string, string> }) {
  const notice = notices[first(query.notice) ?? ""];
  const code = first(query.error);
  const msg = first(query.msg);
  const field = first(query.field);
  return (
    <>
      {notice ? <p role="status" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {code ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {ERRORS[code] ?? "Something went wrong. Try again."}
          {code !== "VERSION_CONFLICT" && msg ? ` ${field ? `${field.slice(0, 40)}: ` : ""}${msg.slice(0, 200)}` : ""}
        </p>
      ) : null}
    </>
  );
}
