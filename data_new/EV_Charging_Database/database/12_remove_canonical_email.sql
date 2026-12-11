-- ============================================================
-- FILE: 12_remove_canonical_email.sql
-- PROJECT: EV Charging Station Network Orchestrator
-- DESCRIPTION: Removes the canonical_email column and unique index
--              from the users table as requested.
-- ============================================================

BEGIN;

DROP INDEX IF EXISTS public.users_canonical_email_unique;

ALTER TABLE public.users
    DROP COLUMN IF EXISTS canonical_email;

COMMIT;
