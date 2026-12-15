-- Allow an existing reservation to retain its identity while it waits after
-- a charger fault. This migration is additive and is not run automatically.
BEGIN;

ALTER TABLE public.reservations
    DROP CONSTRAINT IF EXISTS reservations_status_check;

ALTER TABLE public.reservations
    ADD CONSTRAINT reservations_status_check
    CHECK (status IN (
        'CONFIRMED', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'QUEUED',
        'Confirmed', 'Active', 'Completed', 'Cancelled', 'No-Show', 'Queued'
    ));

ALTER TABLE public.waiting_queue_entries
    ADD COLUMN IF NOT EXISTS offered_reservation_id INT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.waiting_queue_entries'::regclass
          AND conname = 'waiting_queue_entries_offered_reservation_id_fkey'
    ) THEN
        ALTER TABLE public.waiting_queue_entries
            ADD CONSTRAINT waiting_queue_entries_offered_reservation_id_fkey
            FOREIGN KEY (offered_reservation_id)
            REFERENCES public.reservations (reservation_id)
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS waiting_queue_offered_reservation_unique
    ON public.waiting_queue_entries (offered_reservation_id)
    WHERE offered_reservation_id IS NOT NULL;

COMMENT ON COLUMN public.reservations.status IS
    'Reservation status: CONFIRMED, ACTIVE, COMPLETED, CANCELLED, NO_SHOW, QUEUED';

COMMIT;
