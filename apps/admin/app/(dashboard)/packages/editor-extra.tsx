"use client";
// Extra package-editor panels: selling rules, visa rules, Cloudflare AI tools
// (translate, SEO, review summary, brochure draft) and the TripSafe add-on.
import { useEffect, useState, type CSSProperties } from "react";
import { ui } from "../../../lib/ui";
import {
  AI_LANGS, CURRENCIES, Field, Notice, TagInput, danger, grid, pkgApi, postForm, small, textarea,
  type AiLang, type AiStatus,
} from "../../../lib/packages";

type Cur = (typeof CURRENCIES)[number];
export type PricingRule =
  | { type: "EARLY_BIRD"; minDaysBefore: number; percent: number }
  | { type: "LAST_MINUTE"; maxDaysBefore: number; percent: number }
  | { type: "LOW_SEATS"; maxSeatsLeft: number; percent: number }
  | { type: "GROUP"; minPax: number; percent: number };
export interface HotelTier { code: string; name: string; description?: string; supplements: Partial<Record<Cur, number>> }
export type Costs = Partial<Record<Cur, { perPerson?: number; perBooking?: number }>>;
export interface VisaRule { nationalities: string[]; requirement: "VISA_FREE" | "VISA_ON_ARRIVAL" | "E_VISA" | "VISA_REQUIRED"; note?: string; includedInPackage?: boolean }
export interface ReviewSummary { text: string; pros: string[]; cons: string[]; updatedAt: string; reviewCount: number }

const row: CSSProperties = { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" };
const box: CSSProperties = { border: "1px solid #334155", borderRadius: 10, padding: 12, marginTop: 10 };
const aiBtn: CSSProperties = { ...ui.ghost, borderColor: "#6d28d9", color: "#c4b5fd" };

function Num({ value, onChange, step, min, max, width = 100 }: { value: number | undefined; onChange: (v: number | undefined) => void; step?: string; min?: number; max?: number; width?: number }) {
  return <input type="number" style={{ ...ui.input, width }} step={step ?? "1"} min={min} max={max} value={value ?? ""}
    onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
}

// ── AI status (shared, fetched once per page) ────────────────────────────────

let statusPromise: Promise<AiStatus> | null = null;
export function useAiStatus() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  useEffect(() => {
    statusPromise ??= pkgApi<AiStatus>("/api/admin/package-ai/status").catch(() => ({ available: false, gateway: false, turnstile: false }));
    void statusPromise.then(setStatus);
  }, []);
  return status;
}
export function AiOff({ status }: { status: AiStatus | null }) {
  if (!status || status.available) return null;
  return <p style={{ ...ui.muted, color: "#fbbf24" }}>Cloudflare Workers AI is not available on the API right now, so AI tools are switched off.</p>;
}

// ── Selling rules tab ────────────────────────────────────────────────────────

const RULE_LABEL: Record<PricingRule["type"], string> = {
  EARLY_BIRD: "Early-bird discount", LAST_MINUTE: "Last-minute price", LOW_SEATS: "High-demand (few seats left)", GROUP: "Group discount",
};
function newRule(type: PricingRule["type"]): PricingRule {
  if (type === "EARLY_BIRD") return { type, minDaysBefore: 60, percent: -10 };
  if (type === "LAST_MINUTE") return { type, maxDaysBefore: 7, percent: -5 };
  if (type === "LOW_SEATS") return { type, maxSeatsLeft: 4, percent: 10 };
  return { type, minPax: 6, percent: -5 };
}

export interface SellingValue {
  pricingRules: PricingRule[]; hotelTiers: HotelTier[]; costs: Costs; taxMode: "NONE" | "GST_INDIA" | "VAT_UAE";
  tcsApplicable: boolean; tcsPercent: number; taxPercent: number; minGroupSize: number; alertDaysBefore: number;
}

export function SellingRules({ value, onChange, twinAdult }: { value: SellingValue; onChange: (patch: Partial<SellingValue>) => void; twinAdult: Partial<Record<Cur, number>> }) {
  const rules = value.pricingRules;
  const setRule = (i: number, patch: Partial<PricingRule>) => onChange({ pricingRules: rules.map((r, k) => k === i ? { ...r, ...patch } as PricingRule : r) });
  const tiers = value.hotelTiers;
  const setTier = (i: number, patch: Partial<HotelTier>) => onChange({ hotelTiers: tiers.map((t, k) => k === i ? { ...t, ...patch } : t) });
  const cost = (cur: Cur) => value.costs[cur] ?? {};
  const setCost = (cur: Cur, patch: { perPerson?: number; perBooking?: number }) => onChange({ costs: { ...value.costs, [cur]: { ...cost(cur), ...patch } } });

  return <>
    <h2 style={ui.h2}>Dynamic pricing</h2>
    <p style={ui.muted}>Applied automatically to the package price in every quote (website, portal, partner API). Discounts are negative %, surcharges positive. The best early-bird and the largest matching group rule apply; add-ons are not affected.</p>
    {rules.map((r, i) => (
      <div key={i} style={{ ...row, ...box }}>
        <strong style={{ color: "#FFB005", fontSize: 13, minWidth: 190 }}>{RULE_LABEL[r.type]}</strong>
        {r.type === "EARLY_BIRD" && <><span style={ui.text}>when booked</span><Num value={r.minDaysBefore} min={1} onChange={(v) => setRule(i, { minDaysBefore: v ?? 1 })} /><span style={ui.text}>+ days before travel</span></>}
        {r.type === "LAST_MINUTE" && <><span style={ui.text}>within</span><Num value={r.maxDaysBefore} min={0} onChange={(v) => setRule(i, { maxDaysBefore: v ?? 0 })} /><span style={ui.text}>days of travel</span></>}
        {r.type === "LOW_SEATS" && <><span style={ui.text}>when</span><Num value={r.maxSeatsLeft} min={1} onChange={(v) => setRule(i, { maxSeatsLeft: v ?? 1 })} /><span style={ui.text}>or fewer seats are left</span></>}
        {r.type === "GROUP" && <><span style={ui.text}>for</span><Num value={r.minPax} min={2} onChange={(v) => setRule(i, { minPax: v ?? 2 })} /><span style={ui.text}>+ travellers</span></>}
        <span style={ui.text}>→</span>
        <Num value={r.percent} step="0.5" min={r.type === "EARLY_BIRD" || r.type === "GROUP" ? -90 : -90} max={r.type === "EARLY_BIRD" || r.type === "GROUP" ? 0 : 200} width={90} onChange={(v) => setRule(i, { percent: v ?? 0 })} />
        <span style={ui.text}>%</span>
        <button type="button" style={{ ...danger, ...small, marginLeft: "auto" }} onClick={() => onChange({ pricingRules: rules.filter((_, k) => k !== i) })}>✕</button>
      </div>
    ))}
    {(rules.some((r) => (r.type === "EARLY_BIRD" || r.type === "GROUP") && r.percent > 0)) && <p style={{ ...ui.muted, color: "#fca5a5" }}>Early-bird and group rules must be discounts (0 or negative).</p>}
    <div style={{ ...row, marginTop: 10 }}>
      {(Object.keys(RULE_LABEL) as PricingRule["type"][]).map((t) => <button key={t} type="button" style={{ ...ui.ghost, ...small }} onClick={() => onChange({ pricingRules: [...rules, newRule(t)] })}>+ {RULE_LABEL[t]}</button>)}
    </div>

    <h2 style={{ ...ui.h2, marginTop: 22 }}>Hotel upgrades</h2>
    <p style={ui.muted}>Optional hotel categories customers can upgrade to. The supplement is per traveller (infants free). Leave a currency empty if the upgrade isn&apos;t sold in it.</p>
    {tiers.map((t, i) => (
      <div key={i} style={box}>
        <div style={grid(160)}>
          <Field label="Code" hint="e.g. DELUXE"><input style={ui.input} value={t.code} onChange={(e) => setTier(i, { code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "") })} /></Field>
          <Field label="Name"><input style={ui.input} value={t.name} onChange={(e) => setTier(i, { name: e.target.value })} placeholder="4★ Deluxe hotels" /></Field>
          {CURRENCIES.map((c) => <Field key={c} label={`Supplement ${c}`}><Num value={t.supplements[c]} min={0} step="0.01" width={130} onChange={(v) => setTier(i, { supplements: { ...t.supplements, [c]: v } })} /></Field>)}
        </div>
        <div style={{ ...row, marginTop: 8 }}>
          <input style={{ ...ui.input, flex: 1 }} value={t.description ?? ""} placeholder="Description (optional)" onChange={(e) => setTier(i, { description: e.target.value })} />
          <button type="button" style={{ ...danger, ...small }} onClick={() => onChange({ hotelTiers: tiers.filter((_, k) => k !== i) })}>Remove</button>
        </div>
      </div>
    ))}
    {tiers.length < 6 && <button type="button" style={{ ...ui.ghost, marginTop: 10 }} onClick={() => onChange({ hotelTiers: [...tiers, { code: "", name: "", supplements: {} }] })}>+ Add hotel option</button>}

    <h2 style={{ ...ui.h2, marginTop: 22 }}>Supplier costs (for margin)</h2>
    <p style={ui.muted}>What the trip costs you (hotels, ground handler, guides). Saved on each booking so reports show the margin. Never shown to customers.</p>
    <div style={grid(220)}>
      {CURRENCIES.map((c) => {
        const pp = cost(c).perPerson;
        const sell = twinAdult[c];
        const hint = pp && sell ? `Twin adult ${sell.toLocaleString("en-IN")} → margin ${(sell - pp).toLocaleString("en-IN")} per person (${Math.round((sell - pp) * 100 / sell)}%) before tax and commission` : undefined;
        return <div key={c} style={box}>
          <strong style={{ color: "#f1f5f9", fontSize: 13 }}>{c}</strong>
          <div style={{ ...row, marginTop: 6 }}>
            <Field label="Per person"><Num value={cost(c).perPerson} min={0} step="0.01" width={120} onChange={(v) => setCost(c, { perPerson: v })} /></Field>
            <Field label="Per booking"><Num value={cost(c).perBooking} min={0} step="0.01" width={120} onChange={(v) => setCost(c, { perBooking: v })} /></Field>
          </div>
          {hint && <p style={{ ...ui.muted, marginTop: 6, color: sell! - pp! > 0 ? "#86efac" : "#fca5a5" }}>{hint}</p>}
        </div>;
      })}
    </div>

    <h2 style={{ ...ui.h2, marginTop: 22 }}>Tax</h2>
    <div style={grid(200)}>
      <Field label="Tax type">
        <select style={ui.input} value={value.taxMode} onChange={(e) => onChange({ taxMode: e.target.value as SellingValue["taxMode"] })}>
          <option value="NONE">Taxes (generic)</option><option value="GST_INDIA">India GST</option><option value="VAT_UAE">UAE VAT</option>
        </select>
      </Field>
      <Field label="Tax %" hint={value.taxMode === "GST_INDIA" ? "Tour operator GST is commonly 5%" : value.taxMode === "VAT_UAE" ? "UAE VAT is 5%" : undefined}>
        <Num value={value.taxPercent} min={0} max={50} step="0.01" width={120} onChange={(v) => onChange({ taxPercent: v ?? 0 })} />
      </Field>
    </div>
    <label style={{ display: "flex", gap: 8, alignItems: "center", color: "#e2e8f0", fontSize: 13, marginTop: 12 }}>
      <input type="checkbox" checked={value.tcsApplicable} onChange={(e) => onChange({ tcsApplicable: e.target.checked })} />
      Collect TCS on INR bookings (India — overseas tour packages)
    </label>
    {value.tcsApplicable && <div style={{ ...row, marginTop: 8 }}>
      <Field label="TCS %" hint="Check the current rate with your accountant"><Num value={value.tcsPercent} min={0} max={30} step="0.01" width={120} onChange={(v) => onChange({ tcsPercent: v ?? 0 })} /></Field>
    </div>}

    <h2 style={{ ...ui.h2, marginTop: 22 }}>Staff alerts</h2>
    <div style={grid(220)}>
      <Field label="Minimum group size" hint="0 = no alert"><Num value={value.minGroupSize} min={0} width={120} onChange={(v) => onChange({ minGroupSize: v ?? 0 })} /></Field>
      <Field label="Alert if below, within (days)"><Num value={value.alertDaysBefore} min={1} max={180} width={120} onChange={(v) => onChange({ alertDaysBefore: v ?? 21 })} /></Field>
    </div>
  </>;
}

// ── Visa tab ─────────────────────────────────────────────────────────────────

const REQ_LABEL: Record<VisaRule["requirement"], string> = { VISA_FREE: "Visa free", VISA_ON_ARRIVAL: "Visa on arrival", E_VISA: "e-Visa", VISA_REQUIRED: "Visa required (embassy)" };

export function VisaRules({ rules, defaultNote, onChange }: { rules: VisaRule[]; defaultNote: string; onChange: (patch: { visaRules?: VisaRule[]; visaDefaultNote?: string }) => void }) {
  const set = (i: number, patch: Partial<VisaRule>) => onChange({ visaRules: rules.map((r, k) => k === i ? { ...r, ...patch } : r) });
  return <>
    <p style={ui.muted}>Customers pick their passport on the package page and see the matching rule. Always double-check entry rules before travel.</p>
    {rules.map((r, i) => (
      <div key={i} style={box}>
        <div style={grid(200)}>
          <Field label="Passports (ISO codes)" hint="e.g. IN, PK, BD"><TagInput upper value={r.nationalities} onChange={(v) => set(i, { nationalities: v.filter((x) => x.length === 2) })} /></Field>
          <Field label="Requirement">
            <select style={ui.input} value={r.requirement} onChange={(e) => set(i, { requirement: e.target.value as VisaRule["requirement"] })}>
              {Object.entries(REQ_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        <div style={{ ...row, marginTop: 8 }}>
          <input style={{ ...ui.input, flex: "1 1 260px" }} value={r.note ?? ""} placeholder="Note, e.g. 30 days, apply 2 weeks ahead" onChange={(e) => set(i, { note: e.target.value })} />
          <label style={{ display: "flex", gap: 6, alignItems: "center", color: "#e2e8f0", fontSize: 13 }}>
            <input type="checkbox" checked={!!r.includedInPackage} onChange={(e) => set(i, { includedInPackage: e.target.checked })} />Visa included in package
          </label>
          <button type="button" style={{ ...danger, ...small }} onClick={() => onChange({ visaRules: rules.filter((_, k) => k !== i) })}>Remove</button>
        </div>
      </div>
    ))}
    <button type="button" style={{ ...ui.ghost, marginTop: 10 }} onClick={() => onChange({ visaRules: [...rules, { nationalities: [], requirement: "E_VISA" }] })}>+ Add rule</button>
    <div style={{ marginTop: 14 }}>
      <Field label="Note for all other passports"><textarea style={textarea} value={defaultNote} onChange={(e) => onChange({ visaDefaultNote: e.target.value })} placeholder="Please check visa requirements for your passport with our team before booking." /></Field>
    </div>
  </>;
}

// ── AI: translate ────────────────────────────────────────────────────────────

export function AiTranslate({ packageId, onDone }: { packageId: string; onDone: (translations: Record<string, unknown>) => void }) {
  const status = useAiStatus();
  const [langs, setLangs] = useState<AiLang[]>(["ar", "ml"]);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  async function go() {
    setBusy(true); setError(""); setOk("");
    try {
      const r = await pkgApi<{ translations: Record<string, unknown>; done: string[]; failed: string[] }>("/api/admin/package-ai/translate", { method: "POST", body: { packageId, languages: langs, overwrite } });
      onDone(r.translations);
      setOk(`Translated: ${r.done.join(", ") || "none"}${r.failed?.length ? ` · failed: ${r.failed.join(", ")}` : ""}. Saved — please review.`);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return <div style={{ ...box, borderColor: "#4c1d95", marginTop: 0, marginBottom: 12 }}>
    <strong style={{ color: "#c4b5fd", fontSize: 13 }}>✨ Translate with Cloudflare AI</strong>
    <AiOff status={status} />
    <div style={{ ...row, marginTop: 8 }}>
      {AI_LANGS.map((l) => <button key={l.code} type="button" style={ui.chip(langs.includes(l.code))} onClick={() => setLangs(langs.includes(l.code) ? langs.filter((x) => x !== l.code) : [...langs, l.code])}>{l.name}</button>)}
    </div>
    <div style={{ ...row, marginTop: 8 }}>
      <label style={{ display: "flex", gap: 6, alignItems: "center", color: "#e2e8f0", fontSize: 13 }}><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />Replace existing translations</label>
      <button type="button" style={aiBtn} disabled={busy || !langs.length || status?.available === false} onClick={go}>{busy ? "Translating…" : "Translate"}</button>
    </div>
    <p style={{ ...ui.muted, marginTop: 6 }}>Translations are saved straight away. Ask a native speaker to check them before publishing.</p>
    <Notice error={error} ok={ok} />
  </div>;
}

// ── AI: SEO suggestion ───────────────────────────────────────────────────────

export function AiSeo({ packageId, onSuggest }: { packageId: string; onSuggest: (s: { seoTitle: string; seoDescription: string; imageAltTexts?: string[] }) => void }) {
  const status = useAiStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [alts, setAlts] = useState<string[]>([]);
  async function go() {
    setBusy(true); setError("");
    try {
      const r = await pkgApi<{ seoTitle: string; seoDescription: string; imageAltTexts?: string[] }>("/api/admin/package-ai/seo", { method: "POST", body: { packageId } });
      onSuggest(r); setAlts(r.imageAltTexts ?? []);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return <div style={{ marginTop: 12 }}>
    <button type="button" style={aiBtn} disabled={busy || status?.available === false} onClick={go}>{busy ? "Thinking…" : "✨ Suggest SEO with AI"}</button>
    <span style={{ ...ui.muted, marginLeft: 8 }}>Fills the fields below — review, then Save.</span>
    <AiOff status={status} />
    <Notice error={error} />
    {alts.length > 0 && <div style={{ marginTop: 8 }}><span style={ui.muted}>Suggested image alt texts:</span><ul style={{ ...ui.text, paddingLeft: 18 }}>{alts.map((a, i) => <li key={i}>{a}</li>)}</ul></div>}
  </div>;
}

// ── AI: review summary ───────────────────────────────────────────────────────

export function AiReviewSummary({ packageId, summary }: { packageId: string; summary: ReviewSummary | null }) {
  const status = useAiStatus();
  const [current, setCurrent] = useState(summary);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setCurrent(summary), [summary]);
  async function go() {
    setBusy(true); setError("");
    try {
      const r = await pkgApi<{ summary: ReviewSummary | null }>("/api/admin/package-ai/reviews/summarize", { method: "POST", body: { packageId } });
      if (!r.summary) setError("A summary needs at least 2 approved reviews."); else setCurrent(r.summary);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return <div style={{ ...box, borderColor: "#4c1d95", marginTop: 0, marginBottom: 14 }}>
    <div style={{ ...row, justifyContent: "space-between" }}>
      <strong style={{ color: "#c4b5fd", fontSize: 13 }}>✨ AI review summary {current ? <span style={ui.muted}>· {current.reviewCount} reviews · {new Date(current.updatedAt).toLocaleDateString("en-GB")}</span> : null}</strong>
      <button type="button" style={{ ...aiBtn, ...small }} disabled={busy || status?.available === false} onClick={go}>{busy ? "Summarising…" : "Refresh summary"}</button>
    </div>
    <AiOff status={status} />
    <Notice error={error} />
    {current ? <>
      <p style={{ ...ui.text, marginTop: 8 }}>{current.text}</p>
      <div style={{ ...grid(240), marginTop: 6 }}>
        <div><span style={{ ...ui.muted, color: "#86efac" }}>Guests loved</span><ul style={{ ...ui.text, paddingLeft: 18 }}>{current.pros.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
        <div><span style={{ ...ui.muted, color: "#fca5a5" }}>Watch out for</span><ul style={{ ...ui.text, paddingLeft: 18 }}>{current.cons.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
      </div>
      <p style={ui.muted}>Shown on the package page. It uses approved reviews only and refreshes automatically.</p>
    </> : <p style={{ ...ui.muted, marginTop: 6 }}>No summary yet.</p>}
  </div>;
}

// ── TripSafe insurance add-on ────────────────────────────────────────────────

export function InsuranceAddon({ packageId, onDone }: { packageId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [prices, setPrices] = useState<Partial<Record<Cur, number>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function go() {
    setBusy(true); setError("");
    try {
      const clean = Object.fromEntries(Object.entries(prices).filter(([, v]) => typeof v === "number" && v >= 0));
      await pkgApi(`/api/admin/package-ops/packages/${packageId}/insurance-addon`, { method: "POST", body: { prices: clean } });
      setOpen(false); onDone();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  if (!open) return <button type="button" style={{ ...ui.ghost, marginLeft: 8 }} onClick={() => setOpen(true)}>🛡️ Add TripSafe travel insurance</button>;
  return <div style={box}>
    <strong style={{ color: "#f1f5f9", fontSize: 13 }}>Travel insurance (TripSafe) — price per traveller</strong>
    <div style={{ ...row, marginTop: 8 }}>
      {CURRENCIES.map((c) => <Field key={c} label={c}><Num value={prices[c]} min={0} step="0.01" width={120} onChange={(v) => setPrices({ ...prices, [c]: v })} /></Field>)}
    </div>
    <Notice error={error} />
    <div style={{ ...row, marginTop: 8 }}>
      <button type="button" style={ui.btn} disabled={busy || !Object.values(prices).some((v) => typeof v === "number")} onClick={go}>{busy ? "Adding…" : "Add / update add-on"}</button>
      <button type="button" style={ui.ghost} onClick={() => setOpen(false)}>Cancel</button>
    </div>
  </div>;
}

// ── AI: draft from brochure (new package) ────────────────────────────────────

export interface DraftDay { title: string; description?: string; meals?: ("B" | "L" | "D")[]; hotelName?: string | null; hotelStars?: number | null; activities?: string[] }
export interface PackageDraft {
  title?: string; subtitle?: string; category?: string; destinations?: string[]; countryCodes?: string[]; nights?: number; days?: number;
  overview?: string; highlights?: string[]; inclusions?: string[]; exclusions?: string[]; terms?: string;
  cancellationPolicy?: { daysBefore: number; refundPercent: number }[]; itinerary?: DraftDay[]; seoTitle?: string; seoDescription?: string; suggestedPrices?: string;
}

export function BrochureDraft({ onDraft }: { onDraft: (d: PackageDraft) => void }) {
  const status = useAiStatus();
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  async function go() {
    setBusy(true); setError(""); setOk("");
    try {
      const form = new FormData();
      if (file) form.append("file", file);
      if (text.trim()) form.append("text", text.trim());
      const r = await postForm<{ draft: PackageDraft }>("/api/admin/package-ai/draft", form);
      onDraft(r.draft);
      setOk(`Draft ready: ${r.draft.itinerary?.length ?? 0} itinerary days. Check every field, then Create package — the itinerary is saved with it.${r.draft.suggestedPrices ? ` Prices in the brochure: ${r.draft.suggestedPrices}` : ""}`);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return <div style={{ ...ui.card, borderColor: "#4c1d95" }}>
    <h2 style={{ ...ui.h2, color: "#c4b5fd" }}>✨ Draft from a supplier brochure (Cloudflare AI)</h2>
    <p style={ui.muted}>Upload a PDF, image or Word file (up to 10 MB), or paste the text. AI fills in a first draft; nothing is saved until you create the package. Prices are never taken from the AI — add them in the Pricing tab.</p>
    <AiOff status={status} />
    <div style={{ ...row, marginTop: 8 }}>
      <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.txt,application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ color: "#e2e8f0", fontSize: 13 }} />
      {file && <span style={ui.muted}>{file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB</span>}
    </div>
    <textarea style={{ ...textarea, marginTop: 8, width: "100%" }} value={text} onChange={(e) => setText(e.target.value)} placeholder="…or paste the itinerary / brochure text" />
    <button type="button" style={{ ...aiBtn, marginTop: 8 }} disabled={busy || status?.available === false || (!file && text.trim().length < 30) || (file?.size ?? 0) > 10 * 1024 * 1024} onClick={go}>
      {busy ? "Reading brochure…" : "Create draft"}
    </button>
    <Notice error={error} ok={ok} />
  </div>;
}
