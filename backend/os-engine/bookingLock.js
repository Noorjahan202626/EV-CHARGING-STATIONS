/** Serialize a charger booking and check for overlapping confirmed/active slots.
 * Caller must already be in a PostgreSQL transaction and retain this row lock
 * until commit/rollback. This is the cross-process booking authority.
 */
export async function lockChargerForBooking(client, chargerId) {
  const chargerResult = await client.query(
    `SELECT c.charger_id, c.label, c.status, c.power_kw, s.station_id, s.name AS station_name, s.tariff_per_kwh
       FROM chargers c
       JOIN stations s ON s.station_id = c.station_id
      WHERE c.charger_id = $1
      FOR UPDATE OF c`,
    [chargerId]
  );
  return chargerResult.rows[0] ?? null;
}

export async function countActiveReservationOverlaps(client, chargerId, slotStart, slotEnd) {
  const overlapResult = await client.query(
    `SELECT COUNT(*)::int AS active_overlaps
       FROM reservations
      WHERE charger_id = $1
        AND UPPER(status) IN ('CONFIRMED', 'ACTIVE')
        AND (slot_start < $3 AND slot_end > $2)`,
    [chargerId, new Date(slotStart).toISOString(), new Date(slotEnd).toISOString()]
  );
  return Number(overlapResult.rows[0]?.active_overlaps || 0);
}
