// Stripe Checkout for tour-package payments (international cards). Uses the
// Stripe REST API directly (no SDK). Optional: only active when both
// STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are set.

import type { Env } from "../types.js";

export const STRIPE_TOLERANCE_SECONDS = 5 * 60;

export function stripeConfigured(env: Pick<Env, "STRIPE_SECRET_KEY" | "STRIPE_WEBHOOK_SECRET">) {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET);
}

// INR, AED and USD all use 2 decimals in Stripe.
export const toMinorUnits = (amount: number) => Math.round(amount * 100);

function form(params: Record<string, string | number | undefined | null>) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") body.append(k, String(v));
  return body;
}

export interface CheckoutSessionInput {
  amount: number; currency: string; name: string; description?: string;
  successUrl: string; cancelUrl: string; clientReferenceId: string;
  customerEmail?: string | null; metadata?: Record<string, string>;
}

export async function createCheckoutSession(secretKey: string, input: CheckoutSessionInput, idempotencyKey?: string) {
  const meta: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.metadata ?? {})) {
    meta[`metadata[${k}]`] = v;
    meta[`payment_intent_data[metadata][${k}]`] = v;
  }
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`, "Content-Type": "application/x-www-form-urlencoded",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: form({
      mode: "payment",
      "line_items[0][quantity]": 1,
      "line_items[0][price_data][currency]": input.currency.toLowerCase(),
      "line_items[0][price_data][unit_amount]": toMinorUnits(input.amount),
      "line_items[0][price_data][product_data][name]": input.name.slice(0, 250),
      "line_items[0][price_data][product_data][description]": input.description?.slice(0, 500),
      success_url: input.successUrl, cancel_url: input.cancelUrl,
      client_reference_id: input.clientReferenceId,
      customer_email: input.customerEmail ?? undefined,
      ...meta,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({})) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !data.id || !data.url) throw new Error(`Stripe: ${data.error?.message ?? `HTTP ${res.status}`}`);
  return { id: data.id, url: data.url };
}

async function hmacHex(secret: string, value: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Stripe-Signature: "t=1700000000,v1=<hex>,v1=<hex>,v0=…". Signed payload is `${t}.${rawBody}`.
export async function verifyStripeSignature(secret: string, header: string | undefined | null, rawBody: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret || !header) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? "");
  const ts = Number(t);
  if (!t || !Number.isFinite(ts) || !sigs.length) return false;
  if (Math.abs(nowSeconds - ts) > STRIPE_TOLERANCE_SECONDS) return false;
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  return sigs.some((s) => timingSafeEqual(s, expected));
}
