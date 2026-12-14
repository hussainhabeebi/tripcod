// Asks Nomod whether a payment link was paid, for when the webhook doesn't arrive
// (webhook not set up for this payment type, wrong signing secret, delivery failure…).
//
// Nomod API: GET /v1/charges?link_id=<link id> (header X-API-KEY)
//   → { count, results: [{ id, status, total, currency, ... }] }
//   charge.status ∈ authorised | cancelled | created | disputed | paid | refunded | partially_refunded | failed
// A charge pays our row when it is "paid" (or refunded after being paid), in the
// same currency, for at least the amount we asked.
// Used for holiday packages (package-nomod.ts), flights (checkout-gateways.ts)
// and hotels (hotel-order-store.ts).

export interface NomodCharge { id?: string; status?: string; total?: string | number; currency?: string }

const PAID = new Set(["paid", "refunded", "partially_refunded"]);

// Picks the Nomod charge that pays this amount, if any.
export function paidChargeFor(pay: { amount: string | number; currency: string }, charges: NomodCharge[]): NomodCharge | null {
  const want = Number(pay.amount);
  return charges.find((ch) =>
    PAID.has(String(ch.status ?? "").toLowerCase())
    && String(ch.currency ?? pay.currency).toUpperCase() === String(pay.currency).toUpperCase()
    && Number(ch.total) + 0.01 >= want,
  ) ?? null;
}

export async function fetchLinkCharges(apiKey: string, linkId: string): Promise<NomodCharge[]> {
  const url = `https://api.nomod.com/v1/charges?link_id=${encodeURIComponent(linkId)}&page_size=20`;
  const res = await fetch(url, { headers: { "X-API-KEY": apiKey, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Nomod ${res.status}: ${raw.slice(0, 200)}`);
  const body = JSON.parse(raw) as { results?: NomodCharge[] };
  return Array.isArray(body.results) ? body.results : [];
}

// At most one check every 8 s per key (return pages poll every few seconds).
// KV's minimum TTL is 60 s, so the time is stored rather than relying on expiry.
export async function nomodCheckThrottled(kv: { get(k: string): Promise<string | null>; put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void> }, key: string): Promise<boolean> {
  try {
    const last = Number(await kv.get(key));
    if (last && Date.now() - last < 8_000) return true;
    await kv.put(key, String(Date.now()), { expirationTtl: 60 });
  } catch {}
  return false;
}
