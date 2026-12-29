// Cloudflare AI endpoints for tour packages.
//   /api/packages/ai/*            public (website)
//   /api/admin/package-ai/*       admin tools
//   /api/partner/v1/packages-ai/* partner API (scope "packages")
//
// Prices in every response come from searchPackages()/quoteFor(), never from a model.

import { Hono } from "hono";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { packageEnquiries, tourPackages } from "@tripcod/db/schema";
import type { Env, Variables } from "../types.js";
import { requirePartnerScope } from "../middleware/partner-api-key.js";
import { aiAvailable, aiRateLimit, isUnsafe, verifyTurnstile } from "../lib/cf-ai.js";
import { PackageError, CURRENCIES, type Audience } from "../lib/packages.js";
import {
  AI_LANGS, aiSearch, alsoBooked, backfillEmbeddings, chat, draftFromSource, planTrip, redraftReply, reembedPackage,
  seoSuggest, similarTo, summarizeReviews, translatePackage, triageEnquiry,
} from "../lib/package-ai.js";
import { currencyOf, packageErrorResponse } from "./packages.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export const packageAiPublicRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const packageAiAdminRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
export const packageAiPartnerRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
packageAiPartnerRoutes.use("*", requirePartnerScope("packages"));

const ipOf = (c: Ctx) => c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? "unknown";
const langSchema = z.enum(["en", ...AI_LANGS]).optional().nullable();

async function limit(c: Ctx, name: string, perHour: number) {
  if (!(await aiRateLimit(c.env, `${name}:${c.get("tenantId")}:${ipOf(c)}`, perHour))) {
    throw new HTTPException(429, { message: "Too many requests. Please try again in a little while." });
  }
}

async function cached<T>(c: Ctx, key: string, ttl: number, make: () => Promise<T>): Promise<T> {
  const k = `pkgai:${c.get("tenantId")}:${key}`;
  const hit = await c.env.FARE_CACHE_KV.get(k, "json").catch(() => null) as T | null;
  if (hit) return hit;
  const value = await make();
  c.executionCtx.waitUntil(c.env.FARE_CACHE_KV.put(k, JSON.stringify(value), { expirationTtl: ttl }).catch(() => {}));
  return value;
}

// ── Search ───────────────────────────────────────────────────────────────────

const searchSchema = z.object({
  query: z.string().trim().min(2).max(500),
  currency: z.enum(CURRENCIES).optional(),
  lang: langSchema,
  limit: z.number().int().min(1).max(30).optional(),
  sessionId: z.string().max(64).optional(),
});

function searchHandler(audience: Audience) {
  return async (c: Ctx) => {
    try {
      const body = searchSchema.parse(await c.req.json().catch(() => ({})));
      await limit(c, `search:${audience}`, audience === "API" ? 600 : 120);
      return c.json(await aiSearch(c.env, c.get("db"), c.get("tenantId"), audience, { ...body, currency: currencyOf(c, body.currency) }));
    } catch (err) {
      if (err instanceof z.ZodError) return c.json({ error: err.issues[0]?.message ?? "Invalid request", code: "INVALID_REQUEST" }, 400);
      return packageErrorResponse(c, err);
    }
  };
}
packageAiPublicRoutes.post("/search", searchHandler("B2C"));
packageAiPartnerRoutes.post("/search", searchHandler("API"));

// ── Chat ─────────────────────────────────────────────────────────────────────

const chatSchema = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(2000) })).min(1).max(30),
  packageSlug: z.string().max(100).optional().nullable(),
  sessionId: z.string().max(64).optional(),
  currency: z.enum(CURRENCIES).optional(),
  lang: langSchema,
  turnstileToken: z.string().max(2048).optional(),
});

packageAiPublicRoutes.post("/chat", zValidator("json", chatSchema), async (c) => {
  try {
    const body = c.req.valid("json");
    const userTurns = body.messages.filter((m) => m.role === "user");
    const last = userTurns[userTurns.length - 1]?.content.trim() ?? "";
    if (!last) throw new PackageError("CHAT_EMPTY", "Type a question first", 400);
    // Human check once per conversation (first message), when Turnstile is configured.
    if (userTurns.length === 1 && !(await verifyTurnstile(c.env, body.turnstileToken, c.req.header("cf-connecting-ip")))) {
      throw new PackageError("HUMAN_CHECK_FAILED", "Please complete the security check and try again", 403);
    }
    await limit(c, "chat", 40);
    if (!aiAvailable(c.env)) {
      return c.json({ reply: "The trip planner is not available right now. Browse our holidays or send us an enquiry and our team will help.", suggestions: [], actions: [{ type: "ENQUIRE" }], ai: false });
    }
    if (await isUnsafe(c.env, last)) {
      return c.json({ reply: "Sorry, I can't help with that. I can help you find and plan a holiday.", suggestions: [], actions: [], ai: true, refused: true });
    }
    return c.json(await chat(c.env, c.get("db"), c.get("tenantId"), { ...body, currency: currencyOf(c, body.currency) }));
  } catch (err) { return packageErrorResponse(c, err); }
});

// ── Build me a trip ──────────────────────────────────────────────────────────

const planSchema = z.object({
  budget: z.number().positive().max(100_000_000).optional(),
  currency: z.enum(CURRENCIES).optional(),
  from: z.string().trim().max(60).optional(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  nights: z.number().int().min(1).max(60).optional(),
  adults: z.number().int().min(1).max(30),
  children: z.number().int().min(0).max(20).default(0),
  interests: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  notes: z.string().max(1000).optional(),
  lang: langSchema,
});

function planHandler(audience: Audience) {
  return async (c: Ctx) => {
    try {
      const parsed = planSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid request", code: "INVALID_REQUEST" }, 400);
      const body = parsed.data;
      if (body.notes && aiAvailable(c.env) && await isUnsafe(c.env, body.notes)) throw new PackageError("REQUEST_REFUSED", "Sorry, we can't help with that request", 400);
      await limit(c, `plan:${audience}`, audience === "API" ? 300 : 20);
      return c.json(await planTrip(c.env, c.get("db"), c.get("tenantId"), audience, { ...body, currency: currencyOf(c, body.currency) }));
    } catch (err) { return packageErrorResponse(c, err); }
  };
}
packageAiPublicRoutes.post("/plan", planHandler("B2C"));
packageAiPartnerRoutes.post("/plan", planHandler("API"));

// ── Recommendations ──────────────────────────────────────────────────────────

packageAiPublicRoutes.get("/similar/:slug", async (c) => {
  try {
    const currency = currencyOf(c, c.req.query("currency")); const lang = c.req.query("lang") ?? null; const slug = c.req.param("slug");
    const items = await cached(c, `similar:${slug}:${currency}:${lang ?? "en"}`, 600, () => similarTo(c.get("db"), c.get("tenantId"), [slug], { currency, lang, limit: 6 }));
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ items });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiPublicRoutes.get("/recommend", async (c) => {
  try {
    const currency = currencyOf(c, c.req.query("currency")); const lang = c.req.query("lang") ?? null;
    const viewed = (c.req.query("viewed") ?? "").split(",").map((s) => s.trim()).filter((s) => /^[\w-]{1,100}$/.test(s)).slice(0, 10);
    const key = `recommend:${[...viewed].sort().join(",")}:${currency}:${lang ?? "en"}`;
    const items = await cached(c, key, 600, () => similarTo(c.get("db"), c.get("tenantId"), viewed, { currency, lang, limit: 8 }));
    return c.json({ items, basedOn: viewed });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiPublicRoutes.get("/also-booked/:slug", async (c) => {
  try {
    const currency = currencyOf(c, c.req.query("currency")); const lang = c.req.query("lang") ?? null; const slug = c.req.param("slug");
    const result = await cached(c, `also:${slug}:${currency}:${lang ?? "en"}`, 1800, () => alsoBooked(c.get("db"), c.get("tenantId"), slug, { currency, lang, limit: 6 }));
    return c.json(result);
  } catch (err) { return packageErrorResponse(c, err); }
});

// ── Admin tools ──────────────────────────────────────────────────────────────

function requireAi(c: Ctx) {
  if (!aiAvailable(c.env)) throw new PackageError("AI_UNAVAILABLE", "Cloudflare Workers AI is not available on this deployment", 503);
}
async function ownPackageId(c: Ctx, id: string) {
  const [p] = await c.get("db").select({ id: tourPackages.id }).from(tourPackages).where(and(eq(tourPackages.id, id), eq(tourPackages.tenantId, c.get("tenantId")))).limit(1);
  if (!p) throw new PackageError("PACKAGE_NOT_FOUND", "Package not found", 404);
  return p.id;
}

packageAiAdminRoutes.post("/draft", async (c) => {
  try {
    requireAi(c);
    const type = c.req.header("content-type") ?? "";
    let file: File | null = null; let text = "";
    if (type.includes("multipart/form-data")) {
      const form = await c.req.formData().catch(() => null);
      const f = form?.get("file");
      if (f instanceof File && f.size > 0) {
        if (f.size > 10 * 1024 * 1024) return c.json({ error: "The file must be under 10 MB", code: "FILE_TOO_LARGE" }, 413);
        file = f;
      }
      text = String(form?.get("text") ?? "");
    } else {
      const body = await c.req.json().catch(() => ({})) as { text?: unknown };
      text = typeof body.text === "string" ? body.text : "";
    }
    if (!file && text.trim().length < 30) return c.json({ error: "Upload a brochure or paste at least a few lines of text", code: "AI_NO_CONTENT" }, 400);
    return c.json({ draft: await draftFromSource(c.env, { file, text }) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiAdminRoutes.post("/translate", zValidator("json", z.object({
  packageId: z.string().max(64), languages: z.array(z.enum(AI_LANGS)).min(1).max(5), overwrite: z.boolean().optional(),
})), async (c) => {
  try {
    requireAi(c);
    const body = c.req.valid("json");
    return c.json(await translatePackage(c.env, c.get("db"), c.get("tenantId"), body.packageId, [...new Set(body.languages)], body.overwrite ?? false));
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiAdminRoutes.post("/seo", zValidator("json", z.object({ packageId: z.string().max(64) })), async (c) => {
  try {
    requireAi(c);
    return c.json(await seoSuggest(c.env, c.get("db"), c.get("tenantId"), c.req.valid("json").packageId));
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiAdminRoutes.post("/reindex", async (c) => {
  try {
    requireAi(c);
    const body = await c.req.json().catch(() => ({})) as { packageId?: unknown };
    const packageId = typeof body.packageId === "string" && body.packageId.length <= 64 ? body.packageId : undefined;
    if (packageId) {
      const id = await ownPackageId(c, packageId);
      return c.json({ indexed: (await reembedPackage(c.env, c.get("db"), id)) ? 1 : 0 });
    }
    return c.json({ indexed: await backfillEmbeddings(c.env, c.get("db"), 200, c.get("tenantId")) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiAdminRoutes.post("/reviews/summarize", zValidator("json", z.object({ packageId: z.string().max(64) })), async (c) => {
  try {
    requireAi(c);
    const id = await ownPackageId(c, c.req.valid("json").packageId);
    return c.json({ summary: await summarizeReviews(c.env, c.get("db"), id) });
  } catch (err) { return packageErrorResponse(c, err); }
});

async function ownEnquiry(c: Ctx, id: string) {
  const [e] = await c.get("db").select({ id: packageEnquiries.id }).from(packageEnquiries)
    .where(and(eq(packageEnquiries.id, id), eq(packageEnquiries.tenantId, c.get("tenantId")))).limit(1);
  if (!e) throw new PackageError("ENQUIRY_NOT_FOUND", "Enquiry not found", 404);
  return e.id;
}

packageAiAdminRoutes.post("/enquiries/:id/triage", async (c) => {
  try {
    requireAi(c);
    return c.json({ enquiry: await triageEnquiry(c.env, c.get("db"), await ownEnquiry(c, c.req.param("id"))) });
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiAdminRoutes.post("/reply-draft", zValidator("json", z.object({ enquiryId: z.string().max(64), tone: z.string().max(40).optional() })), async (c) => {
  try {
    requireAi(c);
    const body = c.req.valid("json");
    return c.json(await redraftReply(c.env, c.get("db"), await ownEnquiry(c, body.enquiryId), body.tone));
  } catch (err) { return packageErrorResponse(c, err); }
});

packageAiAdminRoutes.get("/status", (c) => c.json({ available: aiAvailable(c.env), gateway: Boolean(c.env.AI_GATEWAY_ID), turnstile: Boolean(c.env.TURNSTILE_SECRET_KEY) }));
