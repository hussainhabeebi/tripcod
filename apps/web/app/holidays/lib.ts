// Shared types and helpers for tripcod.com/holidays (API: /api/packages).

export const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.tripcod.com";
export const PACKAGE_CURRENCIES = ["INR", "AED", "USD"] as const;
export type PackageCurrency = (typeof PACKAGE_CURRENCIES)[number];
export const isPackageCurrency = (v: unknown): v is PackageCurrency => PACKAGE_CURRENCIES.includes(v as PackageCurrency);

export type RoomType = "SINGLE" | "TWIN" | "TRIPLE";
export type PackageType = "FIXED_DEPARTURE" | "FLEXIBLE" | "CUSTOM_QUOTE";

export interface PackageSummary {
  id: string; slug: string; type: PackageType; category: string;
  title: string; subtitle: string | null; destinations: string[]; countryCodes: string[];
  departureCity: string | null; nights: number; days: number; heroImage: string | null;
  highlights: string[]; featured: boolean; fromPrice: number | null; currency: string; priceBasis: string;
  rating: { avg: number; count: number } | null; nextDeparture: string | null;
}

export interface SearchResponse {
  total: number; page: number; pageSize: number; items: PackageSummary[];
  facets: { categories: string[]; destinations: string[] };
}

export interface Departure {
  id: string; startDate: string; endDate: string; seatsLeft: number;
  availability: "AVAILABLE" | "FEW_LEFT" | "SOLD_OUT" | "CLOSED"; priceAdjustmentPercent: number; note: string | null;
}
export interface CancellationTier { daysBefore: number; refundPercent: number }
export interface PackageDetail extends PackageSummary {
  overview: string | null; inclusions: string[]; exclusions: string[]; terms: string | null;
  cancellationPolicy: CancellationTier[]; gallery: string[]; mapPoints: { name: string; lat: number; lng: number }[];
  seoTitle: string | null; seoDescription: string | null; availableCurrencies: string[]; taxPercent: number;
  payment: { allowDeposit: boolean; depositType: "PERCENT" | "FIXED"; depositValue: number; balanceDueDays: number };
  booking: { bookable: boolean; minAdvanceDays: number; minPax: number; maxPax: number };
  itinerary: { day: number; title: string; description: string | null; meals: ("B" | "L" | "D")[]; hotelName: string | null; hotelStars: number | null; activities: string[]; image: string | null }[];
  departures: Departure[];
  prices: { currency: string; roomType: RoomType; adult: number; childWithBed: number; childNoBed: number; infant: number }[];
  addons: { id: string; name: string; description: string | null; pricing: "PER_PERSON" | "PER_BOOKING"; price: number | null }[];
  reviews: { id: string; authorName: string; rating: number; title: string | null; body: string; createdAt: string }[];
}

export interface RoomSelection { roomType: RoomType; adults: number; childrenWithBed: number; childrenNoBed: number; infants: number }
export interface QuoteLine { label: string; quantity: number; unitPrice: number; amount: number; kind: "BASE" | "ADDON" | "TAX" | "DISCOUNT" }
export interface Quote {
  currency: string; departureId: string | null; travelDate: string; returnDate: string; rooms: RoomSelection[];
  paxCount: number; travellerCounts: { adults: number; children: number; infants: number };
  lines: QuoteLine[]; subtotal: number; tax: number; total: number;
  paymentPlan: "FULL" | "DEPOSIT"; depositAmount: number; dueNow: number; balanceDueDate: string | null;
  cancellationPolicy: CancellationTier[];
}

export interface Traveller { type: "ADULT" | "CHILD" | "INFANT"; title?: string; firstName: string; lastName: string }
export interface Booking {
  id: string; reference: string; packageTitle: string; travelDate: string; returnDate: string;
  status: "HELD" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "EXPIRED";
  paymentStatus: "UNPAID" | "PARTIALLY_PAID" | "PAID" | "REFUND_PENDING" | "REFUNDED";
  paymentPlan: "FULL" | "DEPOSIT"; rooms: RoomSelection[]; paxCount: number;
  addons: { addonId: string; name: string; quantity: number; amount: number }[]; priceLines: QuoteLine[];
  currency: string; totalAmount: number; depositAmount: number; paidAmount: number; payableAmount: number;
  outstandingAmount: number; refundAmount: number; balanceDueDate: string | null;
  nextPayment: { kind: "FULL" | "DEPOSIT" | "BALANCE"; amount: number } | null;
  holdExpiresAt: string | null; contact: { name: string; email: string; phone: string };
  specialRequests: string | null; travellers?: Traveller[]; cancelReason: string | null; createdAt: string;
}

export class HolidayApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

export async function holidayApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}/api/packages${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "x-tenant-slug": "tripcod", ...(init.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({})) as { error?: string; code?: string };
  if (!res.ok) throw new HolidayApiError(friendlyError(data), res.status, data.code);
  return data as T;
}

function friendlyError(data: { error?: unknown; code?: string }): string {
  if (typeof data.error === "string" && data.error) return data.error;
  // zod-validator failures come back as { success: false, error: { issues } }
  const issues = (data.error as { issues?: { message?: string; path?: (string | number)[] }[] } | undefined)?.issues;
  if (issues?.length) return `Please check: ${issues[0].path?.join(" ") ?? ""} ${issues[0].message ?? ""}`.trim();
  return "Something went wrong. Please try again.";
}

export function formatMoney(amount: number | null | undefined, currency: string, compact = false) {
  if (amount == null) return "";
  const decimals = compact || Number.isInteger(amount) ? 0 : 2;
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(amount);
  } catch { return `${currency} ${amount.toFixed(decimals)}`; }
}

export function formatDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" });
}

export function addDaysIso(days: number) {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}

export const titleCase = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export const ROOM_LABEL: Record<RoomType, string> = { SINGLE: "Single room", TWIN: "Twin / double room", TRIPLE: "Triple room" };
export const ROOM_BEDS: Record<RoomType, number> = { SINGLE: 1, TWIN: 2, TRIPLE: 3 };
export const MEAL_LABEL = { B: "Breakfast", L: "Lunch", D: "Dinner" } as const;

// Same rules as the server's buildQuote: beds = adults + children with bed.
export function roomProblem(r: RoomSelection): string | null {
  if (r.adults < 1) return "Each room needs at least one adult.";
  const need = ROOM_BEDS[r.roomType];
  if (r.adults + r.childrenWithBed !== need) {
    return `A ${ROOM_LABEL[r.roomType].toLowerCase()} sleeps ${need} in beds (adults + children with bed).`;
  }
  if (r.childrenNoBed > 2) return "At most 2 children without bed per room.";
  if (r.infants > 2) return "At most 2 infants per room.";
  return null;
}

export function defaultRoom(type: RoomType = "TWIN"): RoomSelection {
  return { roomType: type, adults: ROOM_BEDS[type], childrenWithBed: 0, childrenNoBed: 0, infants: 0 };
}

export function availabilityLabel(d: Departure) {
  if (d.availability === "SOLD_OUT") return "Sold out";
  if (d.availability === "CLOSED") return "Closed";
  if (d.availability === "FEW_LEFT") return `${d.seatsLeft} left`;
  return "Available";
}

// Client only: the saved display currency, narrowed to the package currencies.
export function readPackageCurrency(): PackageCurrency {
  try {
    const m = document.cookie.match(/(?:^|;\s*)fp_cur=([^;]+)/);
    const v = m?.[1] ?? localStorage.getItem("pref_currency");
    if (isPackageCurrency(v)) return v;
  } catch {}
  return "INR";
}

export const accessTokenKey = (reference: string) => `tripcod_holiday_${reference}`;
