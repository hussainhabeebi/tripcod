// Cloudflare Workers AI helpers. Every call goes through AI Gateway when
// AI_GATEWAY_ID is set (caching, rate limits, logs, spend caps), uses only
// Cloudflare-hosted models, and fails soft: callers get null / [] and the
// feature falls back to its non-AI behaviour.
//
// AI never sets prices: totals always come from lib/packages.ts buildQuote.

import type { Env } from "../types.js";

export const MODELS = {
  text: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",   // chat, planning, drafting, translation, summaries
  fast: "@cf/meta/llama-3.1-8b-instruct-fast",        // short classification jobs
  embed: "@cf/baai/bge-m3",                            // multilingual embeddings (1024 dims): English, Arabic, Malayalam, Hindi…
  guard: "@cf/meta/llama-guard-3-8b",                  // prompt safety
} as const;

export const EMBEDDING_DIMS = 1024;

export function aiAvailable(env: Env) {
  return Boolean(env.AI && typeof (env.AI as { run?: unknown }).run === "function");
}

function gateway(env: Env, opts?: { cacheTtl?: number; skipCache?: boolean }) {
  return env.AI_GATEWAY_ID
    ? { gateway: { id: env.AI_GATEWAY_ID, skipCache: opts?.skipCache ?? false, ...(opts?.cacheTtl ? { cacheTtl: opts.cacheTtl } : {}) } }
    : {};
}

export async function aiRun<T = unknown>(env: Env, model: string, input: Record<string, unknown>, opts?: { cacheTtl?: number; skipCache?: boolean }): Promise<T | null> {
  if (!aiAvailable(env)) return null;
  try {
    return await (env.AI as unknown as { run(m: string, i: unknown, o?: unknown): Promise<T> }).run(model, input, gateway(env, opts));
  } catch (err) {
    console.error(`[cf-ai] ${model} failed:`, err instanceof Error ? err.message : err);
    return null;
  }
}

export type ChatMessage = { role: "system" | "user" | "assistant" | "tool"; content: string; name?: string; tool_call_id?: string };

// Plain text completion.
export async function aiText(env: Env, messages: ChatMessage[], opts: { model?: string; maxTokens?: number; temperature?: number; cacheTtl?: number } = {}) {
  const out = await aiRun<{ response?: string }>(env, opts.model ?? MODELS.text, {
    messages, max_tokens: opts.maxTokens ?? 800, temperature: opts.temperature ?? 0.3,
  }, { cacheTtl: opts.cacheTtl });
  const text = typeof out?.response === "string" ? out.response.trim() : "";
  return text || null;
}

// JSON completion: asks for JSON mode and also extracts the first JSON object
// from the text, so a model that ignores JSON mode still works.
export async function aiJson<T>(env: Env, messages: ChatMessage[], opts: { model?: string; maxTokens?: number; temperature?: number; schema?: Record<string, unknown>; cacheTtl?: number } = {}): Promise<T | null> {
  const out = await aiRun<{ response?: unknown }>(env, opts.model ?? MODELS.text, {
    messages, max_tokens: opts.maxTokens ?? 1200, temperature: opts.temperature ?? 0.2,
    ...(opts.schema ? { response_format: { type: "json_schema", json_schema: opts.schema } } : { response_format: { type: "json_object" } }),
  }, { cacheTtl: opts.cacheTtl });
  return parseJsonLoose<T>(out?.response);
}

export function parseJsonLoose<T>(value: unknown): T | null {
  if (value && typeof value === "object") return value as T;
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try { return JSON.parse(text) as T; } catch {}
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  const open = text[start]; const close = open === "{" ? "}" : "]";
  const end = text.lastIndexOf(close);
  if (end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)) as T; } catch { return null; }
}

// Embeddings (bge-m3). Returns one vector per input, or [] when AI is unavailable.
export async function embed(env: Env, texts: string[]): Promise<number[][]> {
  const clean = texts.map((t) => t.replace(/\s+/g, " ").trim().slice(0, 6000)).filter(Boolean);
  if (!clean.length) return [];
  const out = await aiRun<{ data?: number[][] }>(env, MODELS.embed, { text: clean }, { cacheTtl: 86_400 });
  return Array.isArray(out?.data) ? out!.data! : [];
}

export function cosine(a: number[], b: number[]) {
  if (!a?.length || a.length !== b?.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

// Llama Guard: true when the user's text should be refused. Fails open (false)
// when the model is unavailable, so a Workers AI outage never blocks customers.
export async function isUnsafe(env: Env, userText: string) {
  const out = await aiRun<{ response?: unknown }>(env, MODELS.guard, {
    messages: [{ role: "user", content: userText.slice(0, 4000) }], max_tokens: 20,
  }, { skipCache: true });
  const r = out?.response;
  if (r && typeof r === "object" && "safe" in (r as object)) return (r as { safe: boolean }).safe === false;
  return typeof r === "string" && /^\s*unsafe/i.test(r);
}

// Convert an uploaded brochure (PDF, image, DOCX…) to Markdown with Workers AI.
export async function toMarkdown(env: Env, file: { name: string; blob: Blob }): Promise<string | null> {
  if (!aiAvailable(env)) return null;
  try {
    const ai = env.AI as unknown as { toMarkdown(files: { name: string; blob: Blob }[]): Promise<{ data?: string; format?: string; error?: string }[]> };
    const [res] = await ai.toMarkdown([file]);
    return res?.data?.trim() || null;
  } catch (err) {
    console.error("[cf-ai] toMarkdown failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// Cloudflare Turnstile. When TURNSTILE_SECRET_KEY is not set the check is off.
export async function verifyTurnstile(env: Env, token: string | undefined | null, ip?: string | null) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token) return false;
  try {
    const form = new FormData();
    form.append("secret", env.TURNSTILE_SECRET_KEY);
    form.append("response", token);
    if (ip) form.append("remoteip", ip);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form, signal: AbortSignal.timeout(8000) });
    const data = await res.json() as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

// Simple per-visitor hourly limit in KV for public AI endpoints.
export async function aiRateLimit(env: Env, key: string, limit: number) {
  const k = `ai_rl:${key}:${new Date().toISOString().slice(0, 13)}`;
  const used = Number(await env.FARE_CACHE_KV.get(k).catch(() => null) ?? 0);
  if (used >= limit) return false;
  await env.FARE_CACHE_KV.put(k, String(used + 1), { expirationTtl: 3700 }).catch(() => {});
  return true;
}
