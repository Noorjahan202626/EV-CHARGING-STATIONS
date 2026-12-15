// backend/utils/queueService.js
import { pool } from "../db.js";
import { publishToUser, publishToStationOperator, publishStationAvailability } from "./wsServer.js";
import { queueCategoryOrderSql, queueDisplacementOrderSql } from "../os-engine/queuePolicy.js";

/**
 * Promotes the next eligible WAITING user in a station's queue when a charger becomes available.
 * Must be called inside or outside a transaction; accepts a pg client.
 * Returns { offered, userId, queueId, stationId, expiresAt } or null if no eligible user found.
 */
export async function promoteNextQueuedUser(client, stationId, chargerId = null) {
  // Serialize queue mutations for this station across all API instances.
  await client.query(
    "SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE",
    [stationId]
  );

  const chargerRes = await client.query(
    `SELECT c.charger_id, c.connector_type_id, c.label, c.power_kw,
            s.name AS station_name, s.station_id, s.tariff_per_kwh
     FROM chargers c
     JOIN stations s ON c.station_id = s.station_id
     WHERE c.station_id = $1
       AND ($2::int IS NULL OR c.charger_id = $2::int)
       AND UPPER(c.status) = 'AVAILABLE'
       AND NOT EXISTS (
         SELECT 1 FROM reservations r
         WHERE r.charger_id = c.charger_id
           AND UPPER(r.status) IN ('CONFIRMED', 'ACTIVE')
           AND r.slot_start < NOW() + INTERVAL '1 hour'
           AND r.slot_end > NOW()
       )
     ORDER BY CASE WHEN c.charger_id = $2::int THEN 0 ELSE 1 END, c.charger_id
     LIMIT 1
     FOR UPDATE OF c SKIP LOCKED`,
    [stationId, chargerId]
  );
  if (!chargerRes.rowCount) return null;
  const charger = chargerRes.rows[0];
  stationId = charger.station_id;
  const connectorTypeId = charger.connector_type_id;
  const stationName = charger.station_name;
  const chargerLabel = charger.label;

  // Fault-displaced users first, then FIFO, then 2W < 3W < 4W.
  // If connectorTypeId is known, ensure vehicle supports that connector (or has no connector rows)
  const nextRes = await client.query(
    `SELECT
       wq.queue_id,
       wq.vehicle_id,
       wq.station_id,
       wq.reservation_id,
       wq.join_time,
       v.user_id,
       v.registration_no,
       vc.code AS category_code,
       vc.queue_rank
     FROM waiting_queue_entries wq
     JOIN vehicles v ON wq.vehicle_id = v.vehicle_id
     JOIN vehicle_categories vc ON v.category_id = vc.category_id
     WHERE wq.station_id = $1
       AND UPPER(wq.status) = 'WAITING'
       AND (
         $2::int IS NULL
         OR EXISTS (
           SELECT 1 FROM vehicle_connector_compatibility vcc
           WHERE vcc.vehicle_id = v.vehicle_id AND vcc.connector_type_id = $2::int
         )
         OR NOT EXISTS (
           SELECT 1 FROM vehicle_connector_compatibility vcc2
           WHERE vcc2.vehicle_id = v.vehicle_id
         )
       )
     ORDER BY ${queueDisplacementOrderSql("wq")} ASC,
              wq.join_time ASC,
              ${queueCategoryOrderSql("vc")} ASC,
              vc.queue_rank ASC,
              wq.queue_id ASC
     LIMIT 1
     FOR UPDATE OF wq`,
    [stationId, connectorTypeId]
  );

  if (nextRes.rowCount === 0) return null;

  const entry = nextRes.rows[0];
  const slotStart = new Date();
  const slotEnd = new Date(slotStart.getTime() + 60 * 60 * 1000);
  const dateTag = slotStart.toISOString().slice(0, 10).replace(/-/g, "");
  const bookingCode = `BK-Q-${dateTag}-${charger.charger_id}-${entry.queue_id}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const bookingRes = await client.query(
    `INSERT INTO reservations (vehicle_id, charger_id, slot_start, slot_end, booking_code, status)
     VALUES ($1, $2, $3, $4, $5, 'CONFIRMED')
     RETURNING reservation_id, booking_code, slot_start, slot_end, status`,
    [entry.vehicle_id, charger.charger_id, slotStart.toISOString(), slotEnd.toISOString(), bookingCode]
  );
  const booking = bookingRes.rows[0];

  const offerRes = await client.query(
    `UPDATE waiting_queue_entries
     SET status = 'ASSIGNED',
         offered_reservation_id = $2,
         offer_expires_at = NOW() + INTERVAL '5 minutes'
     WHERE queue_id = $1
     RETURNING queue_id, offer_expires_at`,
    [entry.queue_id, booking.reservation_id]
  );
  const expiresAt = offerRes.rows[0].offer_expires_at;

  await client.query(
    `INSERT INTO notifications (user_id, type, message, reservation_id)
     VALUES ($1, 'QUEUE_OFFER_RECEIVED', $2, $3)`,
    [
      entry.user_id,
      `Charger Available! Booking ${booking.booking_code} at ${stationName} (${chargerLabel}) is confirmed for your vehicle ${entry.registration_no}. Accept within 5 minutes.`,
      booking.reservation_id,
    ]
  );

  return {
    offered: true,
    queueId: entry.queue_id,
    userId: entry.user_id,
    stationId: entry.station_id,
    stationName,
    chargerId: charger.charger_id,
    chargerLabel,
    reservationId: booking.reservation_id,
    bookingCode: booking.booking_code,
    slotStart: booking.slot_start,
    slotEnd: booking.slot_end,
    expiresAt,
  };
}

/**
 * Helper to publish queue events after DB commit.
 */
export function emitQueueOfferEvents(offerResult) {
  if (!offerResult) return;
  publishToUser(offerResult.userId, "QUEUE_OFFER_CREATED", offerResult);
  publishToUser(offerResult.userId, "NOTIFICATION_CREATED", {
    type: "QUEUE_OFFER_RECEIVED",
    message: `Charger available at ${offerResult.stationName}! Accept within 5 minutes.`,
  });
  publishToStationOperator(offerResult.stationId, "QUEUE_UPDATED", {
    stationId: offerResult.stationId,
  });
  publishStationAvailability("CHARGER_STATUS_CHANGED", {
    stationId: offerResult.stationId,
    chargerId: offerResult.chargerId,
    status: "CONFIRMED",
  });
}
