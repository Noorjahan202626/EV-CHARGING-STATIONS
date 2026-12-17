// backend/routes/reservations.js
import express from "express";
import { requireAuth } from "../middleware/auth.js";
import { pool } from "../db.js";
import { getLockTimeoutMs, respondToConcurrencyError, setPostgresLockTimeout } from "../os-engine/transactionPolicy.js";
import { countActiveReservationOverlaps, lockChargerForBooking } from "../os-engine/bookingLock.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "../utils/queueService.js";
import {
  publishToUser,
  publishToStationOperator,
  publishStationAvailability,
} from "../utils/wsServer.js";
import { BOOKING_TIME_ZONE, createKolkataDayWindow, generateKolkataSlotWindows, getKolkataDateString, isCancellationAllowed, isCheckinGraceExpired, isKolkataBookingSlot, isKolkataSlotNotStarted, overlapsReservation } from "../utils/reservationTime.js";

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
          CHECK (status IN ('CONFIRMED', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'QUEUED', 'Confirmed', 'Active', 'Completed', 'Cancelled', 'No-Show', 'Queued')),
        payment_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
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
  const dateStr = req.query.date || getKolkataDateString();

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

    // Use PostgreSQL's clock and Kolkata calendar boundaries for both filtering and display.
    const serverClock = await pool.query("SELECT clock_timestamp() AS server_now");
    const now = new Date(serverClock.rows[0].server_now);
    let dayWindow;
    try {
      dayWindow = createKolkataDayWindow(dateStr);
    } catch (error) {
      return res.status(400).json({ ok: false, error: error.message });
    }

    // 2. Fetch real active/confirmed reservations overlapping the Kolkata day.
    const resvRes = await pool.query(
      `SELECT reservation_id, slot_start, slot_end, status
       FROM reservations
       WHERE charger_id = $1
         AND UPPER(status) IN ('CONFIRMED', 'ACTIVE')
         AND (slot_start < $3 AND slot_end > $2)`,
      [chargerId, dayWindow.dayStart.toISOString(), dayWindow.dayEnd.toISOString()]
    );

    const existingBookings = resvRes.rows;

    // 3. Generate hourly slots from 08:00 through 22:00 Asia/Kolkata.
    const slots = [];

    for (const { hour, slotStart, slotEnd } of generateKolkataSlotWindows(dateStr)) {

      // Check if slot overlaps with any active/confirmed reservation
      const isOccupied = existingBookings.some((booking) => overlapsReservation(slotStart, slotEnd, booking));

      // A slot is bookable only if it has not started yet.
      const isPast = slotStart.getTime() < now.getTime();

      let state = "available";
      if (isOccupied) state = "occupied";
      else if (isPast) state = "disabled";

      const timeOptions = { timeZone: BOOKING_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: true };

      slots.push({
        slotId: `${chargerId}_${dateStr}_${String(hour).padStart(2, "0")}00`,
        startTimeStr: slotStart.toLocaleTimeString("en-US", timeOptions),
        endTimeStr: slotEnd.toLocaleTimeString("en-US", timeOptions),
        slotStart: slotStart.toISOString(),
        slotEnd: slotEnd.toISOString(),
        isAvailable: !isOccupied && !isPast,
        isOccupied,
        isPast,
        state,
        tariff,
        estimatedCost: Math.round(Number(charger.power_kw) * 0.75 * tariff), // typical 45-min charging session
      });
    }

    res.json({
      ok: true,
      chargerId,
      date: dateStr,
      serverNow: now.toISOString(),
      timeZone: BOOKING_TIME_ZONE,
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
  const { vehicleId, chargerId, stationId, slotDate, slotStart, slotEnd } = req.body;
  const userId = req.user.userId;

  if (!vehicleId || !chargerId || !stationId || !slotDate || !slotStart || !slotEnd) {
    return res.status(400).json({
      ok: false,
      error: "vehicleId, stationId, chargerId, slotDate, slotStart, and slotEnd are all required.",
    });
  }

  const startDate = new Date(slotStart);
  const endDate = new Date(slotEnd);

  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime()) || endDate <= startDate) {
    return res.status(400).json({ ok: false, error: "Invalid slot time range." });
  }
  if (!isKolkataBookingSlot(slotDate, startDate, endDate)) {
    return res.status(400).json({ ok: false, error: "Choose a valid one-hour slot between 08:00 AM and 10:00 PM Asia/Kolkata." });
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

  let client = null;
  let releaseCharger = null;
  let transactionOpen = false;
  try {
    const lockTimeoutMs = getLockTimeoutMs();
    releaseCharger = await req.app.locals.osEngine.acquireCharger(chargerId, lockTimeoutMs);
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    await setPostgresLockTimeout(client, lockTimeoutMs);

    // 1. Exclusively lock the requested charger record to serialize concurrent booking attempts
    const charger = await lockChargerForBooking(client, chargerId);
    if (!charger) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Charger bay not found." });
    }
    if (Number(charger.station_id) !== Number(stationId)) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(400).json({ ok: false, error: "The selected charger does not belong to the selected station." });
    }

    const bookingClock = await client.query("SELECT clock_timestamp() AS server_now");
    if (!isKolkataSlotNotStarted(bookingClock.rows[0].server_now, startDate)) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(400).json({ ok: false, error: "This slot has already started. Please choose a future slot." });
    }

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
    const activeOverlaps = await countActiveReservationOverlaps(client, chargerId, startDate, endDate);
    if (activeOverlaps > 0) {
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
    transactionOpen = false;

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
      lockStatus: "GRANTED",
      message: "Charging slot reserved successfully!",
      booking: {
        ...reservation,
        stationName: charger.station_name,
        stationId: charger.station_id,
        chargerId: charger.charger_id,
        chargerLabel: charger.label,
        powerKw: charger.power_kw,
        tariff: charger.tariff_per_kwh,
        vehicleRegNo: vCheck.rows[0].registration_no,
      },
    });
  } catch (err) {
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve the original error */ }
      transactionOpen = false;
    }
    console.error("Booking transaction error:", err);
    const concurrencyResponse = respondToConcurrencyError(res, err, "Charger allocation");
    if (concurrencyResponse) return concurrencyResponse;
    res.status(500).json({ ok: false, error: "Failed to complete reservation: " + err.message });
  } finally {
    client?.release();
    releaseCharger?.();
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
        to_jsonb(r)->>'checkin_code' AS checkin_code,
        r.created_at,
        v.registration_no,
        vc.code AS vehicle_category,
        c.label AS charger_label,
        c.power_kw,
        c.charger_id,
        ct.code AS connector_code,
        ct.current_type,
        COALESCE(s.station_id, qs.station_id) AS station_id,
        COALESCE(s.name, qs.name) AS station_name,
        COALESCE(s.address, qs.address) AS station_address,
        COALESCE(s.tariff_per_kwh, 0) AS tariff_per_kwh,
        p.transaction_id,
        p.amount AS paid_amount
      FROM reservations r
      JOIN vehicles v ON r.vehicle_id = v.vehicle_id
      JOIN vehicle_categories vc ON v.category_id = vc.category_id
      LEFT JOIN chargers c ON r.charger_id = c.charger_id
      LEFT JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
      LEFT JOIN stations s ON c.station_id = s.station_id
      LEFT JOIN waiting_queue_entries wq ON wq.reservation_id = r.reservation_id
      LEFT JOIN stations qs ON qs.station_id = wq.station_id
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
// Cancels a confirmed reservation only before the 30-minute cutoff.
// -------------------------------------------------------------
router.post("/api/bookings/:id/cancel", requireAuth, async (req, res) => {
  const reservationId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(reservationId)) {
    return res.status(400).json({ ok: false, error: "Invalid booking ID" });
  }

  let client = null;
  let releaseStation = null;
  let transactionOpen = false;
  try {
    const location = await pool.query(
      `SELECT c.station_id, c.charger_id FROM reservations r
       JOIN chargers c ON c.charger_id = r.charger_id
       WHERE r.reservation_id = $1`,
      [reservationId]
    );
    if (!location.rowCount) return res.status(404).json({ ok: false, error: "Booking not found or cannot be cancelled." });

    const stationId = location.rows[0].station_id;
    const lockTimeoutMs = getLockTimeoutMs();
    releaseStation = await req.app.locals.osEngine.acquireStationQueuePermit(stationId, lockTimeoutMs);
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    await setPostgresLockTimeout(client, lockTimeoutMs);
    await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [stationId]);
    await client.query("SELECT charger_id FROM chargers WHERE charger_id = $1 FOR UPDATE", [location.rows[0].charger_id]);

    const bookingRes = await client.query(
      `SELECT r.reservation_id, r.booking_code, r.status, r.charger_id, r.slot_start,
              v.user_id, c.label AS charger_label, s.name AS station_name
       FROM reservations r
       JOIN vehicles v ON v.vehicle_id = r.vehicle_id
       JOIN chargers c ON c.charger_id = r.charger_id
       JOIN stations s ON s.station_id = c.station_id
       WHERE r.reservation_id = $1
       FOR UPDATE OF r`,
      [reservationId]
    );
    const booking = bookingRes.rows[0];
    if (!booking || Number(booking.user_id) !== Number(userId)) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ ok: false, error: "Booking not found or cannot be cancelled." });
    }
    if (String(booking.status).toUpperCase() === "ACTIVE") {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({ ok: false, error: "Stop the active charging session before ending this reservation." });
    }
    if (String(booking.status).toUpperCase() !== "CONFIRMED") {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ ok: false, error: "Booking not found or cannot be cancelled." });
    }

    const cutoffCheck = await client.query(
      `SELECT clock_timestamp() AS server_now,
              ($1::timestamptz - INTERVAL '30 minutes') AS cutoff`,
      [booking.slot_start]
    );
    if (!isCancellationAllowed(cutoffCheck.rows[0].server_now, booking.slot_start)) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({ ok: false, error: "Cancellation is available only before 30 minutes prior to the slot start." });
    }

    await client.query("UPDATE reservations SET status = 'CANCELLED' WHERE reservation_id = $1", [reservationId]);
    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'BOOKING_CANCELLED', $2, $3)`,
      [userId, `Booking Cancelled: Reservation ${booking.booking_code} at ${booking.station_name} has been cancelled.`, reservationId]
    );
    const nextOffer = await promoteNextQueuedUser(client, stationId, booking.charger_id);
    await client.query("COMMIT");
    transactionOpen = false;

    publishToUser(userId, "BOOKING_CANCELLED", { reservationId, bookingCode: booking.booking_code });
    publishToUser(userId, "NOTIFICATION_CREATED", { type: "BOOKING_CANCELLED", reservationId });
    publishToStationOperator(stationId, "BOOKING_CANCELLED", { stationId, reservationId });
    publishStationAvailability("CHARGER_STATUS_CHANGED", { stationId, chargerId: booking.charger_id, status: "AVAILABLE" });
    if (nextOffer) emitQueueOfferEvents(nextOffer);
    res.json({ ok: true, message: "Reservation cancelled successfully.", cancelledBooking: { ...booking, status: "CANCELLED" } });
  } catch (err) {
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      transactionOpen = false;
    }
    console.error("Cancel booking error:", err);
    const concurrencyResponse = respondToConcurrencyError(res, err, "Station cancellation");
    if (concurrencyResponse) return concurrencyResponse;
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    client?.release();
    releaseStation?.();
  }
});

// Session activation is intentionally operator-only. The reservation owner receives
// a six-digit code after demo payment and presents it to the station operator.
router.post("/api/bookings/:id/checkin", requireAuth, (_req, res) =>
  res.status(403).json({ ok: false, error: "Check-in must be verified by the station operator using your reservation code." })
);

export default router;
