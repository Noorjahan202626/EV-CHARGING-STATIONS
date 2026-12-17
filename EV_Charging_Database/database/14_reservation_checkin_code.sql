-- Adds a reservation-scoped demo check-in code. Apply manually after reviewing
-- the target database; this project does not apply migrations automatically.
-- Safe to re-run: columns and the partial unique index are created IF NOT EXISTS.
BEGIN;

ALTER TABLE reservations
    ADD COLUMN IF NOT EXISTS checkin_code VARCHAR(12);

CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_checkin_code
    ON reservations (checkin_code)
    WHERE checkin_code IS NOT NULL;

COMMIT;
