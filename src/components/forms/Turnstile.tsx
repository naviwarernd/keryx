"use client";

import { useEffect, useRef } from "react";
import { TEST_CAPTCHA_TOKEN } from "@/modules/leads/form";
import type { CaptchaConfig } from "@/modules/leads/captcha-config";

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<void> | undefined;
/** Injects the Turnstile script once. Only form pages mount this component, so no other page loads it. */
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = undefined;
      reject(new Error("turnstile script failed"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

type Props = {
  config: CaptchaConfig;
  /** Increment to discard the current token and obtain a fresh one (tokens are single use). */
  resetCount: number;
  onToken: (token: string | null) => void;
};

export function Turnstile({ config, resetCount, onToken }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const onTokenRef = useRef(onToken);
  useEffect(() => {
    onTokenRef.current = onToken;
  });

  useEffect(() => {
    if (config.mode === "test") {
      onTokenRef.current(TEST_CAPTCHA_TOKEN);
      return;
    }
    let cancelled = false;
    loadScript()
      .then(() => {
        if (cancelled || !container.current || !window.turnstile) return;
        widgetId.current = window.turnstile.render(container.current, {
          sitekey: config.siteKey,
          callback: (token: string) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => onTokenRef.current(null),
        });
      })
      .catch(() => onTokenRef.current(null));
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = undefined;
    };
  }, [config]);

  useEffect(() => {
    if (resetCount === 0) return;
    if (config.mode === "test") {
      onTokenRef.current(TEST_CAPTCHA_TOKEN);
      return;
    }
    onTokenRef.current(null);
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
  }, [resetCount, config]);

  if (config.mode === "test") return null;
  return <div ref={container} data-testid="turnstile-widget" className="min-h-[65px]" />;
}
