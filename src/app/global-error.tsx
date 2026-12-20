"use client";

import "./globals.css";

// Replaces the root layout when it fails, so it renders its own document. No error detail is shown.
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main className="mx-auto w-full max-w-[1200px] px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
          <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl">Something went wrong</h1>
          <p className="mt-4 max-w-2xl text-lg">We could not load Keryx. Please try again in a moment.</p>
          <button
            type="button"
            onClick={reset}
            className="touch-target mt-8 inline-flex items-center justify-center rounded-md border-2 border-teal bg-teal px-5 py-3 font-semibold text-white hover:border-midnight hover:bg-midnight"
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
