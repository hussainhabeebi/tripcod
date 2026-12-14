# Tripcod Packages API v1

Server-to-server API for selling Tripcod tour packages from another website or
app: search the catalogue, check live seat availability, price a trip, hold
seats, take payment and follow the booking.

It is separate from the flight Partner API (`PARTNER_API.md`): it uses its own
base path and its own API-key scope.

```
Base URL: https://api.tripcod.com/api/partner/v1/packages
```

## Authentication

In Tripcod Admin → API Keys, create a key with the **Packages** scope. The raw
`pmsk_...` value is shown once; keep it in your server-side secret store and
never in a browser or mobile app.

```http
Authorization: Bearer pmsk_...
```

(`X-API-Key: pmsk_...` also works.)

| Error | Meaning |
|---|---|
| `401 PARTNER_AUTHENTICATION_REQUIRED` | missing or malformed key |
| `401 PARTNER_API_KEY_INVALID` / `PARTNER_API_KEY_EXPIRED` | unknown, revoked or expired key |
| `403 PARTNER_SCOPE_REQUIRED` | the key has no `packages` scope |
| `429` | rate limit reached |

All other errors look like `{ "error": "human readable message", "code": "MACHINE_CODE" }`.

## Flow

1. `GET /` — search packages.
2. `GET /{slug}` — details, prices, add-ons, open departures.
3. `POST /{slug}/quote` — the server prices the exact selection. Totals from
   Tripcod are the only valid prices; never compute them yourself.
4. `POST /{slug}/bookings` — holds the seats (60 minutes) and returns a hosted
   **payment link**.
5. Redirect the customer to `payment.paymentUrl`. They pay on Tripcod's payment
   page (cards, Apple Pay / Google Pay, Tabby, Tamara where enabled), then come back
   to your `returnUrl` (or `cancelUrl` if the payment fails).
6. Tripcod confirms the booking when the payment arrives and sends you a signed
   `package.booking.confirmed` webhook. Do not rely on the redirect alone:
   confirm it with the webhook or with `GET /bookings/{reference}`.
7. For deposit bookings, call `POST /bookings/{reference}/payment-link` later
   to collect the balance. Tripcod also emails the customer a reminder.

## Search

```http
GET /?q=baku&category=FAMILY&destination=Baku&month=2027-03&minNights=3&maxNights=7&minPrice=1000&maxPrice=5000&currency=AED&sort=price_asc&page=1&pageSize=24
```

All parameters are optional. `currency` is `INR`, `AED` or `USD` (default: the
tenant's currency). `sort`: `recommended` | `price_asc` | `price_desc` | `duration`.
`lang`: `ar` or `ml` returns translated text where available.

```json
{
  "total": 12, "page": 1, "pageSize": 24,
  "items": [{
    "id": "…", "slug": "baku-gabala-5-nights", "type": "FIXED_DEPARTURE", "category": "FAMILY",
    "title": "Baku & Gabala", "subtitle": "…", "destinations": ["Baku", "Gabala"], "countryCodes": ["AZ"],
    "departureCity": "Dubai", "nights": 5, "days": 6, "heroImage": "https://…",
    "highlights": ["…"], "featured": true,
    "fromPrice": 2450, "currency": "AED", "priceBasis": "per person, twin sharing",
    "rating": { "avg": 4.8, "count": 23 }, "nextDeparture": "2027-03-05"
  }],
  "facets": { "categories": ["FAMILY", "HONEYMOON"], "destinations": ["Baku", "Gabala"] }
}
```

Package `type`:

- `FIXED_DEPARTURE`: set dates with limited seats. Book with a `departureId`.
- `FLEXIBLE`: any date after `booking.minAdvanceDays`. Book with a `travelDate`.
- `CUSTOM_QUOTE`: not bookable online. Send an enquiry instead.

## Package details

```http
GET /{slug}?currency=AED
```

This returns everything in the search item, plus `overview`, `itinerary[]`,
`inclusions`, `exclusions`, `terms`, `cancellationPolicy[]`, `gallery`,
`mapPoints`, `prices[]` (per person by room type), `addons[]`, `departures[]`,
`availableCurrencies`, `taxPercent`, `payment` (deposit rules) and `booking`
(`bookable`, `minAdvanceDays`, `minPax`, `maxPax`).

```http
GET /{slug}/departures
```

Live seat counts: `{ id, startDate, endDate, seatsLeft, availability: AVAILABLE | FEW_LEFT | SOLD_OUT | CLOSED, priceAdjustmentPercent }`.

## Quote

```http
POST /{slug}/quote
Content-Type: application/json
```

```json
{
  "currency": "AED",
  "departureId": "dep_…",
  "rooms": [
    { "roomType": "TWIN", "adults": 2, "childrenWithBed": 0, "childrenNoBed": 1, "infants": 0 }
  ],
  "addons": [{ "addonId": "…" }],
  "paymentPlan": "FULL"
}
```

The room rules are:

- `SINGLE` holds 1 adult.
- `TWIN` holds 2 people in beds (adults + children with bed), with at least one adult.
- `TRIPLE` holds 3 people in beds.
- Each room also takes up to 2 children without bed and up to 2 infants.

Infants do not use a seat.

`paymentPlan: "DEPOSIT"` is allowed when the package has `payment.allowDeposit`
and travel is more than `payment.balanceDueDays` away.

Optional pricing inputs:

| Field | Meaning |
|---|---|
| `promoCode` | A Tripcod promo code. An invalid or expired code fails with `400 PROMO_INVALID` and a reason. |
| `hotelTier` | The `code` of one of the package's `hotelTiers` (a hotel upgrade, priced per person). |

The quote applies the package's dynamic pricing automatically: early-bird,
last-minute, high-demand and group rules. Each rule that applies shows up as a
price line with `kind: "ADJUSTMENT"` and in `appliedRules`.

India packages may add GST and, for INR bookings of overseas packages, TCS.
TCS is shown as its own `TAX` line and in `tcsAmount`, and is included in
`total`. The customer can claim TCS back in their income-tax return.

The response has:

- `lines[]`: label, quantity, unit price and amount; `kind` is `BASE`, `ADDON` or `TAX`.
- Totals: `subtotal`, `tax`, `total`.
- Payment: `paymentPlan`, `depositAmount`, `dueNow`, `balanceDueDate`.
- `travelDate`, `returnDate`, `paxCount` and `cancellationPolicy`.

## Create a booking (hold seats + payment link)

```http
POST /{slug}/bookings
```

```json
{
  "externalReference": "partner-order-1001",
  "currency": "AED",
  "departureId": "dep_…",
  "rooms": [{ "roomType": "TWIN", "adults": 2 }],
  "addons": [],
  "paymentPlan": "DEPOSIT",
  "contact": { "name": "Asha Menon", "email": "asha@example.com", "phone": "+971500000000" },
  "travellers": [
    { "type": "ADULT", "title": "MRS", "firstName": "Asha", "lastName": "Menon", "dob": "1990-04-01", "nationality": "IN", "passportNumber": "P1234567", "passportExpiry": "2031-01-01" },
    { "type": "ADULT", "firstName": "Ravi", "lastName": "Menon" }
  ],
  "specialRequests": "Honeymoon, late check-out if possible",
  "createPaymentLink": true,
  "returnUrl": "https://partner.example/holidays/thanks?order=1001",
  "cancelUrl": "https://partner.example/holidays/payment-failed?order=1001"
}
```

- Optional: `nationality` (ISO country code, used for the visa note on documents)
  and `affiliateCode` (your Tripcod affiliate code, for commission tracking).
- `externalReference` (your order id) is required and makes the call
  **idempotent**. A retry with the same value returns the existing booking with
  `"duplicate": true` and `200` instead of booking twice.
- `travellers` is optional at this stage. If you send it, it must match the room
  counts exactly.
- Seats are held for 60 minutes. Creating a payment link keeps the hold for at
  least 30 more minutes.

`201` response:

```json
{
  "booking": {
    "reference": "TCP-7KQ2M9A", "externalReference": "partner-order-1001",
    "status": "HELD", "paymentStatus": "UNPAID", "paymentPlan": "DEPOSIT",
    "travelDate": "2027-03-05", "returnDate": "2027-03-10",
    "currency": "AED", "totalAmount": 5145, "depositAmount": 1286.25, "paidAmount": 0,
    "outstandingAmount": 5145, "balanceDueDate": "2027-02-03",
    "nextPayment": { "kind": "DEPOSIT", "amount": 1286.25 },
    "holdExpiresAt": "2026-12-01T12:30:00.000Z",
    "priceLines": [ … ], "rooms": [ … ], "travellers": [ … ]
  },
  "payment": { "paymentId": "…", "paymentUrl": "https://pay.nomod.com/…", "amount": 1286.25, "currency": "AED", "kind": "DEPOSIT" },
  "paymentError": null
}
```

If the payment link could not be created (for example, online payments are
switched off), `payment` is `null` and `paymentError` explains why. The seats
are still held.

Errors include:

| Code | Meaning |
|---|---|
| `DEPARTURE_SOLD_OUT` (409) | not enough seats for the selection |
| `DEPARTURE_CLOSED` (409) | the departure is no longer bookable |
| `PRICE_UNAVAILABLE` (422) | the package has no price in this currency or room type |
| `ROOM_INVALID` (400) | the room occupancy breaks the room rules |
| `TRAVELLERS_MISMATCH` (400) | `travellers` does not match the room counts |
| `DEPOSIT_NOT_ALLOWED` / `DEPOSIT_TOO_LATE` (400) | a deposit is not possible for this booking |
| `PACKAGE_QUOTE_ONLY` (422) | the package is `CUSTOM_QUOTE`; send an enquiry |

## Booking status

```http
GET /bookings/{reference}
```

`{reference}` can be Tripcod's `TCP-…` reference or your `externalReference`.
You only ever see bookings made with your own key.

`status`:

- `HELD`: waiting for payment.
- `CONFIRMED`: deposit or full amount received.
- `COMPLETED`: the trip is over.
- `CANCELLED`.
- `EXPIRED`: the hold ran out before payment.

`paymentStatus`: `UNPAID` | `PARTIALLY_PAID` | `PAID` | `REFUND_PENDING` | `REFUNDED`.

## Pay the deposit, balance or full amount

```http
POST /bookings/{reference}/payment-link
{ "returnUrl": "https://partner.example/…", "cancelUrl": "https://partner.example/…" }
```

This returns `{ reference, payment: { paymentUrl, amount, currency, kind } }`
for the next amount due (`nextPayment`). Repeat calls within 20 minutes return
the same link. It fails with `410 BOOKING_EXPIRED` once a hold has lapsed and
with `409 NOTHING_DUE` when the booking is fully paid.

## Release an unpaid hold

```http
POST /bookings/{reference}/cancel
{ "reason": "Customer changed plans" }
```

This only works while the booking is `HELD`. Tripcod support cancels paid
bookings so that the refund can be agreed under the package's cancellation
policy.

## Enquiry (custom quotes, large groups)

```http
POST /enquiries
{ "packageSlug": "maldives-custom", "name": "…", "email": "…", "phone": "…", "travelMonth": "2027-05", "adults": 6, "children": 2, "budget": "AED 30,000", "message": "…" }
```

## Webhooks

In Tripcod Admin → Integrations, register an HTTPS webhook for the events below,
`package.*` or `*`. Tripcod sends:

| Event | When |
|---|---|
| `package.booking.confirmed` | the first payment (deposit or full) was received |
| `package.payment.succeeded` | a later payment (balance) was received |
| `package.booking.cancelled` | the booking was cancelled (by you, by Tripcod support, or its hold was released) |
| `package.booking.date_changed` | Tripcod moved the booking to new dates (`data.previousTravelDate`, `data.priceDifference`; the new dates and total are in `data.booking`) |

```json
{
  "eventId": "…", "type": "package.booking.confirmed", "createdAt": "…",
  "data": { "booking": { "reference": "TCP-…", "externalReference": "partner-order-1001", "status": "CONFIRMED", … }, "amount": 1286.25, "currency": "AED", "kind": "DEPOSIT" }
}
```

To verify a webhook:

1. Check that `X-Tripcod-Timestamp` is recent.
2. Recompute `HMAC-SHA256(secret, timestamp + "." + rawBody)` and compare it
   with `X-Tripcod-Signature: sha256=<hex>`.

`X-Tripcod-Event` carries the event type.
