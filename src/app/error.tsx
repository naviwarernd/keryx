"use client";

import Link from "next/link";

// Shows no error message, stack or digest: those can carry internal detail. The server log has the cause.
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const button =
    "touch-target inline-flex items-center justify-center rounded-md border-2 border-teal bg-teal px-5 py-3 text-center font-semibold text-white hover:border-midnight hover:bg-midnight";
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
      <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl">Something went wrong</h1>
      <p className="mt-4 max-w-2xl text-lg">We could not load this page. Please try again, or return to the home page.</p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <button type="button" onClick={reset} className={button}>
          Try again
        </button>
        <Link href="/" className="touch-target inline-flex items-center justify-center font-semibold text-teal underline underline-offset-4">
          Go to the home page
        </Link>
      </div>
    </div>
  );
}
