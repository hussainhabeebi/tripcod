// Tour / holiday packages: catalogue, itinerary, departures (seat inventory),
// per-currency pricing, add-ons, bookings, payments, enquiries and reviews.
// Migration: drizzle/migrations/0012_tour_packages.sql (idempotent).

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
export interface PackageQuoteLine { label: string; quantity: number; unitPrice: number; amount: number; kind: "BASE" | "ADDON" | "TAX" | "DISCOUNT" }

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
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pkgIdx: index("package_reviews_pkg_idx").on(t.packageId, t.status),
}));
