// backend/utils/reminderScheduler.js
import { pool } from "../db.js";
import { getLockTimeoutMs, setPostgresLockTimeout } from "../os-engine/transactionPolicy.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "./queueService.js";
import {
  publishToUser,
  publishToStationOperator,
  publishStationAvailability,
} from "./wsServer.js";
import { DEMO_FULL_BATTERY_ENERGY_KWH, finalizeSimulatedSession } from "./simulatedCharging.js";
import { notifyDemoSessionCompleted } from "./sessionNotifications.js";

let isTickRunning = false;
let osEngine = null;

async function acquireStationQueuePermits(stationIds) {
  if (!osEngine) return [];
  const releases = [];
  try {
    for (const stationId of [...new Set(stationIds.map(Number))].sort((a, b) => a - b)) {
      releases.push(await osEngine.acquireStationQueuePermit(stationId, getLockTimeoutMs()));
    }
    return releases;
  } catch (error) {
    for (const release of releases.reverse()) release();
    throw error;
  }
}

function releaseStationQueuePermits(releases) {
  for (const release of [...releases].reverse()) release();
}

/**
 * 1. Upcoming & charging reminders + slot completion
 */
async function processRemindersAndCompletions() {
  // UPCOMING BOOKING REMINDER (Between 15 and 60 minutes before slot start)
  const upcomingRes = await pool.query(`
    SELECT r.reservation_id, r.booking_code, r.slot_start, v.user_id, s.name AS station_name, c.label AS charger_label
    FROM reservations r
    JOIN vehicles v ON r.vehicle_id = v.vehicle_id
    JOIN chargers c ON r.charger_id = c.charger_id
    JOIN stations s ON c.station_id = s.station_id
    WHERE UPPER(r.status) = 'CONFIRMED'
      AND r.slot_start > NOW()
      AND r.slot_start <= NOW() + INTERVAL '60 minutes'
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.reservation_id = r.reservation_id AND n.type = 'UPCOMING_BOOKING'
      );
  `);

  for (const row of upcomingRes.rows) {
    const startTimeStr = new Date(row.slot_start).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    await pool.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'UPCOMING_BOOKING', $2, $3)`,
      [
        row.user_id,
        `Upcoming Booking: Your charging slot at ${row.station_name} (Bay ${row.charger_label}) begins at ${startTimeStr}.`,
        row.reservation_id,
      ]
    );
    publishToUser(row.user_id, "NOTIFICATION_CREATED", { type: "UPCOMING_BOOKING", reservationId: row.reservation_id });
  }

  // CHARGING REMINDER (Within 15 minutes before slot start)
  const chargingSoonRes = await pool.query(`
    SELECT r.reservation_id, r.booking_code, r.slot_start, v.user_id, s.name AS station_name, c.label AS charger_label
    FROM reservations r
    JOIN vehicles v ON r.vehicle_id = v.vehicle_id
    JOIN chargers c ON r.charger_id = c.charger_id
    JOIN stations s ON c.station_id = s.station_id
    WHERE UPPER(r.status) = 'CONFIRMED'
      AND r.slot_start > NOW()
      AND r.slot_start <= NOW() + INTERVAL '15 minutes'
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.reservation_id = r.reservation_id AND n.type = 'CHARGING_REMINDER'
      );
  `);

  for (const row of chargingSoonRes.rows) {
    await pool.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'CHARGING_REMINDER', $2, $3)`,
      [
        row.user_id,
        `Charging Reminder: Your charging session at ${row.station_name} starts soon! Please check in.`,
        row.reservation_id,
      ]
    );
    publishToUser(row.user_id, "NOTIFICATION_CREATED", { type: "CHARGING_REMINDER", reservationId: row.reservation_id });
  }

  // BOOKING COMPLETION (ACTIVE or CONFIRMED whose slot_end passed)
  const completedRes = await pool.query(`
    SELECT r.reservation_id, r.booking_code, r.charger_id, r.slot_end, c.station_id,
           c.power_kw, c.label AS charger_label, v.user_id, s.name AS station_name
    FROM reservations r
    JOIN vehicles v ON r.vehicle_id = v.vehicle_id
    JOIN chargers c ON r.charger_id = c.charger_id
    JOIN stations s ON c.station_id = s.station_id
    LEFT JOIN charging_sessions cs ON cs.reservation_id = r.reservation_id AND cs.end_time IS NULL
    WHERE UPPER(r.status) = 'ACTIVE'
      AND (r.slot_end <= NOW() OR (cs.start_time IS NOT NULL AND
        c.power_kw * GREATEST(EXTRACT(EPOCH FROM (LEAST(NOW(), r.slot_end) - cs.start_time)), 0) / 60 >= $1));
  `, [DEMO_FULL_BATTERY_ENERGY_KWH]);

  for (const row of completedRes.rows) {
    let client = null;
    let releaseStation = null;
    try {
      releaseStation = osEngine
        ? await osEngine.acquireStationQueuePermit(row.station_id, getLockTimeoutMs())
        : null;
      client = await pool.connect();
      await client.query("BEGIN");
      await setPostgresLockTimeout(client, getLockTimeoutMs());
      await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [row.station_id]);
      await client.query("SELECT charger_id FROM chargers WHERE charger_id = $1 FOR UPDATE", [row.charger_id]);
      const currentReservation = await client.query(
        `SELECT r.reservation_id, r.slot_end, cs.session_id, cs.start_time,
                cs.energy_kwh, cs.tariff_applied, c.power_kw, clock_timestamp() AS server_now
         FROM reservations r
         JOIN charging_sessions cs ON cs.reservation_id = r.reservation_id AND cs.end_time IS NULL
         JOIN chargers c ON c.charger_id = r.charger_id
         WHERE r.reservation_id = $1 AND UPPER(r.status) = 'ACTIVE'
           AND (r.slot_end <= NOW() OR c.power_kw * GREATEST(EXTRACT(EPOCH FROM (LEAST(NOW(), r.slot_end) - cs.start_time)), 0) / 60 >= $2)
         FOR UPDATE OF r, cs`,
        [row.reservation_id, DEMO_FULL_BATTERY_ENERGY_KWH]
      );
      if (!currentReservation.rowCount) {
        await client.query("ROLLBACK");
        continue;
      }
      const active = currentReservation.rows[0];
      const effectiveElapsed = Math.max(0, (Math.min(new Date(active.server_now).getTime(), new Date(active.slot_end).getTime()) - new Date(active.start_time).getTime()) / 1000);
      const finalReading = finalizeSimulatedSession({
        startTime: active.start_time,
        serverNow: active.server_now,
        slotEnd: active.slot_end,
        powerKw: active.power_kw,
        storedEnergyKwh: active.energy_kwh,
        requestedEnergyKwh: Number(active.power_kw) * effectiveElapsed / 60,
        tariff: active.tariff_applied,
      });
      await client.query(`UPDATE reservations SET status = 'COMPLETED' WHERE reservation_id = $1`, [row.reservation_id]);
      await client.query(
        `UPDATE charging_sessions SET end_time = $2, energy_kwh = $3, end_reason = $4
         WHERE session_id = $1 AND end_time IS NULL`,
        [active.session_id, finalReading.endTime.toISOString(), finalReading.energyKwh, finalReading.endReason]
      );
      await client.query(
        `UPDATE chargers SET status = 'AVAILABLE' WHERE charger_id = $1 AND UPPER(status) = 'OCCUPIED'`,
        [row.charger_id]
      );
      const completionNotice = await notifyDemoSessionCompleted(client, {
        userId: row.user_id,
        stationName: row.station_name,
        chargerLabel: row.charger_label,
        reservationId: row.reservation_id,
        sessionId: active.session_id,
        endReason: finalReading.endReason,
        energyKwh: finalReading.energyKwh,
        finalCost: finalReading.finalCost,
      });
      const nextOffer = await promoteNextQueuedUser(client, row.station_id, row.charger_id);
      await client.query("COMMIT");

      const completionPayload = {
        stationId: row.station_id,
        reservationId: row.reservation_id,
        sessionId: active.session_id,
        endReason: finalReading.endReason,
        energyKwh: finalReading.energyKwh,
        tariff: finalReading.tariff,
        finalCost: finalReading.finalCost,
      };
      publishToUser(row.user_id, "SESSION_COMPLETED", completionPayload);
      if (completionNotice.created) publishToUser(row.user_id, "NOTIFICATION_CREATED", { type: "SESSION_COMPLETED", reservationId: row.reservation_id });
      publishToStationOperator(row.station_id, "SESSION_COMPLETED", completionPayload);
      publishStationAvailability("CHARGER_STATUS_CHANGED", { stationId: row.station_id, chargerId: row.charger_id, status: "AVAILABLE" });
      if (nextOffer) emitQueueOfferEvents(nextOffer);
    } catch (err) {
      if (client) {
        try { await client.query("ROLLBACK"); } catch { /* preserve the original error */ }
      }
      console.error("[Scheduler] Completion error:", err.message);
    } finally {
      client?.release();
      releaseStation?.();
    }
  }
}

/**
 * 2. No-show processing: CONFIRMED reservations past slot_start + 15 min grace period without check-in
 */
async function processNoShows() {
  const client = await pool.connect();
  const eventsToEmit = [];
  let stationReleases = [];

  try {
    await client.query("BEGIN");
    await setPostgresLockTimeout(client, getLockTimeoutMs());

    const stations = await client.query(`
      SELECT DISTINCT c.station_id
      FROM reservations r
      JOIN chargers c ON c.charger_id = r.charger_id
      WHERE UPPER(r.status) = 'CONFIRMED'
        AND r.checked_in_at IS NULL
        AND r.slot_start + INTERVAL '15 minutes' < NOW()
      ORDER BY c.station_id
    `);
    stationReleases = await acquireStationQueuePermits(stations.rows.map(({ station_id }) => station_id));

    for (const { station_id: stationId } of stations.rows) {
      // Keep queue-related locks in station → charger → reservation order.
      await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [stationId]);
      const affectedChargers = await client.query(`
        SELECT DISTINCT c.charger_id
        FROM reservations r
        JOIN chargers c ON c.charger_id = r.charger_id
        WHERE c.station_id = $1
          AND UPPER(r.status) = 'CONFIRMED'
          AND r.checked_in_at IS NULL
          AND r.slot_start + INTERVAL '15 minutes' < NOW()
        ORDER BY c.charger_id
      `, [stationId]);
      for (const { charger_id: chargerId } of affectedChargers.rows) {
        await client.query("SELECT charger_id FROM chargers WHERE charger_id = $1 FOR UPDATE", [chargerId]);
      }
      const noshowRes = await client.query(`
        SELECT r.reservation_id, r.booking_code, r.charger_id, c.station_id, s.name AS station_name, v.user_id
        FROM reservations r
        JOIN vehicles v ON r.vehicle_id = v.vehicle_id
        JOIN chargers c ON r.charger_id = c.charger_id
        JOIN stations s ON c.station_id = s.station_id
        WHERE c.station_id = $1
          AND UPPER(r.status) = 'CONFIRMED'
          AND r.checked_in_at IS NULL
          AND r.slot_start + INTERVAL '15 minutes' < NOW()
        ORDER BY r.reservation_id
        FOR UPDATE OF r SKIP LOCKED
      `, [stationId]);

      for (const row of noshowRes.rows) {
        await client.query(
          `UPDATE reservations SET status = 'NO_SHOW' WHERE reservation_id = $1`,
          [row.reservation_id]
        );

        await client.query(
          `INSERT INTO notifications (user_id, type, message, reservation_id)
           VALUES ($1, 'NO_SHOW', $2, $3)`,
          [
            row.user_id,
            `No-Show: Booking ${row.booking_code} at ${row.station_name} expired after the 15-minute check-in grace period.`,
            row.reservation_id,
          ]
        );

        const nextOffer = await promoteNextQueuedUser(client, row.station_id, row.charger_id);
        eventsToEmit.push({ row, nextOffer });
      }
    }

    await client.query("COMMIT");

    for (const { row, nextOffer } of eventsToEmit) {
      publishToUser(row.user_id, "BOOKING_CANCELLED", { reservationId: row.reservation_id, status: "NO_SHOW" });
      publishToUser(row.user_id, "NOTIFICATION_CREATED", { type: "NO_SHOW", reservationId: row.reservation_id });
      publishToStationOperator(row.station_id, "BOOKING_CANCELLED", { stationId: row.station_id, reservationId: row.reservation_id, status: "NO_SHOW" });
      if (nextOffer) emitQueueOfferEvents(nextOffer);
    }
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("[Scheduler] No-show processing error:", err.message);
  } finally {
    releaseStationQueuePermits(stationReleases);
    client.release();
  }
}

/**
 * 3. Queue offer expiry: Expire unanswered ASSIGNED offers and promote next eligible user
 */
async function processQueueOfferExpiry() {
  const client = await pool.connect();
  const expiredEvents = [];
  let stationReleases = [];

  try {
    await client.query("BEGIN");
    await setPostgresLockTimeout(client, getLockTimeoutMs());

    const stations = await client.query(`
      SELECT DISTINCT station_id
      FROM waiting_queue_entries
      WHERE UPPER(status) = 'ASSIGNED'
        AND offer_expires_at IS NOT NULL
        AND offer_expires_at <= NOW()
      ORDER BY station_id
    `);
    stationReleases = await acquireStationQueuePermits(stations.rows.map(({ station_id }) => station_id));

    for (const { station_id: stationId } of stations.rows) {
      await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [stationId]);
      const expRes = await client.query(`
        SELECT wq.queue_id, wq.station_id, wq.reservation_id, wq.offered_reservation_id,
               offer.charger_id AS offered_charger_id, v.user_id, s.name AS station_name
        FROM waiting_queue_entries wq
        JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
        JOIN stations s ON wq.station_id = s.station_id
        LEFT JOIN reservations offer ON offer.reservation_id = wq.offered_reservation_id
        WHERE wq.station_id = $1
          AND UPPER(wq.status) = 'ASSIGNED'
          AND wq.offer_expires_at IS NOT NULL
          AND wq.offer_expires_at <= NOW()
        ORDER BY wq.queue_id
        FOR UPDATE OF wq SKIP LOCKED
      `, [stationId]);

      for (const row of expRes.rows) {
        await client.query(
          `UPDATE waiting_queue_entries SET status = 'CANCELLED' WHERE queue_id = $1`,
          [row.queue_id]
        );
        if (row.offered_reservation_id) {
          await client.query(
            `UPDATE reservations SET status = 'CANCELLED', charger_id = NULL
             WHERE reservation_id = $1 AND UPPER(status) = 'CONFIRMED'`,
            [row.offered_reservation_id]
          );
        }
        if (row.reservation_id) {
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
            [row.reservation_id]
          );
        }
        await client.query(
          `INSERT INTO notifications (user_id, type, message)
           VALUES ($1, 'QUEUE_OFFER_EXPIRED', $2)`,
          [
            row.user_id,
            `Queue offer expired: Your charging offer at ${row.station_name} was not accepted in time.`,
          ]
        );
        const nextOffer = await promoteNextQueuedUser(client, row.station_id, row.offered_charger_id || null);
        expiredEvents.push({ row, nextOffer });
      }
    }

    await client.query("COMMIT");

    for (const { row, nextOffer } of expiredEvents) {
      publishToUser(row.user_id, "QUEUE_OFFER_EXPIRED", { queueId: row.queue_id, stationId: row.station_id });
      publishToUser(row.user_id, "NOTIFICATION_CREATED", { type: "QUEUE_OFFER_EXPIRED" });
      publishToStationOperator(row.station_id, "QUEUE_UPDATED", { stationId: row.station_id });
      if (nextOffer) emitQueueOfferEvents(nextOffer);
      else if (row.offered_charger_id) publishStationAvailability("CHARGER_STATUS_CHANGED", {
        stationId: row.station_id,
        chargerId: row.offered_charger_id,
        status: "AVAILABLE",
      });
    }
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("[Scheduler] Queue expiry error:", err.message);
  } finally {
    releaseStationQueuePermits(stationReleases);
    client.release();
  }
}

/**
 * 4. Active charging session energy simulation & live WebSocket telemetry
 */
async function simulateActiveChargingSessions() {
  try {
    const activeRes = await pool.query(`
      SELECT
        cs.session_id,
        cs.start_time,
        cs.energy_kwh,
        cs.tariff_applied,
        cs.reservation_id,
        r.slot_end,
        c.power_kw,
        c.station_id,
        v.user_id
      FROM charging_sessions cs
      JOIN reservations r ON cs.reservation_id = r.reservation_id
      JOIN vehicles v ON r.vehicle_id = v.vehicle_id
      JOIN chargers c ON r.charger_id = c.charger_id
      WHERE cs.end_time IS NULL
        AND UPPER(r.status) = 'ACTIVE'
    `);

    for (const s of activeRes.rows) {
      const elapsedSeconds = Math.max(0, (Math.min(Date.now(), new Date(s.slot_end).getTime()) - new Date(s.start_time).getTime()) / 1000);
      const computedKwh = Number(s.power_kw || 22) * elapsedSeconds / 60;
      const updatedKwh = Math.min(DEMO_FULL_BATTERY_ENERGY_KWH, Math.max(Number(s.energy_kwh || 0), computedKwh));
      const currentCost = Math.round(updatedKwh * Number(s.tariff_applied || 18.5) * 100) / 100;

      if (updatedKwh > Number(s.energy_kwh || 0)) {
        await pool.query(
          `UPDATE charging_sessions SET energy_kwh = $2 WHERE session_id = $1`,
          [s.session_id, updatedKwh]
        );
      }

      const payload = {
        sessionId: s.session_id,
        reservationId: s.reservation_id,
        energy_kwh: updatedKwh,
        currentCost,
        elapsedSeconds: Math.max(0, Math.floor(elapsedSeconds)),
      };

      publishToUser(s.user_id, "SESSION_UPDATED", payload);
      publishToStationOperator(s.station_id, "SESSION_UPDATED", { stationId: s.station_id, ...payload });
    }
  } catch (err) {
    console.error("[Scheduler] Session simulation error:", err.message);
  }
}

export async function checkAndDispatchReminders() {
  if (isTickRunning) return;
  isTickRunning = true;
  try {
    await processRemindersAndCompletions();
    await processNoShows();
    await processQueueOfferExpiry();
    await simulateActiveChargingSessions();
  } catch (err) {
    console.error("[Scheduler] Error running scheduled checks:", err.message);
  } finally {
    isTickRunning = false;
  }
}

export async function sendCancellationAlert(userId, reservationId, bookingCode, stationName) {
  try {
    await pool.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'BOOKING_CANCELLED', $2, $3)`,
      [
        userId,
        `Booking Cancelled: Reservation ${bookingCode || "#" + reservationId} at ${stationName || "charging station"} has been cancelled.`,
        reservationId,
      ]
    );
  } catch (err) {
    console.error("[Scheduler] Error sending cancellation alert:", err.message);
  }
}

let intervalId = null;

export function startReminderScheduler(pollIntervalMs = 15000, engine = null) {
  if (intervalId) return;
  osEngine = engine;
  checkAndDispatchReminders();
  intervalId = setInterval(checkAndDispatchReminders, pollIntervalMs);
  console.log(`[Scheduler] Automated scheduler initialized (interval: ${pollIntervalMs / 1000}s).`);
}

export function stopReminderScheduler() {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
}
