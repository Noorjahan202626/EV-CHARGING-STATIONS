// backend/routes/payments.js
import express from "express";
import { randomInt } from "node:crypto";
import { pool } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { publishToUser, publishToStationOperator } from "../utils/wsServer.js";

const router = express.Router();

// Helper: Calculate pricing snapshot from DB tariff and actual session energy (if > 0)
function calculateReservationPricing(tariffPerKwh, actualEnergyKwh = null) {
  const bookingFee = 50.0; // Fixed reservation fee in INR
  const hasActual = actualEnergyKwh !== null && Number(actualEnergyKwh) > 0;
  const estimatedEnergyKwh = hasActual ? Number(actualEnergyKwh) : 15.0;
  const tariff = parseFloat(tariffPerKwh) || 18.5;
  const chargingCost = Math.round(estimatedEnergyKwh * tariff * 100) / 100;
  const totalAmount = Math.round((bookingFee + chargingCost) * 100) / 100;

  return {
    bookingFee,
    estimatedEnergyKwh,
    isActualEnergy: hasActual,
    tariff,
    chargingCost,
    totalAmount,
  };
}

// -------------------------------------------------------------
// 1. GET /api/reservations/:id/payment-details
// Retrieves full reservation, station, vehicle, and tariff details for payment
// -------------------------------------------------------------
router.get("/api/reservations/:id/payment-details", requireAuth, async (req, res) => {
  const reservationId = Number(req.params.id);
  const userId = req.user.userId;

  if (!Number.isSafeInteger(reservationId) || reservationId <= 0) {
    return res.status(400).json({ ok: false, error: "Invalid reservation ID." });
  }

  try {
    const query = `
      SELECT
        r.reservation_id,
        r.booking_code,
        r.slot_start,
        r.slot_end,
        r.status AS reservation_status,
        COALESCE(r.payment_status, 'PENDING') AS payment_status,
        to_jsonb(r)->>'checkin_code' AS checkin_code,
        r.created_at,
        v.vehicle_id,
        v.registration_no,
        v.user_id,
        vc.code AS vehicle_category,
        c.charger_id,
        c.label AS charger_label,
        c.power_kw,
        ct.code AS connector_code,
        ct.current_type,
        s.station_id,
        s.name AS station_name,
        s.address AS station_address,
        s.latitude AS station_latitude,
        s.longitude AS station_longitude,
        COALESCE(s.tariff_per_kwh, 18.50) AS tariff_per_kwh,
        p.payment_id,
        to_jsonb(p)->>'transaction_id' AS transaction_id,
        p.amount AS paid_amount,
        to_jsonb(p)->>'payment_method' AS payment_method,
        p.paid_at,
        cs.energy_kwh AS session_energy_kwh
      FROM reservations r
      JOIN vehicles v ON r.vehicle_id = v.vehicle_id
      JOIN vehicle_categories vc ON v.category_id = vc.category_id
      JOIN chargers c ON r.charger_id = c.charger_id
      JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
      JOIN stations s ON c.station_id = s.station_id
      LEFT JOIN charging_sessions cs ON cs.reservation_id = r.reservation_id
      LEFT JOIN payments p ON p.session_id = cs.session_id AND UPPER(p.status) = 'SUCCESS'
      WHERE r.reservation_id = $1;
    `;

    const result = await pool.query(query, [reservationId]);

    if (result.rowCount === 0) {
      return res.status(404).json({ ok: false, error: "Reservation not found." });
    }

    const row = result.rows[0];

    // Enforce user authorization: only the owner can view payment details
    if (Number(row.user_id) !== Number(userId)) {
      return res.status(403).json({
        ok: false,
        error: "Unauthorized: You can only view payment details for your own reservations.",
      });
    }

    const pricing = calculateReservationPricing(row.tariff_per_kwh, row.session_energy_kwh);

    res.json({
      ok: true,
      reservation: {
        reservationId: row.reservation_id,
        bookingCode: row.booking_code,
        slotStart: row.slot_start,
        slotEnd: row.slot_end,
        status: row.reservation_status,
        paymentStatus: row.payment_status,
        checkinCode: String(row.payment_status).toUpperCase() === "PAID" ? row.checkin_code : null,
        createdAt: row.created_at,
        vehicle: {
          id: row.vehicle_id,
          registrationNo: row.registration_no,
          category: row.vehicle_category,
        },
        charger: {
          id: row.charger_id,
          label: row.charger_label,
          powerKw: row.power_kw,
          connectorCode: row.connector_code,
          currentType: row.current_type,
        },
        station: {
          id: row.station_id,
          name: row.station_name,
          address: row.station_address,
          latitude: Number(row.station_latitude),
          longitude: Number(row.station_longitude),
          tariffPerKwh: row.tariff_per_kwh,
        },
        pricing,
        payment: row.payment_id
          ? {
            paymentId: row.payment_id,
            transactionId: row.transaction_id,
            amount: row.paid_amount,
            paymentMethod: row.payment_method,
            paidAt: row.paid_at,
          }
          : null,
      },
    });
  } catch (err) {
    console.error("Fetch reservation payment details error:", err);
    res.status(500).json({ ok: false, error: "Could not retrieve payment details from the database.", code: err.code || "DATABASE_QUERY_FAILED" });
  }
});

// -------------------------------------------------------------
// 2. POST /api/payments
// Process simulated payment with PostgreSQL atomic transaction
// -------------------------------------------------------------
router.post("/api/payments", requireAuth, async (req, res) => {
  const { reservationId, paymentMethod, cardDetails, upiId } = req.body;
  const userId = req.user.userId;

  if (!reservationId) {
    return res.status(400).json({ ok: false, error: "Reservation ID is required." });
  }

  const methodUpper = String(paymentMethod || "CARD").toUpperCase();
  if (!["DEMO", "CARD", "UPI"].includes(methodUpper)) {
    return res.status(400).json({
      ok: false,
      error: "Invalid payment method. Use 'DEMO', 'CARD', or 'UPI'.",
    });
  }

  // 1. Validate payment form fields
  let last4 = null;
  let cardholder = null;
  let validatedUpi = null;

  if (methodUpper === "CARD") {
    if (!cardDetails || typeof cardDetails !== "object") {
      return res.status(400).json({ ok: false, error: "Card details are required." });
    }

    const { cardNumber, expiry, cvv, cardholderName } = cardDetails;
    const cleanNumber = String(cardNumber || "").replace(/[\s-]/g, "");

    if (!/^\d{16}$/.test(cleanNumber)) {
      return res.status(400).json({
        ok: false,
        error: "Invalid card number. Must be a 16-digit card number.",
      });
    }

    if (!/^(0[1-9]|1[0-2])\/?([0-9]{2})$/.test(String(expiry || "").trim())) {
      return res.status(400).json({
        ok: false,
        error: "Invalid expiry date. Must be in MM/YY format.",
      });
    }

    // Check expiry is in the future
    const [expMonth, expYearStr] = String(expiry).trim().split("/");
    const expYear = 2000 + parseInt(expYearStr, 10);
    const expDate = new Date(expYear, parseInt(expMonth, 10), 0, 23, 59, 59);
    if (expDate < new Date()) {
      return res.status(400).json({
        ok: false,
        error: "Card has expired. Please use a valid card.",
      });
    }

    if (!/^\d{3}$/.test(String(cvv || "").trim())) {
      return res.status(400).json({
        ok: false,
        error: "Invalid CVV. Must be 3 digits.",
      });
    }

    if (!cardholderName || String(cardholderName).trim().length < 3) {
      return res.status(400).json({
        ok: false,
        error: "Cardholder name must be at least 3 characters.",
      });
    }

    last4 = cleanNumber.slice(-4);
    cardholder = String(cardholderName).trim();
  } else if (methodUpper === "UPI") {
    const cleanUpi = String(upiId || "").trim();
    if (!/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(cleanUpi)) {
      return res.status(400).json({
        ok: false,
        error: "Invalid UPI ID. Format should be e.g. username@bank.",
      });
    }
    validatedUpi = cleanUpi;
  }

  // 2. Execute transactional payment and reservation update
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Lock reservation row for update
    const resvCheck = await client.query(
      `SELECT
         r.reservation_id,
         r.booking_code,
         r.status AS reservation_status,
         COALESCE(r.payment_status, 'PENDING') AS payment_status,
         r.slot_start,
         r.slot_end,
         v.user_id,
         v.registration_no,
         c.charger_id,
         c.label AS charger_label,
         s.station_id,
         s.name AS station_name,
         COALESCE(s.tariff_per_kwh, 18.50) AS tariff_per_kwh
       FROM reservations r
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE r.reservation_id = $1
       FOR UPDATE`,
      [reservationId]
    );

    if (resvCheck.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Reservation not found." });
    }

    const resv = resvCheck.rows[0];

    // Ownership check
    if (Number(resv.user_id) !== Number(userId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        ok: false,
        error: "Unauthorized: You can only pay for your own reservation.",
      });
    }

    // Duplicate payment prevention
    if (String(resv.payment_status).toUpperCase() === "PAID") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        ok: false,
        error: "Payment has already been completed for this reservation.",
      });
    }

    // Reservation validity check
    if (String(resv.reservation_status).toUpperCase() === "CANCELLED") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        ok: false,
        error: "Cannot pay for a cancelled reservation.",
      });
    }

    // Backend-verified calculation (never trust frontend amount)
    const existingSess = await client.query(
      `SELECT session_id, energy_kwh, tariff_applied FROM charging_sessions WHERE reservation_id = $1`,
      [resv.reservation_id]
    );
    const actualEnergy = existingSess.rowCount > 0 ? existingSess.rows[0].energy_kwh : null;
    const effectiveTariff = existingSess.rowCount > 0 ? existingSess.rows[0].tariff_applied : resv.tariff_per_kwh;
    const pricing = calculateReservationPricing(effectiveTariff, actualEnergy);
    const { bookingFee, chargingCost, totalAmount } = pricing;

    // Simulated failure flag for testing retry flow if explicitly requested
    const simulateFailure = Boolean(req.body.simulateFailure);

    // Generate unique transaction ID
    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const randomHex = Math.random().toString(36).substring(2, 8).toUpperCase();
    const transactionId = `TXN-${dateTag}-${resv.reservation_id}${randomHex}`;

    // Ensure charging_sessions row exists to satisfy foreign key (3NF)
    const sessionRes = await client.query(
      `INSERT INTO charging_sessions (
         reservation_id, start_time, end_time, energy_kwh, tariff_applied, end_reason
       ) VALUES (
         $1, $2, NULL, 0, $3, 'PENDING_START'
       )
       ON CONFLICT (reservation_id) DO UPDATE
       SET tariff_applied = COALESCE(charging_sessions.tariff_applied, EXCLUDED.tariff_applied)
       RETURNING session_id`,
      [
        resv.reservation_id,
        resv.slot_start,
        pricing.tariff,
      ]
    );

    const sessionId = sessionRes.rows[0].session_id;

    // Insert or retry payment record (prevents duplicate rows on retry via session_id UNIQUE)
    const paymentStatus = simulateFailure ? "FAILED" : "SUCCESS";
    const paymentRes = await client.query(
      `INSERT INTO payments (
         session_id, amount, status, paid_at, attempts, payment_method,
         transaction_id, booking_fee, charging_cost, reservation_id
       ) VALUES (
         $1, $2, $8::varchar(20),
         CASE WHEN $8::varchar(20) = 'SUCCESS' THEN NOW() ELSE NULL END,
         1, $3, $4, $5, $6, $7
       )
       ON CONFLICT (session_id) DO UPDATE
       SET amount = EXCLUDED.amount,
           status = EXCLUDED.status,
           paid_at = CASE WHEN EXCLUDED.status = 'SUCCESS' THEN NOW() ELSE NULL END,
           attempts = payments.attempts + 1,
           payment_method = EXCLUDED.payment_method,
           transaction_id = EXCLUDED.transaction_id,
           booking_fee = EXCLUDED.booking_fee,
           charging_cost = EXCLUDED.charging_cost
       RETURNING payment_id, transaction_id, amount, status, paid_at, payment_method, attempts`,
      [
        sessionId,
        totalAmount,
        methodUpper,
        transactionId,
        bookingFee,
        chargingCost,
        resv.reservation_id,
        paymentStatus,
      ]
    );

    const paymentRecord = paymentRes.rows[0];

    if (simulateFailure) {
      await client.query(
        `UPDATE reservations SET payment_status = 'FAILED' WHERE reservation_id = $1`,
        [resv.reservation_id]
      );
      await client.query(
        `INSERT INTO notifications (user_id, type, message, reservation_id)
         VALUES ($1, 'PAYMENT_FAILED', $2, $3)`,
        [userId, `Payment failed for booking ${resv.booking_code}. Please retry.`, resv.reservation_id]
      );
      await client.query("COMMIT");

      publishToUser(userId, "PAYMENT_UPDATED", { reservationId: resv.reservation_id, status: "FAILED" });
      publishToUser(userId, "NOTIFICATION_CREATED", { type: "PAYMENT_FAILED", reservationId: resv.reservation_id });

      return res.status(402).json({
        ok: false,
        error: "Payment declined by gateway. Please retry.",
        payment: paymentRecord,
      });
    }

    // A successful payment must have a stored check-in code for operator arrival verification.
    const checkinColumn = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'reservations'
            AND column_name = 'checkin_code'
       ) AS available`
    );
    if (!checkinColumn.rows[0]?.available) {
      await client.query("ROLLBACK");
      return res.status(500).json({
        ok: false,
        error: "Check-in code storage is not installed. Apply database migration 14_reservation_checkin_code.sql, then retry payment.",
      });
    }
    const codeRes = await client.query(
      `UPDATE reservations
       SET payment_status = 'PAID', checkin_code = COALESCE(checkin_code, $2)
       WHERE reservation_id = $1
       RETURNING checkin_code`,
      [resv.reservation_id, String(randomInt(0, 1_000_000)).padStart(6, "0")]
    );

    // Insert notification: Payment Successful
    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'PAYMENT_SUCCESSFUL', $2, $3)`,
      [
        userId,
        `Payment of INR ${totalAmount.toFixed(2)} completed for booking ${resv.booking_code} (Txn: ${transactionId}).`,
        resv.reservation_id,
      ]
    );

    // Insert notification: Booking Confirmed & Paid
    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'BOOKING_CONFIRMED', $2, $3)`,
      [
        userId,
        `Your EV charging booking ${resv.booking_code} at ${resv.station_name} has been confirmed and paid.`,
        resv.reservation_id,
      ]
    );

    await client.query("COMMIT");

    publishToUser(userId, "PAYMENT_UPDATED", {
      reservationId: resv.reservation_id,
      status: "PAID",
      transactionId: paymentRecord.transaction_id,
    });
    publishToUser(userId, "NOTIFICATION_CREATED", {
      type: "PAYMENT_SUCCESSFUL",
      reservationId: resv.reservation_id,
    });
    const stLook = await pool.query(`SELECT station_id FROM chargers WHERE charger_id = $1`, [resv.charger_id]);
    if (stLook.rowCount > 0) {
      publishToStationOperator(stLook.rows[0].station_id, "PAYMENT_UPDATED", {
        stationId: stLook.rows[0].station_id,
        reservationId: resv.reservation_id,
        amount: parseFloat(paymentRecord.amount),
      });
    }

    res.status(200).json({
      ok: true,
      message: "Payment processed successfully!",
      payment: {
        paymentId: paymentRecord.payment_id,
        transactionId: paymentRecord.transaction_id,
        amount: parseFloat(paymentRecord.amount),
        bookingFee,
        chargingCost,
        status: paymentRecord.status,
        paidAt: paymentRecord.paid_at,
        paymentMethod: paymentRecord.payment_method,
        last4: last4 || undefined,
        upiId: validatedUpi || undefined,
      },
      reservation: {
        reservationId: resv.reservation_id,
        bookingCode: resv.booking_code,
        stationName: resv.station_name,
        chargerLabel: resv.charger_label,
        slotStart: resv.slot_start,
        slotEnd: resv.slot_end,
        vehicleRegNo: resv.registration_no,
        paymentStatus: "PAID",
        checkinCode: codeRes.rows[0].checkin_code,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Payment processing error:", err);

    // If payment fails, record failure attempt in notifications if possible
    try {
      await pool.query(
        `INSERT INTO notifications (user_id, type, message, reservation_id)
         VALUES ($1, 'PAYMENT_FAILED', $2, $3)`,
        [
          userId,
          `Payment attempt failed for reservation #${reservationId}: ${err.message}`,
          reservationId,
        ]
      );
    } catch {
      // Ignore notification insertion error on failure
    }

    res.status(500).json({
      ok: false,
      error: "Payment failed to process: " + err.message,
    });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// 3. GET /api/reservations/:id/payment-status
// Checks current payment status of a reservation
// -------------------------------------------------------------
router.get("/api/reservations/:id/payment-status", requireAuth, async (req, res) => {
  const reservationId = Number(req.params.id);
  const userId = req.user.userId;

  if (!Number.isSafeInteger(reservationId) || reservationId <= 0) {
    return res.status(400).json({ ok: false, error: "Invalid reservation ID." });
  }

  try {
    const query = `
      SELECT
        r.reservation_id,
        r.booking_code,
        r.payment_status,
        p.payment_id,
        to_jsonb(p)->>'transaction_id' AS transaction_id,
        p.amount,
        p.status AS payment_record_status,
        p.paid_at,
        to_jsonb(p)->>'payment_method' AS payment_method
      FROM reservations r
      JOIN vehicles v ON r.vehicle_id = v.vehicle_id
      LEFT JOIN charging_sessions cs ON cs.reservation_id = r.reservation_id
      LEFT JOIN payments p ON p.session_id = cs.session_id AND UPPER(p.status) = 'SUCCESS'
      WHERE r.reservation_id = $1 AND v.user_id = $2;
    `;

    const result = await pool.query(query, [reservationId, userId]);

    if (result.rowCount === 0) {
      return res.status(404).json({ ok: false, error: "Reservation not found." });
    }

    const row = result.rows[0];

    res.json({
      ok: true,
      reservationId: row.reservation_id,
      bookingCode: row.booking_code,
      paymentStatus: row.payment_status || "PENDING",
      payment: row.payment_id
        ? {
          paymentId: row.payment_id,
          transactionId: row.transaction_id,
          amount: row.amount,
          status: row.payment_record_status,
          paidAt: row.paid_at,
          paymentMethod: row.payment_method,
        }
        : null,
    });
  } catch (err) {
    console.error("Get payment status error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

export default router;
