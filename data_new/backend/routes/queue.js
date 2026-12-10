// backend/routes/queue.js
import express from "express";
import { pool } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "../utils/queueService.js";
import { publishToUser, publishToStationOperator, publishStationAvailability } from "../utils/wsServer.js";

const router = express.Router();

// -------------------------------------------------------------
// 1. POST /api/queue/join
// Join the waiting queue for a station with an owned vehicle
// -------------------------------------------------------------
router.post("/api/queue/join", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  const stationId = parseInt(req.body.stationId, 10);
  const vehicleId = parseInt(req.body.vehicleId, 10);

  if (isNaN(stationId) || isNaN(vehicleId)) {
    return res.status(400).json({ ok: false, error: "Valid stationId and vehicleId are required." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Verify vehicle ownership
    const vRes = await client.query(
      `SELECT v.vehicle_id, v.registration_no, vc.queue_rank, vc.code AS category_code
       FROM vehicles v
       JOIN vehicle_categories vc ON v.category_id = vc.category_id
       WHERE v.vehicle_id = $1 AND v.user_id = $2`,
      [vehicleId, userId]
    );
    if (vRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(403).json({ ok: false, error: "You can only join the queue with your own vehicle." });
    }

    // Verify station exists
    const stRes = await client.query(
      `SELECT station_id, name FROM stations WHERE station_id = $1`,
      [stationId]
    );
    if (stRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Station not found." });
    }

    // Prevent duplicate active queue entry for the same vehicle at this station
    const dupRes = await client.query(
      `SELECT queue_id, status FROM waiting_queue_entries
       WHERE station_id = $1 AND vehicle_id = $2 AND UPPER(status) IN ('WAITING', 'ASSIGNED')`,
      [stationId, vehicleId]
    );
    if (dupRes.rowCount > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ ok: false, error: "This vehicle is already in the queue at this station." });
    }

    const insRes = await client.query(
      `INSERT INTO waiting_queue_entries (station_id, vehicle_id, status)
       VALUES ($1, $2, 'WAITING')
       RETURNING queue_id, join_time, status, station_id, vehicle_id`,
      [stationId, vehicleId]
    );

    const entry = insRes.rows[0];

    // Calculate live position based on queue_rank + join_time
    const posRes = await client.query(
      `SELECT COUNT(*)::int AS ahead
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       JOIN vehicle_categories vc ON v.category_id = vc.category_id
       WHERE wq.station_id = $1
         AND UPPER(wq.status) IN ('WAITING', 'ASSIGNED')
         AND (
           vc.queue_rank < $2
           OR (vc.queue_rank = $2 AND wq.join_time < $3)
         )`,
      [stationId, vRes.rows[0].queue_rank, entry.join_time]
    );

    const position = posRes.rows[0].ahead + 1;

    await client.query(
      `INSERT INTO notifications (user_id, type, message)
       VALUES ($1, 'QUEUE_JOINED', $2)`,
      [
        userId,
        `Joined waiting queue at ${stRes.rows[0].name} for ${vRes.rows[0].registration_no}. Current position: #${position}.`,
      ]
    );

    await client.query("COMMIT");

    publishToUser(userId, "QUEUE_UPDATED", { stationId, queueId: entry.queue_id, position });
    publishToStationOperator(stationId, "QUEUE_UPDATED", { stationId });

    res.status(201).json({
      ok: true,
      message: `Joined queue at position #${position}`,
      queueEntry: {
        ...entry,
        stationName: stRes.rows[0].name,
        position,
        estimatedWaitMinutes: position * 15,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Join queue error:", err);
    res.status(500).json({ ok: false, error: "Failed to join queue: " + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// 2. GET /api/queue/my
// Returns the authenticated user's active & recent queue entries with live position
// -------------------------------------------------------------
router.get("/api/queue/my", requireAuth, async (req, res) => {
  const userId = req.user.userId;

  try {
    const result = await pool.query(
      `SELECT
         wq.queue_id,
         wq.join_time,
         wq.status,
         wq.offer_expires_at,
         wq.station_id,
         wq.vehicle_id,
         wq.reservation_id,
         s.name AS station_name,
         s.address AS station_address,
         v.registration_no,
         vc.code AS category_code,
         vc.queue_rank,
         (
           SELECT COUNT(*)::int + 1
           FROM waiting_queue_entries w2
           JOIN vehicles v2 ON w2.vehicle_id = v2.vehicle_id
           JOIN vehicle_categories vc2 ON v2.category_id = vc2.category_id
           WHERE w2.station_id = wq.station_id
             AND UPPER(w2.status) IN ('WAITING', 'ASSIGNED')
             AND (
               vc2.queue_rank < vc.queue_rank
               OR (vc2.queue_rank = vc.queue_rank AND w2.join_time < wq.join_time)
             )
         ) AS position
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       JOIN vehicle_categories vc ON v.category_id = vc.category_id
       JOIN stations s ON wq.station_id = s.station_id
       WHERE v.user_id = $1
         AND UPPER(wq.status) IN ('WAITING', 'ASSIGNED')
       ORDER BY wq.join_time DESC`,
      [userId]
    );

    const entries = result.rows.map((row) => ({
      ...row,
      estimatedWaitMinutes: Number(row.position || 1) * 15,
    }));

    res.json({ ok: true, queueEntries: entries });
  } catch (err) {
    console.error("Get my queue error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// -------------------------------------------------------------
// 3. POST /api/queue/:id/accept
// Accepts an active queue offer and creates a CONFIRMED reservation atomically
// -------------------------------------------------------------
router.post("/api/queue/:id/accept", requireAuth, async (req, res) => {
  const queueId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(queueId)) {
    return res.status(400).json({ ok: false, error: "Invalid queue ID." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const qRes = await client.query(
      `SELECT wq.*, v.user_id, v.registration_no, s.name AS station_name, s.tariff_per_kwh
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       JOIN stations s ON wq.station_id = s.station_id
       WHERE wq.queue_id = $1
       FOR UPDATE OF wq`,
      [queueId]
    );

    if (qRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Queue entry not found." });
    }

    const entry = qRes.rows[0];
    if (Number(entry.user_id) !== Number(userId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ ok: false, error: "Unauthorized." });
    }

    if (String(entry.status).toUpperCase() !== "ASSIGNED") {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, error: "This queue entry does not have an active offer." });
    }

    if (entry.offer_expires_at && new Date(entry.offer_expires_at) <= new Date()) {
      await client.query(
        `UPDATE waiting_queue_entries SET status = 'CANCELLED' WHERE queue_id = $1`,
        [queueId]
      );
      await client.query("COMMIT");
      return res.status(410).json({ ok: false, error: "This offer has expired." });
    }

    // Find an available compatible charger at this station for the next 1 hour
    const slotStart = new Date();
    const slotEnd = new Date(slotStart.getTime() + 60 * 60 * 1000);

    const chRes = await client.query(
      `SELECT c.charger_id, c.label, c.power_kw
       FROM chargers c
       WHERE c.station_id = $1
         AND UPPER(c.status) = 'AVAILABLE'
         AND (
           EXISTS (
             SELECT 1 FROM vehicle_connector_compatibility vcc
             WHERE vcc.vehicle_id = $2 AND vcc.connector_type_id = c.connector_type_id
           )
           OR NOT EXISTS (
             SELECT 1 FROM vehicle_connector_compatibility vcc2
             WHERE vcc2.vehicle_id = $2
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM reservations r
           WHERE r.charger_id = c.charger_id
             AND UPPER(r.status) IN ('CONFIRMED', 'ACTIVE')
             AND (r.slot_start < $4 AND r.slot_end > $3)
         )
       ORDER BY c.charger_id
       LIMIT 1
       FOR UPDATE OF c SKIP LOCKED`,
      [entry.station_id, entry.vehicle_id, slotStart.toISOString(), slotEnd.toISOString()]
    );

    if (chRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        ok: false,
        error: "No compatible charger is currently free at this station. Please remain in queue.",
      });
    }

    const charger = chRes.rows[0];
    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const randomHex = Math.random().toString(36).substring(2, 6).toUpperCase();
    const bookingCode = `BK-Q-${dateTag}-${charger.charger_id}${randomHex}`;

    const insRes = await client.query(
      `INSERT INTO reservations (vehicle_id, charger_id, slot_start, slot_end, booking_code, status)
       VALUES ($1, $2, $3, $4, $5, 'CONFIRMED')
       RETURNING reservation_id, booking_code, slot_start, slot_end, status`,
      [entry.vehicle_id, charger.charger_id, slotStart.toISOString(), slotEnd.toISOString(), bookingCode]
    );

    const reservation = insRes.rows[0];

    await client.query(
      `UPDATE waiting_queue_entries
       SET status = 'SERVED', reservation_id = $2
       WHERE queue_id = $1`,
      [queueId, reservation.reservation_id]
    );

    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'BOOKING_CONFIRMED', $2, $3)`,
      [
        userId,
        `Queue offer accepted! Booking ${bookingCode} confirmed at ${entry.station_name} (Bay ${charger.label}).`,
        reservation.reservation_id,
      ]
    );

    await client.query("COMMIT");

    publishToUser(userId, "BOOKING_CREATED", { reservationId: reservation.reservation_id, bookingCode });
    publishToUser(userId, "QUEUE_UPDATED", { stationId: entry.station_id, queueId, status: "SERVED" });
    publishToStationOperator(entry.station_id, "BOOKING_CREATED", { stationId: entry.station_id, bookingCode });
    publishToStationOperator(entry.station_id, "QUEUE_UPDATED", { stationId: entry.station_id });
    publishStationAvailability("CHARGER_STATUS_CHANGED", {
      stationId: entry.station_id,
      chargerId: charger.charger_id,
      status: "CONFIRMED",
    });

    res.json({
      ok: true,
      message: "Queue offer accepted and reservation confirmed!",
      booking: {
        ...reservation,
        stationName: entry.station_name,
        chargerLabel: charger.label,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Accept queue offer error:", err);
    res.status(500).json({ ok: false, error: "Failed to accept offer: " + err.message });
  } finally {
    client.release();
  }
});

// -------------------------------------------------------------
// 4. POST /api/queue/:id/decline
// Declines an offer or leaves the queue, promoting the next waiting user
// -------------------------------------------------------------
router.post("/api/queue/:id/decline", requireAuth, async (req, res) => {
  const queueId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(queueId)) {
    return res.status(400).json({ ok: false, error: "Invalid queue ID." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const qRes = await client.query(
      `SELECT wq.queue_id, wq.station_id, wq.status, v.user_id
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       WHERE wq.queue_id = $1
       FOR UPDATE OF wq`,
      [queueId]
    );

    if (qRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Queue entry not found." });
    }

    const entry = qRes.rows[0];
    if (Number(entry.user_id) !== Number(userId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ ok: false, error: "Unauthorized." });
    }

    const wasAssigned = String(entry.status).toUpperCase() === "ASSIGNED";

    await client.query(
      `UPDATE waiting_queue_entries SET status = 'CANCELLED' WHERE queue_id = $1`,
      [queueId]
    );

    let nextOffer = null;
    if (wasAssigned) {
      nextOffer = await promoteNextQueuedUser(client, entry.station_id, null);
    }

    await client.query("COMMIT");

    publishToUser(userId, "QUEUE_UPDATED", { stationId: entry.station_id, queueId, status: "CANCELLED" });
    publishToStationOperator(entry.station_id, "QUEUE_UPDATED", { stationId: entry.station_id });
    if (nextOffer) emitQueueOfferEvents(nextOffer);

    res.json({ ok: true, message: "Removed from queue." });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Decline queue error:", err);
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

export default router;
