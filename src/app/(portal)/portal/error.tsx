"use client";

export default function PortalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-bold sm:text-4xl">Something went wrong</h1>
      <p role="alert">We could not load this page. Nothing was changed. Try again, or contact Keryx if it keeps happening.</p>
      <button
        type="button"
        onClick={reset}
        className="touch-target inline-flex items-center justify-center rounded-md border-2 border-midnight px-5 py-2 font-semibold transition-colors hover:bg-midnight hover:text-cream"
      >
        Try again
      </button>
    </div>
  );
}
