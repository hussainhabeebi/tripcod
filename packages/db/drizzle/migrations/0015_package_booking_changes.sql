-- Holiday package bookings: customer date-change requests and "remove from my
-- list". Idempotent; safe to re-run.
ALTER TABLE package_bookings
  ADD COLUMN IF NOT EXISTS date_change_request jsonb,          -- { travelDate, departureId, reason, requestedAt } awaiting the team
  ADD COLUMN IF NOT EXISTS customer_hidden_at  timestamptz;    -- customer removed it from My Trips (staff still see it)
CREATE INDEX IF NOT EXISTS package_bookings_user_idx ON package_bookings (user_id, created_at DESC) WHERE user_id IS NOT NULL;
