-- Add the per-user default flag used by the vehicle dashboard.
-- Additive and safe to apply to an existing database.
BEGIN;

ALTER TABLE public.vehicles
    ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_vehicles_user_default
    ON public.vehicles (user_id, is_default);

COMMIT;
