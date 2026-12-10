// backend/routes/reservations.js
import express from "express";
import { requireAuth } from "../middleware/auth.js";
import { pool } from "../db.js";
import { sendCancellationAlert } from "../utils/reminderScheduler.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "../utils/queueService.js";
import {
  publishToUser,
  publishToStationOperator,
  publishStationAvailability,
} from "../utils/wsServer.js";

const router = express.Router();

// Auto-create reservations table and index if they don't exist yet
async function initReservationsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS reservations (
        reservation_id SERIAL PRIMARY KEY,
        booking_code VARCHAR(50) NOT NULL UNIQUE,
        slot_start TIMESTAMPTZ NOT NULL,
        slot_end TIMESTAMPTZ NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED'
          CHECK (status IN ('CONFIRMED', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'Confirmed', 'Active', 'Completed', 'Cancelled', 'No-Show')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        checked_in_at TIMESTAMPTZ,
        vehicle_id INT NOT NULL REFERENCES vehicles (vehicle_id) ON DELETE RESTRICT ON UPDATE CASCADE,
        charger_id INT REFERENCES chargers (charger_id) ON DELETE RESTRICT ON UPDATE CASCADE,
        CONSTRAINT chk_slot_order CHECK (slot_end > slot_start)
      );
      CREATE INDEX IF NOT EXISTS idx_reservations_charger_slot ON reservations (charger_id, slot_start, slot_end);
    `);
  } catch (err) {
    console.error("Error ensuring reservations table:", err.message);
  }
}
initReservationsTable();

// -------------------------------------------------------------
// 1. GET /api/stations/:id/chargers
// Retrieves chargers belonging to a station, filtered by vehicle connector compatibility
// -------------------------------------------------------------
router.get("/api/stations/:id/chargers", requireAuth, async (req, res) => {
  const stationId = parseInt(req.params.id, 10);
  const vehicleId = req.query.vehicleId ? parseInt(req.query.vehicleId, 10) : null;

  if (isNaN(stationId)) {
    return res.status(400).json({ ok: false, error: "Invalid station ID" });
  }

  try {
    // If vehicleId is provided, fetch its compatible connector types
    let compatibleConnectorIds = [];
    if (vehicleId) {
      const vComp = await pool.query(
        `SELECT connector_type_id FROM vehicle_connector_compatibility WHERE vehicle_id = $1`,
        [vehicleId]
      );
      compatibleConnectorIds = vComp.rows.map((r) => r.connector_type_id);
    }

    const query = `
      SELECT
        c.charger_id AS id,
        c.label,
        c.power_kw,
        c.status,
        c.station_id,
        ct.connector_type_id,
        ct.code AS connector_code,
        ct.current_type,
        ct.description AS connector_description,
        s.name AS station_name,
        s.address AS station_address,
        COALESCE(s.tariff_per_kwh, 0) AS tariff_per_kwh
      FROM chargers c
      JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
      JOIN stations s ON c.station_id = s.station_id
      WHERE c.station_id = $1
      ORDER BY c.charger_id;
    `;

    const result = await pool.query(query, [stationId]);

    const chargers = result.rows.map((ch) => {
      const isCompatible =
        compatibleConnectorIds.length === 0 ||
        compatibleConnectorIds.includes(ch.connector_type_id);
      
      const isOperational =
        ch.status &&
        ["AVAILABLE", "Available", "OPERATIONAL", "Operational", "PARTIAL", "PARTIALLY_AVAILABLE"].includes(
          String(ch.status).trim()
        );

      return {
        ...ch,
        power_kw: Number(ch.power_kw),
        tariff_per_kwh: Number(ch.tariff_per_kwh),
        isCompatible,
        isOperational,
      };
    });

    res.json({ ok: true, chargers });
  } catch (e) {
    console.error("Get chargers error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// -------------------------------------------------------------
// 2. GET /api/chargers/:id/slots
// Generates standard charging time slots for a charger and marks occupied/available
// -------------------------------------------------------------
router.get("/api/chargers/:id/slots", requireAuth, async (req, res) => {
  const chargerId = parseInt(req.params.id, 10);
  const dateStr = req.query.date || new Date().toISOString().split("T")[0]; // YYYY-MM-DD

  if (isNaN(chargerId)) {
    return res.status(400).json({ ok: false, error: "Invalid charger ID" });
  }

  try {
    // 1. Fetch charger and station tariff info
    const chRes = await pool.query(
      `SELECT c.charger_id, c.label, c.power_kw, c.status, s.tariff_per_kwh, s.name AS station_name
       FROM chargers c
       JOIN stations s ON c.station_id = s.station_id
       WHERE c.charger_id = $1`,
      [chargerId]
    );

    if (chRes.rowCount === 0) {
      return res.status(404).json({ ok: false, error: "Charger not found" });
    }

    const charger = chRes.rows[0];
    const tariff = Number(charger.tariff_per_kwh) || 15.0;

    // 2. Fetch active/confirmed reservations for this charger on the requested date
    const dayStart = `${dateStr}T00:00:00.000Z`;
    const dayEnd = `${dateStr}T23:59:59.999Z`;

    const resvRes = await pool.query(
      `SELECT reservation_id, slot_start, slot_end, status
       FROM reservations
       WHERE charger_id = $1
         AND UPPER(status) IN ('CONFIRMED', 'ACTIVE')
         AND (slot_start < $3 AND slot_end > $2)`,
      [chargerId, dayStart, dayEnd]
    );

    const existingBookings = resvRes.rows;

    // 3. Generate hourly charging slots from 06:00 to 22:00
    const slots = [];
    const now = new Date();

    for (let hour = 6; hour < 22; hour++) {
      const padHourStart = String(hour).padStart(2, "0");
      const padHourEnd = String(hour + 1).padStart(2, "0");

      const slotStart = new Date(`${dateStr}T${padHourStart}:00:00`);
      const slotEnd = new Date(`${dateStr}T${padHourEnd}:00:00`);

      // Check if slot overlaps with any active/confirmed reservation
      const isOccupied = existingBookings.some((b) => {
        const bStart = new Date(b.slot_start);
        const bEnd = new Date(b.slot_end);
        return slotStart < bEnd && slotEnd > bStart;
      });

      // Check if slot has already passed in real-time
      const isPast = slotEnd <= now;

      // Determine visual state as required:
      // 'available' (light grey) | 'occupied' (dark grey) | 'disabled' (muted grey)
      let state = "available";
      if (isOccupied) state = "occupied";
      else if (isPast) state = "disabled";

      slots.push({
        slotId: `${chargerId}_${dateStr}_${padHourStart}00`,
        startTimeStr: `${padHourStart}:00`,
        endTimeStr: `${padHourEnd}:00`,
        slotStart: slotStart.toISOString(),
        slotEnd: slotEnd.toISOString(),
        isAvailable: state === "available",
        isOccupied,
        isPast,
        state, // "available" | "occupied" | "disabled"
        tariff,
        estimatedCost: Math.round(Number(charger.power_kw) * 0.75 * tariff), // typical 45-min charging session
      });
    }

    res.json({
      ok: true,
      chargerId,
      date: dateStr,
      tariff,
      slots,
    });
  } catch (e) {
    console.error("Get slots error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// -------------------------------------------------------------
// 3. POST /api/bookings
// Transaction-safe atomic booking creation with concurrency locking
// -------------------------------------------------------------
router.post("/api/bookings", requireAuth, async (req, res) => {
  const { vehicleId, chargerId, slotStart, slotEnd } = req.body;
  const userId = req.user.userId;

  if (!vehicleId || !chargerId || !slotStart || !slotEnd) {
    return res.status(400).json({
      ok: false,
      error: "vehicleId, chargerId, slotStart, and slotEnd are all required.",
    });
  }

  const startDate = new Date(slotStart);
  const endDate = new Date(slotEnd);

  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime()) || endDate <= startDate) {
    return res.status(400).json({ ok: false, error: "Invalid slot time range." });
  }

  // Enforce rule: Users cannot book with another user's vehicle
  const vCheck = await pool.query(
    `SELECT vehicle_id, registration_no FROM vehicles WHERE vehicle_id = $1 AND user_id = $2`,
    [vehicleId, userId]
  );

  if (vCheck.rowCount === 0) {
    return res.status(403).json({
      ok: false,
      error: "Unauthorized: You can only book reservations with your own registered vehicle.",
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Exclusively lock the requested charger record to serialize concurrent booking attempts
    const chLock = await client.query(
      `SELECT c.charger_id, c.label, c.status, c.power_kw, s.station_id, s.name AS station_name, s.tariff_per_kwh
       FROM chargers c
       JOIN stations s ON c.station_id = s.station_id
       WHERE c.charger_id = $1
       FOR UPDATE`,
      [chargerId]
    );

    if (chLock.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Charger bay not found." });
    }

    const charger = chLock.rows[0];

    // 2. Verify charger operational status
    const statusUpper = String(charger.status || "").toUpperCase();
    if (["OFFLINE", "FAULT", "INACTIVE", "UNDER_MAINTENANCE"].includes(statusUpper)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        ok: false,
        error: `This charger bay is currently ${charger.status} and cannot be reserved.`,
      });
    }

    // 3. Pre-flight check for overlapping active or confirmed reservations
    const overlapCheck = await client.query(
      `SELECT COUNT(*)::int AS active_overlaps
       FROM reservations
       WHERE charger_id = $1
         AND UPPER(status) IN ('CONFIRMED', 'ACTIVE')
         AND (slot_start < $3 AND slot_end > $2)`,
      [chargerId, startDate.toISOString(), endDate.toISOString()]
    );

    if (overlapCheck.rows[0].active_overlaps > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        ok: false,
        error: "This charging slot has just been reserved by another user. Please select another slot.",
      });
    }

    // 4. Generate unique readable booking reference code
    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const randomHex = Math.random().toString(36).substring(2, 6).toUpperCase();
    const bookingCode = `BK-${dateTag}-${charger.charger_id}${randomHex}`;

    // 5. Insert confirmed reservation record
    const insertRes = await client.query(
      `INSERT INTO reservations (
         vehicle_id, charger_id, slot_start, slot_end, booking_code, status
       ) VALUES ($1, $2, $3, $4, $5, 'CONFIRMED')
       RETURNING reservation_id, booking_code, slot_start, slot_end, status, created_at`,
      [vehicleId, chargerId, startDate.toISOString(), endDate.toISOString(), bookingCode]
    );

    const reservation = insertRes.rows[0];

    // 6. Optional: Insert notification record if table exists
    try {
      await client.query(
        `INSERT INTO notifications (user_id, type, message)
         VALUES ($1, 'BOOKING_CONFIRMED', $2)`,
        [
          userId,
          `Booking ${bookingCode} confirmed at ${charger.station_name} (Bay ${charger.label}) for ${startDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
        ]
      );
    } catch {
      // Ignore notification table errors if notifications table is omitted
    }

    await client.query("COMMIT");

    publishToUser(userId, "BOOKING_CREATED", {
      reservationId: reservation.reservation_id,
      bookingCode: reservation.booking_code,
    });
    publishToUser(userId, "NOTIFICATION_CREATED", {
      type: "BOOKING_CONFIRMED",
      reservationId: reservation.reservation_id,
    });
    publishToStationOperator(charger.station_id, "BOOKING_CREATED", {
      stationId: charger.station_id,
      reservationId: reservation.reservation_id,
      bookingCode: reservation.booking_code,
    });
    publishStationAvailability("CHARGER_STATUS_CHANGED", {
      stationId: charger.station_id,
      chargerId,
      status: charger.status,
    });

    res.status(201).json({
      ok: true,
      message: "Charging slot reserved successfully!",
      booking: {
        ...reservation,
        stationName: charger.station_name,
        chargerLabel: charger.label,
        powerKw: charger.power_kw,
        tariff: charger.tariff_per_kwh,
        vehicleRegNo: vCheck.rows[0].registration_no,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Booking transaction error:", err);
    res.status(500).json({ ok: false, error: "Failed to complete reservation: " + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// 4. GET /api/me/bookings
// Retrieves all reservations for the authenticated user
// -------------------------------------------------------------
router.get("/api/me/bookings", requireAuth, async (req, res) => {
  const userId = req.user.userId;

  try {
    const query = `
      SELECT
        r.reservation_id AS id,
        r.booking_code,
        r.slot_start,
        r.slot_end,
        r.status,
        COALESCE(r.payment_status, 'PENDING') AS payment_status,
        r.created_at,
        v.registration_no,
        vc.code AS vehicle_category,
        c.label AS charger_label,
        c.power_kw,
        ct.code AS connector_code,
        ct.current_type,
        s.station_id,
        s.name AS station_name,
        s.address AS station_address,
        COALESCE(s.tariff_per_kwh, 0) AS tariff_per_kwh,
        p.transaction_id,
        p.amount AS paid_amount
      FROM reservations r
      JOIN vehicles v ON r.vehicle_id = v.vehicle_id
      JOIN vehicle_categories vc ON v.category_id = vc.category_id
      JOIN chargers c ON r.charger_id = c.charger_id
      JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
      JOIN stations s ON c.station_id = s.station_id
      LEFT JOIN payments p ON p.reservation_id = r.reservation_id AND UPPER(p.status) = 'SUCCESS'
      WHERE v.user_id = $1
      ORDER BY r.slot_start DESC;
    `;

    const result = await pool.query(query, [userId]);
    res.json({ ok: true, bookings: result.rows });
  } catch (e) {
    console.error("Get user bookings error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// -------------------------------------------------------------
// 5. POST /api/bookings/:id/cancel
// Cancels an active or confirmed reservation
// -------------------------------------------------------------
router.post("/api/bookings/:id/cancel", requireAuth, async (req, res) => {
  const reservationId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(reservationId)) {
    return res.status(400).json({ ok: false, error: "Invalid booking ID" });
  }

  try {
    const updateRes = await pool.query(
      `UPDATE reservations
       SET status = 'CANCELLED'
       WHERE reservation_id = $1
         AND vehicle_id IN (SELECT vehicle_id FROM vehicles WHERE user_id = $2)
         AND UPPER(status) IN ('CONFIRMED', 'ACTIVE')
       RETURNING reservation_id, booking_code, status`,
      [reservationId, userId]
    );

    if (updateRes.rowCount === 0) {
      return res.status(404).json({
        ok: false,
        error: "Booking not found or cannot be cancelled.",
      });
    }

    const cancelledBooking = updateRes.rows[0];

    // Fetch station & charger info for cancellation notification + queue promotion
    const stRes = await pool.query(
      `SELECT s.station_id, s.name AS station_name, c.charger_id
       FROM reservations r
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE r.reservation_id = $1`,
      [reservationId]
    );
    const stationName = stRes.rows[0]?.station_name || "charging station";
    const stationId = stRes.rows[0]?.station_id || null;
    const chargerId = stRes.rows[0]?.charger_id || null;

    // Dispatch automated cancellation reminder
    await sendCancellationAlert(
      userId,
      reservationId,
      cancelledBooking.booking_code,
      stationName
    );

    // Promote next eligible queued user if a charger at this station is free
    let nextOffer = null;
    if (stationId) {
      const qClient = await pool.connect();
      try {
        await qClient.query("BEGIN");
        nextOffer = await promoteNextQueuedUser(qClient, stationId, chargerId);
        await qClient.query("COMMIT");
      } catch (qErr) {
        await qClient.query("ROLLBACK");
        console.warn("Queue promotion after cancel failed:", qErr.message);
      } finally {
        qClient.release();
      }
    }

    publishToUser(userId, "BOOKING_CANCELLED", { reservationId, bookingCode: cancelledBooking.booking_code });
    publishToUser(userId, "NOTIFICATION_CREATED", { type: "BOOKING_CANCELLED", reservationId });
    if (stationId) {
      publishToStationOperator(stationId, "BOOKING_CANCELLED", { stationId, reservationId });
      publishStationAvailability("CHARGER_STATUS_CHANGED", { stationId, chargerId, status: "AVAILABLE" });
    }
    if (nextOffer) emitQueueOfferEvents(nextOffer);

    res.json({
      ok: true,
      message: "Reservation cancelled successfully.",
      cancelledBooking,
    });
  } catch (e) {
    console.error("Cancel booking error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// -------------------------------------------------------------
// 6. POST /api/bookings/:id/checkin
// Checks in a CONFIRMED reservation within its allowed window, locks charger
// as OCCUPIED, and starts a live charging session.
// -------------------------------------------------------------
router.post("/api/bookings/:id/checkin", requireAuth, async (req, res) => {
  const reservationId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(reservationId)) {
    return res.status(400).json({ ok: false, error: "Invalid booking ID" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const rRes = await client.query(
      `SELECT
         r.reservation_id,
         r.booking_code,
         r.slot_start,
         r.slot_end,
         r.status,
         r.charger_id,
         v.user_id,
         c.status AS charger_status,
         c.label AS charger_label,
         s.station_id,
         s.name AS station_name,
         COALESCE(s.tariff_per_kwh, 18.50) AS tariff_per_kwh
       FROM reservations r
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE r.reservation_id = $1
       FOR UPDATE OF r`,
      [reservationId]
    );

    if (rRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Reservation not found." });
    }

    const resv = rRes.rows[0];
    if (Number(resv.user_id) !== Number(userId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ ok: false, error: "Unauthorized." });
    }

    if (String(resv.status).toUpperCase() !== "CONFIRMED") {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, error: `Cannot check in a ${resv.status} reservation.` });
    }

    // Check-in window: allowed from 15 mins before slot_start up to slot_end
    // Note: DB constraint chk_checkin_after_start requires checked_in_at >= slot_start,
    // so if user checks in slightly early (within 15 min), clamp checked_in_at to GREATEST(NOW(), slot_start).
    const now = new Date();
    const slotStart = new Date(resv.slot_start);
    const slotEnd = new Date(resv.slot_end);
    const earliestCheckin = new Date(slotStart.getTime() - 15 * 60 * 1000);

    if (now < earliestCheckin) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        ok: false,
        error: "Check-in is allowed starting 15 minutes before your scheduled slot.",
      });
    }
    if (now > slotEnd) {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, error: "This reservation slot has already ended." });
    }

    const chStatus = String(resv.charger_status || "").toUpperCase();
    if (["FAULT", "OFFLINE", "OCCUPIED"].includes(chStatus)) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        ok: false,
        error: `Charger ${resv.charger_label} is currently ${chStatus}.`,
      });
    }

    await client.query(
      `UPDATE reservations
       SET status = 'ACTIVE',
           checked_in_at = GREATEST(NOW(), slot_start)
       WHERE reservation_id = $1`,
      [reservationId]
    );

    await client.query(
      `UPDATE chargers SET status = 'OCCUPIED' WHERE charger_id = $1`,
      [resv.charger_id]
    );

    const sessRes = await client.query(
      `INSERT INTO charging_sessions (reservation_id, start_time, energy_kwh, tariff_applied)
       VALUES ($1, NOW(), 0.00, $2)
       ON CONFLICT (reservation_id) DO UPDATE SET start_time = EXCLUDED.start_time
       RETURNING session_id, start_time, energy_kwh, tariff_applied`,
      [reservationId, resv.tariff_per_kwh]
    );

    const session = sessRes.rows[0];

    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'SESSION_STARTED', $2, $3)`,
      [
        userId,
        `Charging started for ${resv.booking_code} at ${resv.station_name} (Bay ${resv.charger_label}).`,
        reservationId,
      ]
    );

    await client.query("COMMIT");

    publishToUser(userId, "SESSION_STARTED", {
      sessionId: session.session_id,
      reservationId,
      stationName: resv.station_name,
      chargerLabel: resv.charger_label,
    });
    publishToStationOperator(resv.station_id, "SESSION_STARTED", {
      stationId: resv.station_id,
      sessionId: session.session_id,
      chargerId: resv.charger_id,
    });
    publishToStationOperator(resv.station_id, "CHARGER_STATUS_CHANGED", {
      stationId: resv.station_id,
      chargerId: resv.charger_id,
      status: "OCCUPIED",
    });
    publishStationAvailability("CHARGER_STATUS_CHANGED", {
      stationId: resv.station_id,
      chargerId: resv.charger_id,
      status: "OCCUPIED",
    });

    res.json({
      ok: true,
      message: "Checked in! Charging session started.",
      session,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Check-in error:", err);
    res.status(500).json({ ok: false, error: "Check-in failed: " + err.message });
  } finally {
    client.release();
  }
});

export default router;
