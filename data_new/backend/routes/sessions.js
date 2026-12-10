// backend/routes/sessions.js
import express from "express";
import { pool } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "../utils/queueService.js";
import {
  publishToUser,
  publishToStationOperator,
  publishStationAvailability,
} from "../utils/wsServer.js";

const router = express.Router();

// -------------------------------------------------------------
// 1. GET /api/sessions/active
// Returns the authenticated user's active charging session(s)
// -------------------------------------------------------------
router.get("/api/sessions/active", requireAuth, async (req, res) => {
  const userId = req.user.userId;

  try {
    const result = await pool.query(
      `SELECT
         cs.session_id,
         cs.start_time,
         cs.end_time,
         cs.energy_kwh,
         cs.tariff_applied,
         cs.reservation_id,
         r.booking_code,
         r.slot_start,
         r.slot_end,
         r.status AS reservation_status,
         c.charger_id,
         c.label AS charger_label,
         c.power_kw,
         ct.code AS connector_code,
         s.station_id,
         s.name AS station_name,
         s.address AS station_address,
         v.registration_no
       FROM charging_sessions cs
       JOIN reservations r ON cs.reservation_id = r.reservation_id
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE v.user_id = $1
         AND cs.end_time IS NULL
         AND UPPER(r.status) = 'ACTIVE'
       ORDER BY cs.start_time DESC`,
      [userId]
    );

    const nowMs = Date.now();
    const sessions = result.rows.map((row) => {
      const startMs = new Date(row.start_time).getTime();
      const elapsedSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
      const energyKwh = Number(row.energy_kwh || 0);
      const tariff = Number(row.tariff_applied || 18.5);
      const currentCost = Math.round(energyKwh * tariff * 100) / 100;

      return {
        ...row,
        energy_kwh: energyKwh,
        tariff_applied: tariff,
        power_kw: Number(row.power_kw || 0),
        elapsedSeconds,
        currentCost,
      };
    });

    res.json({ ok: true, sessions });
  } catch (err) {
    console.error("Get active sessions error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// -------------------------------------------------------------
// 2. POST /api/sessions/:id/stop
// Stops an active charging session, calculates final energy & cost server-side,
// marks reservation COMPLETED, frees charger, and promotes next queued user.
// -------------------------------------------------------------
router.post("/api/sessions/:id/stop", requireAuth, async (req, res) => {
  const sessionId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(sessionId)) {
    return res.status(400).json({ ok: false, error: "Invalid session ID." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const sRes = await client.query(
      `SELECT
         cs.session_id,
         cs.start_time,
         cs.end_time,
         cs.energy_kwh,
         cs.tariff_applied,
         cs.reservation_id,
         r.booking_code,
         r.charger_id,
         v.user_id,
         c.power_kw,
         c.label AS charger_label,
         s.station_id,
         s.name AS station_name
       FROM charging_sessions cs
       JOIN reservations r ON cs.reservation_id = r.reservation_id
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE cs.session_id = $1
       FOR UPDATE OF cs`,
      [sessionId]
    );

    if (sRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Charging session not found." });
    }

    const session = sRes.rows[0];
    if (Number(session.user_id) !== Number(userId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ ok: false, error: "Unauthorized." });
    }

    if (session.end_time !== null) {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, error: "Charging session is already completed." });
    }

    // Server-side energy calculation: ensure at least elapsed-time based energy
    const elapsedHours = Math.max(0.05, (Date.now() - new Date(session.start_time).getTime()) / 3600000);
    const simulatedEnergy = Math.round(Number(session.power_kw || 22) * elapsedHours * 100) / 100;
    const finalEnergy = Math.max(Number(session.energy_kwh || 0), simulatedEnergy);
    const tariff = Number(session.tariff_applied || 18.5);
    const finalCost = Math.round(finalEnergy * tariff * 100) / 100;

    await client.query(
      `UPDATE charging_sessions
       SET end_time = NOW(),
           energy_kwh = $2,
           end_reason = 'USER_STOP'
       WHERE session_id = $1`,
      [sessionId, finalEnergy]
    );

    await client.query(
      `UPDATE reservations
       SET status = 'COMPLETED'
       WHERE reservation_id = $1`,
      [session.reservation_id]
    );

    await client.query(
      `UPDATE chargers
       SET status = 'AVAILABLE'
       WHERE charger_id = $1 AND UPPER(status) = 'OCCUPIED'`,
      [session.charger_id]
    );

    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'SESSION_COMPLETED', $2, $3)`,
      [
        userId,
        `Charging completed at ${session.station_name} (Bay ${session.charger_label}). Energy: ${finalEnergy.toFixed(2)} kWh, Charging Cost: INR ${finalCost.toFixed(2)}.`,
        session.reservation_id,
      ]
    );

    // Promote next eligible queued user if any
    const nextOffer = await promoteNextQueuedUser(client, session.station_id, session.charger_id);

    await client.query("COMMIT");

    const completedPayload = {
      sessionId,
      reservationId: session.reservation_id,
      energyKwh: finalEnergy,
      tariff,
      finalCost,
      stationId: session.station_id,
      chargerId: session.charger_id,
    };

    publishToUser(userId, "SESSION_COMPLETED", completedPayload);
    publishToUser(userId, "NOTIFICATION_CREATED", {
      type: "SESSION_COMPLETED",
      reservationId: session.reservation_id,
    });
    publishToStationOperator(session.station_id, "SESSION_COMPLETED", completedPayload);
    publishToStationOperator(session.station_id, "CHARGER_STATUS_CHANGED", {
      stationId: session.station_id,
      chargerId: session.charger_id,
      status: "AVAILABLE",
    });
    publishStationAvailability("CHARGER_STATUS_CHANGED", {
      stationId: session.station_id,
      chargerId: session.charger_id,
      status: "AVAILABLE",
    });
    if (nextOffer) emitQueueOfferEvents(nextOffer);

    res.json({
      ok: true,
      message: "Charging session stopped successfully.",
      session: completedPayload,
    });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Stop charging session error:", err);
    res.status(500).json({ ok: false, error: "Failed to stop session: " + err.message });
  } finally {
    client.release();
  }
});

export default router;
