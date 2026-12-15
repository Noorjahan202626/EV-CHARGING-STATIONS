// backend/routes/operator.js
import express from "express";
import { pool } from "../db.js";
import { queueCategoryOrderSql, queueDisplacementOrderSql } from "../os-engine/queuePolicy.js";
import { getLockTimeoutMs, respondToConcurrencyError, setPostgresLockTimeout } from "../os-engine/transactionPolicy.js";
import { requireAuth, requireOperator } from "../middleware/auth.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "../utils/queueService.js";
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
         ORDER BY ${queueDisplacementOrderSql("wq")} ASC,
                  wq.join_time ASC,
                  ${queueCategoryOrderSql("vc")} ASC,
                  vc.queue_rank ASC,
                  wq.queue_id ASC`,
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
// When marked FAULT/OFFLINE, reassigns CONFIRMED bookings and ACTIVE sessions
// to compatible free chargers, or moves them into the priority waiting queue.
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

  let client = null;
  let releaseStation = null;
  let transactionOpen = false;
  const userNotificationsToEmit = [];

  try {
    const station = await getOperatorStationId(userId);
    if (!station) {
      return res.status(403).json({ ok: false, error: "No station assigned to operator." });
    }

    const lockTimeoutMs = getLockTimeoutMs();
    releaseStation = await req.app.locals.osEngine.acquireStationQueuePermit(station.station_id, lockTimeoutMs);
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    await setPostgresLockTimeout(client, lockTimeoutMs);
    await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [station.station_id]);

    const chRes = await client.query(
      `SELECT c.charger_id, c.label, c.status, c.station_id, c.connector_type_id, c.power_kw
       FROM chargers c
       WHERE c.charger_id = $1 AND c.station_id = $2
       FOR UPDATE`,
      [chargerId, station.station_id]
    );

    if (chRes.rowCount === 0) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ ok: false, error: "Charger not found at your assigned station." });
    }

    const charger = chRes.rows[0];
    if (String(charger.status).toUpperCase() === "OCCUPIED" && newStatus === "AVAILABLE") {
      await client.query("ROLLBACK");
      transactionOpen = false;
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
    let nextQueueOffer = null;

    // Reassign or queue every future booking and active session affected by a fault.
    if (newStatus === "FAULT" || newStatus === "OFFLINE") {
      const affectedIds = await client.query(
        `SELECT reservation_id FROM reservations
         WHERE charger_id = $1
           AND UPPER(status) IN ('CONFIRMED', 'ACTIVE')
           AND slot_end > NOW()
         ORDER BY reservation_id`,
        [chargerId]
      );

      for (const { reservation_id: reservationId } of affectedIds.rows) {
        // Session locks precede reservation locks, matching the stop-session path.
        const sessionRes = await client.query(
          `SELECT session_id, start_time, energy_kwh, tariff_applied
           FROM charging_sessions
           WHERE reservation_id = $1 AND end_time IS NULL
           FOR UPDATE`,
          [reservationId]
        );
        const reservationRes = await client.query(
          `SELECT r.reservation_id, r.booking_code, r.slot_start, r.slot_end, r.vehicle_id, r.status,
                  v.user_id, v.registration_no
           FROM reservations r
           JOIN vehicles v ON v.vehicle_id = r.vehicle_id
           WHERE r.reservation_id = $1
             AND r.charger_id = $2
             AND UPPER(r.status) IN ('CONFIRMED', 'ACTIVE')
             AND r.slot_end > NOW()
           FOR UPDATE OF r`,
          [reservationId, chargerId]
        );
        if (!reservationRes.rowCount) continue;
        const resv = reservationRes.rows[0];
        const isActive = String(resv.status).toUpperCase() === "ACTIVE";
        const activeSession = sessionRes.rows[0] || null;
        const pendingQueueOffer = !isActive
          ? await client.query(
              `SELECT queue_id FROM waiting_queue_entries
               WHERE offered_reservation_id = $1 AND UPPER(status) = 'ASSIGNED'
               FOR UPDATE`,
              [resv.reservation_id]
            )
          : { rowCount: 0 };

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
          if (isActive) {
            await client.query("UPDATE chargers SET status = 'OCCUPIED' WHERE charger_id = $1", [alt.charger_id]);
          }
          await client.query(
            `UPDATE reservations SET charger_id = $2 WHERE reservation_id = $1`,
            [resv.reservation_id, alt.charger_id]
          );
          const msg = isActive
            ? `Charging moved: Bay ${charger.label} at ${station.name} failed. Your active session is continuing at Bay ${alt.label}.`
            : `Reservation Reassigned: Charger ${charger.label} at ${station.name} is ${newStatus}. Your booking ${resv.booking_code} was reassigned to Bay ${alt.label}.`;
          await client.query(
            `INSERT INTO notifications (user_id, type, message, reservation_id)
             VALUES ($1, 'RESERVATION_REASSIGNED', $2, $3)`,
            [resv.user_id, msg, resv.reservation_id]
          );
          userNotificationsToEmit.push({
            userId: resv.user_id,
            type: "RESERVATION_REASSIGNED",
            message: msg,
            event: isActive ? "SESSION_RELOCATED" : null,
            chargerId: alt.charger_id,
            chargerStatus: isActive ? "OCCUPIED" : "CONFIRMED",
            data: isActive ? { reservationId: resv.reservation_id, sessionId: activeSession?.session_id, stationId: station.station_id, chargerId: alt.charger_id, chargerLabel: alt.label } : null,
          });
          reassignedCount++;
        } else {
          if (pendingQueueOffer.rowCount) {
            await client.query(
              `UPDATE reservations SET status = 'CANCELLED', charger_id = NULL
               WHERE reservation_id = $1`,
              [resv.reservation_id]
            );
            await client.query(
              `UPDATE waiting_queue_entries
               SET status = 'WAITING', offered_reservation_id = NULL, offer_expires_at = NULL
               WHERE queue_id = $1`,
              [pendingQueueOffer.rows[0].queue_id]
            );
            const msg = `Charger Fault Alert: The bay offered at ${station.name} became unavailable. Your queue offer was released and you remain in the waiting queue.`;
            await client.query(
              `INSERT INTO notifications (user_id, type, message)
               VALUES ($1, 'CHARGER_FAULT', $2)`,
              [resv.user_id, msg]
            );
            userNotificationsToEmit.push({ userId: resv.user_id, type: "CHARGER_FAULT", message: msg });
            queuedCount++;
            continue;
          }

          let finishedSession = null;
          if (isActive && activeSession) {
            const elapsedHours = Math.max(0, (Date.now() - new Date(activeSession.start_time).getTime()) / 3600000);
            const energyAtFault = Math.round(Number(charger.power_kw || 22) * elapsedHours * 100) / 100;
            const finishRes = await client.query(
              `UPDATE charging_sessions
               SET end_time = NOW(), energy_kwh = GREATEST(energy_kwh, $2), end_reason = 'CHARGER_FAULT'
               WHERE session_id = $1 AND end_time IS NULL
               RETURNING session_id, energy_kwh, tariff_applied`,
              [activeSession.session_id, energyAtFault]
            );
            finishedSession = finishRes.rows[0] || null;
          }
          await client.query(
            `UPDATE reservations SET status = 'QUEUED', charger_id = CASE WHEN $2 THEN charger_id ELSE NULL END
             WHERE reservation_id = $1`,
            [resv.reservation_id, isActive]
          );
          await client.query(
            `INSERT INTO waiting_queue_entries (station_id, vehicle_id, reservation_id, status)
             VALUES ($1, $2, $3, 'WAITING')
             ON CONFLICT (reservation_id) DO UPDATE SET status = 'WAITING', offer_expires_at = NULL`,
            [station.station_id, resv.vehicle_id, resv.reservation_id]
          );
          const msg = isActive
            ? `Charging stopped: Bay ${charger.label} at ${station.name} failed. Your session was saved and your reservation was moved to the priority queue.`
            : `Charger Fault Alert: Charger ${charger.label} at ${station.name} is ${newStatus}. Your booking ${resv.booking_code} has been moved to the priority waiting queue.`;
          await client.query(
            `INSERT INTO notifications (user_id, type, message, reservation_id)
             VALUES ($1, 'CHARGER_FAULT', $2, $3)`,
            [resv.user_id, msg, resv.reservation_id]
          );
          userNotificationsToEmit.push({
            userId: resv.user_id,
            type: "CHARGER_FAULT",
            message: msg,
            event: isActive ? "SESSION_COMPLETED" : null,
            data: isActive && finishedSession ? {
              sessionId: finishedSession.session_id,
              reservationId: resv.reservation_id,
              energyKwh: Number(finishedSession.energy_kwh),
              finalCost: Math.round(Number(finishedSession.energy_kwh) * Number(finishedSession.tariff_applied) * 100) / 100,
              reason: "CHARGER_FAULT",
              stationId: station.station_id,
              chargerId,
              queued: true,
            } : null,
          });
          queuedCount++;
        }
      }
    } else if (newStatus === "AVAILABLE") {
      nextQueueOffer = await promoteNextQueuedUser(client, station.station_id, chargerId);
    }

    await client.query("COMMIT");
    transactionOpen = false;

    for (const notif of userNotificationsToEmit) {
      publishToUser(notif.userId, "NOTIFICATION_CREATED", notif);
      publishToUser(notif.userId, "QUEUE_UPDATED", { stationId: station.station_id });
      if (notif.event && notif.data) {
        publishToUser(notif.userId, notif.event, notif.data);
        publishToStationOperator(station.station_id, notif.event, notif.data);
        if (notif.event === "SESSION_RELOCATED") {
          publishStationAvailability("CHARGER_STATUS_CHANGED", {
            stationId: station.station_id,
            chargerId: notif.data.chargerId,
            status: "OCCUPIED",
          });
        }
      }
      if (notif.chargerStatus === "CONFIRMED") {
        publishStationAvailability("CHARGER_STATUS_CHANGED", {
          stationId: station.station_id,
          chargerId: notif.chargerId,
          status: notif.chargerStatus,
        });
      }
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
    if (nextQueueOffer) emitQueueOfferEvents(nextQueueOffer);

    res.json({
      ok: true,
      message: `Charger ${charger.label} updated to ${newStatus}. Reassigned: ${reassignedCount}, Queued: ${queuedCount}.`,
      reassignedCount,
      queuedCount,
    });
  } catch (err) {
    if (client && transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      transactionOpen = false;
    }
    console.error("Operator charger status update error:", err);
    const concurrencyResponse = respondToConcurrencyError(res, err, "Charger recovery");
    if (concurrencyResponse) return concurrencyResponse;
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    client?.release();
    releaseStation?.();
  }
});

export default router;
