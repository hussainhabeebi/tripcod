"use client";
import { useEffect, useState } from "react";
import { ui } from "../../../lib/ui";
import { Badge, CURRENCIES, Field, Notice, danger, fmtDate, fmtMoney, grid, pkgApi, small, table, tableWrap } from "../../../lib/packages";

type Cur = (typeof CURRENCIES)[number];
interface Promo {
  id: string; code: string; description: string | null; discountType: "PERCENT" | "FIXED"; value: number; currency: Cur | null;
  minPax: number; minAmount: number; packageIds: string[]; validFrom: string | null; validTo: string | null; maxUses: number | null;
  usedCount: number; isActive: boolean; createdAt: string; usage: { currency: string; bookings: number; discount: number; sales: number }[];
}
interface Pkg { id: string; title: string; status: string }
type FormState = {
  code: string; description: string; discountType: "PERCENT" | "FIXED"; value: string; currency: Cur; minPax: string; minAmount: string;
  packageIds: string[]; validFrom: string; validTo: string; maxUses: string; isActive: boolean;
};
const BLANK: FormState = { code: "", description: "", discountType: "PERCENT", value: "10", currency: "INR", minPax: "1", minAmount: "0", packageIds: [], validFrom: "", validTo: "", maxUses: "", isActive: true };

function toForm(p: Promo): FormState {
  return {
    code: p.code, description: p.description ?? "", discountType: p.discountType, value: String(p.value), currency: p.currency ?? "INR",
    minPax: String(p.minPax), minAmount: String(p.minAmount), packageIds: p.packageIds ?? [], validFrom: p.validFrom ?? "", validTo: p.validTo ?? "",
    maxUses: p.maxUses == null ? "" : String(p.maxUses), isActive: p.isActive,
  };
}
function toBody(f: FormState) {
  return {
    code: f.code.trim(), description: f.description.trim() || null, discountType: f.discountType, value: Number(f.value),
    currency: f.discountType === "FIXED" ? f.currency : null, minPax: Number(f.minPax) || 1, minAmount: Number(f.minAmount) || 0,
    packageIds: f.packageIds, validFrom: f.validFrom || null, validTo: f.validTo || null, maxUses: f.maxUses ? Number(f.maxUses) : null, isActive: f.isActive,
  };
}

export default function PackagePromosPage() {
  const [rows, setRows] = useState<Promo[]>([]);
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [form, setForm] = useState<FormState>(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const [p, k] = await Promise.all([pkgApi<{ promoCodes: Promo[] }>("/api/admin/package-ops/promo-codes"), pkgApi<{ packages: Pkg[] }>("/api/admin/packages")]);
      setRows(p.promoCodes); setPkgs(k.packages.filter((x) => x.status !== "ARCHIVED"));
    } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(""); setOk("");
    try { await fn(); setOk(done); await load(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  const save = () => run(async () => {
    if (editing) await pkgApi(`/api/admin/package-ops/promo-codes/${editing}`, { method: "PATCH", body: toBody(form) });
    else await pkgApi("/api/admin/package-ops/promo-codes", { method: "POST", body: toBody(form) });
    setShowForm(false); setEditing(null); setForm(BLANK);
  }, editing ? "Promo code updated" : "Promo code created");
  const toggle = (p: Promo) => run(() => pkgApi(`/api/admin/package-ops/promo-codes/${p.id}`, { method: "PATCH", body: { ...toBody(toForm(p)), isActive: !p.isActive } }), p.isActive ? "Paused" : "Activated");
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div><h1 style={ui.h1}>Promo codes</h1><p style={ui.sub}>Discount codes for holiday packages — website, agency portal and partner API.</p></div>
        <button style={{ ...ui.btn, background: "#FFB005", color: "#1e293b" }} onClick={() => { setForm(BLANK); setEditing(null); setShowForm(true); }}>+ New promo code</button>
      </div>
      <Notice error={error} ok={ok} />

      {showForm && (
        <div style={ui.card}>
          <h2 style={ui.h2}>{editing ? `Edit ${form.code}` : "New promo code"}</h2>
          <div style={grid(190)}>
            <Field label="Code"><input style={ui.input} value={form.code} onChange={(e) => set("code", e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))} placeholder="SUMMER10" /></Field>
            <Field label="Discount">
              <select style={ui.input} value={form.discountType} onChange={(e) => set("discountType", e.target.value as FormState["discountType"])}>
                <option value="PERCENT">% of package price</option><option value="FIXED">Fixed amount per booking</option>
              </select>
            </Field>
            <Field label={form.discountType === "PERCENT" ? "Percent" : "Amount"}><input type="number" min={0} step="0.01" style={ui.input} value={form.value} onChange={(e) => set("value", e.target.value)} /></Field>
            {form.discountType === "FIXED" && <Field label="Currency"><select style={ui.input} value={form.currency} onChange={(e) => set("currency", e.target.value as Cur)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>}
            <Field label="Min. travellers"><input type="number" min={1} style={ui.input} value={form.minPax} onChange={(e) => set("minPax", e.target.value)} /></Field>
            <Field label="Min. booking amount"><input type="number" min={0} style={ui.input} value={form.minAmount} onChange={(e) => set("minAmount", e.target.value)} /></Field>
            <Field label="Valid from"><input type="date" style={ui.input} value={form.validFrom} onChange={(e) => set("validFrom", e.target.value)} /></Field>
            <Field label="Valid to"><input type="date" style={ui.input} value={form.validTo} min={form.validFrom || undefined} onChange={(e) => set("validTo", e.target.value)} /></Field>
            <Field label="Max. uses" hint="Empty = unlimited"><input type="number" min={1} style={ui.input} value={form.maxUses} onChange={(e) => set("maxUses", e.target.value)} /></Field>
            <Field label="Description (internal)" style={{ gridColumn: "1 / -1" }}><input style={ui.input} value={form.description} onChange={(e) => set("description", e.target.value)} /></Field>
          </div>
          <div style={{ marginTop: 12 }}>
            <span style={ui.label}>Applies to {form.packageIds.length ? `${form.packageIds.length} package(s)` : "all packages"}</span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6, maxHeight: 160, overflowY: "auto" }}>
              {pkgs.map((p) => <button key={p.id} type="button" style={ui.chip(form.packageIds.includes(p.id))}
                onClick={() => set("packageIds", form.packageIds.includes(p.id) ? form.packageIds.filter((x) => x !== p.id) : [...form.packageIds, p.id])}>{p.title}</button>)}
            </div>
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", color: "#e2e8f0", fontSize: 13, marginTop: 12 }}>
            <input type="checkbox" checked={form.isActive} onChange={(e) => set("isActive", e.target.checked)} />Active
          </label>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button style={ui.btn} disabled={busy || form.code.length < 2 || !(Number(form.value) > 0)} onClick={save}>{busy ? "Saving…" : "Save"}</button>
            <button style={ui.ghost} onClick={() => { setShowForm(false); setEditing(null); }}>Cancel</button>
          </div>
        </div>
      )}

      <div style={ui.card}>
        <div style={tableWrap}>
          <table style={{ ...table, minWidth: 900 }}>
            <thead><tr>{["Code", "Discount", "Conditions", "Valid", "Used", "Sales with code", "Status", ""].map((h, i) => <th key={i} style={ui.th}>{h}</th>)}</tr></thead>
            <tbody>{rows.length ? rows.map((p) => {
              const expired = p.validTo && p.validTo < today;
              return <tr key={p.id}>
                <td style={ui.td}><strong style={{ fontFamily: "monospace" }}>{p.code}</strong>{p.description && <div style={ui.muted}>{p.description}</div>}</td>
                <td style={ui.td}>{p.discountType === "PERCENT" ? `${p.value}%` : fmtMoney(p.value, p.currency ?? "INR")}</td>
                <td style={ui.td}><span style={ui.muted}>{p.minPax > 1 ? `${p.minPax}+ travellers · ` : ""}{p.minAmount > 0 ? `min ${p.minAmount} · ` : ""}{p.packageIds.length ? `${p.packageIds.length} package(s)` : "all packages"}</span></td>
                <td style={ui.td}>{p.validFrom || p.validTo ? `${p.validFrom ? fmtDate(p.validFrom) : "…"} – ${p.validTo ? fmtDate(p.validTo) : "…"}` : "Always"}</td>
                <td style={ui.td}>{p.usedCount}{p.maxUses ? ` / ${p.maxUses}` : ""}</td>
                <td style={ui.td}>{p.usage.length ? p.usage.map((u) => <div key={u.currency}>{u.bookings} · {fmtMoney(u.sales, u.currency)} <span style={ui.muted}>(−{fmtMoney(u.discount, u.currency)})</span></div>) : <span style={ui.muted}>—</span>}</td>
                <td style={ui.td}><Badge value={!p.isActive ? "CLOSED" : expired ? "EXPIRED" : "OPEN"} text={!p.isActive ? "Paused" : expired ? "Expired" : "Active"} /></td>
                <td style={{ ...ui.td, whiteSpace: "nowrap" }}>
                  <button style={{ ...ui.ghost, ...small }} onClick={() => { setForm(toForm(p)); setEditing(p.id); setShowForm(true); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Edit</button>{" "}
                  <button style={{ ...ui.ghost, ...small }} disabled={busy} onClick={() => toggle(p)}>{p.isActive ? "Pause" : "Activate"}</button>{" "}
                  <button style={{ ...danger, ...small }} disabled={busy} onClick={() => { if (confirm(`Delete ${p.code}?`)) void run(() => pkgApi(`/api/admin/package-ops/promo-codes/${p.id}`, { method: "DELETE" }), "Deleted"); }}>Delete</button>
                </td>
              </tr>;
            }) : <tr><td style={ui.td} colSpan={8}><span style={ui.muted}>No promo codes yet.</span></td></tr>}</tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
