-- ============================================================
-- FILE: 11_remove_btree_gist_dependency.sql
-- PROJECT: EV Charging Station Network Orchestrator
-- DESCRIPTION: Replaces btree_gist scalar GiST opclasses with
--              built-in PostgreSQL range types (int4range/int8range)
--              so exclusion constraints work without loading
--              btree_gist.dll (blocked by Windows Application Control).
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. Active table: public.reservations
--    charger_id is integer (int4), slot_start/slot_end are timestamptz
-- ------------------------------------------------------------
ALTER TABLE public.reservations
    DROP CONSTRAINT IF EXISTS excl_no_charger_overlap;

ALTER TABLE public.reservations
    ADD CONSTRAINT excl_no_charger_overlap
    EXCLUDE USING gist (
        int4range(charger_id, charger_id, '[]') WITH &&,
        tstzrange(slot_start, slot_end, '[)') WITH &&
    )
    WHERE (
        status IN ('CONFIRMED', 'ACTIVE', 'Confirmed', 'Active')
        AND charger_id IS NOT NULL
    );

COMMENT ON CONSTRAINT excl_no_charger_overlap ON public.reservations IS
    'Prevents concurrent confirmed or active bookings on the same charger without btree_gist';

DROP INDEX IF EXISTS public.idx_reservations_slot_range;

CREATE INDEX idx_reservations_slot_range
    ON public.reservations USING gist (
        int4range(charger_id, charger_id, '[]'),
        tstzrange(slot_start, slot_end, '[)')
    )
    WHERE (charger_id IS NOT NULL);

-- ------------------------------------------------------------
-- 2. Legacy table (present in live DB): public.reservation
--    charger_id is bigint (int8, nullable), user_id is bigint (int8, NOT NULL)
-- ------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('public.reservation') IS NOT NULL THEN
        ALTER TABLE public.reservation
            DROP CONSTRAINT IF EXISTS ex_charger_no_overlap;

        ALTER TABLE public.reservation
            ADD CONSTRAINT ex_charger_no_overlap
            EXCLUDE USING gist (
                int8range(charger_id, charger_id, '[]') WITH &&,
                tstzrange(slot_start, slot_end, '[)') WITH &&
            )
            WHERE (
                status IN ('CONFIRMED', 'ACTIVE')
                AND charger_id IS NOT NULL
            );

        ALTER TABLE public.reservation
            DROP CONSTRAINT IF EXISTS ex_user_no_overlap;

        ALTER TABLE public.reservation
            ADD CONSTRAINT ex_user_no_overlap
            EXCLUDE USING gist (
                int8range(user_id, user_id, '[]') WITH &&,
                tstzrange(slot_start, slot_end, '[)') WITH &&
            )
            WHERE (status IN ('CONFIRMED', 'ACTIVE'));
    END IF;
END $$;

-- ------------------------------------------------------------
-- 3. Remove btree_gist extension (succeeds only if no deps remain)
-- ------------------------------------------------------------
DROP EXTENSION IF EXISTS btree_gist;

COMMIT;
