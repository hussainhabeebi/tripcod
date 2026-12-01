-- Tour / holiday packages (Admin → Packages, tripcod.com/holidays, agency
-- portal and the partner Packages API). Idempotent (applied on every deploy).

CREATE TABLE IF NOT EXISTS tour_packages (
  id                text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id         text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug              text NOT NULL,
  status            text NOT NULL DEFAULT 'DRAFT',
  type              text NOT NULL DEFAULT 'FIXED_DEPARTURE',
  title             text NOT NULL,
  subtitle          text,
  category          text NOT NULL DEFAULT 'HOLIDAY',
  destinations      jsonb NOT NULL DEFAULT '[]'::jsonb,
  country_codes     jsonb NOT NULL DEFAULT '[]'::jsonb,
  departure_city    text,
  nights            integer NOT NULL DEFAULT 1,
  days              integer NOT NULL DEFAULT 2,
  overview          text,
  highlights        jsonb NOT NULL DEFAULT '[]'::jsonb,
  inclusions        jsonb NOT NULL DEFAULT '[]'::jsonb,
  exclusions        jsonb NOT NULL DEFAULT '[]'::jsonb,
  terms             text,
  cancellation_policy jsonb NOT NULL DEFAULT '[]'::jsonb,
  hero_image        text,
  gallery           jsonb NOT NULL DEFAULT '[]'::jsonb,
  map_points        jsonb NOT NULL DEFAULT '[]'::jsonb,
  base_currency     currency NOT NULL DEFAULT 'INR',
  from_price        numeric(14,2),
  tax_percent       numeric(5,2) NOT NULL DEFAULT 0,
  allow_deposit     boolean NOT NULL DEFAULT false,
  deposit_type      text NOT NULL DEFAULT 'PERCENT',
  deposit_value     numeric(14,2) NOT NULL DEFAULT 0,
  balance_due_days  integer NOT NULL DEFAULT 30,
  min_advance_days  integer NOT NULL DEFAULT 3,
  min_pax           integer NOT NULL DEFAULT 1,
  max_pax           integer NOT NULL DEFAULT 20,
  agent_commission_percent numeric(5,2) NOT NULL DEFAULT 0,
  b2c_visible       boolean NOT NULL DEFAULT true,
  b2b_visible       boolean NOT NULL DEFAULT true,
  api_visible       boolean NOT NULL DEFAULT true,
  featured          boolean NOT NULL DEFAULT false,
  sort_order        integer NOT NULL DEFAULT 0,
  seo_title         text,
  seo_description   text,
  translations      jsonb NOT NULL DEFAULT '{}'::jsonb,
  view_count        integer NOT NULL DEFAULT 0,
  created_by_id     text REFERENCES users(id),
  published_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS tour_packages_tenant_slug_idx ON tour_packages (tenant_id, slug);
CREATE INDEX IF NOT EXISTS tour_packages_status_idx ON tour_packages (tenant_id, status);

CREATE TABLE IF NOT EXISTS package_itinerary_days (
  id           text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  package_id   text NOT NULL REFERENCES tour_packages(id) ON DELETE CASCADE,
  day_number   integer NOT NULL,
  title        text NOT NULL,
  description  text,
  meals        jsonb NOT NULL DEFAULT '[]'::jsonb,
  hotel_name   text,
  hotel_stars  integer,
  activities   jsonb NOT NULL DEFAULT '[]'::jsonb,
  image        text
);
CREATE INDEX IF NOT EXISTS package_itinerary_days_pkg_idx ON package_itinerary_days (package_id, day_number);

CREATE TABLE IF NOT EXISTS package_departures (
  id               text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  package_id       text NOT NULL REFERENCES tour_packages(id) ON DELETE CASCADE,
  start_date       date NOT NULL,
  end_date         date NOT NULL,
  seats_total      integer NOT NULL DEFAULT 20,
  seats_sold       integer NOT NULL DEFAULT 0,
  seats_held       integer NOT NULL DEFAULT 0,
  status           text NOT NULL DEFAULT 'OPEN',
  price_adjustment_percent numeric(6,2) NOT NULL DEFAULT 0,
  note             text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT package_departures_seats_chk CHECK (seats_sold >= 0 AND seats_held >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS package_departures_pkg_date_idx ON package_departures (package_id, start_date);

CREATE TABLE IF NOT EXISTS package_prices (
  id                   text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  package_id           text NOT NULL REFERENCES tour_packages(id) ON DELETE CASCADE,
  currency             currency NOT NULL,
  room_type            text NOT NULL,
  adult_price          numeric(14,2) NOT NULL,
  child_with_bed_price numeric(14,2) NOT NULL DEFAULT 0,
  child_no_bed_price   numeric(14,2) NOT NULL DEFAULT 0,
  infant_price         numeric(14,2) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS package_prices_pkg_cur_room_idx ON package_prices (package_id, currency, room_type);

CREATE TABLE IF NOT EXISTS package_addons (
  id           text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  package_id   text NOT NULL REFERENCES tour_packages(id) ON DELETE CASCADE,
  name         text NOT NULL,
  description  text,
  pricing      text NOT NULL DEFAULT 'PER_PERSON',
  prices       jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active    boolean NOT NULL DEFAULT true,
  sort_order   integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS package_bookings (
  id                 text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id          text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reference          text NOT NULL,
  package_id         text NOT NULL REFERENCES tour_packages(id),
  departure_id       text REFERENCES package_departures(id),
  package_title      text NOT NULL,
  travel_date        date NOT NULL,
  return_date        date NOT NULL,
  channel            text NOT NULL DEFAULT 'B2C_WEB',
  agent_id           text REFERENCES agents(id),
  user_id            text REFERENCES users(id),
  partner_api_key_id text,
  external_reference text,
  status             text NOT NULL DEFAULT 'HELD',
  payment_status     text NOT NULL DEFAULT 'UNPAID',
  payment_plan       text NOT NULL DEFAULT 'FULL',
  rooms              jsonb NOT NULL,
  pax_count          integer NOT NULL,
  travellers         jsonb NOT NULL DEFAULT '[]'::jsonb,
  addons             jsonb NOT NULL DEFAULT '[]'::jsonb,
  price_lines        jsonb NOT NULL DEFAULT '[]'::jsonb,
  currency           currency NOT NULL,
  total_amount       numeric(14,2) NOT NULL,
  deposit_amount     numeric(14,2) NOT NULL DEFAULT 0,
  paid_amount        numeric(14,2) NOT NULL DEFAULT 0,
  agent_commission   numeric(14,2) NOT NULL DEFAULT 0,
  refund_amount      numeric(14,2) NOT NULL DEFAULT 0,
  balance_due_date   date,
  last_reminder_at   timestamptz,
  contact_name       text NOT NULL,
  contact_email      text NOT NULL,
  contact_phone      text NOT NULL,
  special_requests   text,
  internal_notes     text,
  seats_held         integer NOT NULL DEFAULT 0,
  hold_expires_at    timestamptz,
  return_url         text,
  cancel_url         text,
  access_token       text NOT NULL,
  cancelled_at       timestamptz,
  cancel_reason      text,
  confirmed_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS package_bookings_reference_idx ON package_bookings (reference);
CREATE INDEX IF NOT EXISTS package_bookings_tenant_idx ON package_bookings (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS package_bookings_ext_ref_idx ON package_bookings (partner_api_key_id, external_reference);
CREATE INDEX IF NOT EXISTS package_bookings_departure_idx ON package_bookings (departure_id, status);

CREATE TABLE IF NOT EXISTS package_payments (
  id                 text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  package_booking_id text NOT NULL REFERENCES package_bookings(id) ON DELETE CASCADE,
  gateway            text NOT NULL,
  kind               text NOT NULL,
  gateway_order_id   text,
  gateway_payment_id text,
  payment_url        text,
  amount             numeric(14,2) NOT NULL,
  currency           currency NOT NULL,
  status             text NOT NULL DEFAULT 'PENDING',
  note               text,
  performed_by_id    text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS package_payments_order_idx ON package_payments (gateway_order_id);
CREATE INDEX IF NOT EXISTS package_payments_booking_idx ON package_payments (package_booking_id);

CREATE TABLE IF NOT EXISTS package_enquiries (
  id             text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id      text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  package_id     text REFERENCES tour_packages(id) ON DELETE SET NULL,
  name           text NOT NULL,
  email          text NOT NULL,
  phone          text NOT NULL,
  travel_month   text,
  adults         integer NOT NULL DEFAULT 2,
  children       integer NOT NULL DEFAULT 0,
  budget         text,
  message        text,
  source         text NOT NULL DEFAULT 'WEB',
  status         text NOT NULL DEFAULT 'NEW',
  assigned_to_id text REFERENCES users(id),
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS package_enquiries_tenant_idx ON package_enquiries (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS package_reviews (
  id                 text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id          text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  package_id         text NOT NULL REFERENCES tour_packages(id) ON DELETE CASCADE,
  package_booking_id text REFERENCES package_bookings(id) ON DELETE SET NULL,
  author_name        text NOT NULL,
  rating             integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title              text,
  body               text NOT NULL,
  status             text NOT NULL DEFAULT 'PENDING',
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS package_reviews_pkg_idx ON package_reviews (package_id, status);
