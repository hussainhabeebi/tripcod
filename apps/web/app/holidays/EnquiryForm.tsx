"use client";

import { useState } from "react";
import Turnstile from "./Turnstile";
import { holidayApi, trackEvent } from "./lib";

export default function EnquiryForm({ packageSlug, packageTitle }: { packageSlug?: string; packageTitle?: string }) {
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [token, setToken] = useState("");
  const [reset, setReset] = useState(0);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim();
    setState("sending"); setError("");
    try {
      const body = {
        name: s("name"), email: s("email"), phone: s("phone"),
        travelMonth: s("travelMonth") || undefined, budget: s("budget") || undefined,
        adults: Math.max(1, Number(s("adults")) || 1), children: Math.max(0, Number(s("children")) || 0),
        message: s("message") || undefined,
        ...(token ? { turnstileToken: token } : {}),
      };
      const res = await holidayApi<{ message?: string }>(packageSlug ? `/${encodeURIComponent(packageSlug)}/enquire` : "/enquiries", { method: "POST", body: JSON.stringify(body) });
      setMessage(res.message ?? "Thanks! Our holiday team will contact you shortly.");
      setState("done");
      trackEvent("ENQUIRY", packageSlug);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your enquiry");
      setState("idle");
      setReset((n) => n + 1);
    }
  }

  if (state === "done") {
    return <div className="hol-success" role="status"><strong>Enquiry sent</strong><p>{message}</p></div>;
  }

  return (
    <form className="hol-form" onSubmit={submit} aria-label={packageTitle ? `Enquire about ${packageTitle}` : "Holiday enquiry"}>
      <div className="hol-form-grid">
        <label><span>Full name</span><input name="name" required minLength={2} maxLength={120} autoComplete="name" /></label>
        <label><span>Email</span><input name="email" type="email" required autoComplete="email" /></label>
        <label><span>Phone / WhatsApp</span><input name="phone" type="tel" required minLength={7} maxLength={24} autoComplete="tel" /></label>
        <label><span>Travel month</span><input name="travelMonth" type="month" /></label>
        <label><span>Adults</span><input name="adults" type="number" min={1} max={200} defaultValue={2} /></label>
        <label><span>Children</span><input name="children" type="number" min={0} max={100} defaultValue={0} /></label>
        <label className="hol-span-2"><span>Budget (optional)</span><input name="budget" maxLength={80} placeholder="e.g. ₹1.5L for the family" /></label>
        <label className="hol-span-2"><span>What would you like?</span><textarea name="message" rows={3} maxLength={2000} placeholder={packageTitle ? `Dates, hotel preference or changes to ${packageTitle}` : "Destination, number of nights, hotel category, departure city…"} /></label>
      </div>
      <Turnstile onToken={setToken} action="enquiry" resetKey={reset} />
      {error && <div className="hol-alert" role="alert">{error}</div>}
      <button className="tc-btn tc-btn-dark hol-btn-block" type="submit" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Send enquiry"}</button>
      <p className="hol-fine">No payment details needed. We reply within one working day.</p>
    </form>
  );
}
