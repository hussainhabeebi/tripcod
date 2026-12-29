// Types and helpers for the agency portal's holiday packages (API: /api/agent/packages).

export type RoomType = "SINGLE" | "TWIN" | "TRIPLE";
export interface Room { roomType: RoomType; adults: number; childrenWithBed: number; childrenNoBed: number; infants: number }

export interface PackageSummary {
  id: string; slug: string; type: "FIXED_DEPARTURE" | "FLEXIBLE" | "CUSTOM_QUOTE"; category: string;
  title: string; subtitle: string | null; destinations: string[]; departureCity: string | null;
  nights: number; days: number; heroImage: string | null; highlights: string[]; featured: boolean;
  fromPrice: number | null; currency: string; nextDeparture: string | null;
  agentCommissionPercent: number; netFromPrice: number | null;
}

export interface Departure { id: string; startDate: string; endDate: string; seatsLeft: number; availability: "AVAILABLE" | "FEW_LEFT" | "SOLD_OUT" | "CLOSED"; priceAdjustmentPercent: number; note: string | null }

export interface PackageDetail extends Omit<PackageSummary, "netFromPrice"> {
  overview: string | null; inclusions: string[]; exclusions: string[]; terms: string | null;
  cancellationPolicy: { daysBefore: number; refundPercent: number }[]; gallery: string[];
  availableCurrencies: string[]; taxPercent: number;
  payment: { allowDeposit: boolean; depositType: "PERCENT" | "FIXED"; depositValue: number; balanceDueDays: number };
  booking: { bookable: boolean; minAdvanceDays: number; minPax: number; maxPax: number };
  itinerary: { day: number; title: string; description: string | null; meals: string[]; hotelName: string | null; hotelStars: number | null; activities: string[] }[];
  departures: Departure[];
  prices: { currency: string; roomType: RoomType; adult: number; childWithBed: number; childNoBed: number; infant: number }[];
  addons: { id: string; name: string; description: string | null; pricing: "PER_PERSON" | "PER_BOOKING"; price: number | null }[];
  hotelTiers?: { code: string; name: string; description: string | null; supplementPerPerson: number }[];
  offers?: string[];
}

export interface QuoteLine { label: string; quantity: number; unitPrice: number; amount: number; kind: string }
export interface Quote {
  currency: string; travelDate: string; returnDate: string; paxCount: number;
  travellerCounts: { adults: number; children: number; infants: number };
  lines: QuoteLine[]; subtotal: number; tax: number; total: number;
  paymentPlan: "FULL" | "DEPOSIT"; depositAmount: number; dueNow: number; balanceDueDate: string | null;
  agentCommission: number; agentNetAmount: number;
  discountAmount?: number; promoCode?: string | null; hotelTier?: string | null; tcsAmount?: number; appliedRules?: string[];
}

export interface Traveller { type: "ADULT" | "CHILD" | "INFANT"; title?: string; firstName: string; lastName: string }

export interface PackageBooking {
  id: string; reference: string; packageId: string; packageTitle: string; travelDate: string; returnDate: string;
  status: string; paymentStatus: string; paymentPlan: string; rooms: Room[]; paxCount: number;
  addons: { name: string; quantity: number; amount: number }[]; priceLines: QuoteLine[];
  currency: string; totalAmount: number; depositAmount: number; paidAmount: number; agentCommission: number;
  payableAmount: number; outstandingAmount: number; refundAmount: number; balanceDueDate: string | null;
  nextPayment: { kind: "FULL" | "DEPOSIT" | "BALANCE"; amount: number } | null;
  holdExpiresAt: string | null; contact: { name: string; email: string; phone: string }; specialRequests: string | null;
  travellers?: Traveller[]; cancelReason: string | null; createdAt: string;
  promoCode?: string | null; discountAmount?: number; hotelTier?: string | null; tcsAmount?: number;
}

export interface PaymentLink { paymentId: string; paymentUrl: string; amount: number; currency: string; kind: string }
export interface WalletPayment { paid: number; kind: string; walletBalance: number }

export const PKG_STATUS: Record<string, { label: string; cls: string }> = {
  HELD: { label: "On hold", cls: "b-amber" }, CONFIRMED: { label: "Confirmed", cls: "b-green" }, COMPLETED: { label: "Completed", cls: "b-blue" },
  CANCELLED: { label: "Cancelled", cls: "b-grey" }, EXPIRED: { label: "Expired", cls: "b-grey" },
  UNPAID: { label: "Unpaid", cls: "b-amber" }, PARTIALLY_PAID: { label: "Part paid", cls: "b-blue" }, PAID: { label: "Paid", cls: "b-green" },
  REFUND_PENDING: { label: "Refund pending", cls: "b-purple" }, REFUNDED: { label: "Refunded", cls: "b-grey" },
};

export const TYPE_LABEL: Record<string, string> = { FIXED_DEPARTURE: "Fixed departure", FLEXIBLE: "Any date", CUSTOM_QUOTE: "On request" };
export const ROOM_LABEL: Record<RoomType, string> = { SINGLE: "Single", TWIN: "Twin sharing", TRIPLE: "Triple sharing" };
export const ROOM_BEDS: Record<RoomType, number> = { SINGLE: 1, TWIN: 2, TRIPLE: 3 };
export const title = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
export const fmtDay = (iso?: string | null) => iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
