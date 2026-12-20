"use client";

import { createAuthClient } from "better-auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

const authClient = createAuthClient();

export function SignOutButton({ redirectTo = "/login" }: { redirectTo?: string } = {}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function signOut() {
    setPending(true);
    try {
      await authClient.signOut();
    } finally {
      router.replace(redirectTo);
      router.refresh();
    }
  }

  return (
    <button
      type="button"
      onClick={signOut}
      disabled={pending}
      aria-busy={pending}
      className="touch-target inline-flex items-center justify-center rounded-md border-2 border-midnight px-5 py-3 font-semibold transition-colors hover:bg-midnight hover:text-cream disabled:opacity-70"
    >
      Sign out
    </button>
  );
}
