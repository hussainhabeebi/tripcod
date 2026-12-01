"use client";

import { useEffect, useRef } from "react";
import { TURNSTILE_SITE_KEY } from "./lib";

type TurnstileApi = { render: (el: HTMLElement, opts: Record<string, unknown>) => string; remove: (id: string) => void };
let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if ((window as unknown as { turnstile?: TurnstileApi }).turnstile) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true; s.defer = true;
      s.onload = () => resolve(); s.onerror = () => { loading = null; reject(new Error("Turnstile failed to load")); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

/**
 * Cloudflare Turnstile human check. Renders nothing unless NEXT_PUBLIC_TURNSTILE_SITE_KEY is set.
 * Tokens are single use: change `resetKey` after a submit to get a fresh one.
 */
export default function Turnstile({ onToken, action, resetKey = 0 }: { onToken: (token: string) => void; action?: string; resetKey?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const cb = useRef(onToken);
  cb.current = onToken;

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !box.current) return;
    let id: string | null = null;
    let live = true;
    cb.current("");
    loadScript().then(() => {
      const ts = (window as unknown as { turnstile?: TurnstileApi }).turnstile;
      if (!live || !ts || !box.current) return;
      id = ts.render(box.current, {
        sitekey: TURNSTILE_SITE_KEY, action, appearance: "interaction-only",
        callback: (t: string) => cb.current(t), "expired-callback": () => cb.current(""), "error-callback": () => cb.current(""),
      });
    }).catch(() => {});
    return () => { live = false; const ts = (window as unknown as { turnstile?: TurnstileApi }).turnstile; if (id && ts) ts.remove(id); };
  }, [action, resetKey]);

  if (!TURNSTILE_SITE_KEY) return null;
  return <div ref={box} className="hol-turnstile" />;
}

export const turnstileEnabled = Boolean(TURNSTILE_SITE_KEY);
