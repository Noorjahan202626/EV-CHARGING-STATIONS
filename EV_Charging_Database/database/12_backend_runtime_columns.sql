-- Additive compatibility migration for columns used by the backend routes.
-- Safe to re-run. Review and back up a populated database before applying.
-- This file is not run automatically by the application.

BEGIN;

ALTER TABLE public.reservations
    ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'PENDING';

ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS payment_method VARCHAR(20),
    ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(100),
    ADD COLUMN IF NOT EXISTS booking_fee DECIMAL(9,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS charging_cost DECIMAL(9,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS reservation_id INT;

ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reservation_id INT;

-- Recover the reservation relationship for existing payments via their session.
UPDATE public.payments p
   SET reservation_id = cs.reservation_id
  FROM public.charging_sessions cs
 WHERE p.session_id = cs.session_id
   AND p.reservation_id IS NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.payments'::regclass
           AND contype = 'f'
           AND conname = 'payments_reservation_id_fkey'
    ) THEN
        ALTER TABLE public.payments
            ADD CONSTRAINT payments_reservation_id_fkey
            FOREIGN KEY (reservation_id)
            REFERENCES public.reservations (reservation_id)
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.notifications'::regclass
           AND contype = 'f'
           AND conname = 'notifications_reservation_id_fkey'
    ) THEN
        ALTER TABLE public.notifications
            ADD CONSTRAINT notifications_reservation_id_fkey
            FOREIGN KEY (reservation_id)
            REFERENCES public.reservations (reservation_id)
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.payments'::regclass
           AND contype = 'u'
           AND pg_get_constraintdef(oid) LIKE '%(reservation_id)%'
    ) THEN
        ALTER TABLE public.payments
            ADD CONSTRAINT payments_reservation_id_unique UNIQUE (reservation_id);
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS payments_transaction_id_unique
    ON public.payments (transaction_id)
    WHERE transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
    ON public.notifications (user_id, created_at DESC);

UPDATE public.reservations r
   SET payment_status = CASE
       WHEN EXISTS (
           SELECT 1 FROM public.payments p
            WHERE p.reservation_id = r.reservation_id AND UPPER(p.status) IN ('SUCCESS', 'COMPLETED')
       ) THEN 'PAID'
       WHEN EXISTS (
           SELECT 1 FROM public.payments p
            WHERE p.reservation_id = r.reservation_id AND UPPER(p.status) = 'FAILED'
       ) THEN 'FAILED'
       ELSE COALESCE(r.payment_status, 'PENDING')
   END;

COMMIT;
