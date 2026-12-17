async function createNotificationOnce(client, { userId, type, message, reservationId }) {
  if (!userId) return { sent: false, created: false, reason: "no_recipient" };
  const params = [userId, type, message, reservationId];
  const inserted = await client.query(
    `INSERT INTO notifications (user_id, type, message, reservation_id)
     SELECT $1, $2, $3, $4
     WHERE NOT EXISTS (
       SELECT 1 FROM notifications
       WHERE user_id = $1 AND type = $2 AND reservation_id = $4
     )
     RETURNING notification_id`,
    params
  );
  if (inserted.rowCount) return { sent: true, created: true };

  const existing = await client.query(
    `SELECT notification_id FROM notifications
     WHERE user_id = $1 AND type = $2 AND reservation_id = $3
     LIMIT 1`,
    [userId, type, reservationId]
  );
  return existing.rowCount
    ? { sent: true, created: false, duplicate: true }
    : { sent: false, created: false, reason: "not_created" };
}

export function simulatedCompletionMessage({ stationName, chargerLabel, reservationId, sessionId, endReason, energyKwh, finalCost }) {
  return `SIMULATED DEMO charging complete at ${stationName} (Bay ${chargerLabel}). Reservation ${reservationId}, session ${sessionId}; reason ${endReason}; estimated energy ${Number(energyKwh).toFixed(3)} kWh; estimated cost INR ${Number(finalCost).toFixed(2)}.`;
}

export async function notifyDemoSessionCompleted(client, details) {
  return createNotificationOnce(client, {
    userId: details.userId,
    type: "SESSION_COMPLETED",
    message: simulatedCompletionMessage(details),
    reservationId: details.reservationId,
  });
}

export async function notifyOperatorOfDemoEarlyStop(client, details) {
  if (!details.requested) return { requested: false, sent: false, reason: "not_requested" };
  if (details.endReason !== "USER_STOP") return { requested: true, sent: false, reason: "not_an_early_stop" };
  if (!details.operatorUserId) return { requested: true, sent: false, reason: "station_owner_unavailable" };
  const result = await createNotificationOnce(client, {
    userId: details.operatorUserId,
    type: "DEMO_SESSION_STOPPED",
    reservationId: details.reservationId,
    message: `SIMULATED DEMO early stop requested by the driver at ${details.stationName} (Bay ${details.chargerLabel}). Reservation ${details.reservationId}, session ${details.sessionId}; stop reason ${details.endReason}.`,
  });
  return { requested: true, ...result };
}
