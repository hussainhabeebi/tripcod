// Card charges shown before an online wallet top-up. Same formula as the API's
// apps/api/src/lib/card-charges.ts (keep in step); the API's figure is the one charged.

export interface CardChargeRate { ratePct: number; fixedAed: number; vatPct: number }

// Charge to add to `amount` so Nomod's fee (rate + fixed AED, plus VAT on the fee) is covered.
export function cardCharge(amount: number, currency: string, cfg: CardChargeRate, inrPerAed: number | null): number {
  if (!(amount > 0)) return 0;
  const vat = 1 + cfg.vatPct / 100;
  const rate = (cfg.ratePct / 100) * vat;
  if (rate >= 1) return 0;
  const fixed = currency === "AED" ? cfg.fixedAed
    : currency === "INR" && inrPerAed && inrPerAed > 0 ? cfg.fixedAed * inrPerAed
    : 0;
  const fee = Math.ceil(((amount + fixed * vat) / (1 - rate) - amount) * 100 - 1e-6) / 100;
  return fee > 0 ? fee : 0;
}
