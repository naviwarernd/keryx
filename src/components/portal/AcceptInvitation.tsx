"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SignInButton } from "@/components/auth/SignInButton";

type View = "ready" | "missing" | "pending" | "signin" | "unverified" | "invalid" | "limited" | "failed";

/**
 * Invitation acceptance. The token is read from the URL fragment (#token=...), removed from the address bar
 * with history.replaceState straight away, and kept only in memory. It is sent once, in a POST body, when
 * the invitee presses the button. It is never stored, never put in a query string and never logged.
 * Google sign-in redirects drop the fragment on purpose: after signing in, the invitee opens the link again.
 */
export function AcceptInvitation() {
  const router = useRouter();
  const token = useRef<string | null>(null);
  const [view, setView] = useState<View>("pending");

  useEffect(() => {
    const read = () => {
      const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
      const found = new URLSearchParams(hash).get("token");
      if (found) token.current = found;
      if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
      setView(token.current ? "ready" : "missing");
    };
    read();
    // Pasting a full link into the address bar of this same page changes only the fragment.
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  async function accept() {
    if (!token.current) return setView("missing");
    setView("pending");
    try {
      const response = await fetch("/api/v1/portal/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.current }),
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (response.ok) {
        token.current = null;
        router.replace("/portal");
        return;
      }
      if (response.status === 401) return setView("signin");
      if (response.status === 403) return setView("unverified");
      if (response.status === 404) {
        token.current = null;
        return setView("invalid");
      }
      if (response.status === 429) return setView("limited");
      setView("failed");
    } catch {
      setView("failed");
    }
  }

  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-3xl font-bold sm:text-4xl">Accept your invitation</h1>
      {view === "pending" ? <p role="status">Checking your invitation link.</p> : null}
      {view === "ready" ? (
        <>
          <p>
            You were invited to an advertiser portal. Accepting works only while you are signed in with the Google account the invitation was
            issued for.
          </p>
          <button
            type="button"
            onClick={accept}
            className="touch-target inline-flex items-center justify-center rounded-md border-2 border-teal bg-teal px-5 py-3 font-semibold text-white transition-colors hover:border-midnight hover:bg-midnight"
          >
            Accept invitation
          </button>
        </>
      ) : null}
      {view === "missing" ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          This page needs the full invitation link you were given. Open that link again, or ask your Keryx contact for a new one.
        </p>
      ) : null}
      {view === "signin" ? (
        <>
          <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">Sign in with Google first.</p>
          <p>After signing in you will return to this page. Then open your invitation link again, because the link is not kept during sign-in.</p>
          <SignInButton callbackURL="/portal/accept" errorCallbackURL="/portal?error=1" />
        </>
      ) : null}
      {view === "unverified" ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          This Google account does not have a verified email address, so it cannot accept an invitation.
        </p>
      ) : null}
      {view === "invalid" ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          This invitation is not valid. It may have expired, been used or revoked, or been issued for a different Google account. Ask your
          Keryx contact for a new link.
        </p>
      ) : null}
      {view === "limited" ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">Too many attempts. Wait a few minutes, then open your link again.</p>
      ) : null}
      {view === "failed" ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">Something went wrong. Please try again.</p>
      ) : null}
    </div>
  );
}
