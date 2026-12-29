// Card charges: Nomod's processing fee passed on to the payer.
//
// Nomod deducts its fee (a percentage plus a fixed AED amount, with 5% VAT on
// the fee) from what it settles to us. With card charges on, the payer covers
// it: the charge is grossed up so that after Nomod's deduction we still receive
// the full booking amount. A plain "amount × rate" would fall short, because
// Nomod takes its percentage from the bigger, grossed-up amount.
//
// Stored with the payment settings (admin_settings:<tenant>:payments → cardCharges).
// The web checkout repeats this formula for display (apps/web/app/lib/card-charges.ts);
// keep the two in step. The server's figure is the one charged.

export interface CardChargeSettings {
  enabled:   boolean;  // master switch
  customers: boolean;  // add to customer booking payments
  agencies:  boolean;  // add to agency wallet top-ups
  ratePct:   number;   // Nomod fee, % of the charged amount (before VAT)
  fixedAed:  number;   // Nomod fixed fee per payment, in AED (before VAT)
  vatPct:    number;   // VAT on Nomod's fee
}

// Nomod's international card rate (also used for INR payments): 2.87% + AED 1.00, 5% VAT.
export const DEFAULT_CARD_CHARGES: CardChargeSettings = {
  enabled: false, customers: true, agencies: true, ratePct: 2.87, fixedAed: 1, vatPct: 5,
};

const num = (v: unknown, fallback: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
};

export function readCardCharges(paymentSettings: Record<string, any> | null | undefined): CardChargeSettings {
  const s = paymentSettings?.cardCharges ?? {};
  return {
    enabled:   s.enabled === true,
    customers: s.customers !== false,
    agencies:  s.agencies !== false,
    ratePct:   num(s.ratePct,  DEFAULT_CARD_CHARGES.ratePct, 20),
    fixedAed:  num(s.fixedAed, DEFAULT_CARD_CHARGES.fixedAed, 100),
    vatPct:    num(s.vatPct,   DEFAULT_CARD_CHARGES.vatPct, 30),
  };
}

export const cardChargesFor = (cfg: CardChargeSettings, who: "customers" | "agencies") => cfg.enabled && cfg[who];

// Card charge (in `currency`) to add to `amount` so that we net `amount` after
// Nomod's fee. The fixed AED part is converted with `inrPerAed` for INR amounts;
// without a rate (or for other currencies) only the percentage is covered.
// Rounded UP to the next paisa/fils so it never under-collects.
export function cardCharge(amount: number, currency: string, cfg: Pick<CardChargeSettings, "ratePct" | "fixedAed" | "vatPct">, inrPerAed: number | null): number {
  if (!(amount > 0)) return 0;
  const vat = 1 + cfg.vatPct / 100;
  const rate = (cfg.ratePct / 100) * vat;
  if (rate >= 1) return 0;
  const fixed = currency === "AED" ? cfg.fixedAed
    : currency === "INR" && inrPerAed && inrPerAed > 0 ? cfg.fixedAed * inrPerAed
    : 0;
  const gross = (amount + fixed * vat) / (1 - rate);
  const fee = Math.ceil((gross - amount) * 100 - 1e-6) / 100;
  return fee > 0 ? fee : 0;
}

// What the payer sees, e.g. "2.87% + AED 1.00 + 5% VAT".
export const cardChargeLabel = (cfg: Pick<CardChargeSettings, "ratePct" | "fixedAed" | "vatPct">) =>
  `${cfg.ratePct}%${cfg.fixedAed ? ` + AED ${cfg.fixedAed.toFixed(2)}` : ""}${cfg.vatPct ? ` + ${cfg.vatPct}% VAT` : ""}`;
