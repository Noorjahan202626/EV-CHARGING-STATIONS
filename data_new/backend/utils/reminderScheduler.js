// backend/utils/reminderScheduler.js
import { pool } from "../db.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "./queueService.js";
import {
  publishToUser,
  publishToStationOperator,
  publishStationAvailability,
} from "./wsServer.js";

let isTickRunning = false;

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
    SELECT r.reservation_id, r.booking_code, r.charger_id, c.station_id, v.user_id, s.name AS station_name
    FROM reservations r
    JOIN vehicles v ON r.vehicle_id = v.vehicle_id
    JOIN chargers c ON r.charger_id = c.charger_id
    JOIN stations s ON c.station_id = s.station_id
    WHERE UPPER(r.status) = 'ACTIVE'
      AND r.slot_end <= NOW();
  `);

  for (const row of completedRes.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`UPDATE reservations SET status = 'COMPLETED' WHERE reservation_id = $1`, [row.reservation_id]);
      await client.query(
        `UPDATE charging_sessions SET end_time = NOW(), end_reason = 'NORMAL_STOP'
         WHERE reservation_id = $1 AND end_time IS NULL`,
        [row.reservation_id]
      );
      await client.query(
        `UPDATE chargers SET status = 'AVAILABLE' WHERE charger_id = $1 AND UPPER(status) = 'OCCUPIED'`,
        [row.charger_id]
      );
      await client.query(
        `INSERT INTO notifications (user_id, type, message, reservation_id)
         VALUES ($1, 'BOOKING_COMPLETED', $2, $3)`,
        [
          row.user_id,
          `Booking Completed: Your charging session at ${row.station_name} has completed.`,
          row.reservation_id,
        ]
      );
      const nextOffer = await promoteNextQueuedUser(client, row.station_id, row.charger_id);
      await client.query("COMMIT");

      publishToUser(row.user_id, "SESSION_COMPLETED", { reservationId: row.reservation_id });
      publishToStationOperator(row.station_id, "SESSION_COMPLETED", { stationId: row.station_id, reservationId: row.reservation_id });
      publishStationAvailability("CHARGER_STATUS_CHANGED", { stationId: row.station_id, chargerId: row.charger_id, status: "AVAILABLE" });
      if (nextOffer) emitQueueOfferEvents(nextOffer);
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("[Scheduler] Completion error:", err.message);
    } finally {
      client.release();
    }
  }
}

/**
 * 2. No-show processing: CONFIRMED reservations past slot_start + 15 min grace period without check-in
 */
async function processNoShows() {
  const client = await pool.connect();
  const eventsToEmit = [];

  try {
    await client.query("BEGIN");

    const noshowRes = await client.query(`
      SELECT r.reservation_id, r.booking_code, r.charger_id, c.station_id, s.name AS station_name, v.user_id
      FROM reservations r
      JOIN vehicles v ON r.vehicle_id = v.vehicle_id
      JOIN chargers c ON r.charger_id = c.charger_id
      JOIN stations s ON c.station_id = s.station_id
      WHERE UPPER(r.status) = 'CONFIRMED'
        AND r.checked_in_at IS NULL
        AND r.slot_start + INTERVAL '15 minutes' <= NOW()
      FOR UPDATE OF r SKIP LOCKED
    `);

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
    client.release();
  }
}

/**
 * 3. Queue offer expiry: Expire unanswered ASSIGNED offers and promote next eligible user
 */
async function processQueueOfferExpiry() {
  const client = await pool.connect();
  const expiredEvents = [];

  try {
    await client.query("BEGIN");

    const expRes = await client.query(`
      SELECT wq.queue_id, wq.station_id, v.user_id, s.name AS station_name
      FROM waiting_queue_entries wq
      JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
      JOIN stations s ON wq.station_id = s.station_id
      WHERE UPPER(wq.status) = 'ASSIGNED'
        AND wq.offer_expires_at IS NOT NULL
        AND wq.offer_expires_at <= NOW()
      FOR UPDATE OF wq SKIP LOCKED
    `);

    for (const row of expRes.rows) {
      await client.query(
        `UPDATE waiting_queue_entries SET status = 'CANCELLED' WHERE queue_id = $1`,
        [row.queue_id]
      );
      await client.query(
        `INSERT INTO notifications (user_id, type, message)
         VALUES ($1, 'QUEUE_OFFER_EXPIRED', $2)`,
        [
          row.user_id,
          `Queue offer expired: Your charging offer at ${row.station_name} was not accepted in time.`,
        ]
      );
      const nextOffer = await promoteNextQueuedUser(client, row.station_id, null);
      expiredEvents.push({ row, nextOffer });
    }

    await client.query("COMMIT");

    for (const { row, nextOffer } of expiredEvents) {
      publishToUser(row.user_id, "QUEUE_OFFER_EXPIRED", { queueId: row.queue_id, stationId: row.station_id });
      publishToUser(row.user_id, "NOTIFICATION_CREATED", { type: "QUEUE_OFFER_EXPIRED" });
      publishToStationOperator(row.station_id, "QUEUE_UPDATED", { stationId: row.station_id });
      if (nextOffer) emitQueueOfferEvents(nextOffer);
    }
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("[Scheduler] Queue expiry error:", err.message);
  } finally {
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
      const elapsedHours = Math.max(0, (Date.now() - new Date(s.start_time).getTime()) / 3600000);
      const computedKwh = Math.round(Number(s.power_kw || 22) * elapsedHours * 100) / 100;
      const updatedKwh = Math.max(Number(s.energy_kwh || 0), computedKwh);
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
        elapsedSeconds: Math.max(0, Math.floor((Date.now() - new Date(s.start_time).getTime()) / 1000)),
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

export function startReminderScheduler(pollIntervalMs = 15000) {
  if (intervalId) return;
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
