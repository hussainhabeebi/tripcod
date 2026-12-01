"use client";
import Link from "next/link";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { ui } from "../../../lib/ui";
import {
  ApiError, Badge, CATEGORIES, CURRENCIES, Field, ListEditor, Notice, ROOM_TYPES, TYPE_LABEL, TagInput,
  danger, downloadAuthed, fmtDate, grid, label, pkgApi, small, table, tableWrap, textarea, uploadImage, AI_LANGS, type AiLang,
} from "../../../lib/packages";
import {
  AiReviewSummary, AiSeo, AiTranslate, BrochureDraft, InsuranceAddon, SellingRules, VisaRules, useAiStatus,
  type Costs, type HotelTier, type PackageDraft, type PricingRule, type ReviewSummary, type VisaRule,
} from "./editor-extra";

type Cur = (typeof CURRENCIES)[number];
type Tier = { daysBefore: number; refundPercent: number };
type Translation = { title?: string; subtitle?: string; overview?: string; highlights?: string[]; inclusions?: string[]; exclusions?: string[] };
interface Form {
  title: string; slug: string; type: string; category: string; subtitle: string; destinations: string[]; countryCodes: string[];
  departureCity: string; nights: number; days: number; overview: string; highlights: string[]; inclusions: string[]; exclusions: string[];
  terms: string; cancellationPolicy: Tier[]; heroImage: string; gallery: string[]; mapPoints: { name: string; lat: number; lng: number }[];
  baseCurrency: Cur; taxPercent: number; allowDeposit: boolean; depositType: "PERCENT" | "FIXED"; depositValue: number;
  balanceDueDays: number; minAdvanceDays: number; minPax: number; maxPax: number; agentCommissionPercent: number;
  b2cVisible: boolean; b2bVisible: boolean; apiVisible: boolean; featured: boolean; sortOrder: number;
  seoTitle: string; seoDescription: string; translations: Partial<Record<AiLang, Translation>>;
  pricingRules: PricingRule[]; hotelTiers: HotelTier[]; costs: Costs; taxMode: "NONE" | "GST_INDIA" | "VAT_UAE";
  tcsApplicable: boolean; tcsPercent: number; visaRules: VisaRule[]; visaDefaultNote: string; minGroupSize: number; alertDaysBefore: number;
}
interface Day { title: string; description: string; meals: ("B" | "L" | "D")[]; hotelName: string; hotelStars: number | null; activities: string[]; image: string }
interface Addon { id?: string; name: string; description: string; pricing: "PER_PERSON" | "PER_BOOKING"; prices: Partial<Record<Cur, number>>; isActive: boolean }
interface Departure { id: string; startDate: string; endDate: string; seatsTotal: number; seatsSold: number; seatsHeld: number; seatsLeft: number; status: string; priceAdjustmentPercent: string; note: string | null }
interface Review { id: string; authorName: string; rating: number; title: string | null; body: string; status: string; createdAt: string; verified?: boolean; sentiment?: string | null; flagged?: boolean }
type PriceCell = { adultPrice: string; childWithBedPrice: string; childNoBedPrice: string; infantPrice: string };

const EMPTY: Form = {
  title: "", slug: "", type: "FIXED_DEPARTURE", category: "HOLIDAY", subtitle: "", destinations: [], countryCodes: [], departureCity: "",
  nights: 4, days: 5, overview: "", highlights: [], inclusions: [], exclusions: [], terms: "",
  cancellationPolicy: [{ daysBefore: 30, refundPercent: 90 }, { daysBefore: 15, refundPercent: 50 }, { daysBefore: 0, refundPercent: 0 }],
  heroImage: "", gallery: [], mapPoints: [], baseCurrency: "INR", taxPercent: 5, allowDeposit: false, depositType: "PERCENT", depositValue: 25,
  balanceDueDays: 30, minAdvanceDays: 3, minPax: 1, maxPax: 20, agentCommissionPercent: 5,
  b2cVisible: true, b2bVisible: true, apiVisible: true, featured: false, sortOrder: 0, seoTitle: "", seoDescription: "", translations: {},
  pricingRules: [], hotelTiers: [], costs: {}, taxMode: "NONE", tcsApplicable: false, tcsPercent: 5, visaRules: [], visaDefaultNote: "",
  minGroupSize: 0, alertDaysBefore: 21,
};
const TABS = ["Basics", "Itinerary", "Pricing", "Selling rules", "Departures", "Add-ons", "Media", "Policies", "Visa", "Visibility & SEO", "Translations", "Reviews"] as const;
type Tab = (typeof TABS)[number];
const n = (v: unknown, d = 0) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const s = (v: unknown) => (v == null ? "" : String(v));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const row: CSSProperties = { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" };

function fromApi(p: any): Form {
  return {
    title: s(p.title), slug: s(p.slug), type: p.type, category: p.category, subtitle: s(p.subtitle), destinations: p.destinations ?? [],
    countryCodes: p.countryCodes ?? [], departureCity: s(p.departureCity), nights: n(p.nights), days: n(p.days, 1), overview: s(p.overview),
    highlights: p.highlights ?? [], inclusions: p.inclusions ?? [], exclusions: p.exclusions ?? [], terms: s(p.terms),
    cancellationPolicy: (p.cancellationPolicy ?? []).map((t: Tier) => ({ daysBefore: n(t.daysBefore), refundPercent: n(t.refundPercent) })),
    heroImage: s(p.heroImage), gallery: p.gallery ?? [], mapPoints: p.mapPoints ?? [], baseCurrency: p.baseCurrency,
    taxPercent: n(p.taxPercent), allowDeposit: !!p.allowDeposit, depositType: p.depositType, depositValue: n(p.depositValue),
    balanceDueDays: n(p.balanceDueDays), minAdvanceDays: n(p.minAdvanceDays), minPax: n(p.minPax, 1), maxPax: n(p.maxPax, 20),
    agentCommissionPercent: n(p.agentCommissionPercent), b2cVisible: !!p.b2cVisible, b2bVisible: !!p.b2bVisible, apiVisible: !!p.apiVisible,
    featured: !!p.featured, sortOrder: n(p.sortOrder), seoTitle: s(p.seoTitle), seoDescription: s(p.seoDescription), translations: p.translations ?? {},
    pricingRules: (p.pricingRules ?? []).map((r: PricingRule) => ({ ...r, percent: n(r.percent) })), hotelTiers: p.hotelTiers ?? [], costs: p.costs ?? {},
    taxMode: p.taxMode ?? "NONE", tcsApplicable: !!p.tcsApplicable, tcsPercent: n(p.tcsPercent, 5), visaRules: p.visaRules ?? [],
    visaDefaultNote: s(p.visaDefaultNote), minGroupSize: n(p.minGroupSize), alertDaysBefore: n(p.alertDaysBefore, 21),
  };
}

function toApi(f: Form) {
  const nil = (v: string) => (v.trim() ? v.trim() : null);
  const translations: Form["translations"] = {};
  for (const lang of AI_LANGS.map((l) => l.code)) {
    const t = f.translations[lang];
    if (!t) continue;
    const clean: Translation = {};
    if (t.title?.trim()) clean.title = t.title.trim();
    if (t.subtitle?.trim()) clean.subtitle = t.subtitle.trim();
    if (t.overview?.trim()) clean.overview = t.overview.trim();
    for (const k of ["highlights", "inclusions", "exclusions"] as const) if (t[k]?.length) clean[k] = t[k];
    if (Object.keys(clean).length) translations[lang] = clean;
  }
  return {
    ...f, slug: f.slug.trim() || undefined, subtitle: nil(f.subtitle), departureCity: nil(f.departureCity), overview: nil(f.overview),
    terms: nil(f.terms), heroImage: nil(f.heroImage), seoTitle: nil(f.seoTitle), seoDescription: nil(f.seoDescription), translations,
    visaDefaultNote: nil(f.visaDefaultNote),
    hotelTiers: f.hotelTiers.filter((t) => t.code && t.name).map((t) => ({
      code: t.code, name: t.name.trim(), ...(t.description?.trim() ? { description: t.description.trim() } : {}),
      supplements: Object.fromEntries(Object.entries(t.supplements).filter(([, v]) => typeof v === "number" && Number.isFinite(v))),
    })),
    costs: Object.fromEntries(Object.entries(f.costs).map(([c, v]) => [c, {
      ...(typeof v?.perPerson === "number" ? { perPerson: v.perPerson } : {}), ...(typeof v?.perBooking === "number" ? { perBooking: v.perBooking } : {}),
    }]).filter(([, v]) => Object.keys(v as object).length)),
    visaRules: f.visaRules.filter((r) => r.nationalities.length).map((r) => ({ ...r, note: r.note?.trim() || undefined })),
  };
}

function NumInput({ value, onChange, step, min, style }: { value: number; onChange: (v: number) => void; step?: string; min?: number; style?: CSSProperties }) {
  return <input type="number" style={{ ...ui.input, ...style }} value={Number.isFinite(value) ? value : ""} step={step ?? "1"} min={min}
    onChange={(e) => onChange(e.target.value === "" ? 0 : Number(e.target.value))} />;
}
function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return <label style={{ display: "flex", gap: 8, alignItems: "center", color: "#e2e8f0", fontSize: 13, cursor: "pointer" }}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{children}</label>;
}
function ImageField({ value, onChange, packageId }: { value: string; onChange: (url: string) => void; packageId: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      {value && <img src={value} alt="" style={{ width: 90, height: 60, objectFit: "cover", borderRadius: 6 }} />}
      <input style={{ ...ui.input, flex: "1 1 220px" }} value={value} placeholder="https://… or upload" onChange={(e) => onChange(e.target.value)} />
      <label style={{ ...ui.ghost, ...small, cursor: "pointer" }}>{busy ? "Uploading…" : "Upload"}
        <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden disabled={busy} onChange={async (e) => {
          const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
          setBusy(true); setErr("");
          try { onChange(await uploadImage(f, packageId)); } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
        }} /></label>
      {value && <button type="button" style={{ ...danger, ...small }} onClick={() => onChange("")}>Remove</button>}
      {err && <span style={{ color: "#fca5a5", fontSize: 12 }}>{err}</span>}
    </div>
  );
}

export default function PackageEditor({ id }: { id: string | null }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("Basics");
  const [form, setForm] = useState<Form>(EMPTY);
  const [status, setStatus] = useState("DRAFT");
  const [days, setDays] = useState<Day[]>([]);
  const [prices, setPrices] = useState<Record<string, PriceCell>>({});
  const [addons, setAddons] = useState<Addon[]>([]);
  const [departures, setDepartures] = useState<Departure[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [reviewSummary, setReviewSummary] = useState<ReviewSummary | null>(null);
  const [draftDays, setDraftDays] = useState<Day[] | null>(null);
  const aiStatus = useAiStatus();
  const [loading, setLoading] = useState(!!id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const [ok, setOk] = useState("");

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const d = await pkgApi<any>(`/api/admin/packages/${id}`);
      setForm(fromApi(d.package)); setStatus(d.package.status);
      setDays(d.itinerary.map((x: any) => ({ title: x.title, description: s(x.description), meals: x.meals ?? [], hotelName: s(x.hotelName), hotelStars: x.hotelStars ?? null, activities: x.activities ?? [], image: s(x.image) })));
      const p: Record<string, PriceCell> = {};
      for (const x of d.prices) p[`${x.currency}:${x.roomType}`] = { adultPrice: s(x.adultPrice), childWithBedPrice: s(x.childWithBedPrice), childNoBedPrice: s(x.childNoBedPrice), infantPrice: s(x.infantPrice) };
      setPrices(p);
      setAddons(d.addons.map((a: any) => ({ id: a.id, name: a.name, description: s(a.description), pricing: a.pricing, prices: a.prices ?? {}, isActive: a.isActive })));
      setDepartures(d.departures); setReviews(d.reviews); setReviewSummary(d.package.aiReviewSummary ?? null);
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(""); setOk(""); setProblems([]);
    try { await fn(); setOk(done); } catch (e: any) {
      setError(e.message);
      if (e instanceof ApiError && Array.isArray(e.data?.problems)) setProblems(e.data.problems);
    } finally { setBusy(false); }
  }

  const saveCore = () => run(async () => {
    if (!id) {
      const d = await pkgApi<{ package: { id: string } }>("/api/admin/packages", { method: "POST", body: toApi(form) });
      // Itinerary drafted by AI from a brochure is saved straight after the package is created.
      if (draftDays?.length) {
        await pkgApi(`/api/admin/packages/${d.package.id}/itinerary`, { method: "PUT", body: {
          days: draftDays.map((x) => ({ title: x.title, description: x.description || null, meals: x.meals, hotelName: x.hotelName || null, hotelStars: x.hotelStars || null, activities: x.activities, image: x.image || null })),
        } }).catch(() => {});
      }
      router.replace(`/packages/${d.package.id}`);
      return;
    }
    const d = await pkgApi<{ package: any }>(`/api/admin/packages/${id}`, { method: "PUT", body: toApi(form) });
    setForm(fromApi(d.package));
  }, id ? "Saved" : "Package created");

  const saveItinerary = () => run(() => pkgApi(`/api/admin/packages/${id}/itinerary`, { method: "PUT", body: {
    days: days.map((d) => ({ title: d.title, description: d.description || null, meals: d.meals, hotelName: d.hotelName || null, hotelStars: d.hotelStars || null, activities: d.activities, image: d.image || null })),
  } }), "Itinerary saved");

  const savePricing = () => run(async () => {
    const list = Object.entries(prices).filter(([, c]) => Number(c.adultPrice) > 0).map(([k, c]) => {
      const [currency, roomType] = k.split(":");
      return { currency, roomType, adultPrice: Number(c.adultPrice), childWithBedPrice: n(c.childWithBedPrice), childNoBedPrice: n(c.childNoBedPrice), infantPrice: n(c.infantPrice) };
    });
    await pkgApi(`/api/admin/packages/${id}/prices`, { method: "PUT", body: { prices: list } });
    await pkgApi(`/api/admin/packages/${id}`, { method: "PUT", body: toApi(form) });
  }, "Prices and payment rules saved");

  const saveAddons = () => run(async () => {
    await pkgApi(`/api/admin/packages/${id}/addons`, { method: "PUT", body: {
      addons: addons.map((a) => ({ ...(a.id ? { id: a.id } : {}), name: a.name, description: a.description || null, pricing: a.pricing, isActive: a.isActive,
        prices: Object.fromEntries(Object.entries(a.prices).filter(([, v]) => v !== undefined && v !== null && !Number.isNaN(v))) })),
    } });
    await load();
  }, "Add-ons saved");

  const changeStatus = (st: string) => run(async () => {
    const d = await pkgApi<{ package: any }>(`/api/admin/packages/${id}/status`, { method: "POST", body: { status: st } });
    setStatus(d.package.status);
  }, st === "PUBLISHED" ? "Published" : st === "ARCHIVED" ? "Archived" : "Moved to draft");

  function applyDraft(d: PackageDraft) {
    setForm((f) => ({
      ...f,
      ...(d.title ? { title: d.title } : {}), ...(d.subtitle ? { subtitle: d.subtitle } : {}), ...(d.category ? { category: d.category } : {}),
      ...(d.destinations?.length ? { destinations: d.destinations } : {}), ...(d.countryCodes?.length ? { countryCodes: d.countryCodes } : {}),
      ...(typeof d.nights === "number" ? { nights: d.nights } : {}), ...(typeof d.days === "number" ? { days: d.days } : {}),
      ...(d.overview ? { overview: d.overview } : {}), ...(d.highlights?.length ? { highlights: d.highlights } : {}),
      ...(d.inclusions?.length ? { inclusions: d.inclusions } : {}), ...(d.exclusions?.length ? { exclusions: d.exclusions } : {}),
      ...(d.terms ? { terms: d.terms } : {}), ...(d.cancellationPolicy?.length ? { cancellationPolicy: d.cancellationPolicy } : {}),
      ...(d.seoTitle ? { seoTitle: d.seoTitle } : {}), ...(d.seoDescription ? { seoDescription: d.seoDescription } : {}),
    }));
    setDraftDays((d.itinerary ?? []).filter((x) => x.title).map((x) => ({
      title: x.title, description: x.description ?? "", meals: x.meals ?? [], hotelName: x.hotelName ?? "", hotelStars: x.hotelStars ?? null, activities: x.activities ?? [], image: "",
    })));
  }

  // Twin-sharing adult price per currency (for the margin hint on the selling-rules tab).
  const twinAdult = Object.fromEntries(CURRENCIES.map((c) => [c, Number(prices[`${c}:TWIN`]?.adultPrice) || undefined]).filter(([, v]) => v)) as Partial<Record<Cur, number>>;

  if (loading) return <p style={ui.muted}>Loading…</p>;
  const saveBar = (onSave: () => void, text = "Save") => (
    <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
      <button type="button" style={{ ...ui.btn, background: "#FFB005", color: "#1e293b", opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={onSave}>{busy ? "Saving…" : text}</button>
    </div>
  );

  return (
    <div>
      <Link href="/packages" style={{ color: "#94a3b8", fontSize: 13, textDecoration: "none" }}>← All packages</Link>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", margin: "8px 0 14px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h1 style={{ ...ui.h1, margin: 0 }}>{id ? form.title || "Untitled package" : "New package"}</h1>
          {id && <Badge value={status} />}
        </div>
        {id && (
          <div style={row}>
            {status === "PUBLISHED" && <a href={`https://tripcod.com/holidays/${form.slug}`} target="_blank" rel="noopener noreferrer" style={{ ...ui.ghost, textDecoration: "none" }}>View on site ↗</a>}
            {status !== "PUBLISHED"
              ? <button style={{ ...ui.btn, background: "#16a34a" }} disabled={busy} onClick={() => changeStatus("PUBLISHED")}>Publish</button>
              : <button style={ui.ghost} disabled={busy} onClick={() => changeStatus("DRAFT")}>Unpublish</button>}
            {status !== "ARCHIVED" && <button style={ui.ghost} disabled={busy} onClick={() => changeStatus("ARCHIVED")}>Archive</button>}
            <button style={{ ...ui.ghost, borderColor: "#6d28d9", color: "#c4b5fd" }} disabled={busy || aiStatus?.available === false} title="Refresh this package in AI search and recommendations"
              onClick={() => run(async () => { const r = await pkgApi<{ indexed: number }>("/api/admin/package-ai/reindex", { method: "POST", body: { packageId: id } }); if (!r.indexed) throw new Error("Could not index the package right now"); }, "Re-indexed for AI search")}>✨ Re-index for AI search</button>
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
        {TABS.map((t) => (
          <button key={t} type="button" style={{ ...ui.chip(tab === t), opacity: !id && t !== "Basics" ? 0.4 : 1 }} disabled={!id && t !== "Basics"}
            title={!id && t !== "Basics" ? "Save the basics first" : undefined} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>

      <Notice error={error} ok={ok} />
      {problems.length > 0 && <ul style={{ ...ui.err, paddingLeft: 28 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>}

      {!id && <BrochureDraft onDraft={applyDraft} />}
      {!id && draftDays && draftDays.length > 0 && <p style={{ ...ui.muted, marginBottom: 10 }}>Drafted itinerary: {draftDays.length} days ({draftDays.map((x) => x.title).slice(0, 3).join(" · ")}{draftDays.length > 3 ? " …" : ""}) — saved when you create the package.</p>}

      <div style={ui.card}>
        {tab === "Basics" && <>
          <div style={grid(220)}>
            <Field label="Title *" style={{ gridColumn: "1 / -1" }}><input style={ui.input} value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Magical Baku — 5 nights" /></Field>
            <Field label="URL slug" hint={`tripcod.com/holidays/${form.slug || "auto-from-title"}`}><input style={ui.input} value={form.slug} onChange={(e) => set("slug", e.target.value)} placeholder="auto" /></Field>
            <Field label="Type">
              <select style={ui.input} value={form.type} onChange={(e) => set("type", e.target.value)}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="Category">
              <select style={ui.input} value={form.category} onChange={(e) => set("category", e.target.value)}>
                {[...new Set([...CATEGORIES, form.category])].map((c) => <option key={c} value={c}>{label(c)}</option>)}
              </select>
            </Field>
            <Field label="Departure city"><input style={ui.input} value={form.departureCity} onChange={(e) => set("departureCity", e.target.value)} placeholder="e.g. Kochi" /></Field>
            <Field label="Nights"><NumInput value={form.nights} min={0} onChange={(v) => set("nights", v)} /></Field>
            <Field label="Days"><NumInput value={form.days} min={1} onChange={(v) => set("days", v)} /></Field>
            <Field label="Subtitle" style={{ gridColumn: "1 / -1" }}><input style={ui.input} value={form.subtitle} onChange={(e) => set("subtitle", e.target.value)} placeholder="Short tagline for cards" /></Field>
            <Field label="Destinations" hint="Comma separated, e.g. Baku, Gabala"><TagInput value={form.destinations} onChange={(v) => set("destinations", v)} /></Field>
            <Field label="Country codes" hint="ISO 2-letter, e.g. AZ, AE"><TagInput upper value={form.countryCodes} onChange={(v) => set("countryCodes", v.filter((c) => c.length === 2))} /></Field>
          </div>
          <div style={{ marginTop: 12 }}>
            <Field label="Overview"><textarea style={{ ...textarea, minHeight: 140 }} value={form.overview} onChange={(e) => set("overview", e.target.value)} /></Field>
          </div>
          <div style={{ marginTop: 12 }}><Field label="Highlights"><ListEditor value={form.highlights} onChange={(v) => set("highlights", v)} placeholder="e.g. Flame Towers night view" /></Field></div>
          {!id && <p style={{ ...ui.muted, marginTop: 10 }}>Save to create the package as a draft, then add the itinerary, prices, departures and images.</p>}
          {saveBar(saveCore, id ? "Save basics" : "Create package")}
        </>}

        {tab === "Itinerary" && id && <>
          {days.map((d, i) => {
            const upd = (patch: Partial<Day>) => setDays((all) => all.map((x, k) => k === i ? { ...x, ...patch } : x));
            const move = (dir: number) => setDays((all) => { const j = i + dir; if (j < 0 || j >= all.length) return all; const c = [...all]; [c[i], c[j]] = [c[j], c[i]]; return c; });
            return (
              <div key={i} style={{ border: "1px solid #334155", borderRadius: 10, padding: 12, marginBottom: 10 }}>
                <div style={{ ...row, justifyContent: "space-between", marginBottom: 8 }}>
                  <strong style={{ color: "#FFB005", fontSize: 13 }}>Day {i + 1}</strong>
                  <div style={row}>
                    <button type="button" style={{ ...ui.ghost, ...small }} onClick={() => move(-1)}>↑</button>
                    <button type="button" style={{ ...ui.ghost, ...small }} onClick={() => move(1)}>↓</button>
                    <button type="button" style={{ ...danger, ...small }} onClick={() => setDays((all) => all.filter((_, k) => k !== i))}>Remove</button>
                  </div>
                </div>
                <div style={grid(200)}>
                  <Field label="Title" style={{ gridColumn: "1 / -1" }}><input style={ui.input} value={d.title} onChange={(e) => upd({ title: e.target.value })} placeholder="Arrival in Baku & old city walk" /></Field>
                  <Field label="Hotel"><input style={ui.input} value={d.hotelName} onChange={(e) => upd({ hotelName: e.target.value })} /></Field>
                  <Field label="Hotel stars">
                    <select style={ui.input} value={d.hotelStars ?? ""} onChange={(e) => upd({ hotelStars: e.target.value ? Number(e.target.value) : null })}>
                      <option value="">—</option>{[1, 2, 3, 4, 5, 6, 7].map((x) => <option key={x} value={x}>{x}★</option>)}
                    </select>
                  </Field>
                  <Field label="Meals">
                    <div style={row}>{(["B", "L", "D"] as const).map((m) => (
                      <button key={m} type="button" style={ui.chip(d.meals.includes(m))} onClick={() => upd({ meals: d.meals.includes(m) ? d.meals.filter((x) => x !== m) : [...d.meals, m] })}>
                        {m === "B" ? "Breakfast" : m === "L" ? "Lunch" : "Dinner"}</button>))}</div>
                  </Field>
                </div>
                <div style={{ marginTop: 10 }}><Field label="Description"><textarea style={textarea} value={d.description} onChange={(e) => upd({ description: e.target.value })} /></Field></div>
                <div style={{ marginTop: 10 }}><Field label="Activities"><ListEditor value={d.activities} onChange={(v) => upd({ activities: v })} /></Field></div>
                <div style={{ marginTop: 10 }}><Field label="Image"><ImageField value={d.image} packageId={id} onChange={(v) => upd({ image: v })} /></Field></div>
              </div>
            );
          })}
          <button type="button" style={ui.ghost} onClick={() => setDays((all) => [...all, { title: "", description: "", meals: [], hotelName: "", hotelStars: null, activities: [], image: "" }])}>+ Add day</button>
          {saveBar(saveItinerary, "Save itinerary")}
        </>}

        {tab === "Pricing" && id && <>
          <h2 style={ui.h2}>Per-person prices</h2>
          <p style={ui.muted}>Leave the adult price empty for room types or currencies you don&apos;t sell. Twin-sharing adult price is shown as “from” on the site.</p>
          {CURRENCIES.map((cur) => (
            <div key={cur} style={{ marginTop: 12 }}>
              <strong style={{ color: "#f1f5f9", fontSize: 13 }}>{cur}</strong>
              <div style={tableWrap}>
                <table style={{ ...table, minWidth: 560 }}>
                  <thead><tr>{["Room", "Adult", "Child with bed", "Child no bed", "Infant"].map((h) => <th key={h} style={ui.th}>{h}</th>)}</tr></thead>
                  <tbody>{ROOM_TYPES.map((rt) => {
                    const k = `${cur}:${rt}`;
                    const c = prices[k] ?? { adultPrice: "", childWithBedPrice: "", childNoBedPrice: "", infantPrice: "" };
                    const upd = (f: keyof PriceCell, v: string) => setPrices((p) => ({ ...p, [k]: { ...c, [f]: v } }));
                    return <tr key={rt}>
                      <td style={ui.td}>{label(rt)}</td>
                      {(["adultPrice", "childWithBedPrice", "childNoBedPrice", "infantPrice"] as const).map((f) => (
                        <td key={f} style={ui.td}><input type="number" min={0} step="0.01" style={{ ...ui.input, width: 110 }} value={c[f]} onChange={(e) => upd(f, e.target.value)} /></td>
                      ))}
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            </div>
          ))}
          <h2 style={{ ...ui.h2, marginTop: 20 }}>Taxes, payments and limits</h2>
          <div style={grid(180)}>
            <Field label="Base currency" hint="Used for the “from” price in lists">
              <select style={ui.input} value={form.baseCurrency} onChange={(e) => set("baseCurrency", e.target.value as Cur)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
            </Field>
            <Field label="Tax %"><NumInput step="0.01" value={form.taxPercent} onChange={(v) => set("taxPercent", v)} /></Field>
            <Field label="Agent commission %"><NumInput step="0.01" value={form.agentCommissionPercent} onChange={(v) => set("agentCommissionPercent", v)} /></Field>
            <Field label="Min. travellers"><NumInput value={form.minPax} min={1} onChange={(v) => set("minPax", v)} /></Field>
            <Field label="Max. travellers"><NumInput value={form.maxPax} min={1} onChange={(v) => set("maxPax", v)} /></Field>
            <Field label="Book at least (days ahead)" hint="Flexible packages"><NumInput value={form.minAdvanceDays} min={0} onChange={(v) => set("minAdvanceDays", v)} /></Field>
          </div>
          <div style={{ marginTop: 14 }}><Check checked={form.allowDeposit} onChange={(v) => set("allowDeposit", v)}>Allow paying a deposit now and the balance later</Check></div>
          {form.allowDeposit && <div style={{ ...grid(180), marginTop: 10 }}>
            <Field label="Deposit type">
              <select style={ui.input} value={form.depositType} onChange={(e) => set("depositType", e.target.value as "PERCENT")}>
                <option value="PERCENT">% of total</option><option value="FIXED">Fixed per traveller</option>
              </select>
            </Field>
            <Field label={form.depositType === "PERCENT" ? "Deposit %" : "Deposit per traveller"}><NumInput step="0.01" value={form.depositValue} onChange={(v) => set("depositValue", v)} /></Field>
            <Field label="Balance due (days before travel)"><NumInput value={form.balanceDueDays} min={0} onChange={(v) => set("balanceDueDays", v)} /></Field>
          </div>}
          {saveBar(savePricing, "Save pricing")}
        </>}

        {tab === "Selling rules" && id && <>
          <SellingRules twinAdult={twinAdult} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} value={{
            pricingRules: form.pricingRules, hotelTiers: form.hotelTiers, costs: form.costs, taxMode: form.taxMode, tcsApplicable: form.tcsApplicable,
            tcsPercent: form.tcsPercent, taxPercent: form.taxPercent, minGroupSize: form.minGroupSize, alertDaysBefore: form.alertDaysBefore,
          }} />
          {saveBar(saveCore, "Save selling rules")}
        </>}

        {tab === "Visa" && id && <>
          <VisaRules rules={form.visaRules} defaultNote={form.visaDefaultNote} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} />
          {saveBar(saveCore, "Save visa rules")}
        </>}

        {tab === "Departures" && id && <Departures id={id} type={form.type} departures={departures} reload={load} />}

        {tab === "Add-ons" && id && <>
          {addons.map((a, i) => {
            const upd = (patch: Partial<Addon>) => setAddons((all) => all.map((x, k) => k === i ? { ...x, ...patch } : x));
            return (
              <div key={a.id ?? `new-${i}`} style={{ border: "1px solid #334155", borderRadius: 10, padding: 12, marginBottom: 10 }}>
                <div style={grid(170)}>
                  <Field label="Name"><input style={ui.input} value={a.name} onChange={(e) => upd({ name: e.target.value })} placeholder="e.g. Visa" /></Field>
                  <Field label="Charged">
                    <select style={ui.input} value={a.pricing} onChange={(e) => upd({ pricing: e.target.value as Addon["pricing"] })}>
                      <option value="PER_PERSON">Per traveller</option><option value="PER_BOOKING">Per booking</option>
                    </select>
                  </Field>
                  {CURRENCIES.map((c) => (
                    <Field key={c} label={`Price ${c}`}>
                      <input type="number" min={0} step="0.01" style={ui.input} value={a.prices[c] ?? ""}
                        onChange={(e) => upd({ prices: { ...a.prices, [c]: e.target.value === "" ? undefined : Number(e.target.value) } })} />
                    </Field>
                  ))}
                </div>
                <div style={{ marginTop: 10 }}><Field label="Description"><input style={ui.input} value={a.description} onChange={(e) => upd({ description: e.target.value })} /></Field></div>
                <div style={{ ...row, justifyContent: "space-between", marginTop: 10 }}>
                  <Check checked={a.isActive} onChange={(v) => upd({ isActive: v })}>Active</Check>
                  <button type="button" style={{ ...danger, ...small }} onClick={() => setAddons((all) => all.filter((_, k) => k !== i))}>Remove</button>
                </div>
              </div>
            );
          })}
          <button type="button" style={ui.ghost} onClick={() => setAddons((all) => [...all, { name: "", description: "", pricing: "PER_PERSON", prices: {}, isActive: true }])}>+ Add add-on</button>
          <InsuranceAddon packageId={id} onDone={() => { void load(); setOk("TripSafe insurance add-on saved"); }} />
          {saveBar(saveAddons, "Save add-ons")}
        </>}

        {tab === "Media" && id && <>
          <Field label="Cover image *"><ImageField value={form.heroImage} packageId={id} onChange={(v) => set("heroImage", v)} /></Field>
          <h2 style={{ ...ui.h2, marginTop: 18 }}>Gallery</h2>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {form.gallery.map((url, i) => (
              <div key={url + i} style={{ width: 150 }}>
                <img src={url} alt="" style={{ width: 150, height: 100, objectFit: "cover", borderRadius: 8, display: "block" }} />
                <div style={{ ...row, marginTop: 4 }}>
                  <button type="button" style={{ ...ui.ghost, ...small }} onClick={() => { if (i > 0) { const g = [...form.gallery]; [g[i - 1], g[i]] = [g[i], g[i - 1]]; set("gallery", g); } }}>←</button>
                  <button type="button" style={{ ...ui.ghost, ...small }} onClick={() => { if (i < form.gallery.length - 1) { const g = [...form.gallery]; [g[i + 1], g[i]] = [g[i], g[i + 1]]; set("gallery", g); } }}>→</button>
                  <button type="button" style={{ ...danger, ...small }} onClick={() => set("gallery", form.gallery.filter((_, k) => k !== i))}>✕</button>
                </div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 10 }}>
            <GalleryAdd packageId={id} onAdd={(urls) => setForm((f) => ({ ...f, gallery: [...f.gallery, ...urls].slice(0, 30) }))} />
          </div>
          <h2 style={{ ...ui.h2, marginTop: 18 }}>Map points</h2>
          {form.mapPoints.map((m, i) => (
            <div key={i} style={{ ...row, marginBottom: 6 }}>
              <input style={{ ...ui.input, flex: "1 1 160px" }} value={m.name} placeholder="Place" onChange={(e) => set("mapPoints", form.mapPoints.map((x, k) => k === i ? { ...x, name: e.target.value } : x))} />
              <NumInput step="0.000001" style={{ width: 130 }} value={m.lat} onChange={(v) => set("mapPoints", form.mapPoints.map((x, k) => k === i ? { ...x, lat: v } : x))} />
              <NumInput step="0.000001" style={{ width: 130 }} value={m.lng} onChange={(v) => set("mapPoints", form.mapPoints.map((x, k) => k === i ? { ...x, lng: v } : x))} />
              <button type="button" style={{ ...danger, ...small }} onClick={() => set("mapPoints", form.mapPoints.filter((_, k) => k !== i))}>✕</button>
            </div>
          ))}
          <p style={ui.muted}>Name, latitude, longitude (e.g. Baku 40.4093, 49.8671).</p>
          <button type="button" style={{ ...ui.ghost, marginTop: 6 }} onClick={() => set("mapPoints", [...form.mapPoints, { name: "", lat: 0, lng: 0 }])}>+ Add point</button>
          {saveBar(saveCore, "Save media")}
        </>}

        {tab === "Policies" && id && <>
          <div style={grid(300)}>
            <Field label="Inclusions"><ListEditor value={form.inclusions} onChange={(v) => set("inclusions", v)} placeholder="e.g. 4 nights hotel with breakfast" /></Field>
            <Field label="Exclusions"><ListEditor value={form.exclusions} onChange={(v) => set("exclusions", v)} placeholder="e.g. International flights" /></Field>
          </div>
          <h2 style={{ ...ui.h2, marginTop: 18 }}>Cancellation refund tiers</h2>
          <p style={ui.muted}>Refund of the amount paid when cancelled at least this many days before travel. Below the lowest tier: no refund.</p>
          {form.cancellationPolicy.map((t, i) => (
            <div key={i} style={{ ...row, marginTop: 6 }}>
              <NumInput style={{ width: 90 }} min={0} value={t.daysBefore} onChange={(v) => set("cancellationPolicy", form.cancellationPolicy.map((x, k) => k === i ? { ...x, daysBefore: v } : x))} />
              <span style={ui.text}>days or more before travel →</span>
              <NumInput style={{ width: 90 }} min={0} value={t.refundPercent} onChange={(v) => set("cancellationPolicy", form.cancellationPolicy.map((x, k) => k === i ? { ...x, refundPercent: v } : x))} />
              <span style={ui.text}>% refund</span>
              <button type="button" style={{ ...danger, ...small }} onClick={() => set("cancellationPolicy", form.cancellationPolicy.filter((_, k) => k !== i))}>✕</button>
            </div>
          ))}
          <button type="button" style={{ ...ui.ghost, marginTop: 8 }} onClick={() => set("cancellationPolicy", [...form.cancellationPolicy, { daysBefore: 0, refundPercent: 0 }])}>+ Add tier</button>
          <div style={{ marginTop: 14 }}><Field label="Terms & conditions"><textarea style={{ ...textarea, minHeight: 160 }} value={form.terms} onChange={(e) => set("terms", e.target.value)} /></Field></div>
          {saveBar(saveCore, "Save policies")}
        </>}

        {tab === "Visibility & SEO" && id && <>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Check checked={form.b2cVisible} onChange={(v) => set("b2cVisible", v)}>Show on tripcod.com (customers)</Check>
            <Check checked={form.b2bVisible} onChange={(v) => set("b2bVisible", v)}>Show in the agency portal</Check>
            <Check checked={form.apiVisible} onChange={(v) => set("apiVisible", v)}>Available through the partner Packages API</Check>
            <Check checked={form.featured} onChange={(v) => set("featured", v)}>Featured (shown first)</Check>
          </div>
          <div style={{ ...grid(220), marginTop: 14 }}>
            <Field label="Sort order" hint="Lower numbers appear first"><NumInput value={form.sortOrder} onChange={(v) => set("sortOrder", v)} /></Field>
            <div style={{ gridColumn: "1 / -1" }}><AiSeo packageId={id} onSuggest={(x) => setForm((f) => ({ ...f, seoTitle: x.seoTitle.slice(0, 120), seoDescription: x.seoDescription.slice(0, 320) }))} /></div>
            <Field label={`SEO title (${form.seoTitle.length}/120)`} style={{ gridColumn: "1 / -1" }}><input style={ui.input} maxLength={120} value={form.seoTitle} onChange={(e) => set("seoTitle", e.target.value)} placeholder={form.title} /></Field>
            <Field label={`SEO description (${form.seoDescription.length}/320)`} style={{ gridColumn: "1 / -1" }}><textarea style={textarea} maxLength={320} value={form.seoDescription} onChange={(e) => set("seoDescription", e.target.value)} /></Field>
          </div>
          {saveBar(saveCore)}
        </>}

        {tab === "Translations" && id && <>
          <AiTranslate packageId={id} onDone={(t) => setForm((f) => ({ ...f, translations: t as Form["translations"] }))} />
          <p style={ui.muted}>Optional. Empty fields fall back to English.</p>
          {AI_LANGS.map((l) => l.code).map((lang) => {
            const t = form.translations[lang] ?? {};
            const upd = (patch: Translation) => set("translations", { ...form.translations, [lang]: { ...t, ...patch } });
            return (
              <details key={lang} open={!!form.translations[lang]} style={{ border: "1px solid #334155", borderRadius: 10, padding: 12, marginTop: 12 }} dir={lang === "ar" ? "rtl" : undefined}>
                <summary style={{ ...ui.h2, cursor: "pointer" }}>{AI_LANGS.find((x) => x.code === lang)!.name}{form.translations[lang] ? "" : " — not translated"}</summary>
                <div style={grid(240)}>
                  <Field label="Title"><input style={ui.input} value={t.title ?? ""} onChange={(e) => upd({ title: e.target.value })} /></Field>
                  <Field label="Subtitle"><input style={ui.input} value={t.subtitle ?? ""} onChange={(e) => upd({ subtitle: e.target.value })} /></Field>
                </div>
                <div style={{ marginTop: 10 }}><Field label="Overview"><textarea style={textarea} value={t.overview ?? ""} onChange={(e) => upd({ overview: e.target.value })} /></Field></div>
                <div style={{ ...grid(240), marginTop: 10 }}>
                  <Field label="Highlights"><ListEditor value={t.highlights ?? []} onChange={(v) => upd({ highlights: v })} /></Field>
                  <Field label="Inclusions"><ListEditor value={t.inclusions ?? []} onChange={(v) => upd({ inclusions: v })} /></Field>
                  <Field label="Exclusions"><ListEditor value={t.exclusions ?? []} onChange={(v) => upd({ exclusions: v })} /></Field>
                </div>
              </details>
            );
          })}
          {saveBar(saveCore, "Save translations")}
        </>}

        {tab === "Reviews" && id && <>
          <AiReviewSummary packageId={id} summary={reviewSummary} />
          <Reviews packageId={id} reviews={reviews} reload={load} />
        </>}
      </div>
    </div>
  );
}

function GalleryAdd({ packageId, onAdd }: { packageId: string; onAdd: (urls: string[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [url, setUrl] = useState("");
  return (
    <div style={row}>
      <label style={{ ...ui.ghost, cursor: "pointer" }}>{busy ? "Uploading…" : "Upload images"}
        <input type="file" multiple accept="image/jpeg,image/png,image/webp,image/avif" hidden disabled={busy} onChange={async (e) => {
          const files = Array.from(e.target.files ?? []); e.target.value = ""; if (!files.length) return;
          setBusy(true); setErr("");
          const urls: string[] = [];
          for (const f of files) { try { urls.push(await uploadImage(f, packageId)); } catch (x: any) { setErr(x.message); } }
          if (urls.length) onAdd(urls);
          setBusy(false);
        }} /></label>
      <input style={{ ...ui.input, flex: "1 1 220px" }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="…or paste an image URL" />
      <button type="button" style={ui.ghost} onClick={() => { if (/^https?:\/\//.test(url.trim())) { onAdd([url.trim()]); setUrl(""); } }}>Add URL</button>
      {err && <span style={{ color: "#fca5a5", fontSize: 12 }}>{err}</span>}
      <span style={ui.muted}>Remember to save.</span>
    </div>
  );
}

function Departures({ id, type, departures, reload }: { id: string; type: string; departures: Departure[]; reload: () => Promise<void> }) {
  const [mode, setMode] = useState<"single" | "list" | "pattern">("single");
  const [date, setDate] = useState("");
  const [list, setList] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([5]);
  const [seats, setSeats] = useState(20);
  const [adjust, setAdjust] = useState(0);
  const [note, setNote] = useState("");
  const [edit, setEdit] = useState<Record<string, { seatsTotal: number; priceAdjustmentPercent: number; status: string; note: string }>>({});
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<Record<string, number>>({});
  useEffect(() => {
    pkgApi<{ waitlist: { departureId: string | null; status: string; pax: number }[] }>(`/api/admin/package-ops/waitlist?packageId=${id}&status=WAITING`)
      .then((r) => { const m: Record<string, number> = {}; for (const w of r.waitlist) if (w.departureId) m[w.departureId] = (m[w.departureId] ?? 0) + 1; setWaiting(m); })
      .catch(() => {});
  }, [id, departures]);
  const download = (depId: string, kind: "rooming-list" | "manifest", date: string) =>
    void downloadAuthed(`/api/admin/package-ops/departures/${depId}/${kind}.csv`, `${kind}-${date}.csv`).catch((e) => setError(e.message));
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = departures.filter((d) => d.startDate >= today);
  const past = departures.filter((d) => d.startDate < today);

  async function run(fn: () => Promise<any>, done: (r: any) => string) {
    setBusy(true); setError(""); setOk("");
    try { const r = await fn(); setOk(done(r)); await reload(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  function add() {
    const body: any = { seatsTotal: seats, priceAdjustmentPercent: adjust, ...(note.trim() ? { note: note.trim() } : {}) };
    if (mode === "single") body.dates = [date];
    if (mode === "list") body.dates = list.split(/[\s,]+/).map((x) => x.trim()).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
    if (mode === "pattern") body.pattern = { from, to, weekdays };
    void run(() => pkgApi(`/api/admin/packages/${id}/departures`, { method: "POST", body }), (r) => `Added ${r.added} departure(s)${r.skipped ? `, ${r.skipped} already existed` : ""}`);
  }

  const renderRows = (rows: Departure[]) => rows.map((d) => {
    const e = edit[d.id];
    return (
      <tr key={d.id}>
        <td style={ui.td}>{fmtDate(d.startDate)}<div style={ui.muted}>to {fmtDate(d.endDate)}</div></td>
        <td style={ui.td}>{e ? <NumInput style={{ width: 80 }} value={e.seatsTotal} onChange={(v) => setEdit({ ...edit, [d.id]: { ...e, seatsTotal: v } })} /> : d.seatsTotal}</td>
        <td style={ui.td}>{d.seatsSold}</td>
        <td style={ui.td}>{d.seatsHeld}</td>
        <td style={{ ...ui.td, fontWeight: 700, color: d.seatsLeft <= 0 ? "#f87171" : d.seatsLeft <= 4 ? "#fbbf24" : "#4ade80" }}>{d.seatsLeft}</td>
        <td style={ui.td}>{e
          ? <select style={ui.input} value={e.status} onChange={(x) => setEdit({ ...edit, [d.id]: { ...e, status: x.target.value } })}>{["OPEN", "CLOSED", "CANCELLED"].map((st) => <option key={st}>{st}</option>)}</select>
          : <Badge value={d.status} />}</td>
        <td style={ui.td}>{e ? <NumInput step="0.01" style={{ width: 80 }} value={e.priceAdjustmentPercent} onChange={(v) => setEdit({ ...edit, [d.id]: { ...e, priceAdjustmentPercent: v } })} /> : `${Number(d.priceAdjustmentPercent) > 0 ? "+" : ""}${Number(d.priceAdjustmentPercent)}%`}</td>
        <td style={ui.td}>{e ? <input style={ui.input} value={e.note} onChange={(x) => setEdit({ ...edit, [d.id]: { ...e, note: x.target.value } })} /> : d.note ?? ""}</td>
        <td style={{ ...ui.td, whiteSpace: "nowrap" }}>
          {e ? <>
            <button style={{ ...ui.btn, ...small }} disabled={busy} onClick={() => run(async () => {
              await pkgApi(`/api/admin/packages/${id}/departures/${d.id}`, { method: "PATCH", body: { seatsTotal: e.seatsTotal, status: e.status, priceAdjustmentPercent: e.priceAdjustmentPercent, note: e.note.trim() || null } });
              setEdit((x) => { const c = { ...x }; delete c[d.id]; return c; });
            }, () => "Departure updated")}>Save</button>{" "}
            <button style={{ ...ui.ghost, ...small }} onClick={() => setEdit((x) => { const c = { ...x }; delete c[d.id]; return c; })}>Cancel</button>
          </> : <>
            <button style={{ ...ui.ghost, ...small }} onClick={() => setEdit({ ...edit, [d.id]: { seatsTotal: d.seatsTotal, priceAdjustmentPercent: Number(d.priceAdjustmentPercent), status: d.status, note: d.note ?? "" } })}>Edit</button>{" "}
            <Link href={`/package-bookings?departureId=${d.id}`} style={{ ...ui.ghost, ...small, textDecoration: "none" }}>Bookings</Link>{" "}
            <button style={{ ...ui.ghost, ...small }} disabled={!d.seatsSold} title="Rooming list (CSV)" onClick={() => download(d.id, "rooming-list", d.startDate)}>Rooming</button>{" "}
            <button style={{ ...ui.ghost, ...small }} disabled={!d.seatsSold} title="Traveller manifest (CSV)" onClick={() => download(d.id, "manifest", d.startDate)}>Manifest</button>{" "}
            {waiting[d.id] ? <><Link href={`/package-waitlist?departureId=${d.id}`} style={{ ...ui.ghost, ...small, textDecoration: "none", color: "#fbbf24" }}>Waitlist {waiting[d.id]}</Link>{" "}</> : null}
            <button style={{ ...danger, ...small }} disabled={busy} onClick={() => { if (confirm(`Delete departure ${d.startDate}?`)) void run(() => pkgApi(`/api/admin/packages/${id}/departures/${d.id}`, { method: "DELETE" }), () => "Deleted"); }}>Delete</button>
          </>}
        </td>
      </tr>
    );
  });

  return (
    <div>
      {type !== "FIXED_DEPARTURE" && <div style={{ ...ui.ok, color: "#fde68a", borderColor: "#78350f", background: "rgba(245,158,11,.08)" }}>
        This package uses {type === "FLEXIBLE" ? "flexible dates (customers choose any date)" : "quotes on request"}, so departures are not used for booking.</div>}
      <Notice error={error} ok={ok} />
      <h2 style={ui.h2}>Add departures</h2>
      <div style={{ ...row, marginBottom: 10 }}>
        {(["single", "list", "pattern"] as const).map((m) => <button key={m} type="button" style={ui.chip(mode === m)} onClick={() => setMode(m)}>{m === "single" ? "One date" : m === "list" ? "List of dates" : "Repeating"}</button>)}
      </div>
      <div style={grid(170)}>
        {mode === "single" && <Field label="Start date"><input type="date" min={today} style={ui.input} value={date} onChange={(e) => setDate(e.target.value)} /></Field>}
        {mode === "list" && <Field label="Dates (YYYY-MM-DD, comma or new line)" style={{ gridColumn: "1 / -1" }}><textarea style={textarea} value={list} onChange={(e) => setList(e.target.value)} placeholder={"2027-01-08, 2027-01-15\n2027-01-22"} /></Field>}
        {mode === "pattern" && <>
          <Field label="From"><input type="date" min={today} style={ui.input} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input type="date" min={from || today} style={ui.input} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Every" style={{ gridColumn: "1 / -1" }}>
            <div style={row}>{WEEKDAYS.map((w, i) => <button key={w} type="button" style={ui.chip(weekdays.includes(i))} onClick={() => setWeekdays(weekdays.includes(i) ? weekdays.filter((x) => x !== i) : [...weekdays, i])}>{w}</button>)}</div>
          </Field>
        </>}
        <Field label="Seats"><NumInput min={1} value={seats} onChange={setSeats} /></Field>
        <Field label="Price adjustment %" hint="+20 peak, −10 off-peak"><NumInput step="0.01" value={adjust} onChange={setAdjust} /></Field>
        <Field label="Note"><input style={ui.input} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></Field>
      </div>
      <div style={{ marginTop: 10 }}><button style={{ ...ui.btn, background: "#FFB005", color: "#1e293b" }} disabled={busy} onClick={add}>Add departures</button></div>

      <h2 style={{ ...ui.h2, marginTop: 20 }}>Upcoming ({upcoming.length})</h2>
      <div style={tableWrap}>
        <table style={{ ...table, minWidth: 900 }}>
          <thead><tr>{["Dates", "Seats", "Sold", "Held", "Left", "Status", "Price adj.", "Note", ""].map((h, i) => <th key={i} style={ui.th}>{h}</th>)}</tr></thead>
          <tbody>{upcoming.length ? renderRows(upcoming) : <tr><td style={ui.td} colSpan={9}><span style={ui.muted}>No upcoming departures.</span></td></tr>}</tbody>
        </table>
      </div>
      {past.length > 0 && <details style={{ marginTop: 14 }}>
        <summary style={{ color: "#94a3b8", cursor: "pointer", fontSize: 13 }}>Past departures ({past.length})</summary>
        <div style={tableWrap}><table style={{ ...table, minWidth: 900 }}><tbody>{renderRows(past)}</tbody></table></div>
      </details>}
    </div>
  );
}

function Reviews({ packageId, reviews, reload }: { packageId: string; reviews: Review[]; reload: () => Promise<void> }) {
  const [form, setForm] = useState({ authorName: "", rating: 5, title: "", body: "" });
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  async function run(fn: () => Promise<any>, done: string) {
    setError(""); setOk("");
    try { await fn(); setOk(done); await reload(); } catch (e: any) { setError(e.message); }
  }
  return (
    <div>
      <Notice error={error} ok={ok} />
      {!reviews.length && <p style={ui.muted}>No reviews yet. Customers can review after their booking is confirmed.</p>}
      {reviews.map((r) => (
        <div key={r.id} style={{ borderBottom: "1px solid #334155", padding: "10px 0" }}>
          <div style={{ ...row, justifyContent: "space-between" }}>
            <div style={row}><span style={{ color: "#FFB005" }}>{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span><strong style={ui.text}>{r.title ?? ""}</strong><span style={ui.muted}>— {r.authorName}, {fmtDate(r.createdAt)}</span><Badge value={r.status} />
              {r.verified && <Badge value="APPROVED" text="✓ Verified booking" />}
              {r.sentiment && <Badge value={r.sentiment === "POSITIVE" ? "SUCCESS" : r.sentiment === "NEGATIVE" ? "FAILED" : "PENDING"} text={label(r.sentiment)} />}
              {r.flagged && <Badge value="FAILED" text="⚑ Needs attention" />}</div>
            <div style={row}>
              {r.status !== "APPROVED" && <button style={{ ...ui.btn, ...small, background: "#16a34a" }} onClick={() => run(() => pkgApi(`/api/admin/package-reviews/${r.id}`, { method: "PATCH", body: { status: "APPROVED" } }), "Approved")}>Approve</button>}
              {r.status !== "REJECTED" && <button style={{ ...ui.ghost, ...small }} onClick={() => run(() => pkgApi(`/api/admin/package-reviews/${r.id}`, { method: "PATCH", body: { status: "REJECTED" } }), "Rejected")}>Reject</button>}
              <button style={{ ...danger, ...small }} onClick={() => { if (confirm("Delete this review?")) void run(() => pkgApi(`/api/admin/package-reviews/${r.id}`, { method: "DELETE" }), "Deleted"); }}>Delete</button>
            </div>
          </div>
          <p style={{ ...ui.text, marginTop: 6, whiteSpace: "pre-wrap" }}>{r.body}</p>
        </div>
      ))}
      <h2 style={{ ...ui.h2, marginTop: 18 }}>Add a review</h2>
      <p style={ui.muted}>For reviews collected offline (published straight away).</p>
      <div style={grid(200)}>
        <Field label="Name"><input style={ui.input} value={form.authorName} onChange={(e) => setForm({ ...form, authorName: e.target.value })} /></Field>
        <Field label="Rating"><select style={ui.input} value={form.rating} onChange={(e) => setForm({ ...form, rating: Number(e.target.value) })}>{[5, 4, 3, 2, 1].map((x) => <option key={x} value={x}>{x} ★</option>)}</select></Field>
        <Field label="Title"><input style={ui.input} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
      </div>
      <div style={{ marginTop: 10 }}><Field label="Review"><textarea style={textarea} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field></div>
      <button style={{ ...ui.btn, marginTop: 10 }} onClick={() => run(async () => {
        await pkgApi("/api/admin/package-reviews", { method: "POST", body: { packageId, authorName: form.authorName, rating: form.rating, body: form.body, ...(form.title.trim() ? { title: form.title.trim() } : {}) } });
        setForm({ authorName: "", rating: 5, title: "", body: "" });
      }, "Review added")}>Add review</button>
    </div>
  );
}
