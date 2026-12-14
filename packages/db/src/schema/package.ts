// Tour / holiday packages: catalogue, itinerary, departures (seat inventory),
// per-currency pricing, add-ons, bookings, payments, enquiries and reviews.
// Migration: drizzle/migrations/0013_tour_packages.sql (idempotent).

import {
  pgTable, text, integer, boolean, decimal, timestamp, jsonb, date, index, uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { tenants } from "./tenant.js";
import { agents } from "./agent.js";
import { users } from "./user.js";
import { currencyEnum } from "./enums.js";

export type PackageStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";
export type PackageType = "FIXED_DEPARTURE" | "FLEXIBLE" | "CUSTOM_QUOTE";
export type RoomType = "SINGLE" | "TWIN" | "TRIPLE";
export type PackageBookingStatus =
  | "HELD"            // seats held, waiting for payment
  | "CONFIRMED"       // deposit or full amount received
  | "COMPLETED"       // trip finished
  | "CANCELLED"
  | "EXPIRED";        // hold ran out before payment
export interface PackageDateChangeRequest { travelDate: string; departureId: string | null; reason: string | null; requestedAt: string }
export type PackagePaymentStatus = "UNPAID" | "PARTIALLY_PAID" | "PAID" | "REFUND_PENDING" | "REFUNDED";
export type PackageBookingChannel = "B2C_WEB" | "B2B_PORTAL" | "PARTNER_API" | "OFFLINE";

export interface CancellationTier { daysBefore: number; refundPercent: number }   // "30+ days before: 90%"
export interface PackageTranslation {
  title?: string; subtitle?: string; overview?: string;
  highlights?: string[]; inclusions?: string[]; exclusions?: string[];
}
export interface PackageRoomSelection { roomType: RoomType; adults: number; childrenWithBed: number; childrenNoBed: number; infants: number }
export interface PackageTraveller {
  type: "ADULT" | "CHILD" | "INFANT"; title?: string; firstName: string; lastName: string;
  dob?: string; gender?: "M" | "F"; nationality?: string; passportNumber?: string; passportExpiry?: string;
}
export interface PackageQuoteLine { label: string; quantity: number; unitPrice: number; amount: number; kind: "BASE" | "ADDON" | "UPGRADE" | "TAX" | "DISCOUNT" | "ADJUSTMENT" }
export type PricingRule =
  | { type: "EARLY_BIRD"; minDaysBefore: number; percent: number }    // percent < 0 = discount
  | { type: "LAST_MINUTE"; maxDaysBefore: number; percent: number }
  | { type: "LOW_SEATS"; maxSeatsLeft: number; percent: number }      // usually > 0 (surge)
  | { type: "GROUP"; minPax: number; percent: number };
export interface HotelTier { code: string; name: string; description?: string; supplements: Partial<Record<"INR" | "AED" | "USD", number>> }   // per person
export interface PackageCosts { perPerson?: number; perBooking?: number }
export interface VisaRule { nationalities: string[]; requirement: "VISA_FREE" | "VISA_ON_ARRIVAL" | "E_VISA" | "VISA_REQUIRED"; note?: string; includedInPackage?: boolean }
export interface AiReviewSummary { text: string; pros: string[]; cons: string[]; updatedAt: string; reviewCount: number }

export const tourPackages = pgTable("tour_packages", {
  id:        text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:  text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  slug:      text("slug").notNull(),
  status:    text("status").$type<PackageStatus>().notNull().default("DRAFT"),
  type:      text("type").$type<PackageType>().notNull().default("FIXED_DEPARTURE"),

  title:      text("title").notNull(),
  subtitle:   text("subtitle"),
  category:   text("category").notNull().default("HOLIDAY"),   // HONEYMOON | FAMILY | UMRAH | ADVENTURE | VISA_CHANGE | GROUP | HOLIDAY …
  destinations: jsonb("destinations").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  countryCodes: jsonb("country_codes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  departureCity: text("departure_city"),
  nights:     integer("nights").notNull().default(1),
  days:       integer("days").notNull().default(2),

  overview:   text("overview"),
  highlights: jsonb("highlights").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  inclusions: jsonb("inclusions").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  exclusions: jsonb("exclusions").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  terms:      text("terms"),
  cancellationPolicy: jsonb("cancellation_policy").$type<CancellationTier[]>().notNull().default(sql`'[]'::jsonb`),

  heroImage:  text("hero_image"),
  gallery:    jsonb("gallery").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  mapPoints:  jsonb("map_points").$type<{ name: string; lat: number; lng: number }[]>().notNull().default(sql`'[]'::jsonb`),

  baseCurrency: currencyEnum("base_currency").notNull().default("INR"),
  fromPrice:    decimal("from_price", { precision: 14, scale: 2 }),   // cached lowest adult twin price, for listings
  taxPercent:   decimal("tax_percent", { precision: 5, scale: 2 }).notNull().default("0"),

  allowDeposit:     boolean("allow_deposit").notNull().default(false),
  depositType:      text("deposit_type").$type<"PERCENT" | "FIXED">().notNull().default("PERCENT"),
  depositValue:     decimal("deposit_value", { precision: 14, scale: 2 }).notNull().default("0"),
  balanceDueDays:   integer("balance_due_days").notNull().default(30),   // balance due N days before travel
  minAdvanceDays:   integer("min_advance_days").notNull().default(3),    // FLEXIBLE: earliest bookable date
  minPax:           integer("min_pax").notNull().default(1),
  maxPax:           integer("max_pax").notNull().default(20),

  agentCommissionPercent: decimal("agent_commission_percent", { precision: 5, scale: 2 }).notNull().default("0"),
  b2cVisible:   boolean("b2c_visible").notNull().default(true),
  b2bVisible:   boolean("b2b_visible").notNull().default(true),
  apiVisible:   boolean("api_visible").notNull().default(true),
  featured:     boolean("featured").notNull().default(false),
  sortOrder:    integer("sort_order").notNull().default(0),

  seoTitle:       text("seo_title"),
  seoDescription: text("seo_description"),
  translations:   jsonb("translations").$type<Record<string, PackageTranslation>>().notNull().default(sql`'{}'::jsonb`),

  // Selling rules
  pricingRules:  jsonb("pricing_rules").$type<PricingRule[]>().notNull().default(sql`'[]'::jsonb`),
  hotelTiers:    jsonb("hotel_tiers").$type<HotelTier[]>().notNull().default(sql`'[]'::jsonb`),
  costs:         jsonb("costs").$type<Partial<Record<"INR" | "AED" | "USD", PackageCosts>>>().notNull().default(sql`'{}'::jsonb`),   // supplier cost, for margin
  taxMode:       text("tax_mode").$type<"NONE" | "GST_INDIA" | "VAT_UAE">().notNull().default("NONE"),
  tcsApplicable: boolean("tcs_applicable").notNull().default(false),   // India: TCS on overseas tour packages (INR bookings)
  tcsPercent:    decimal("tcs_percent", { precision: 5, scale: 2 }).notNull().default("5"),
  visaRules:     jsonb("visa_rules").$type<VisaRule[]>().notNull().default(sql`'[]'::jsonb`),
  visaDefaultNote: text("visa_default_note"),
  minGroupSize:  integer("min_group_size").notNull().default(0),        // staff alert when a departure is below this
  alertDaysBefore: integer("alert_days_before").notNull().default(21),

  // Cloudflare AI
  aiReviewSummary: jsonb("ai_review_summary").$type<AiReviewSummary | null>(),
  embedding:       jsonb("embedding").$type<number[] | null>(),
  embeddingUpdatedAt: timestamp("embedding_updated_at", { withTimezone: true }),

  viewCount:    integer("view_count").notNull().default(0),
  createdById:  text("created_by_id").references(() => users.id),
  publishedAt:  timestamp("published_at", { withTimezone: true }),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt:    timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  slugIdx:   uniqueIndex("tour_packages_tenant_slug_idx").on(t.tenantId, t.slug),
  statusIdx: index("tour_packages_status_idx").on(t.tenantId, t.status),
}));

export const packageItineraryDays = pgTable("package_itinerary_days", {
  id:         text("id").primaryKey().default(sql`gen_random_uuid()`),
  packageId:  text("package_id").notNull().references(() => tourPackages.id, { onDelete: "cascade" }),
  dayNumber:  integer("day_number").notNull(),
  title:      text("title").notNull(),
  description: text("description"),
  meals:      jsonb("meals").$type<("B" | "L" | "D")[]>().notNull().default(sql`'[]'::jsonb`),
  hotelName:  text("hotel_name"),
  hotelStars: integer("hotel_stars"),
  activities: jsonb("activities").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  image:      text("image"),
}, (t) => ({
  pkgIdx: index("package_itinerary_days_pkg_idx").on(t.packageId, t.dayNumber),
}));

export const packageDepartures = pgTable("package_departures", {
  id:         text("id").primaryKey().default(sql`gen_random_uuid()`),
  packageId:  text("package_id").notNull().references(() => tourPackages.id, { onDelete: "cascade" }),
  startDate:  date("start_date").notNull(),
  endDate:    date("end_date").notNull(),
  seatsTotal: integer("seats_total").notNull().default(20),
  seatsSold:  integer("seats_sold").notNull().default(0),
  seatsHeld:  integer("seats_held").notNull().default(0),
  status:     text("status").$type<"OPEN" | "CLOSED" | "CANCELLED">().notNull().default("OPEN"),
  priceAdjustmentPercent: decimal("price_adjustment_percent", { precision: 6, scale: 2 }).notNull().default("0"),  // +/- % on the package price for this date (peak / off-peak)
  note:       text("note"),
  createdAt:  timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pkgDateIdx: uniqueIndex("package_departures_pkg_date_idx").on(t.packageId, t.startDate),
}));

// Per-person prices for one currency and room type.
export const packagePrices = pgTable("package_prices", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  packageId:   text("package_id").notNull().references(() => tourPackages.id, { onDelete: "cascade" }),
  currency:    currencyEnum("currency").notNull(),
  roomType:    text("room_type").$type<RoomType>().notNull(),
  adultPrice:        decimal("adult_price",          { precision: 14, scale: 2 }).notNull(),
  childWithBedPrice: decimal("child_with_bed_price", { precision: 14, scale: 2 }).notNull().default("0"),
  childNoBedPrice:   decimal("child_no_bed_price",   { precision: 14, scale: 2 }).notNull().default("0"),
  infantPrice:       decimal("infant_price",         { precision: 14, scale: 2 }).notNull().default("0"),
}, (t) => ({
  uniq: uniqueIndex("package_prices_pkg_cur_room_idx").on(t.packageId, t.currency, t.roomType),
}));

export const packageAddons = pgTable("package_addons", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  packageId:   text("package_id").notNull().references(() => tourPackages.id, { onDelete: "cascade" }),
  name:        text("name").notNull(),
  description: text("description"),
  pricing:     text("pricing").$type<"PER_PERSON" | "PER_BOOKING">().notNull().default("PER_PERSON"),
  prices:      jsonb("prices").$type<Partial<Record<"INR" | "AED" | "USD", number>>>().notNull().default(sql`'{}'::jsonb`),
  isActive:    boolean("is_active").notNull().default(true),
  sortOrder:   integer("sort_order").notNull().default(0),
});

export const packageBookings = pgTable("package_bookings", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:    text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  reference:   text("reference").notNull(),                     // TCP-XXXXXX, shown to customers
  packageId:   text("package_id").notNull().references(() => tourPackages.id),
  departureId: text("departure_id").references(() => packageDepartures.id),
  packageTitle: text("package_title").notNull(),               // snapshot
  travelDate:  date("travel_date").notNull(),
  returnDate:  date("return_date").notNull(),

  channel:     text("channel").$type<PackageBookingChannel>().notNull().default("B2C_WEB"),
  agentId:     text("agent_id").references(() => agents.id),
  userId:      text("user_id").references(() => users.id),
  partnerApiKeyId:   text("partner_api_key_id"),
  externalReference: text("external_reference"),

  status:        text("status").$type<PackageBookingStatus>().notNull().default("HELD"),
  paymentStatus: text("payment_status").$type<PackagePaymentStatus>().notNull().default("UNPAID"),
  paymentPlan:   text("payment_plan").$type<"FULL" | "DEPOSIT">().notNull().default("FULL"),

  rooms:       jsonb("rooms").$type<PackageRoomSelection[]>().notNull(),
  paxCount:    integer("pax_count").notNull(),                 // seats used (adults + children; infants excluded)
  travellers:  jsonb("travellers").$type<PackageTraveller[]>().notNull().default(sql`'[]'::jsonb`),
  addons:      jsonb("addons").$type<{ addonId: string; name: string; quantity: number; amount: number }[]>().notNull().default(sql`'[]'::jsonb`),
  priceLines:  jsonb("price_lines").$type<PackageQuoteLine[]>().notNull().default(sql`'[]'::jsonb`),

  currency:       currencyEnum("currency").notNull(),
  totalAmount:    decimal("total_amount",    { precision: 14, scale: 2 }).notNull(),
  depositAmount:  decimal("deposit_amount",  { precision: 14, scale: 2 }).notNull().default("0"),
  paidAmount:     decimal("paid_amount",     { precision: 14, scale: 2 }).notNull().default("0"),
  agentCommission: decimal("agent_commission", { precision: 14, scale: 2 }).notNull().default("0"),
  refundAmount:   decimal("refund_amount",   { precision: 14, scale: 2 }).notNull().default("0"),
  balanceDueDate: date("balance_due_date"),
  lastReminderAt: timestamp("last_reminder_at", { withTimezone: true }),

  contactName:  text("contact_name").notNull(),
  contactEmail: text("contact_email").notNull(),
  contactPhone: text("contact_phone").notNull(),
  specialRequests: text("special_requests"),
  internalNotes:   text("internal_notes"),

  seatsHeld:     integer("seats_held").notNull().default(0),   // seats this booking holds on the departure
  holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
  returnUrl:     text("return_url"),                           // partner redirect after payment
  cancelUrl:     text("cancel_url"),
  accessToken:   text("access_token").notNull(),               // lets the customer open their booking page without login

  promoCode:      text("promo_code"),
  discountAmount: decimal("discount_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  hotelTier:      text("hotel_tier"),
  costAmount:     decimal("cost_amount", { precision: 14, scale: 2 }).notNull().default("0"),    // supplier cost snapshot
  tcsAmount:      decimal("tcs_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  affiliateCode:  text("affiliate_code"),
  nationality:    text("nationality"),
  marketingOptIn: boolean("marketing_opt_in").notNull().default(false),
  consentAt:      timestamp("consent_at", { withTimezone: true }),
  documentsSentAt:      timestamp("documents_sent_at", { withTimezone: true }),
  tripReminderSentAt:   timestamp("trip_reminder_sent_at", { withTimezone: true }),
  reviewRequestSentAt:  timestamp("review_request_sent_at", { withTimezone: true }),
  abandonedEmailSentAt: timestamp("abandoned_email_sent_at", { withTimezone: true }),
  cashbackCreditedAt:   timestamp("cashback_credited_at", { withTimezone: true }),
  anonymizedAt:         timestamp("anonymized_at", { withTimezone: true }),

  // Customer asked to move the trip; the team approves or declines (migration 0015).
  dateChangeRequest: jsonb("date_change_request").$type<PackageDateChangeRequest | null>(),
  customerHiddenAt:  timestamp("customer_hidden_at", { withTimezone: true }),   // removed from the customer's My Trips

  cancelledAt:   timestamp("cancelled_at", { withTimezone: true }),
  cancelReason:  text("cancel_reason"),
  confirmedAt:   timestamp("confirmed_at", { withTimezone: true }),
  createdAt:     timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt:     timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  refIdx:     uniqueIndex("package_bookings_reference_idx").on(t.reference),
  tenantIdx:  index("package_bookings_tenant_idx").on(t.tenantId, t.createdAt),
  extRefIdx:  index("package_bookings_ext_ref_idx").on(t.partnerApiKeyId, t.externalReference),
  depIdx:     index("package_bookings_departure_idx").on(t.departureId, t.status),
}));

export const packagePayments = pgTable("package_payments", {
  id:               text("id").primaryKey().default(sql`gen_random_uuid()`),
  packageBookingId: text("package_booking_id").notNull().references(() => packageBookings.id, { onDelete: "cascade" }),
  gateway:          text("gateway").$type<"NOMOD" | "AGENT_WALLET" | "MANUAL">().notNull(),
  kind:             text("kind").$type<"FULL" | "DEPOSIT" | "BALANCE" | "REFUND">().notNull(),
  gatewayOrderId:   text("gateway_order_id"),     // Nomod link id
  gatewayPaymentId: text("gateway_payment_id"),   // Nomod charge id
  paymentUrl:       text("payment_url"),
  amount:           decimal("amount", { precision: 14, scale: 2 }).notNull(),
  currency:         currencyEnum("currency").notNull(),
  status:           text("status").$type<"PENDING" | "SUCCESS" | "FAILED" | "REFUNDED">().notNull().default("PENDING"),
  note:             text("note"),
  performedById:    text("performed_by_id"),
  createdAt:        timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt:        timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orderIdx:   index("package_payments_order_idx").on(t.gatewayOrderId),
  bookingIdx: index("package_payments_booking_idx").on(t.packageBookingId),
}));

export const packageEnquiries = pgTable("package_enquiries", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:    text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  packageId:   text("package_id").references(() => tourPackages.id, { onDelete: "set null" }),
  name:        text("name").notNull(),
  email:       text("email").notNull(),
  phone:       text("phone").notNull(),
  travelMonth: text("travel_month"),
  adults:      integer("adults").notNull().default(2),
  children:    integer("children").notNull().default(0),
  budget:      text("budget"),
  message:     text("message"),
  source:      text("source").notNull().default("WEB"),    // WEB | PORTAL | PARTNER_API
  status:      text("status").$type<"NEW" | "CONTACTED" | "QUOTED" | "WON" | "LOST">().notNull().default("NEW"),
  assignedToId: text("assigned_to_id").references(() => users.id),
  notes:       text("notes"),
  aiScore:      integer("ai_score"),                 // 0–100 lead score
  aiBudgetBand: text("ai_budget_band"),             // LOW | MID | HIGH | LUXURY
  aiSummary:    text("ai_summary"),
  aiReplyDraft: text("ai_reply_draft"),
  aiTags:       jsonb("ai_tags").$type<string[]>(),
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt:   timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("package_enquiries_tenant_idx").on(t.tenantId, t.createdAt),
}));

export const packageReviews = pgTable("package_reviews", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:    text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  packageId:   text("package_id").notNull().references(() => tourPackages.id, { onDelete: "cascade" }),
  packageBookingId: text("package_booking_id").references(() => packageBookings.id, { onDelete: "set null" }),
  authorName:  text("author_name").notNull(),
  rating:      integer("rating").notNull(),
  title:       text("title"),
  body:        text("body").notNull(),
  status:      text("status").$type<"PENDING" | "APPROVED" | "REJECTED">().notNull().default("PENDING"),
  verified:    boolean("verified").notNull().default(false),    // written by a customer with a booking
  sentiment:   text("sentiment").$type<"POSITIVE" | "NEUTRAL" | "NEGATIVE" | null>(),
  flagged:     boolean("flagged").notNull().default(false),     // needs staff attention
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pkgIdx: index("package_reviews_pkg_idx").on(t.packageId, t.status),
}));

export const packagePromoCodes = pgTable("package_promo_codes", {
  id:           text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:     text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  code:         text("code").notNull(),                       // stored upper-case
  description:  text("description"),
  discountType: text("discount_type").$type<"PERCENT" | "FIXED">().notNull().default("PERCENT"),
  value:        decimal("value", { precision: 14, scale: 2 }).notNull(),
  currency:     currencyEnum("currency"),                     // FIXED codes only
  minPax:       integer("min_pax").notNull().default(1),
  minAmount:    decimal("min_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  packageIds:   jsonb("package_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),   // empty = every package
  validFrom:    date("valid_from"),
  validTo:      date("valid_to"),
  maxUses:      integer("max_uses"),
  usedCount:    integer("used_count").notNull().default(0),
  isActive:     boolean("is_active").notNull().default(true),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  codeIdx: uniqueIndex("package_promo_codes_tenant_code_idx").on(t.tenantId, t.code),
}));

export const packageWaitlist = pgTable("package_waitlist", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:    text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  packageId:   text("package_id").notNull().references(() => tourPackages.id, { onDelete: "cascade" }),
  departureId: text("departure_id").references(() => packageDepartures.id, { onDelete: "cascade" }),
  name:        text("name").notNull(),
  email:       text("email").notNull(),
  phone:       text("phone"),
  pax:         integer("pax").notNull().default(1),
  status:      text("status").$type<"WAITING" | "NOTIFIED" | "CONVERTED" | "CANCELLED">().notNull().default("WAITING"),
  notifiedAt:  timestamp("notified_at", { withTimezone: true }),
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  depIdx: index("package_waitlist_departure_idx").on(t.departureId, t.status, t.createdAt),
}));

export const packageAffiliates = pgTable("package_affiliates", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:    text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  code:        text("code").notNull(),                        // stored upper-case, used as ?ref=CODE
  name:        text("name").notNull(),
  email:       text("email"),
  commissionPercent: decimal("commission_percent", { precision: 5, scale: 2 }).notNull().default("0"),
  isActive:    boolean("is_active").notNull().default(true),
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  codeIdx: uniqueIndex("package_affiliates_tenant_code_idx").on(t.tenantId, t.code),
}));

// Funnel events for reports (views, quotes, bookings, chat). Kept small: no personal data.
export const packageEvents = pgTable("package_events", {
  id:          text("id").primaryKey().default(sql`gen_random_uuid()`),
  tenantId:    text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  packageId:   text("package_id"),
  type:        text("type").$type<"VIEW" | "QUOTE" | "BOOK_START" | "BOOKED" | "ENQUIRY" | "CHAT" | "SEARCH" | "AI_SEARCH">().notNull(),
  sessionId:   text("session_id"),
  affiliateCode: text("affiliate_code"),
  meta:        jsonb("meta").$type<Record<string, unknown>>(),
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenantIdx: index("package_events_tenant_idx").on(t.tenantId, t.createdAt),
  pkgIdx:    index("package_events_pkg_idx").on(t.packageId, t.type),
}));
