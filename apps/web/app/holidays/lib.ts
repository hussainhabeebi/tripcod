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
  reviews: { id: string; authorName: string; rating: number; title: string | null; body: string; createdAt: string; verified?: boolean }[];
  taxMode?: "NONE" | "GST_INDIA" | "VAT_UAE"; tcsApplicable?: boolean; tcsPercent?: number;
  hotelTiers?: HotelTierOption[];
  visa?: { rules: { nationalities: string[]; requirement: string; note?: string; includedInPackage?: boolean }[]; defaultNote: string | null };
  offers?: string[];
  aiReviewSummary?: { text: string; pros: string[]; cons: string[]; updatedAt: string; reviewCount: number } | null;
}
export interface HotelTierOption { code: string; name: string; description: string | null; supplementPerPerson: number }

export interface RoomSelection { roomType: RoomType; adults: number; childrenWithBed: number; childrenNoBed: number; infants: number }
export interface QuoteLine { label: string; quantity: number; unitPrice: number; amount: number; kind: "BASE" | "ADDON" | "UPGRADE" | "TAX" | "DISCOUNT" | "ADJUSTMENT" }
export interface Quote {
  currency: string; departureId: string | null; travelDate: string; returnDate: string; rooms: RoomSelection[];
  paxCount: number; travellerCounts: { adults: number; children: number; infants: number };
  lines: QuoteLine[]; subtotal: number; tax: number; total: number;
  paymentPlan: "FULL" | "DEPOSIT"; depositAmount: number; dueNow: number; balanceDueDate: string | null;
  cancellationPolicy: CancellationTier[];
  discountAmount?: number; promoCode?: string | null; hotelTier?: string | null; tcsAmount?: number; appliedRules?: string[];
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
  promoCode?: string | null; discountAmount?: number; hotelTier?: string | null; tcsAmount?: number; nationality?: string | null;
  departureId?: string | null; cancelledAt?: string | null;
  dateChangeRequest?: { travelDate: string; departureId: string | null; reason: string | null; requestedAt: string } | null;
}

// What the customer may do with their booking now (from the API).
export interface BookingActions {
  canCancel: boolean; cancellation: { refundPercent: number; refundAmount: number } | null;
  canRequestDateChange: boolean; dateChangeRequest: Booking["dateChangeRequest"] | null; canRemove: boolean;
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

// ── International / AI helpers ───────────────────────────────────────────────

export const LANGS = [
  { code: "en", label: "English" }, { code: "ar", label: "العربية" }, { code: "ml", label: "മലയാളം" },
  { code: "hi", label: "हिन्दी" }, { code: "ru", label: "Русский" }, { code: "fr", label: "Français" },
] as const;
export type Lang = (typeof LANGS)[number]["code"];
export const isLang = (v: unknown): v is Lang => LANGS.some((l) => l.code === v);
export const langDir = (lang: string | null | undefined) => (lang === "ar" ? "rtl" : "ltr");
/** Adds ?lang= to a holidays URL unless English. */
export function withLang(href: string, lang: string | null | undefined) {
  if (!lang || lang === "en") return href;
  return `${href}${href.includes("?") ? "&" : "?"}lang=${lang}`;
}

/** A short anonymous id for this browser tab (funnel events, chat). */
export function sessionId(): string {
  try {
    let id = sessionStorage.getItem("tripcod_hol_sid");
    if (!id) { id = `s-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`; sessionStorage.setItem("tripcod_hol_sid", id); }
    return id;
  } catch { return "s-anonymous00"; }
}

const REF_KEY = "tripcod_hol_ref";
/** Saves ?ref=CODE for 30 days (affiliate links). */
export function captureAffiliate(search: string) {
  try {
    const ref = new URLSearchParams(search).get("ref")?.trim().toUpperCase();
    if (ref && /^[A-Z0-9_-]{2,40}$/.test(ref)) localStorage.setItem(REF_KEY, JSON.stringify({ code: ref, at: Date.now() }));
  } catch {}
}
export function affiliateCode(): string | undefined {
  try {
    const raw = localStorage.getItem(REF_KEY);
    if (!raw) return undefined;
    const v = JSON.parse(raw) as { code: string; at: number };
    if (Date.now() - v.at > 30 * 86_400_000) { localStorage.removeItem(REF_KEY); return undefined; }
    return v.code;
  } catch { return undefined; }
}

/** Funnel event (no personal data). Never throws. */
export function trackEvent(type: "VIEW" | "QUOTE" | "BOOK_START" | "ENQUIRY", slug?: string) {
  try {
    const body = JSON.stringify({ type, ...(slug ? { slug } : {}), sessionId: sessionId(), ...(affiliateCode() ? { ref: affiliateCode() } : {}) });
    void fetch(`${API}/api/packages/ops/events`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", "x-tenant-slug": "tripcod" }, body }).catch(() => {});
  } catch {}
}

/** Conversion pixels (Meta / Google), loaded by <Trackers /> when configured. */
type PixelEvent = "ViewContent" | "InitiateCheckout" | "Purchase";
export function trackConversion(event: PixelEvent, data: { value?: number; currency?: string; id?: string; name?: string } = {}) {
  try {
    const w = window as unknown as { fbq?: (...a: unknown[]) => void; gtag?: (...a: unknown[]) => void };
    w.fbq?.("track", event, { value: data.value, currency: data.currency, content_ids: data.id ? [data.id] : undefined, content_name: data.name, content_type: "product" });
    const ga = event === "ViewContent" ? "view_item" : event === "InitiateCheckout" ? "begin_checkout" : "purchase";
    w.gtag?.("event", ga, { value: data.value, currency: data.currency, items: data.id ? [{ item_id: data.id, item_name: data.name }] : undefined });
  } catch {}
}

const RECENT_KEY = "tripcod_hol_recent";
export function rememberViewed(slug: string) {
  try {
    const list = (JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[]).filter((s) => s !== slug);
    localStorage.setItem(RECENT_KEY, JSON.stringify([slug, ...list].slice(0, 10)));
  } catch {}
}
export function recentlyViewed(): string[] {
  try { return (JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[]).filter((s) => /^[\w-]{1,100}$/.test(s)); } catch { return []; }
}

/** Cloudflare Image Resizing (when enabled on the zone): resized, modern-format images. */
export function imageUrl(src: string | null | undefined, width: number): string {
  if (!src) return "";
  if (process.env.NEXT_PUBLIC_IMAGE_RESIZING !== "1" || src.startsWith("data:") || src.includes("/cdn-cgi/image/")) return src;
  return `/cdn-cgi/image/width=${width},quality=80,format=auto/${src}`;
}

export function docsUrl(reference: string, kind: "voucher" | "invoice" | "itinerary", token: string) {
  return `/holidays/booking/${encodeURIComponent(reference)}/docs/${kind}?t=${encodeURIComponent(token)}`;
}

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

export const NATIONALITIES: [string, string][] = [
  ["IN", "India"], ["AE", "United Arab Emirates"], ["SA", "Saudi Arabia"], ["QA", "Qatar"], ["KW", "Kuwait"], ["OM", "Oman"], ["BH", "Bahrain"],
  ["PK", "Pakistan"], ["BD", "Bangladesh"], ["LK", "Sri Lanka"], ["NP", "Nepal"], ["PH", "Philippines"], ["EG", "Egypt"], ["JO", "Jordan"],
  ["LB", "Lebanon"], ["GB", "United Kingdom"], ["US", "United States"], ["CA", "Canada"], ["AU", "Australia"], ["DE", "Germany"], ["FR", "France"],
  ["IT", "Italy"], ["ES", "Spain"], ["NL", "Netherlands"], ["RU", "Russia"], ["CN", "China"], ["JP", "Japan"], ["SG", "Singapore"], ["MY", "Malaysia"],
  ["ID", "Indonesia"], ["TR", "Türkiye"], ["ZA", "South Africa"], ["NG", "Nigeria"], ["KE", "Kenya"],
];

/** URL slug for a destination landing page (/holidays/destination/<slug>). */
export const destinationSlug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-");
export const destinationFromSlug = (slug: string) => decodeURIComponent(slug).replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Canonical + hreflang alternates for a holidays page (languages via ?lang=). */
export function holidayAlternates(path: string, lang: string) {
  const base = `https://tripcod.com${path}`;
  return {
    canonical: lang === "en" ? base : `${base}?lang=${lang}`,
    languages: { ...Object.fromEntries(LANGS.map((l) => [l.code, l.code === "en" ? base : `${base}?lang=${l.code}`])), "x-default": base },
  };
}
