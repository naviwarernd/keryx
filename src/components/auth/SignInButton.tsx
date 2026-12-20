"use client";

import { createAuthClient } from "better-auth/react";
import { useState } from "react";

const authClient = createAuthClient();

/** Starts the Google sign-in. Staff access is decided on the server after sign-in, never here. */
export function SignInButton({ callbackURL = "/admin", errorCallbackURL = "/login?error=1" }: { callbackURL?: string; errorCallbackURL?: string } = {}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function start() {
    setPending(true);
    setFailed(false);
    try {
      const result = await authClient.signIn.social({ provider: "google", callbackURL, errorCallbackURL });
      if (result.error) throw new Error("sign-in failed");
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={start}
        disabled={pending}
        aria-busy={pending}
        className="touch-target inline-flex items-center justify-center rounded-md border-2 border-teal bg-teal px-5 py-3 font-semibold text-white transition-colors hover:border-midnight hover:bg-midnight disabled:opacity-70"
      >
        {pending ? "Redirecting to Google" : "Continue with Google"}
      </button>
      {failed ? (
        <p role="alert" className="mt-4 font-semibold">
          Sign-in could not start. Try again later.
        </p>
      ) : null}
    </div>
  );
}
