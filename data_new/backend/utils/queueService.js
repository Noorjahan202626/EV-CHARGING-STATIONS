// backend/utils/queueService.js
import { pool } from "../db.js";
import { publishToUser, publishToStationOperator } from "./wsServer.js";

/**
 * Promotes the next eligible WAITING user in a station's queue when a charger becomes available.
 * Must be called inside or outside a transaction; accepts a pg client.
 * Returns { offered, userId, queueId, stationId, expiresAt } or null if no eligible user found.
 */
export async function promoteNextQueuedUser(client, stationId, chargerId = null) {
  // Determine compatible connector types for the freed charger (if specified)
  let connectorTypeId = null;
  let stationName = "Charging Station";
  let chargerLabel = "Bay";

  if (chargerId) {
    const chRes = await client.query(
      `SELECT c.connector_type_id, c.label, s.name AS station_name, s.station_id
       FROM chargers c
       JOIN stations s ON c.station_id = s.station_id
       WHERE c.charger_id = $1`,
      [chargerId]
    );
    if (chRes.rowCount > 0) {
      connectorTypeId = chRes.rows[0].connector_type_id;
      chargerLabel = chRes.rows[0].label;
      stationName = chRes.rows[0].station_name;
      stationId = chRes.rows[0].station_id;
    }
  } else {
    const stRes = await client.query(
      `SELECT name FROM stations WHERE station_id = $1`,
      [stationId]
    );
    if (stRes.rowCount > 0) stationName = stRes.rows[0].name;
  }

  // Pick highest-priority waiting entry (lowest queue_rank, earliest join_time)
  // If connectorTypeId is known, ensure vehicle supports that connector (or has no connector rows)
  const nextRes = await client.query(
    `SELECT
       wq.queue_id,
       wq.vehicle_id,
       wq.station_id,
       v.user_id,
       v.registration_no,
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
     ORDER BY vc.queue_rank ASC, wq.join_time ASC
     LIMIT 1
     FOR UPDATE OF wq SKIP LOCKED`,
    [stationId, connectorTypeId]
  );

  if (nextRes.rowCount === 0) return null;

  const entry = nextRes.rows[0];
  // 5-minute offer window
  const offerRes = await client.query(
    `UPDATE waiting_queue_entries
     SET status = 'ASSIGNED',
         offer_expires_at = NOW() + INTERVAL '5 minutes'
     WHERE queue_id = $1
     RETURNING queue_id, offer_expires_at`,
    [entry.queue_id]
  );

  const expiresAt = offerRes.rows[0].offer_expires_at;

  // Insert notification for the offered user
  await client.query(
    `INSERT INTO notifications (user_id, type, message)
     VALUES ($1, 'QUEUE_OFFER_RECEIVED', $2)`,
    [
      entry.user_id,
      `Charger Available! A slot at ${stationName} (${chargerLabel}) is reserved for your vehicle ${entry.registration_no}. Accept within 5 minutes.`,
    ]
  );

  return {
    offered: true,
    queueId: entry.queue_id,
    userId: entry.user_id,
    stationId: entry.station_id,
    stationName,
    chargerId,
    chargerLabel,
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
}
