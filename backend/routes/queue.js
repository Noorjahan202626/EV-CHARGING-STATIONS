// backend/routes/queue.js
import express from "express";
import { pool } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { getLockTimeoutMs, respondToConcurrencyError, setPostgresLockTimeout } from "../os-engine/transactionPolicy.js";
import { queueCategoryOrder, queueCategoryOrderSql, queueDisplacementOrderSql } from "../os-engine/queuePolicy.js";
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

  let client = null;
  let releaseStation = null;
  let transactionOpen = false;
  try {
    const lockTimeoutMs = getLockTimeoutMs();
    releaseStation = await req.app.locals.osEngine.acquireStationQueuePermit(stationId, lockTimeoutMs);
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    await setPostgresLockTimeout(client, lockTimeoutMs);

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
      `SELECT station_id, name FROM stations WHERE station_id = $1 FOR UPDATE`,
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

    // Fault-displaced first, then earliest join, then 2W < 3W < 4W.
    const posRes = await client.query(
      `SELECT COUNT(*)::int AS ahead
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       JOIN vehicle_categories vc ON v.category_id = vc.category_id
       WHERE wq.station_id = $1
         AND UPPER(wq.status) IN ('WAITING', 'ASSIGNED')
         AND (
           wq.reservation_id IS NOT NULL
           OR (
             wq.reservation_id IS NULL
             AND (
               wq.join_time < $2
               OR (wq.join_time = $2 AND (
                 ${queueCategoryOrderSql("vc")} < $3
                 OR (${queueCategoryOrderSql("vc")} = $3 AND (
                   vc.queue_rank < $4
                   OR (vc.queue_rank = $4 AND wq.queue_id < $5)
                 ))
               ))
             )
           )
         )`,
      [stationId, entry.join_time, queueCategoryOrder(vRes.rows[0].category_code), vRes.rows[0].queue_rank, entry.queue_id]
    );

    const position = posRes.rows[0].ahead + 1;
    const immediateOffer = await promoteNextQueuedUser(client, stationId, null);
    const offeredToNewEntry = immediateOffer?.queueId === entry.queue_id;

    await client.query(
      `INSERT INTO notifications (user_id, type, message)
       VALUES ($1, 'QUEUE_JOINED', $2)`,
      [
        userId,
        `Joined waiting queue at ${stRes.rows[0].name} for ${vRes.rows[0].registration_no}. Current position: #${position}.`,
      ]
    );

    await client.query("COMMIT");
    transactionOpen = false;

    publishToUser(userId, "QUEUE_UPDATED", {
      stationId,
      queueId: entry.queue_id,
      position,
      status: offeredToNewEntry ? "ASSIGNED" : "WAITING",
    });
    publishToStationOperator(stationId, "QUEUE_UPDATED", { stationId });
    if (immediateOffer) emitQueueOfferEvents(immediateOffer);

    res.status(201).json({
      ok: true,
      message: offeredToNewEntry
        ? "A compatible charger is now held for your 5-minute queue offer."
        : `Joined queue at position #${position}`,
      queueEntry: {
        ...entry,
        status: offeredToNewEntry ? "ASSIGNED" : entry.status,
        stationName: stRes.rows[0].name,
        position,
        estimatedWaitMinutes: position * 15,
      },
      offer: offeredToNewEntry ? immediateOffer : undefined,
    });
  } catch (err) {
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      transactionOpen = false;
    }
    console.error("Join queue error:", err);
    const concurrencyResponse = respondToConcurrencyError(res, err, "Station queue");
    if (concurrencyResponse) return concurrencyResponse;
    res.status(500).json({ ok: false, error: "Failed to join queue: " + err.message });
  } finally {
    client?.release();
    releaseStation?.();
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
         wq.offered_reservation_id,
         offered.booking_code AS offered_booking_code,
         offered.slot_start AS offered_slot_start,
         offered.slot_end AS offered_slot_end,
         offered_charger.label AS offered_charger_label,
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
               ${queueDisplacementOrderSql("w2")} < ${queueDisplacementOrderSql("wq")}
               OR (
                 ${queueDisplacementOrderSql("w2")} = ${queueDisplacementOrderSql("wq")}
                 AND (
                   w2.join_time < wq.join_time
                   OR (w2.join_time = wq.join_time AND (
                     ${queueCategoryOrderSql("vc2")} < ${queueCategoryOrderSql("vc")}
                     OR (${queueCategoryOrderSql("vc2")} = ${queueCategoryOrderSql("vc")} AND (
                       vc2.queue_rank < vc.queue_rank
                       OR (vc2.queue_rank = vc.queue_rank AND w2.queue_id < wq.queue_id)
                     ))
                   ))
                 )
               )
             )
         ) AS position
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       JOIN vehicle_categories vc ON v.category_id = vc.category_id
       JOIN stations s ON wq.station_id = s.station_id
       LEFT JOIN reservations offered ON offered.reservation_id = wq.offered_reservation_id
       LEFT JOIN chargers offered_charger ON offered_charger.charger_id = offered.charger_id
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
// Accepts the CONFIRMED reservation held for an active queue offer
// -------------------------------------------------------------
router.post("/api/queue/:id/accept", requireAuth, async (req, res) => {
  const queueId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(queueId)) {
    return res.status(400).json({ ok: false, error: "Invalid queue ID." });
  }

  let client = null;
  let releaseStation = null;
  let transactionOpen = false;
  try {
    const queueStation = await pool.query(
      "SELECT station_id FROM waiting_queue_entries WHERE queue_id = $1",
      [queueId]
    );
    if (!queueStation.rowCount) return res.status(404).json({ ok: false, error: "Queue entry not found." });
    const lockTimeoutMs = getLockTimeoutMs();
    releaseStation = await req.app.locals.osEngine.acquireStationQueuePermit(queueStation.rows[0].station_id, lockTimeoutMs);
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    await setPostgresLockTimeout(client, lockTimeoutMs);
    await client.query(
      "SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE",
      [queueStation.rows[0].station_id]
    );

    const qRes = await client.query(
      `SELECT wq.*, v.user_id, v.registration_no, s.name AS station_name, s.tariff_per_kwh,
              offer.booking_code AS offered_booking_code, offer.slot_start AS offered_slot_start,
              offer.slot_end AS offered_slot_end, offer.status AS offered_status,
              offer.charger_id AS offered_charger_id, c.label AS offered_charger_label
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       JOIN stations s ON wq.station_id = s.station_id
       LEFT JOIN reservations offer ON offer.reservation_id = wq.offered_reservation_id
       LEFT JOIN chargers c ON c.charger_id = offer.charger_id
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
      if (entry.offered_reservation_id) {
        await client.query(
          `UPDATE reservations SET status = 'CANCELLED', charger_id = NULL
           WHERE reservation_id = $1 AND UPPER(status) = 'CONFIRMED'`,
          [entry.offered_reservation_id]
        );
      }
      if (entry.reservation_id) {
        await client.query(
          `UPDATE reservations r
           SET status = CASE WHEN EXISTS (
                 SELECT 1 FROM charging_sessions cs
                 WHERE cs.reservation_id = r.reservation_id AND cs.end_time IS NOT NULL
               ) THEN 'COMPLETED' ELSE 'CANCELLED' END,
               charger_id = CASE WHEN EXISTS (
                 SELECT 1 FROM charging_sessions cs
                 WHERE cs.reservation_id = r.reservation_id AND cs.end_time IS NOT NULL
               ) THEN r.charger_id ELSE NULL END
           WHERE r.reservation_id = $1 AND UPPER(r.status) = 'QUEUED'`,
          [entry.reservation_id]
        );
      }
      const nextOffer = await promoteNextQueuedUser(client, entry.station_id, entry.offered_charger_id || null);
      await client.query("COMMIT");
      transactionOpen = false;
      if (nextOffer) emitQueueOfferEvents(nextOffer);
      else if (entry.offered_charger_id) publishStationAvailability("CHARGER_STATUS_CHANGED", {
        stationId: entry.station_id,
        chargerId: entry.offered_charger_id,
        status: "AVAILABLE",
      });
      return res.status(410).json({ ok: false, error: "This offer has expired." });
    }

    if (!entry.offered_reservation_id || String(entry.offered_status).toUpperCase() !== "CONFIRMED") {
      await client.query("ROLLBACK");
      return res.status(409).json({ ok: false, error: "The offered booking is no longer available. Please rejoin the queue." });
    }

    const reservation = {
      reservation_id: entry.offered_reservation_id,
      booking_code: entry.offered_booking_code,
      slot_start: entry.offered_slot_start,
      slot_end: entry.offered_slot_end,
      status: entry.offered_status,
    };
    const charger = { charger_id: entry.offered_charger_id, label: entry.offered_charger_label };
    const bookingCode = reservation.booking_code;

    // The displaced reservation retains its identity until this replacement is accepted.
    if (entry.reservation_id) {
      await client.query(
        `UPDATE reservations r
         SET status = CASE WHEN EXISTS (
               SELECT 1 FROM charging_sessions cs
               WHERE cs.reservation_id = r.reservation_id AND cs.end_time IS NOT NULL
             ) THEN 'COMPLETED' ELSE 'CANCELLED' END,
             charger_id = CASE WHEN EXISTS (
               SELECT 1 FROM charging_sessions cs
               WHERE cs.reservation_id = r.reservation_id AND cs.end_time IS NOT NULL
             ) THEN r.charger_id ELSE NULL END
         WHERE r.reservation_id = $1 AND UPPER(r.status) = 'QUEUED'`,
        [entry.reservation_id]
      );
    }

    await client.query(
      `UPDATE waiting_queue_entries
       SET status = 'SERVED'
       WHERE queue_id = $1`,
      [queueId]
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
    transactionOpen = false;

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
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      transactionOpen = false;
    }
    console.error("Accept queue offer error:", err);
    const concurrencyResponse = respondToConcurrencyError(res, err, "Station queue");
    if (concurrencyResponse) return concurrencyResponse;
    res.status(500).json({ ok: false, error: "Failed to accept offer: " + err.message });
  } finally {
    client?.release();
    releaseStation?.();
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

  let client = null;
  let releaseStation = null;
  let transactionOpen = false;
  try {
    const queueStation = await pool.query(
      "SELECT station_id FROM waiting_queue_entries WHERE queue_id = $1",
      [queueId]
    );
    if (!queueStation.rowCount) return res.status(404).json({ ok: false, error: "Queue entry not found." });
    const lockTimeoutMs = getLockTimeoutMs();
    releaseStation = await req.app.locals.osEngine.acquireStationQueuePermit(queueStation.rows[0].station_id, lockTimeoutMs);
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    await setPostgresLockTimeout(client, lockTimeoutMs);
    await client.query(
      "SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE",
      [queueStation.rows[0].station_id]
    );

    const qRes = await client.query(
      `SELECT wq.queue_id, wq.station_id, wq.status, wq.reservation_id,
              wq.offered_reservation_id, offer.charger_id AS offered_charger_id, v.user_id
       FROM waiting_queue_entries wq
       JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
       LEFT JOIN reservations offer ON offer.reservation_id = wq.offered_reservation_id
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

    if (wasAssigned && entry.offered_reservation_id) {
      await client.query(
        `UPDATE reservations SET status = 'CANCELLED', charger_id = NULL
         WHERE reservation_id = $1 AND UPPER(status) = 'CONFIRMED'`,
        [entry.offered_reservation_id]
      );
    }

    if (entry.reservation_id) {
      await client.query(
        `UPDATE reservations r
         SET status = CASE WHEN EXISTS (
               SELECT 1 FROM charging_sessions cs
               WHERE cs.reservation_id = r.reservation_id AND cs.end_time IS NOT NULL
             ) THEN 'COMPLETED' ELSE 'CANCELLED' END,
             charger_id = CASE WHEN EXISTS (
               SELECT 1 FROM charging_sessions cs
               WHERE cs.reservation_id = r.reservation_id AND cs.end_time IS NOT NULL
             ) THEN r.charger_id ELSE NULL END
         WHERE r.reservation_id = $1 AND UPPER(r.status) = 'QUEUED'`,
        [entry.reservation_id]
      );
    }

    let nextOffer = null;
    if (wasAssigned) {
      nextOffer = await promoteNextQueuedUser(client, entry.station_id, entry.offered_charger_id || null);
    }

    await client.query("COMMIT");
    transactionOpen = false;

    publishToUser(userId, "QUEUE_UPDATED", { stationId: entry.station_id, queueId, status: "CANCELLED" });
    publishToStationOperator(entry.station_id, "QUEUE_UPDATED", { stationId: entry.station_id });
    if (nextOffer) emitQueueOfferEvents(nextOffer);
    else if (wasAssigned && entry.offered_charger_id) publishStationAvailability("CHARGER_STATUS_CHANGED", {
      stationId: entry.station_id,
      chargerId: entry.offered_charger_id,
      status: "AVAILABLE",
    });

    res.json({ ok: true, message: "Removed from queue." });
  } catch (err) {
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      transactionOpen = false;
    }
    console.error("Decline queue error:", err);
    const concurrencyResponse = respondToConcurrencyError(res, err, "Station queue");
    if (concurrencyResponse) return concurrencyResponse;
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    client?.release();
    releaseStation?.();
  }
});

export default router;
