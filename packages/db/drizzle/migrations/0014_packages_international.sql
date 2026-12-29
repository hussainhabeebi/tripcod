-- Tour packages, international features: dynamic pricing, hotel tiers, supplier
-- costs, tax/TCS, visa rules, promo codes, waitlist, affiliates, funnel events
-- and Cloudflare AI fields. Idempotent (applied on every deploy).

ALTER TABLE tour_packages
  ADD COLUMN IF NOT EXISTS pricing_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS hotel_tiers jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS costs jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS tax_mode text NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS tcs_applicable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tcs_percent numeric(5,2) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS visa_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS visa_default_note text,
  ADD COLUMN IF NOT EXISTS min_group_size integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS alert_days_before integer NOT NULL DEFAULT 21,
  ADD COLUMN IF NOT EXISTS ai_review_summary jsonb,
  ADD COLUMN IF NOT EXISTS embedding jsonb,
  ADD COLUMN IF NOT EXISTS embedding_updated_at timestamptz;

ALTER TABLE package_bookings
  ADD COLUMN IF NOT EXISTS promo_code text,
  ADD COLUMN IF NOT EXISTS discount_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hotel_tier text,
  ADD COLUMN IF NOT EXISTS cost_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tcs_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS affiliate_code text,
  ADD COLUMN IF NOT EXISTS nationality text,
  ADD COLUMN IF NOT EXISTS marketing_opt_in boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS documents_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS trip_reminder_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_request_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS abandoned_email_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS cashback_credited_at timestamptz,
  ADD COLUMN IF NOT EXISTS anonymized_at timestamptz;
CREATE INDEX IF NOT EXISTS package_bookings_affiliate_idx ON package_bookings (tenant_id, affiliate_code);

ALTER TABLE package_enquiries
  ADD COLUMN IF NOT EXISTS ai_score integer,
  ADD COLUMN IF NOT EXISTS ai_budget_band text,
  ADD COLUMN IF NOT EXISTS ai_summary text,
  ADD COLUMN IF NOT EXISTS ai_reply_draft text,
  ADD COLUMN IF NOT EXISTS ai_tags jsonb;

ALTER TABLE package_reviews
  ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sentiment text,
  ADD COLUMN IF NOT EXISTS flagged boolean NOT NULL DEFAULT false;
UPDATE package_reviews SET verified = true WHERE package_booking_id IS NOT NULL AND verified = false;

CREATE TABLE IF NOT EXISTS package_promo_codes (
  id            text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code          text NOT NULL,
  description   text,
  discount_type text NOT NULL DEFAULT 'PERCENT',
  value         numeric(14,2) NOT NULL,
  currency      currency,
  min_pax       integer NOT NULL DEFAULT 1,
  min_amount    numeric(14,2) NOT NULL DEFAULT 0,
  package_ids   jsonb NOT NULL DEFAULT '[]'::jsonb,
  valid_from    date,
  valid_to      date,
  max_uses      integer,
  used_count    integer NOT NULL DEFAULT 0,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS package_promo_codes_tenant_code_idx ON package_promo_codes (tenant_id, code);

CREATE TABLE IF NOT EXISTS package_waitlist (
  id           text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id    text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  package_id   text NOT NULL REFERENCES tour_packages(id) ON DELETE CASCADE,
  departure_id text REFERENCES package_departures(id) ON DELETE CASCADE,
  name         text NOT NULL,
  email        text NOT NULL,
  phone        text,
  pax          integer NOT NULL DEFAULT 1,
  status       text NOT NULL DEFAULT 'WAITING',
  notified_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS package_waitlist_departure_idx ON package_waitlist (departure_id, status, created_at);

CREATE TABLE IF NOT EXISTS package_affiliates (
  id                 text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id          text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code               text NOT NULL,
  name               text NOT NULL,
  email              text,
  commission_percent numeric(5,2) NOT NULL DEFAULT 0,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS package_affiliates_tenant_code_idx ON package_affiliates (tenant_id, code);

CREATE TABLE IF NOT EXISTS package_events (
  id             text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id      text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  package_id     text,
  type           text NOT NULL,
  session_id     text,
  affiliate_code text,
  meta           jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS package_events_tenant_idx ON package_events (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS package_events_pkg_idx ON package_events (package_id, type);
