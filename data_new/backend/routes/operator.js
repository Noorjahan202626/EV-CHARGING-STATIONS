// backend/routes/operator.js
import express from "express";
import { pool } from "../db.js";
import { requireAuth, requireOperator } from "../middleware/auth.js";
import {
  publishToUser,
  publishToStationOperator,
  publishStationAvailability,
} from "../utils/wsServer.js";

const router = express.Router();

/**
 * Resolves the station assigned to the authenticated operator from `operators`.
 */
async function getOperatorStationId(userId) {
  const res = await pool.query(
    `SELECT o.station_id, s.name, s.address, s.status, s.tariff_per_kwh
     FROM operators o
     JOIN stations s ON o.station_id = s.station_id
     WHERE o.user_id = $1
     LIMIT 1`,
    [userId]
  );
  return res.rowCount > 0 ? res.rows[0] : null;
}

// -------------------------------------------------------------
// 1. GET /api/operator/dashboard
// Fetches station KPIs, chargers, ALL bookings directly (no QR), queue, and revenue
// -------------------------------------------------------------
router.get("/api/operator/dashboard", requireAuth, requireOperator, async (req, res) => {
  const userId = req.user.userId;

  try {
    const station = await getOperatorStationId(userId);

    if (!station) {
      return res.status(404).json({
        ok: false,
        needsAssignment: true,
        error: "No station is currently assigned to your operator account in the operators table.",
      });
    }

    const stationId = station.station_id;

    const [chargersRes, bookingsRes, queueRes, sessionsRes, revenueRes] = await Promise.all([
      pool.query(
        `SELECT
           c.charger_id,
           c.label,
           c.power_kw,
           c.status,
           ct.connector_type_id,
           ct.code AS connector_code,
           ct.current_type
         FROM chargers c
         JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
         WHERE c.station_id = $1
         ORDER BY c.charger_id`,
        [stationId]
      ),
      // Fetch ALL bookings directly for this station (no QR code needed)
      pool.query(
        `SELECT
           r.reservation_id,
           r.booking_code,
           r.slot_start,
           r.slot_end,
           r.status,
           r.created_at,
           r.checked_in_at,
           COALESCE(r.payment_status, 'PENDING') AS payment_status,
           c.charger_id,
           c.label AS charger_label,
           ct.code AS connector_code,
           v.vehicle_id,
           v.registration_no,
           vc.code AS vehicle_category,
           u.user_id,
           u.name AS user_name,
           u.email AS user_email
         FROM reservations r
         JOIN chargers c ON r.charger_id = c.charger_id
         JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
         JOIN vehicles v ON r.vehicle_id = v.vehicle_id
         JOIN vehicle_categories vc ON v.category_id = vc.category_id
         JOIN users u ON v.user_id = u.user_id
         WHERE c.station_id = $1
         ORDER BY r.slot_start DESC
         LIMIT 100`,
        [stationId]
      ),
      pool.query(
        `SELECT
           wq.queue_id,
           wq.join_time,
           wq.status,
           wq.offer_expires_at,
           wq.reservation_id,
           v.registration_no,
           vc.code AS category_code,
           vc.queue_rank,
           u.name AS user_name,
           u.email AS user_email
         FROM waiting_queue_entries wq
         JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
         JOIN vehicle_categories vc ON v.category_id = vc.category_id
         JOIN users u ON v.user_id = u.user_id
         WHERE wq.station_id = $1
           AND UPPER(wq.status) IN ('WAITING', 'ASSIGNED')
         ORDER BY vc.queue_rank ASC, wq.join_time ASC`,
        [stationId]
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE cs.end_time IS NULL AND UPPER(r.status) = 'ACTIVE')::int AS active_sessions,
           COALESCE(SUM(cs.energy_kwh), 0)::numeric(10,2) AS total_energy_kwh,
           COALESCE(SUM(cs.energy_kwh * cs.tariff_applied), 0)::numeric(12,2) AS total_billed_revenue
         FROM charging_sessions cs
         JOIN reservations r ON cs.reservation_id = r.reservation_id
         JOIN chargers c ON r.charger_id = c.charger_id
         WHERE c.station_id = $1`,
        [stationId]
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(CASE WHEN UPPER(p.status) = 'SUCCESS' THEN p.amount ELSE 0 END), 0)::numeric(12,2) AS collected_revenue,
           COUNT(CASE WHEN UPPER(p.status) = 'PENDING' THEN 1 END)::int AS pending_payments,
           COUNT(CASE WHEN UPPER(p.status) = 'FAILED' THEN 1 END)::int AS failed_payments,
           COALESCE(
             json_agg(
               json_build_object(
                 'payment_id', p.payment_id,
                 'transaction_id', p.transaction_id,
                 'amount', p.amount,
                 'status', p.status,
                 'payment_method', p.payment_method,
                 'paid_at', p.paid_at,
                 'booking_code', r.booking_code,
                 'user_name', u.name
               ) ORDER BY p.paid_at DESC NULLS LAST
             ) FILTER (WHERE p.payment_id IS NOT NULL),
             '[]'::json
           ) AS recent_payments
         FROM payments p
         JOIN reservations r ON p.reservation_id = r.reservation_id
         JOIN chargers c ON r.charger_id = c.charger_id
         JOIN vehicles v ON r.vehicle_id = v.vehicle_id
         JOIN users u ON v.user_id = u.user_id
         WHERE c.station_id = $1`,
        [stationId]
      ),
    ]);

    const chargers = chargersRes.rows;
    const availableChargers = chargers.filter((c) => String(c.status).toUpperCase() === "AVAILABLE").length;
    const occupiedChargers = chargers.filter((c) => String(c.status).toUpperCase() === "OCCUPIED").length;
    const faultyChargers = chargers.filter((c) => String(c.status).toUpperCase() === "FAULT").length;
    const offlineChargers = chargers.filter((c) => String(c.status).toUpperCase() === "OFFLINE").length;

    const sessRow = sessionsRes.rows[0] || {};
    const revRow = revenueRes.rows[0] || {};

    res.json({
      ok: true,
      station: {
        stationId: station.station_id,
        name: station.name,
        address: station.address,
        status: station.status,
        tariffPerKwh: Number(station.tariff_per_kwh || 0),
      },
      stats: {
        totalStationsManaged: 1,
        totalChargers: chargers.length,
        availableChargers,
        occupiedChargers,
        faultyChargers,
        offlineChargers,
        activeSessions: Number(sessRow.active_sessions || 0),
        queueLength: queueRes.rowCount,
        totalEnergyKwh: Number(sessRow.total_energy_kwh || 0),
        totalBilledRevenue: Number(sessRow.total_billed_revenue || 0),
        totalCollectedRevenue: Number(revRow.collected_revenue || 0),
        pendingPayments: Number(revRow.pending_payments || 0),
        failedPayments: Number(revRow.failed_payments || 0),
      },
      chargers,
      bookings: bookingsRes.rows,
      queue: queueRes.rows,
      payments: revRow.recent_payments || [],
    });
  } catch (err) {
    console.error("Operator dashboard error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// -------------------------------------------------------------
// 2. POST /api/operator/chargers/:id/status
// Allows operator to mark charger FAULT, OFFLINE, or AVAILABLE.
// When marked FAULT/OFFLINE, reassigns CONFIRMED bookings to compatible free chargers
// or moves displaced bookings into waiting_queue_entries and notifies affected users.
// -------------------------------------------------------------
router.post("/api/operator/chargers/:id/status", requireAuth, requireOperator, async (req, res) => {
  const chargerId = parseInt(req.params.id, 10);
  const newStatus = String(req.body.status || "").toUpperCase();
  const userId = req.user.userId;

  if (isNaN(chargerId) || !["AVAILABLE", "FAULT", "OFFLINE"].includes(newStatus)) {
    return res.status(400).json({
      ok: false,
      error: "Valid chargerId and status (AVAILABLE, FAULT, OFFLINE) are required.",
    });
  }

  const client = await pool.connect();
  const userNotificationsToEmit = [];

  try {
    const station = await getOperatorStationId(userId);
    if (!station) {
      return res.status(403).json({ ok: false, error: "No station assigned to operator." });
    }

    await client.query("BEGIN");

    const chRes = await client.query(
      `SELECT c.charger_id, c.label, c.status, c.station_id, c.connector_type_id
       FROM chargers c
       WHERE c.charger_id = $1 AND c.station_id = $2
       FOR UPDATE`,
      [chargerId, station.station_id]
    );

    if (chRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Charger not found at your assigned station." });
    }

    const charger = chRes.rows[0];
    if (String(charger.status).toUpperCase() === "OCCUPIED" && newStatus === "AVAILABLE") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        ok: false,
        error: "Cannot manually mark an OCCUPIED charger AVAILABLE while a session is active.",
      });
    }

    await client.query(
      `UPDATE chargers SET status = $2 WHERE charger_id = $1`,
      [chargerId, newStatus]
    );

    let reassignedCount = 0;
    let queuedCount = 0;

    // Handle fault / offline displacement for CONFIRMED future/current reservations
    if (newStatus === "FAULT" || newStatus === "OFFLINE") {
      const affectedRes = await client.query(
        `SELECT r.reservation_id, r.booking_code, r.slot_start, r.slot_end, r.vehicle_id, v.user_id, v.registration_no
         FROM reservations r
         JOIN vehicles v ON r.vehicle_id = v.vehicle_id
         WHERE r.charger_id = $1
           AND UPPER(r.status) = 'CONFIRMED'
           AND r.slot_end > NOW()
         FOR UPDATE OF r`,
        [chargerId]
      );

      for (const resv of affectedRes.rows) {
        // Attempt automatic reassignment to another compatible AVAILABLE charger at the same station
        const altRes = await client.query(
          `SELECT c.charger_id, c.label
           FROM chargers c
           WHERE c.station_id = $1
             AND c.charger_id <> $2
             AND c.connector_type_id = $3
             AND UPPER(c.status) = 'AVAILABLE'
             AND NOT EXISTS (
               SELECT 1 FROM reservations r2
               WHERE r2.charger_id = c.charger_id
                 AND UPPER(r2.status) IN ('CONFIRMED', 'ACTIVE')
                 AND (r2.slot_start < $5 AND r2.slot_end > $4)
             )
           ORDER BY c.charger_id
           LIMIT 1
           FOR UPDATE OF c SKIP LOCKED`,
          [station.station_id, chargerId, charger.connector_type_id, resv.slot_start, resv.slot_end]
        );

        if (altRes.rowCount > 0) {
          const alt = altRes.rows[0];
          await client.query(
            `UPDATE reservations SET charger_id = $2 WHERE reservation_id = $1`,
            [resv.reservation_id, alt.charger_id]
          );
          const msg = `Reservation Reassigned: Charger ${charger.label} at ${station.name} is ${newStatus}. Your booking ${resv.booking_code} was reassigned to Bay ${alt.label}.`;
          await client.query(
            `INSERT INTO notifications (user_id, type, message, reservation_id)
             VALUES ($1, 'RESERVATION_REASSIGNED', $2, $3)`,
            [resv.user_id, msg, resv.reservation_id]
          );
          userNotificationsToEmit.push({ userId: resv.user_id, type: "RESERVATION_REASSIGNED", message: msg });
          reassignedCount++;
        } else {
          // Move affected reservation to displaced queue workflow
          await client.query(
            `UPDATE reservations SET status = 'CANCELLED', charger_id = NULL WHERE reservation_id = $1`,
            [resv.reservation_id]
          );
          await client.query(
            `INSERT INTO waiting_queue_entries (station_id, vehicle_id, reservation_id, status)
             VALUES ($1, $2, $3, 'WAITING')
             ON CONFLICT (reservation_id) DO NOTHING`,
            [station.station_id, resv.vehicle_id, resv.reservation_id]
          );
          const msg = `Charger Fault Alert: Charger ${charger.label} at ${station.name} is ${newStatus}. Your booking ${resv.booking_code} has been moved to priority waiting queue.`;
          await client.query(
            `INSERT INTO notifications (user_id, type, message, reservation_id)
             VALUES ($1, 'CHARGER_FAULT', $2, $3)`,
            [resv.user_id, msg, resv.reservation_id]
          );
          userNotificationsToEmit.push({ userId: resv.user_id, type: "CHARGER_FAULT", message: msg });
          queuedCount++;
        }
      }
    }

    await client.query("COMMIT");

    for (const notif of userNotificationsToEmit) {
      publishToUser(notif.userId, "NOTIFICATION_CREATED", notif);
      publishToUser(notif.userId, "QUEUE_UPDATED", { stationId: station.station_id });
    }

    publishToStationOperator(station.station_id, "CHARGER_STATUS_CHANGED", {
      stationId: station.station_id,
      chargerId,
      status: newStatus,
    });
    publishToStationOperator(station.station_id, "QUEUE_UPDATED", { stationId: station.station_id });
    publishStationAvailability("CHARGER_STATUS_CHANGED", {
      stationId: station.station_id,
      chargerId,
      status: newStatus,
    });

    res.json({
      ok: true,
      message: `Charger ${charger.label} updated to ${newStatus}. Reassigned: ${reassignedCount}, Queued: ${queuedCount}.`,
      reassignedCount,
      queuedCount,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Operator charger status update error:", err);
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

export default router;
