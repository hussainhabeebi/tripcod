"use client";
// Shared helpers and small components for the Packages admin pages.
import { useState, type CSSProperties, type ReactNode } from "react";
import { API, apiHeaders, getAuthToken, TENANT } from "./api";
import { ui } from "./ui";

export const CURRENCIES = ["INR", "AED", "USD"] as const;
export const ROOM_TYPES = ["SINGLE", "TWIN", "TRIPLE"] as const;
export const CATEGORIES = ["HOLIDAY", "HONEYMOON", "FAMILY", "UMRAH", "ADVENTURE", "VISA_CHANGE", "GROUP", "CRUISE", "LUXURY"];
export const TYPE_LABEL: Record<string, string> = { FIXED_DEPARTURE: "Fixed departure", FLEXIBLE: "Flexible dates", CUSTOM_QUOTE: "Quote on request" };
export const STATUS_COLORS: Record<string, string> = {
  DRAFT: "#94a3b8", PUBLISHED: "#4ade80", ARCHIVED: "#64748b",
  HELD: "#fbbf24", CONFIRMED: "#4ade80", COMPLETED: "#60a5fa", CANCELLED: "#f87171", EXPIRED: "#64748b",
  UNPAID: "#f87171", PARTIALLY_PAID: "#fbbf24", PAID: "#4ade80", REFUND_PENDING: "#fb923c", REFUNDED: "#94a3b8",
  NEW: "#f87171", CONTACTED: "#fbbf24", QUOTED: "#60a5fa", WON: "#4ade80", LOST: "#94a3b8",
  OPEN: "#4ade80", CLOSED: "#94a3b8", PENDING: "#fbbf24", SUCCESS: "#4ade80", FAILED: "#f87171", APPROVED: "#4ade80", REJECTED: "#94a3b8",
};

export class ApiError extends Error { constructor(message: string, public status: number, public data: any) { super(message); } }

function errorText(data: any, status: number): string {
  if (typeof data?.error === "string") return data.error;
  const issues = data?.error?.issues;
  if (Array.isArray(issues) && issues.length) return issues.map((i: any) => `${(i.path ?? []).join(".") || "field"}: ${i.message}`).join("; ");
  return data?.message ?? `HTTP ${status}`;
}

export async function pkgApi<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? "GET", headers: apiHeaders(),
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(errorText(data, res.status), res.status, data);
  return data as T;
}

export async function uploadImage(file: File, packageId: string): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("packageId", packageId);
  const token = getAuthToken();
  const res = await fetch(`${API}/api/admin/packages/media`, {
    method: "POST", body: form,
    headers: { "x-tenant-slug": TENANT, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(errorText(data, res.status));
  return data.url as string;
}

export function fmtMoney(n: number | string | null | undefined, cur = "INR") {
  if (n === null || n === undefined || n === "") return "—";
  const v = Number(n);
  try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur, maximumFractionDigits: 2 }).format(v); } catch { return `${cur} ${v}`; }
}
export const fmtDate = (s: string | null | undefined) => s ? new Date(s.length === 10 ? `${s}T00:00:00Z` : s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: s.length === 10 ? "UTC" : undefined }) : "—";
export const fmtDateTime = (s: string | null | undefined) => s ? new Date(s).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export function Badge({ value, text }: { value: string; text?: string }) {
  const c = STATUS_COLORS[value] ?? "#94a3b8";
  return <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: 999, fontSize: 11, fontWeight: 700, color: c, border: `1px solid ${c}55`, background: `${c}14`, whiteSpace: "nowrap" }}>{text ?? label(value)}</span>;
}

export function Field({ label: l, children, style, hint }: { label: string; children: ReactNode; style?: CSSProperties; hint?: string }) {
  return <label style={{ ...ui.label, ...style }}>{l}{children}{hint && <span style={{ ...ui.muted, fontWeight: 400 }}>{hint}</span>}</label>;
}

export const grid = (min = 180): CSSProperties => ({ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`, gap: 12 });
export const textarea: CSSProperties = { ...ui.input, minHeight: 90, fontFamily: "inherit", resize: "vertical" };
export const tableWrap: CSSProperties = { overflowX: "auto", WebkitOverflowScrolling: "touch" };
export const table: CSSProperties = { width: "100%", borderCollapse: "collapse", minWidth: 640 };
export const danger: CSSProperties = { ...ui.ghost, color: "#fca5a5", borderColor: "#7f1d1d" };
export const small: CSSProperties = { padding: "4px 9px", fontSize: 12 };

// Editable list of short strings (highlights, inclusions, activities…).
export function ListEditor({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [draft, setDraft] = useState("");
  const add = () => { const t = draft.trim(); if (!t) return; onChange([...value, t]); setDraft(""); };
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= value.length) return; const n = [...value]; [n[i], n[j]] = [n[j], n[i]]; onChange(n); };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {value.map((item, i) => (
        <div key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input style={{ ...ui.input, flex: 1 }} value={item} onChange={(e) => onChange(value.map((x, k) => k === i ? e.target.value : x))} />
          <button type="button" style={{ ...ui.ghost, ...small }} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
          <button type="button" style={{ ...ui.ghost, ...small }} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
          <button type="button" style={{ ...danger, ...small }} onClick={() => onChange(value.filter((_, k) => k !== i))} aria-label="Remove">✕</button>
        </div>
      ))}
      <div style={{ display: "flex", gap: 6 }}>
        <input style={{ ...ui.input, flex: 1 }} value={draft} placeholder={placeholder ?? "Add an item and press Enter"}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <button type="button" style={{ ...ui.ghost, ...small }} onClick={add}>Add</button>
      </div>
    </div>
  );
}

// Comma-separated input for short tag lists (destinations, country codes).
export function TagInput({ value, onChange, placeholder, upper }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; upper?: boolean }) {
  const [text, setText] = useState(value.join(", "));
  return <input style={ui.input} value={text} placeholder={placeholder}
    onChange={(e) => setText(e.target.value)}
    onBlur={() => { const list = text.split(",").map((s) => s.trim()).filter(Boolean).map((s) => upper ? s.toUpperCase() : s); onChange(list); setText(list.join(", ")); }} />;
}

export function Notice({ error, ok }: { error?: string; ok?: string }) {
  return <>{error && <div style={ui.err}>{error}</div>}{ok && <div style={ui.ok}>{ok}</div>}</>;
}

export function copy(text: string) {
  try { void navigator.clipboard.writeText(text); } catch {}
}

async function authedFetch(path: string, init: RequestInit = {}) {
  const token = getAuthToken();
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "x-tenant-slug": TENANT, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(errorText(data, res.status), res.status, data);
  }
  return res;
}

// Opens an authenticated HTML document (voucher, invoice…) in a new tab.
// The tab is opened first, synchronously, so popup blockers allow it.
export async function openAuthedDocument(path: string) {
  const w = window.open("", "_blank");
  try {
    const res = await authedFetch(path);
    const url = URL.createObjectURL(new Blob([await res.text()], { type: "text/html" }));
    if (w) w.location.href = url; else window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    w?.close();
    throw e;
  }
}

// Downloads an authenticated file (CSV exports).
export async function downloadAuthed(path: string, fallbackName: string) {
  const res = await authedFetch(path);
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Multipart POST returning JSON (AI brochure draft).
export async function postForm<T = any>(path: string, form: FormData): Promise<T> {
  const res = await authedFetch(path, { method: "POST", body: form });
  return res.json() as Promise<T>;
}

export interface AiStatus { available: boolean; gateway: boolean; turnstile: boolean }
export const AI_LANGS = [
  { code: "ar", name: "Arabic (العربية)", rtl: true }, { code: "ml", name: "Malayalam (മലയാളം)" }, { code: "hi", name: "Hindi (हिन्दी)" },
  { code: "ru", name: "Russian (Русский)" }, { code: "fr", name: "French (Français)" },
] as const;
export type AiLang = (typeof AI_LANGS)[number]["code"];
