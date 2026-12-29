// Cloudflare Workers AI features for tour packages: hybrid semantic search,
// trip-planner chat (RAG), "build me a trip", recommendations, admin drafting,
// translation, SEO, review summaries/sentiment and enquiry triage.
//
// Rules: only Cloudflare-hosted models (lib/cf-ai.ts); AI never sets prices —
// every price comes from searchPackages()/quoteFor(); everything fails soft.

import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@tripcod/db";
import {
  tourPackages, packageItineraryDays, packageReviews, packageEnquiries, packageEvents,
  type AiReviewSummary, type PackageRoomSelection, type PackageTranslation,
} from "@tripcod/db/schema";
import type { Env } from "../types.js";
import { MODELS, aiAvailable, aiJson, cosine, embed, isUnsafe, toMarkdown, type ChatMessage } from "./cf-ai.js";
import {
  PackageError, addDays, daysUntil, departureView, detailView, loadPackage, quoteFor, searchPackages, round2,
  type Audience, type LoadedPackage, type Quote,
} from "./packages.js";

type PackageRow = typeof tourPackages.$inferSelect;
export type SummaryItem = Awaited<ReturnType<typeof searchPackages>>["items"][number];
export const AI_LANGS = ["ar", "ml", "hi", "ru", "fr"] as const;
export type AiLang = (typeof AI_LANGS)[number];
const LANG_NAME: Record<string, string> = { en: "English", ar: "Arabic", ml: "Malayalam", hi: "Hindi", ru: "Russian", fr: "French" };

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");
const clipBlock = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
const strList = (v: unknown, max: number, len: number) =>
  (Array.isArray(v) ? v : []).map((x) => clip(x, len)).filter(Boolean).slice(0, max);
const intIn = (v: unknown, min: number, max: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const todayIso = () => new Date().toISOString().slice(0, 10);

// ── Embeddings ───────────────────────────────────────────────────────────────

export function packageEmbeddingText(pkg: Pick<PackageRow, "title" | "subtitle" | "category" | "destinations" | "countryCodes" | "nights" | "days" | "departureCity" | "overview" | "highlights" | "inclusions" | "translations" | "type">, dayTitles: string[] = []) {
  const parts = [
    pkg.title, pkg.subtitle ?? "",
    `${pkg.category.toLowerCase().replace(/_/g, " ")} holiday package`,
    pkg.destinations.length ? `Destinations: ${pkg.destinations.join(", ")}` : "",
    pkg.countryCodes.length ? `Countries: ${pkg.countryCodes.join(", ")}` : "",
    `${pkg.nights} nights / ${pkg.days} days${pkg.departureCity ? ` from ${pkg.departureCity}` : ""}`,
    pkg.type === "FLEXIBLE" ? "flexible dates" : pkg.type === "FIXED_DEPARTURE" ? "fixed group departures" : "tailor-made on request",
    clipBlock(pkg.overview, 1500),
    pkg.highlights.length ? `Highlights: ${pkg.highlights.join("; ")}` : "",
    dayTitles.length ? `Itinerary: ${dayTitles.join("; ")}` : "",
    pkg.inclusions.length ? `Includes: ${pkg.inclusions.slice(0, 15).join("; ")}` : "",
  ];
  for (const t of Object.values(pkg.translations ?? {}) as PackageTranslation[]) {
    parts.push([t.title, t.subtitle, clipBlock(t.overview, 400)].filter(Boolean).join(". "));
  }
  return parts.filter(Boolean).join("\n").slice(0, 6000);
}

export async function reembedPackage(env: Env, db: Db, packageId: string) {
  const [pkg] = await db.select().from(tourPackages).where(eq(tourPackages.id, packageId)).limit(1);
  if (!pkg) return false;
  const days = await db.select({ title: packageItineraryDays.title }).from(packageItineraryDays)
    .where(eq(packageItineraryDays.packageId, packageId)).orderBy(asc(packageItineraryDays.dayNumber));
  const [vec] = await embed(env, [packageEmbeddingText(pkg, days.map((d) => d.title))]);
  if (!vec?.length) return false;
  await db.update(tourPackages).set({ embedding: vec, embeddingUpdatedAt: new Date() }).where(eq(tourPackages.id, packageId));
  return true;
}

export async function backfillEmbeddings(env: Env, db: Db, limit = 20, tenantId?: string) {
  if (!aiAvailable(env)) return 0;
  const rows = await db.select({ id: tourPackages.id }).from(tourPackages).where(and(
    tenantId ? eq(tourPackages.tenantId, tenantId) : sql`true`,
    sql`${tourPackages.status} <> 'ARCHIVED'`,
    sql`(${tourPackages.embedding} IS NULL OR ${tourPackages.embeddingUpdatedAt} IS NULL OR ${tourPackages.updatedAt} > ${tourPackages.embeddingUpdatedAt})`,
  )).orderBy(desc(tourPackages.updatedAt)).limit(limit);
  let n = 0;
  for (const r of rows) if (await reembedPackage(env, db, r.id).catch(() => false)) n += 1;
  return n;
}

// ── Query filters (one small AI call, strictly validated) ───────────────────

export interface QueryFilters {
  budget?: number; budgetIsTotal?: boolean; month?: string; nights?: number; destination?: string; category?: string;
  adults?: number; children?: number; keywords?: string[];
}

export function sanitizeFilters(raw: unknown, ctx: { categories?: string[]; today?: string } = {}): QueryFilters {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: QueryFilters = {};
  const budget = Number(r.budget);
  if (Number.isFinite(budget) && budget > 0 && budget < 100_000_000) { out.budget = round2(budget); out.budgetIsTotal = r.budgetIsTotal === true; }
  const today = ctx.today ?? todayIso();
  if (typeof r.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(r.month)) {
    const thisMonth = today.slice(0, 7);
    const limit = `${Number(today.slice(0, 4)) + 2}${today.slice(4, 7)}`;
    if (r.month >= thisMonth && r.month <= limit) out.month = r.month;
  }
  const nights = intIn(r.nights, 1, 60); if (nights) out.nights = nights;
  const dest = clip(r.destination, 60); if (dest && !/^(any|anywhere|none|null)$/i.test(dest)) out.destination = dest;
  const cat = clip(r.category, 40).toUpperCase().replace(/\s+/g, "_");
  if (cat && (!ctx.categories?.length || ctx.categories.includes(cat))) out.category = cat;
  const adults = intIn(r.adults, 1, 50); if (adults) out.adults = adults;
  const children = intIn(r.children, 0, 20); if (children !== null && r.children !== undefined) out.children = children;
  const kw = strList(r.keywords, 8, 30).map((k) => k.toLowerCase());
  if (kw.length) out.keywords = kw;
  return out;
}

export async function parseQuery(env: Env, query: string, categories: string[]): Promise<QueryFilters> {
  if (!aiAvailable(env) || query.trim().length < 3) return {};
  const raw = await aiJson<Record<string, unknown>>(env, [
    { role: "system", content: `You turn a holiday search into JSON filters. Today is ${todayIso()}. Reply with JSON only: {"budget": number|null, "budgetIsTotal": boolean, "month": "YYYY-MM"|null, "nights": number|null, "destination": string|null, "category": one of ${JSON.stringify(categories)} or null, "adults": number|null, "children": number|null, "keywords": string[] (themes like beach, snow, honeymoon, family, adventure, shopping, culture)}. Use null when not stated. Never guess a budget.` },
    { role: "user", content: query.slice(0, 500) },
  ], { model: MODELS.fast, maxTokens: 250, cacheTtl: 3600 });
  return sanitizeFilters(raw, { categories });
}

// ── Hybrid ranking ───────────────────────────────────────────────────────────

const STOP = new Set("a an and the for with to in on of at from by my our we i me us want looking trip trips holiday holidays package packages tour tours please days nights night day".split(" "));
export function tokenize(s: string) {
  return [...new Set(s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)))].slice(0, 20);
}

export function keywordScore(item: Pick<SummaryItem, "title" | "subtitle" | "destinations" | "category" | "highlights">, terms: string[]) {
  if (!terms.length) return { score: 0, matched: [] as string[] };
  const hay = [item.title, item.subtitle ?? "", item.destinations.join(" "), item.category.replace(/_/g, " "), item.highlights.join(" ")].join(" ").toLowerCase();
  const matched = terms.filter((t) => hay.includes(t));
  return { score: matched.length / terms.length, matched };
}

export interface Ranked<T> { item: T; score: number; vector: number; keyword: number; matched: string[] }

export function rankHybrid<T extends Pick<SummaryItem, "title" | "subtitle" | "destinations" | "category" | "highlights">>(
  items: { item: T; embedding: number[] | null }[], queryVec: number[] | null, terms: string[],
): Ranked<T>[] {
  return items.map(({ item, embedding }) => {
    const kw = keywordScore(item, terms);
    const vec = queryVec && embedding?.length ? Math.max(0, cosine(queryVec, embedding)) : 0;
    const score = queryVec && embedding?.length ? 0.75 * vec + 0.25 * kw.score : kw.score;
    return { item, score: round2(score * 100) / 100, vector: vec, keyword: kw.score, matched: kw.matched };
  }).sort((a, b) => b.score - a.score);
}

export function applyFilters(items: SummaryItem[], f: QueryFilters) {
  const pax = (f.adults ?? 0) + (f.children ?? 0);
  return items.filter((i) => {
    if (f.destination && !i.destinations.some((d) => d.toLowerCase().includes(f.destination!.toLowerCase())) && !i.title.toLowerCase().includes(f.destination.toLowerCase())) return false;
    if (f.category && i.category !== f.category) return false;
    if (f.nights && Math.abs(i.nights - f.nights) > 2) return false;
    if (f.month && i.type === "FIXED_DEPARTURE" && i.nextDeparture && i.nextDeparture.slice(0, 7) > f.month) return false;
    if (f.budget && i.fromPrice != null) {
      const perPerson = f.budgetIsTotal && pax > 0 ? f.budget / pax : f.budget;
      if (i.fromPrice > perPerson * 1.1) return false;
    }
    return true;
  });
}

function whyLine(r: Ranked<SummaryItem>, f: QueryFilters) {
  const bits: string[] = [];
  if (r.matched.length) bits.push(`Matches ${r.matched.slice(0, 3).join(", ")}`);
  else if (r.vector > 0.5) bits.push("Close match to what you described");
  if (f.nights) bits.push(`${r.item.nights} nights`);
  if (f.month && r.item.type !== "FIXED_DEPARTURE") bits.push("flexible dates");
  else if (r.item.nextDeparture) bits.push(`next departure ${r.item.nextDeparture}`);
  if (f.budget && r.item.fromPrice != null) bits.push(`from ${r.item.currency} ${r.item.fromPrice.toLocaleString("en-US")} per person`);
  if (r.item.rating?.count) bits.push(`rated ${r.item.rating.avg}/5`);
  return bits.join(" · ") || "Popular choice";
}

// All bookable, visible packages for an audience (search shape), with embeddings.
export async function loadCandidates(db: Db, tenantId: string, audience: Audience, currency: string, lang?: string | null) {
  const items: SummaryItem[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await searchPackages(db, tenantId, audience, { currency, lang, pageSize: 100, page });
    items.push(...r.items);
    if (items.length >= r.total) break;
  }
  const ids = items.map((i) => i.id);
  const embs = ids.length ? await db.select({ id: tourPackages.id, embedding: tourPackages.embedding }).from(tourPackages).where(inArray(tourPackages.id, ids)) : [];
  const byId = new Map(embs.map((e) => [e.id, e.embedding ?? null]));
  return items.map((item) => ({ item, embedding: byId.get(item.id) ?? null }));
}

export async function aiSearch(env: Env, db: Db, tenantId: string, audience: Audience, opts: { query: string; currency: string; lang?: string | null; limit?: number; sessionId?: string | null }) {
  const query = opts.query.trim().slice(0, 500);
  const candidates = await loadCandidates(db, tenantId, audience, opts.currency, opts.lang);
  const categories = [...new Set(candidates.map((c) => c.item.category))];
  const [filters, qv] = await Promise.all([parseQuery(env, query, categories), embed(env, [query]).then((v) => v[0] ?? null)]);
  const terms = [...new Set([...tokenize(query), ...(filters.keywords ?? [])])];
  const usedAi = Boolean(qv) && candidates.some((c) => c.embedding?.length);

  let pool = candidates;
  const filtered = applyFilters(candidates.map((c) => c.item), filters);
  if (filtered.length) { const keep = new Set(filtered.map((i) => i.id)); pool = candidates.filter((c) => keep.has(c.item.id)); }
  let ranked = rankHybrid(pool, usedAi ? qv : null, terms);
  // Without AI: keep keyword hits only (or fall back to plain text search).
  if (!usedAi) ranked = ranked.filter((r) => r.keyword > 0);
  const minScore = usedAi ? 0.3 : 0;
  const items = ranked.filter((r) => r.score >= minScore).slice(0, opts.limit ?? 12)
    .map((r) => ({ ...r.item, score: r.score, why: whyLine(r, filters) }));

  let fallback = false;
  if (!items.length) {
    const plain = await searchPackages(db, tenantId, audience, { q: query.slice(0, 80), currency: opts.currency, lang: opts.lang, pageSize: opts.limit ?? 12 });
    items.push(...plain.items.map((i) => ({ ...i, score: 0, why: "Text match" })));
    fallback = true;
  }
  await logEvent(db, tenantId, "AI_SEARCH", null, opts.sessionId ?? null, { results: items.length, ai: usedAi, fallback });
  return { query, filters, ai: usedAi, items };
}

export async function logEvent(db: Db, tenantId: string, type: "AI_SEARCH" | "CHAT", packageId: string | null, sessionId: string | null, meta: Record<string, unknown>) {
  await db.insert(packageEvents).values({ tenantId, type, packageId, sessionId: sessionId?.slice(0, 64) ?? null, meta }).catch(() => {});
}

// ── Recommendations ──────────────────────────────────────────────────────────

function average(vectors: number[][]) {
  const n = vectors.length; if (!n) return null;
  const out = new Array(vectors[0].length).fill(0) as number[];
  for (const v of vectors) for (let i = 0; i < out.length; i++) out[i] += v[i] / n;
  return out;
}

export async function similarTo(db: Db, tenantId: string, slugs: string[], opts: { currency: string; lang?: string | null; limit?: number }) {
  const base = slugs.length ? await db.select({ id: tourPackages.id, slug: tourPackages.slug, embedding: tourPackages.embedding, category: tourPackages.category, destinations: tourPackages.destinations })
    .from(tourPackages).where(and(eq(tourPackages.tenantId, tenantId), inArray(tourPackages.slug, slugs.slice(0, 10)))) : [];
  const candidates = await loadCandidates(db, tenantId, "B2C", opts.currency, opts.lang);
  const exclude = new Set(base.map((b) => b.id));
  const pool = candidates.filter((c) => !exclude.has(c.item.id));
  const centre = average(base.map((b) => b.embedding).filter((e): e is number[] => Array.isArray(e) && e.length > 0));
  let ranked: { item: SummaryItem; score: number }[];
  if (centre) {
    ranked = pool.map((c) => ({ item: c.item, score: c.embedding?.length ? cosine(centre, c.embedding) : 0 })).sort((a, b) => b.score - a.score);
  } else {
    // No embeddings yet: same category or shared destination first.
    const cats = new Set(base.map((b) => b.category)); const dests = new Set(base.flatMap((b) => b.destinations.map((d) => d.toLowerCase())));
    ranked = pool.map((c) => ({ item: c.item, score: (cats.has(c.item.category) ? 0.5 : 0) + (c.item.destinations.some((d) => dests.has(d.toLowerCase())) ? 0.5 : 0) }))
      .sort((a, b) => b.score - a.score || Number(b.item.featured) - Number(a.item.featured));
  }
  return ranked.slice(0, opts.limit ?? 6).map((r) => ({ ...r.item, score: round2(r.score) }));
}

export async function alsoBooked(db: Db, tenantId: string, slug: string, opts: { currency: string; lang?: string | null; limit?: number }) {
  const [pkg] = await db.select({ id: tourPackages.id }).from(tourPackages).where(and(eq(tourPackages.tenantId, tenantId), eq(tourPackages.slug, slug))).limit(1);
  if (!pkg) throw new PackageError("PACKAGE_NOT_FOUND", "Package not found", 404);
  const rows = await db.execute(sql`
    SELECT b2.package_id AS id, count(DISTINCT b2.contact_email)::int AS n
    FROM package_bookings b1
    JOIN package_bookings b2 ON b2.tenant_id = b1.tenant_id AND b2.contact_email = b1.contact_email AND b2.package_id <> b1.package_id
    WHERE b1.tenant_id = ${tenantId} AND b1.package_id = ${pkg.id}
      AND b1.status IN ('CONFIRMED', 'COMPLETED') AND b2.status IN ('CONFIRMED', 'COMPLETED')
    GROUP BY b2.package_id ORDER BY n DESC LIMIT 20`);
  const counts = new Map(((rows as unknown as { rows?: { id: string; n: number }[] }).rows ?? (rows as unknown as { id: string; n: number }[])).map((r) => [r.id, Number(r.n)]));
  const limit = opts.limit ?? 6;
  if (counts.size) {
    const candidates = await loadCandidates(db, tenantId, "B2C", opts.currency, opts.lang);
    const hits = candidates.filter((c) => counts.has(c.item.id)).sort((a, b) => counts.get(b.item.id)! - counts.get(a.item.id)!).map((c) => ({ ...c.item, bookedTogether: counts.get(c.item.id)! }));
    if (hits.length >= Math.min(3, limit)) return { source: "ALSO_BOOKED" as const, items: hits.slice(0, limit) };
  }
  return { source: "SIMILAR" as const, items: await similarTo(db, tenantId, [slug], opts) };
}

// ── Chat (RAG over packages + policies) ──────────────────────────────────────

export interface ChatInput { messages: { role: "user" | "assistant"; content: string }[]; packageSlug?: string | null; currency: string; lang?: string | null; sessionId?: string | null }
export type ChatAction = { type: "OPEN_PACKAGE"; slug: string } | { type: "ENQUIRE" } | { type: "QUOTE"; slug: string };

function packageFacts(i: SummaryItem) {
  return `- slug: ${i.slug} | ${i.title} | ${i.destinations.join(", ")} | ${i.nights} nights | ${i.type === "FIXED_DEPARTURE" ? `next departure ${i.nextDeparture ?? "none"}` : i.type === "FLEXIBLE" ? "any date" : "quote on request"} | ${i.fromPrice != null ? `from ${i.currency} ${i.fromPrice} per person (twin share)` : "price on request"}${i.rating?.count ? ` | rated ${i.rating.avg}/5 (${i.rating.count})` : ""} | ${i.highlights.join("; ")}`;
}

function policyFacts(loaded: LoadedPackage | null, currency: string) {
  const lines = [
    "Payments: pay online by card, Apple Pay/Google Pay (and Tabby/Tamara where shown). Some packages allow a deposit with the balance due before travel; the booking page shows the exact amounts.",
    "Prices are per person on twin sharing unless stated; the final price is the quote shown on the booking page.",
    "Seats on fixed departures are held for 30 minutes while you pay.",
    "Cancellations follow each package's cancellation tiers; refunds go back to the original payment method.",
    "For large groups or custom changes, send an enquiry and the holiday team replies within one working day.",
  ];
  if (loaded) {
    const d = detailView(loaded, { currency, audience: "B2C" });
    lines.push(`Current package (${d.slug}): ${d.title}. ${clip(d.overview, 700)}`);
    if (d.itinerary.length) lines.push(`Itinerary: ${d.itinerary.map((x) => `Day ${x.day}: ${x.title}${x.hotelName ? ` (hotel: ${x.hotelName})` : ""}`).join("; ").slice(0, 1200)}`);
    if (d.inclusions.length) lines.push(`Included: ${d.inclusions.join("; ").slice(0, 600)}`);
    if (d.exclusions.length) lines.push(`Not included: ${d.exclusions.join("; ").slice(0, 400)}`);
    if (d.cancellationPolicy.length) lines.push(`Cancellation: ${d.cancellationPolicy.map((t) => `${t.daysBefore}+ days before: ${t.refundPercent}% refund`).join("; ")}`);
    if (d.payment.allowDeposit) lines.push(`Deposit allowed (${d.payment.depositType === "PERCENT" ? `${d.payment.depositValue}%` : `${currency} ${d.payment.depositValue} per person`}), balance due ${d.payment.balanceDueDays} days before travel.`);
    if (d.visa.rules.length || d.visa.defaultNote) {
      lines.push(`Visa: ${d.visa.rules.map((r) => `${r.nationalities.join("/")}: ${r.requirement.replace(/_/g, " ").toLowerCase()}${r.includedInPackage ? " (included in package)" : ""}${r.note ? ` — ${r.note}` : ""}`).join("; ")}${d.visa.defaultNote ? ` Other passports: ${d.visa.defaultNote}` : ""}`.slice(0, 800));
    }
    if (d.departures.length) lines.push(`Open departures: ${d.departures.slice(0, 8).map((x) => `${x.startDate} (${x.availability === "FEW_LEFT" ? `${x.seatsLeft} seats left` : x.availability.toLowerCase().replace("_", " ")})`).join(", ")}`);
    if (d.offers.length) lines.push(`Offers: ${d.offers.join("; ")}`);
  }
  return lines.join("\n");
}

export async function chat(env: Env, db: Db, tenantId: string, input: ChatInput) {
  const msgs = input.messages.filter((m) => m.content.trim()).slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  const lastUser = [...msgs].reverse().find((m) => m.role === "user")?.content ?? "";
  const candidates = await loadCandidates(db, tenantId, "B2C", input.currency, input.lang);
  const qv = (await embed(env, [msgs.filter((m) => m.role === "user").slice(-3).map((m) => m.content).join("\n")]))[0] ?? null;
  const top = rankHybrid(candidates, qv, tokenize(lastUser)).slice(0, 5).map((r) => r.item);
  let current: LoadedPackage | null = null;
  if (input.packageSlug) current = await loadPackage(db, tenantId, input.packageSlug, "B2C").catch(() => null);
  const known = new Map([...top, ...candidates.filter((c) => c.item.slug === input.packageSlug).map((c) => c.item)].map((i) => [i.slug, i]));

  const lang = input.lang && LANG_NAME[input.lang] ? LANG_NAME[input.lang] : null;
  const system = `You are the Tripcod Holidays trip planner. Help travellers choose a holiday package.
Rules:
- Use ONLY the facts below. If something is not in the facts, say you are not sure and suggest an enquiry to the holiday team.
- Never invent or calculate prices, discounts, availability or visa rules. You may repeat a "from" price exactly as written in the facts and say the exact total is shown on the quote.
- Mention packages by title; put their slugs in "slugs".
- Be warm and brief (max 120 words). ${lang ? `Reply in ${lang}.` : "Reply in the same language as the traveller."}
- Reply with JSON only: {"reply": string, "slugs": string[] (max 3, from the facts), "actions": ("ENQUIRE"|"QUOTE"|"OPEN_PACKAGE")[]}.

Packages:
${top.map(packageFacts).join("\n") || "- (no matching packages)"}

Policies and details:
${policyFacts(current, input.currency)}`;

  const raw = await aiJson<{ reply?: unknown; slugs?: unknown; actions?: unknown }>(env, [{ role: "system", content: system }, ...(msgs as ChatMessage[])], { maxTokens: 500, temperature: 0.3 });
  await logEvent(db, tenantId, "CHAT", current?.pkg.id ?? null, input.sessionId ?? null, { turns: msgs.length, ok: Boolean(raw) });
  if (!raw || typeof raw.reply !== "string" || !raw.reply.trim()) {
    return {
      reply: "Sorry, the trip planner is not available right now. You can browse the packages below or send us an enquiry and our holiday team will help.",
      suggestions: top.slice(0, 3), actions: [{ type: "ENQUIRE" } as ChatAction], ai: false,
    };
  }
  const slugs = strList(raw.slugs, 3, 100).filter((s) => known.has(s));
  const suggestions = (slugs.length ? slugs : top.slice(0, 3).map((t) => t.slug)).map((s) => known.get(s)!).filter(Boolean);
  const wanted = new Set(strList(raw.actions, 3, 20).map((a) => a.toUpperCase()));
  const actions: ChatAction[] = [];
  const focus = current?.pkg.slug ?? slugs[0];
  if (focus && (wanted.has("QUOTE") || current)) actions.push({ type: "QUOTE", slug: focus });
  for (const s of slugs.filter((s) => s !== current?.pkg.slug).slice(0, 2)) actions.push({ type: "OPEN_PACKAGE", slug: s });
  if (wanted.has("ENQUIRE") || !suggestions.length) actions.push({ type: "ENQUIRE" });
  return { reply: raw.reply.trim().slice(0, 1500), suggestions, actions, ai: true };
}

// ── "Build me a trip" ────────────────────────────────────────────────────────

// Rooms for a family: twin rooms for adults (a triple when the count is odd),
// children with a bed fill spare beds, the rest without a bed.
export function buildRooms(adults: number, children: number): PackageRoomSelection[] {
  const a = Math.max(1, Math.min(Math.floor(adults), 30));
  let kids = Math.max(0, Math.min(Math.floor(children), 20));
  const room = (roomType: PackageRoomSelection["roomType"], n: number): PackageRoomSelection => ({ roomType, adults: n, childrenWithBed: 0, childrenNoBed: 0, infants: 0 });
  const rooms: PackageRoomSelection[] = [];
  if (a === 1) {
    if (kids > 0) { rooms.push({ ...room("TWIN", 1), childrenWithBed: 1 }); kids -= 1; }
    else rooms.push(room("SINGLE", 1));
  } else {
    for (let left = a; left > 0;) {
      if (left === 3) { rooms.push(room("TRIPLE", 3)); left = 0; }
      else { rooms.push(room("TWIN", 2)); left -= 2; }
    }
  }
  // Children first take a bed in a twin (making it a triple), then share without a bed (max 2 per room).
  for (const r of rooms) {
    if (kids <= 0) break;
    if (r.roomType === "TWIN" && r.adults === 2) { r.roomType = "TRIPLE"; r.childrenWithBed = 1; kids -= 1; }
  }
  for (const r of rooms) {
    while (kids > 0 && r.childrenNoBed < 2) { r.childrenNoBed += 1; kids -= 1; }
  }
  // Any children left over cannot be placed without another adult; buildQuote rejects it and the caller suggests an enquiry.
  if (kids > 0 && rooms.length) rooms[rooms.length - 1].childrenNoBed += kids;
  return rooms;
}

export interface PlanInput {
  budget?: number; currency: string; from?: string; month?: string; startDate?: string; nights?: number;
  adults: number; children: number; interests?: string[]; notes?: string; lang?: string | null;
}

function pickDate(loaded: LoadedPackage, input: PlanInput, pax: number): { departureId?: string; travelDate?: string } | null {
  const today = todayIso();
  const target = input.startDate ?? (input.month ? `${input.month}-01` : today);
  if (loaded.pkg.type === "FIXED_DEPARTURE") {
    const deps = loaded.departures.map((d) => ({ d, v: departureView(d, loaded.pkg) }))
      .filter(({ v }) => v.availability !== "CLOSED" && v.availability !== "SOLD_OUT" && v.seatsLeft >= pax);
    const inMonth = input.month ? deps.filter(({ d }) => d.startDate.slice(0, 7) === input.month) : deps.filter(({ d }) => d.startDate >= target);
    const pick = (inMonth.length ? inMonth : deps.filter(({ d }) => d.startDate >= target))[0];
    return pick ? { departureId: pick.d.id } : null;
  }
  if (loaded.pkg.type === "FLEXIBLE") {
    const earliest = addDays(today, loaded.pkg.minAdvanceDays);
    let d = target < earliest ? earliest : target;
    if (input.month && d.slice(0, 7) < input.month) d = `${input.month}-01`;
    return daysUntil(d) <= 540 ? { travelDate: d } : null;
  }
  return null;
}

export async function planTrip(env: Env, db: Db, tenantId: string, audience: Audience, input: PlanInput) {
  const pax = input.adults + input.children;
  const query = [input.interests?.join(", "), input.notes, input.nights ? `${input.nights} nights` : "", input.month ? `in ${input.month}` : ""].filter(Boolean).join(". ") || "popular holiday";
  const search = await aiSearch(env, db, tenantId, audience, { query, currency: input.currency, lang: input.lang, limit: 10 });
  const rooms = buildRooms(input.adults, input.children);
  const options: {
    package: SummaryItem; departureId: string | null; travelDate: string; returnDate: string; quote: Omit<Quote, "agentCommission" | "agentNetAmount">;
    why: string; flights: { included: boolean; origin: string | null; destination: string | null; month: string; searchUrl: string; note: string };
  }[] = [];

  for (const cand of search.items) {
    if (options.length >= 3) break;
    if (cand.type === "CUSTOM_QUOTE") continue;
    if (input.nights && Math.abs(cand.nights - input.nights) > 3) continue;
    try {
      const loaded = await loadPackage(db, tenantId, cand.slug, audience);
      const when = pickDate(loaded, input, pax);
      if (!when) continue;
      const { agentCommission: _a, agentNetAmount: _n, ...quote } = await quoteFor(db, tenantId, loaded, { currency: input.currency, rooms, ...when });
      if (input.budget && quote.total > input.budget * 1.05) continue;
      const includesFlights = [...loaded.pkg.inclusions, ...loaded.pkg.highlights].some((x) => /\b(flight|airfare|air ticket|return air)/i.test(x));
      options.push({
        package: cand, departureId: quote.departureId, travelDate: quote.travelDate, returnDate: quote.returnDate, quote,
        why: cand.why ?? "",
        flights: {
          included: includesFlights, origin: input.from ?? loaded.pkg.departureCity ?? null, destination: loaded.pkg.destinations[0] ?? null,
          month: quote.travelDate.slice(0, 7), searchUrl: "https://tripcod.com/#flight-search",
          note: includesFlights ? "Flights are included in this package." : "Flights not included — search separately.",
        },
      });
    } catch { /* not bookable for this group/date: try the next one */ }
  }

  // One short AI call to explain each option in plain words (prices are passed as facts, not generated).
  if (options.length && aiAvailable(env)) {
    const lang = input.lang && LANG_NAME[input.lang] ? LANG_NAME[input.lang] : "English";
    const raw = await aiJson<Record<string, unknown>>(env, [
      { role: "system", content: `Write one friendly sentence (max 30 words, in ${lang}) per option saying why it suits this traveller. Do not mention any price or number not given. Reply JSON: {"<slug>": "sentence"}.` },
      { role: "user", content: `Traveller: ${pax} people (${input.adults} adults, ${input.children} children), interests: ${input.interests?.join(", ") || "not given"}, notes: ${clip(input.notes, 300) || "none"}.\nOptions:\n${options.map((o) => `${o.package.slug}: ${o.package.title}, ${o.package.nights} nights, ${o.package.destinations.join(", ")}, highlights: ${o.package.highlights.join("; ")}`).join("\n")}` },
    ], { maxTokens: 400 });
    if (raw) for (const o of options) { const w = clip(raw[o.package.slug], 300); if (w) o.why = w; }
  }
  return {
    options,
    rooms,
    message: options.length ? null : "We couldn't find a ready package for these dates and budget. Send an enquiry and our holiday team will build one for you.",
  };
}

// ── Admin: draft from brochure ───────────────────────────────────────────────

const CATEGORIES = ["HOLIDAY", "HONEYMOON", "FAMILY", "UMRAH", "ADVENTURE", "VISA_CHANGE", "GROUP", "LUXURY", "CRUISE", "WILDLIFE", "CULTURE", "BEACH"];
export interface PackageDraft {
  title: string; subtitle: string; category: string; destinations: string[]; countryCodes: string[]; nights: number; days: number;
  overview: string; highlights: string[]; inclusions: string[]; exclusions: string[]; terms: string;
  cancellationPolicy: { daysBefore: number; refundPercent: number }[];
  itinerary: { title: string; description: string; meals: ("B" | "L" | "D")[]; hotelName: string | null; hotelStars: number | null; activities: string[] }[];
  seoTitle: string; seoDescription: string; suggestedPrices: string;
}

export function cleanDraft(raw: unknown): PackageDraft {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const itinerary = (Array.isArray(r.itinerary) ? r.itinerary : []).slice(0, 60).map((d, i) => {
    const x = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
    const meals = (Array.isArray(x.meals) ? x.meals : []).map((m) => String(m).trim().toUpperCase()[0])
      .filter((m): m is "B" | "L" | "D" => m === "B" || m === "L" || m === "D");
    return {
      title: clip(x.title, 200) || `Day ${i + 1}`, description: clipBlock(x.description, 5000),
      meals: [...new Set(meals)], hotelName: clip(x.hotelName, 200) || null, hotelStars: intIn(x.hotelStars, 1, 7),
      activities: strList(x.activities, 20, 300),
    };
  });
  const nights = intIn(r.nights, 0, 60) ?? Math.max(itinerary.length - 1, 1);
  const days = intIn(r.days, 1, 61) ?? Math.max(itinerary.length, nights + 1);
  const cat = clip(r.category, 40).toUpperCase().replace(/\s+/g, "_");
  return {
    title: clip(r.title, 200), subtitle: clip(r.subtitle, 300),
    category: CATEGORIES.includes(cat) ? cat : "HOLIDAY",
    destinations: strList(r.destinations, 20, 80),
    countryCodes: [...new Set(strList(r.countryCodes, 20, 10).filter((c) => /^[A-Za-z]{2}$/.test(c)).map((c) => c.toUpperCase()))],
    nights, days,
    overview: clipBlock(r.overview, 10000), highlights: strList(r.highlights, 30, 500),
    inclusions: strList(r.inclusions, 60, 500), exclusions: strList(r.exclusions, 60, 500), terms: clipBlock(r.terms, 20000),
    cancellationPolicy: (Array.isArray(r.cancellationPolicy) ? r.cancellationPolicy : []).slice(0, 10).map((t) => {
      const x = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
      return { daysBefore: intIn(x.daysBefore, 0, 365), refundPercent: intIn(x.refundPercent, 0, 100) };
    }).filter((t): t is { daysBefore: number; refundPercent: number } => t.daysBefore !== null && t.refundPercent !== null),
    itinerary,
    seoTitle: clip(r.seoTitle, 60), seoDescription: clip(r.seoDescription, 155),
    suggestedPrices: clip(r.suggestedPrices, 1000),
  };
}

export async function draftFromSource(env: Env, source: { file?: File | null; text?: string | null }) {
  let content = clipBlock(source.text, 20000);
  if (source.file) {
    const md = await toMarkdown(env, { name: source.file.name || "brochure", blob: source.file });
    if (md) content = `${md}\n\n${content}`.trim();
  }
  if (!content) throw new PackageError("AI_NO_CONTENT", "Could not read anything from that file. Try a PDF or paste the text.", 422);
  const raw = await aiJson<Record<string, unknown>>(env, [
    { role: "system", content: `You turn a supplier's tour brochure into a holiday package draft for a travel agency website. Reply with JSON only:
{"title","subtitle","category" (one of ${CATEGORIES.join("|")}),"destinations": string[],"countryCodes": ISO-2 string[],"nights","days","overview" (2-3 short paragraphs, factual, no prices),"highlights": string[] (4-8),"inclusions": string[],"exclusions": string[],"terms","cancellationPolicy": [{"daysBefore","refundPercent"}],"itinerary": [{"title","description","meals": ("B"|"L"|"D")[],"hotelName","hotelStars","activities": string[]}],"seoTitle" (max 60 chars),"seoDescription" (max 155 chars),"suggestedPrices" (any prices in the brochure copied as plain text, else "")}
Only use facts from the brochure. Leave fields empty when unknown.` },
    { role: "user", content: content.slice(0, 24000) },
  ], { maxTokens: 3500, temperature: 0.1 });
  if (!raw) throw new PackageError("AI_UNAVAILABLE", "The AI drafting service is not available right now. Please try again.", 503);
  return cleanDraft(raw);
}

// ── Admin: translation and SEO ───────────────────────────────────────────────

export async function translatePackage(env: Env, db: Db, tenantId: string, packageId: string, languages: AiLang[], overwrite = false) {
  const [pkg] = await db.select().from(tourPackages).where(and(eq(tourPackages.id, packageId), eq(tourPackages.tenantId, tenantId))).limit(1);
  if (!pkg) throw new PackageError("PACKAGE_NOT_FOUND", "Package not found", 404);
  const source = { title: pkg.title, subtitle: pkg.subtitle ?? "", overview: pkg.overview ?? "", highlights: pkg.highlights, inclusions: pkg.inclusions, exclusions: pkg.exclusions };
  const translations: Record<string, PackageTranslation> = { ...(pkg.translations ?? {}) };
  const done: string[] = []; const failed: string[] = [];
  for (const lang of languages) {
    if (!overwrite && translations[lang]?.title) { done.push(lang); continue; }
    const raw = await aiJson<Record<string, unknown>>(env, [
      { role: "system", content: `Translate this travel package from English to ${LANG_NAME[lang]} for a travel website. Keep place names recognisable, keep the same list lengths, natural marketing tone, no additions. Reply with JSON with the same keys: title, subtitle, overview, highlights, inclusions, exclusions.` },
      { role: "user", content: JSON.stringify(source).slice(0, 14000) },
    ], { maxTokens: 3000, temperature: 0.2, cacheTtl: 86_400 });
    if (!raw) { failed.push(lang); continue; }
    const t: PackageTranslation = {
      title: clip(raw.title, 200) || undefined, subtitle: clip(raw.subtitle, 300) || undefined, overview: clipBlock(raw.overview, 10000) || undefined,
      highlights: strList(raw.highlights, 60, 500), inclusions: strList(raw.inclusions, 60, 500), exclusions: strList(raw.exclusions, 60, 500),
    };
    if (!t.title) { failed.push(lang); continue; }
    translations[lang] = overwrite ? t : { ...t, ...Object.fromEntries(Object.entries(translations[lang] ?? {}).filter(([, v]) => Array.isArray(v) ? v.length : v)) };
    done.push(lang);
  }
  if (!done.length && failed.length) throw new PackageError("AI_UNAVAILABLE", "Translation is not available right now. Please try again.", 503);
  await db.update(tourPackages).set({ translations }).where(eq(tourPackages.id, pkg.id));
  await reembedPackage(env, db, pkg.id).catch(() => false);
  return { translations, done, failed };
}

export async function seoSuggest(env: Env, db: Db, tenantId: string, packageId: string) {
  const loaded = await loadPackage(db, tenantId, packageId, "ADMIN");
  const p = loaded.pkg;
  const raw = await aiJson<Record<string, unknown>>(env, [
    { role: "system", content: `Write SEO metadata for a holiday package page of Tripcod (a travel agency serving India and the GCC). Reply JSON only: {"seoTitle": max 60 characters, "seoDescription": max 155 characters, "imageAltTexts": string[] (one short alt text per image, in order)}. No prices.` },
    { role: "user", content: `Title: ${p.title}\nSubtitle: ${p.subtitle ?? ""}\nDestinations: ${p.destinations.join(", ")}\n${p.nights} nights / ${p.days} days${p.departureCity ? ` from ${p.departureCity}` : ""}\nHighlights: ${p.highlights.join("; ")}\nImages: ${[p.heroImage, ...p.gallery].filter(Boolean).length} (cover first, then: ${loaded.days.map((d) => d.title).slice(0, 10).join("; ")})` },
  ], { maxTokens: 500 });
  if (!raw) throw new PackageError("AI_UNAVAILABLE", "SEO suggestions are not available right now. Please try again.", 503);
  return { seoTitle: clip(raw.seoTitle, 60), seoDescription: clip(raw.seoDescription, 155), imageAltTexts: strList(raw.imageAltTexts, 31, 125) };
}

// ── Reviews ──────────────────────────────────────────────────────────────────

export async function summarizeReviews(env: Env, db: Db, packageId: string): Promise<AiReviewSummary | null> {
  const reviews = await db.select({ rating: packageReviews.rating, title: packageReviews.title, body: packageReviews.body })
    .from(packageReviews).where(and(eq(packageReviews.packageId, packageId), eq(packageReviews.status, "APPROVED")))
    .orderBy(desc(packageReviews.createdAt)).limit(60);
  if (reviews.length < 2) {
    await db.update(tourPackages).set({ aiReviewSummary: null }).where(eq(tourPackages.id, packageId));
    return null;
  }
  const raw = await aiJson<Record<string, unknown>>(env, [
    { role: "system", content: `Summarise guest reviews of a holiday package for future travellers. Be balanced and factual, only from the reviews. Reply JSON only: {"text": one or two sentences, "pros": string[] (max 4, 2-5 words each), "cons": string[] (max 3, 2-5 words each, empty if none)}.` },
    { role: "user", content: reviews.map((r) => `${r.rating}/5 ${r.title ?? ""}: ${r.body}`).join("\n").slice(0, 12000) },
  ], { maxTokens: 400 });
  if (!raw || !clip(raw.text, 400)) return null;
  const summary: AiReviewSummary = { text: clip(raw.text, 400), pros: strList(raw.pros, 4, 60), cons: strList(raw.cons, 3, 60), updatedAt: new Date().toISOString(), reviewCount: reviews.length };
  await db.update(tourPackages).set({ aiReviewSummary: summary }).where(eq(tourPackages.id, packageId));
  return summary;
}

export async function classifyReview(env: Env, db: Db, reviewId: string) {
  const [r] = await db.select().from(packageReviews).where(eq(packageReviews.id, reviewId)).limit(1);
  if (!r) return null;
  const text = `${r.title ?? ""}\n${r.body}`;
  const [raw, unsafe] = await Promise.all([
    aiJson<{ sentiment?: unknown; abusive?: unknown }>(env, [
      { role: "system", content: `Classify a travel review. Reply JSON only: {"sentiment": "POSITIVE"|"NEUTRAL"|"NEGATIVE", "abusive": boolean (insults, hate, personal data, spam)}.` },
      { role: "user", content: `Rating ${r.rating}/5\n${text.slice(0, 3000)}` },
    ], { model: MODELS.fast, maxTokens: 60 }),
    isUnsafe(env, text),
  ]);
  const s = String(raw?.sentiment ?? "").toUpperCase();
  const sentiment = s === "POSITIVE" || s === "NEUTRAL" || s === "NEGATIVE" ? s : r.rating >= 4 ? "POSITIVE" : r.rating <= 2 ? "NEGATIVE" : "NEUTRAL";
  const flagged = sentiment === "NEGATIVE" || r.rating <= 2 || raw?.abusive === true || unsafe;
  await db.update(packageReviews).set({ sentiment, flagged }).where(eq(packageReviews.id, r.id));
  if (r.status === "APPROVED") await summarizeReviews(env, db, r.packageId).catch(() => null);
  return { sentiment, flagged };
}

// ── Enquiries ────────────────────────────────────────────────────────────────

export async function triageEnquiry(env: Env, db: Db, enquiryId: string, opts: { tone?: string } = {}) {
  const [e] = await db.select().from(packageEnquiries).where(eq(packageEnquiries.id, enquiryId)).limit(1);
  if (!e) throw new PackageError("ENQUIRY_NOT_FOUND", "Enquiry not found", 404);
  let pkgFacts = "";
  if (e.packageId) {
    const [p] = await db.select({ title: tourPackages.title, destinations: tourPackages.destinations, nights: tourPackages.nights, fromPrice: tourPackages.fromPrice, baseCurrency: tourPackages.baseCurrency, type: tourPackages.type })
      .from(tourPackages).where(eq(tourPackages.id, e.packageId)).limit(1);
    if (p) pkgFacts = `Package asked about: ${p.title} (${p.destinations.join(", ")}, ${p.nights} nights, ${p.type === "CUSTOM_QUOTE" ? "quoted on request" : p.fromPrice ? `from ${p.baseCurrency} ${Number(p.fromPrice)} per person` : "price on request"}).`;
  }
  const raw = await aiJson<Record<string, unknown>>(env, [
    { role: "system", content: `You help a travel agency's holiday team triage enquiries. Reply JSON only:
{"score": 0-100 (likelihood to book: clear dates, group size, budget and contact = higher), "budgetBand": "LOW"|"MID"|"HIGH"|"LUXURY", "summary": 1-2 sentences, "tags": string[] (max 6, e.g. honeymoon, family, group, urgent, visa, umrah), "replyDraft": a friendly reply for WhatsApp/email in the enquirer's language${opts.tone ? `, tone: ${clip(opts.tone, 40)}` : ""}, asking for any missing details (dates, travellers, budget, departure city). Do not quote any price except a "from" price given below. Sign as "Tripcod Holidays".}` },
    { role: "user", content: `${pkgFacts}\nName: ${e.name}\nTravel month: ${e.travelMonth ?? "not given"}\nAdults: ${e.adults}, children: ${e.children}\nBudget: ${e.budget ?? "not given"}\nSource: ${e.source}\nMessage: ${(e.message ?? "").slice(0, 2000)}` },
  ], { maxTokens: 700 });
  if (!raw) throw new PackageError("AI_UNAVAILABLE", "AI triage is not available right now.", 503);
  const band = String(raw.budgetBand ?? "").toUpperCase();
  const patch = {
    aiScore: intIn(raw.score, 0, 100) ?? 50,
    aiBudgetBand: ["LOW", "MID", "HIGH", "LUXURY"].includes(band) ? band : null,
    aiSummary: clip(raw.summary, 400) || null,
    aiTags: strList(raw.tags, 6, 30).map((t) => t.toLowerCase()),
    aiReplyDraft: clipBlock(raw.replyDraft, 3000) || null,
  };
  await db.update(packageEnquiries).set(patch).where(eq(packageEnquiries.id, e.id));
  return { id: e.id, ...patch };
}

export async function redraftReply(env: Env, db: Db, enquiryId: string, tone?: string) {
  const r = await triageEnquiry(env, db, enquiryId, { tone });
  return { id: r.id, aiReplyDraft: r.aiReplyDraft };
}

// ── Cron sweep ───────────────────────────────────────────────────────────────

export async function aiSweep(env: Env, db: Db) {
  if (!aiAvailable(env)) return { skipped: "AI unavailable" };
  const embedded = await backfillEmbeddings(env, db, 20).catch(() => 0);

  // Review summaries whose approved count changed.
  const stale = await db.execute(sql`
    SELECT p.id FROM tour_packages p
    JOIN (SELECT package_id, count(*)::int AS n FROM package_reviews WHERE status = 'APPROVED' GROUP BY package_id) r ON r.package_id = p.id
    WHERE r.n >= 2 AND coalesce((p.ai_review_summary->>'reviewCount')::int, 0) <> r.n
    LIMIT 5`);
  const staleIds = ((stale as unknown as { rows?: { id: string }[] }).rows ?? (stale as unknown as { id: string }[])).map((r) => r.id);
  let summarised = 0;
  for (const id of staleIds) if (await summarizeReviews(env, db, id).catch(() => null)) summarised += 1;

  const pending = await db.select({ id: packageEnquiries.id }).from(packageEnquiries)
    .where(and(isNull(packageEnquiries.aiScore), gte(packageEnquiries.createdAt, new Date(Date.now() - 30 * 86_400_000))))
    .orderBy(desc(packageEnquiries.createdAt)).limit(10);
  let triaged = 0;
  for (const e of pending) if (await triageEnquiry(env, db, e.id).catch(() => null)) triaged += 1;

  const unclassified = await db.select({ id: packageReviews.id }).from(packageReviews)
    .where(isNull(packageReviews.sentiment)).orderBy(desc(packageReviews.createdAt)).limit(10);
  let classified = 0;
  for (const r of unclassified) if (await classifyReview(env, db, r.id).catch(() => null)) classified += 1;

  return { embedded, summarised, triaged, classified };
}
