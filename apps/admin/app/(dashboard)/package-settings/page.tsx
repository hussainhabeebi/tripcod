"use client";
import { useEffect, useState } from "react";
import { ui } from "../../../lib/ui";
import { Field, Notice, grid, pkgApi, textarea, type AiStatus } from "../../../lib/packages";

interface Settings {
  cashbackPercent: number; opsEmail: string; whatsappEnabled: boolean; gstin: string; trn: string;
  companyName: string; companyAddress: string; supportPhone: string; emergencyPhone: string;
}
const EMPTY: Settings = { cashbackPercent: 0, opsEmail: "", whatsappEnabled: false, gstin: "", trn: "", companyName: "", companyAddress: "", supportPhone: "", emergencyPhone: "" };

function Status({ on, label, offText }: { on: boolean; label: string; offText: string }) {
  return <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
    <span style={{ width: 9, height: 9, borderRadius: "50%", background: on ? "#22c55e" : "#64748b", display: "inline-block" }} />
    <span style={{ color: "#e2e8f0" }}>{label}</span><span style={ui.muted}>{on ? "On" : offText}</span>
  </div>;
}

export default function PackageSettingsPage() {
  const [s, setS] = useState<Settings>(EMPTY);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [payments, setPayments] = useState<{ nomod: boolean; stripe: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  useEffect(() => {
    Promise.all([
      pkgApi<{ settings: Partial<Settings> }>("/api/admin/package-ops/settings").then((r) => setS({ ...EMPTY, ...r.settings })),
      pkgApi<AiStatus>("/api/admin/package-ai/status").then(setAi).catch(() => setAi({ available: false, gateway: false, turnstile: false })),
      pkgApi<{ nomod: boolean; stripe: boolean }>("/api/packages/ops/payment-options").then(setPayments).catch(() => {}),
    ]).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, []);

  async function save() {
    setBusy(true); setError(""); setOk("");
    try { const r = await pkgApi<{ settings: Settings }>("/api/admin/package-ops/settings", { method: "PUT", body: { ...s, cashbackPercent: Number(s.cashbackPercent) || 0 } }); setS({ ...EMPTY, ...r.settings }); setOk("Settings saved"); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((x) => ({ ...x, [k]: v }));
  if (loading) return <p style={ui.muted}>Loading…</p>;

  return (
    <div>
      <h1 style={ui.h1}>Package settings</h1>
      <p style={ui.sub}>Company details on vouchers and invoices, staff alerts, WhatsApp messages and customer cashback for holiday packages.</p>
      <Notice error={error} ok={ok} />

      <div style={ui.card}>
        <h2 style={ui.h2}>Services</h2>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Status on={!!ai?.available} label="Cloudflare Workers AI (search, trip planner, translations, triage)" offText="Not available" />
          <Status on={!!ai?.gateway} label="AI Gateway (caching, rate limits, spend caps)" offText="Not set — add AI_GATEWAY_ID in the API settings" />
          <Status on={!!ai?.turnstile} label="Turnstile bot check on booking, enquiry and chat" offText="Not set — add TURNSTILE_SECRET_KEY to the API" />
          {payments && <>
            <Status on={payments.nomod} label="Nomod payments" offText="Not enabled (Settings → Payments)" />
            <Status on={payments.stripe} label="Stripe card payments" offText="Not set — add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET" />
          </>}
        </div>
      </div>

      <div style={ui.card}>
        <h2 style={ui.h2}>Company details (vouchers and invoices)</h2>
        <div style={grid(240)}>
          <Field label="Company name"><input style={ui.input} value={s.companyName} onChange={(e) => set("companyName", e.target.value)} /></Field>
          <Field label="GSTIN (India)" hint="Shown on GST invoices"><input style={ui.input} value={s.gstin} onChange={(e) => set("gstin", e.target.value.toUpperCase())} /></Field>
          <Field label="TRN (UAE VAT)" hint="Shown on VAT invoices"><input style={ui.input} value={s.trn} onChange={(e) => set("trn", e.target.value)} /></Field>
          <Field label="Support phone"><input style={ui.input} value={s.supportPhone} onChange={(e) => set("supportPhone", e.target.value)} /></Field>
          <Field label="24/7 emergency phone" hint="Printed on vouchers"><input style={ui.input} value={s.emergencyPhone} onChange={(e) => set("emergencyPhone", e.target.value)} /></Field>
        </div>
        <div style={{ marginTop: 12 }}><Field label="Company address"><textarea style={textarea} value={s.companyAddress} onChange={(e) => set("companyAddress", e.target.value)} /></Field></div>
      </div>

      <div style={ui.card}>
        <h2 style={ui.h2}>Notifications and rewards</h2>
        <div style={grid(240)}>
          <Field label="Staff alerts email" hint="Departure full, below minimum group, overdue balances"><input style={ui.input} value={s.opsEmail} onChange={(e) => set("opsEmail", e.target.value)} placeholder="holidays@tripcod.com" /></Field>
          <Field label="Cashback % for signed-in customers" hint="Credited to their wallet when the trip is completed (0 = off)"><input type="number" min={0} max={20} step="0.5" style={ui.input} value={s.cashbackPercent} onChange={(e) => set("cashbackPercent", Number(e.target.value))} /></Field>
        </div>
        <label style={{ display: "flex", gap: 8, alignItems: "center", color: "#e2e8f0", fontSize: 13, marginTop: 12 }}>
          <input type="checkbox" checked={s.whatsappEnabled} onChange={(e) => set("whatsappEnabled", e.target.checked)} />
          Send WhatsApp messages (booking confirmation, trip reminder, review request) — needs an active Leadvyne WhatsApp connection
        </label>
      </div>

      <button style={{ ...ui.btn, background: "#FFB005", color: "#1e293b" }} disabled={busy} onClick={save}>{busy ? "Saving…" : "Save settings"}</button>
    </div>
  );
}
