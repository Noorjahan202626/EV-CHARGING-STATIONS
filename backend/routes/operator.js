// backend/routes/operator.js
import express from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { pool } from "../db.js";
import { queueCategoryOrderSql, queueDisplacementOrderSql } from "../os-engine/queuePolicy.js";
import { getLockTimeoutMs, respondToConcurrencyError, setPostgresLockTimeout } from "../os-engine/transactionPolicy.js";
import { requireAuth, requireOperator } from "../middleware/auth.js";
import { verifyPassword } from "../utils/passwords.js";
import { validateEmail } from "../utils/authValidation.js";
import { promoteNextQueuedUser, emitQueueOfferEvents } from "../utils/queueService.js";
import { isCheckinCodeWindowOpen, isCheckinGraceExpired, isReservationCheckinCodeMatch } from "../utils/reservationTime.js";
import { finalizeSimulatedSession } from "../utils/simulatedCharging.js";
import {
  publishToUser,
  publishToStationOperator,
  publishStationAvailability,
} from "../utils/wsServer.js";

const router = express.Router();

router.post("/api/operator/register", async (req, res) => {
  let client;
  let transactionOpen = false;
  try {
    const rawStationId = String(req.body?.stationId || "").trim();
    const stationId = /^\d+$/.test(rawStationId) ? Number(rawStationId) : Number.NaN;
    const name = String(req.body?.name || "").trim();
    const emailValidation = validateEmail(req.body?.email);
    const password = req.body?.password;
    if (!Number.isInteger(stationId) || stationId < 1 || !name || name.length > 100 || !emailValidation.valid) {
      return res.status(400).json({ ok: false, error: !emailValidation.valid ? emailValidation.error : "A valid Station ID and name are required." });
    }
    if (typeof password !== "string" || !/^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/.test(password)) {
      return res.status(400).json({ ok: false, error: "Password must be at least 8 characters and include an uppercase letter, a number, and a special character." });
    }

    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    const station = await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [stationId]);
    if (!station.rowCount) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ ok: false, error: "Station ID was not found." });
    }
    const assignment = await client.query("SELECT user_id FROM operators WHERE station_id = $1", [stationId]);
    if (assignment.rowCount) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({ ok: false, error: "This station already has an operator account. Contact the network administrator." });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await client.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'OPERATOR')
       RETURNING user_id, name, email, role`,
      [name, emailValidation.normalized, passwordHash]
    );
    await client.query("INSERT INTO operators (user_id, station_id) VALUES ($1, $2)", [created.rows[0].user_id, stationId]);
    await client.query("COMMIT");
    transactionOpen = false;
    return res.status(201).json({ ok: true, message: "Operator account created.", user: created.rows[0], stationId });
  } catch (err) {
    if (transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
    }
    if (err.code === "23505") {
      return res.status(409).json({ ok: false, error: err.constraint?.includes("email") ? "An account with this email already exists." : "This station is already assigned to an operator." });
    }
    console.error("Operator registration error:", err);
    return res.status(500).json({ ok: false, error: err.message });
  } finally {
    client?.release();
  }
});

// The current users table stores email, not a separate username. The operator
// login form calls this value "username" and authenticates it against email.
router.post("/api/operator/login", async (req, res) => {
  const stationId = String(req.body?.stationId || "").trim();
  const username = String(req.body?.username || "").trim().toLowerCase();
  const password = req.body?.password;
  if (!/^\d+$/.test(stationId) || !username || typeof password !== "string" || !password) {
    return res.status(400).json({ ok: false, error: "Station ID, username, and password are required." });
  }
  try {
    const result = await pool.query(
      `SELECT u.user_id, u.name, u.email, u.password_hash, u.role,
              o.station_id, s.name AS station_name
       FROM users u
       JOIN operators o ON o.user_id = u.user_id
       JOIN stations s ON s.station_id = o.station_id
       WHERE LOWER(u.email) = LOWER($1)
         AND UPPER(u.role) = 'OPERATOR'
       LIMIT 1`,
      [username]
    );
    const operator = result.rows[0];
    const passwordValid = operator ? await verifyPassword(password, operator.password_hash) : false;
    if (!operator || !passwordValid || Number(operator.station_id) !== Number(stationId)) {
      return res.status(401).json({ ok: false, error: "Invalid station ID, username, or password." });
    }
    const token = jwt.sign(
      { userId: operator.user_id, email: operator.email, role: "OPERATOR" },
      process.env.JWT_SECRET_KEY,
      { expiresIn: "2h" }
    );
    return res.json({
      ok: true,
      token,
      user: {
        user_id: operator.user_id,
        name: operator.name,
        email: operator.email,
        role: "OPERATOR",
      },
    });
  } catch (error) {
    console.error("Operator login error:", error);
    return res.status(500).json({ ok: false, error: "Operator login failed." });
  }
});

// Station operator confirms arrival with the code shown only to the booking owner.
router.post("/api/operator/bookings/:id/checkin", requireAuth, requireOperator, async (req, res) => {
  const reservationId = Number.parseInt(req.params.id, 10);
  const code = String(req.body?.code || "").trim();
  if (!Number.isInteger(reservationId) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ ok: false, error: "Reservation ID and six-digit check-in code are required." });
  }
  let client;
  let releaseStation;
  let transactionOpen = false;
  try {
    const station = await getOperatorStationId(req.user.userId);
    if (!station) return res.status(403).json({ ok: false, error: "No station assigned to operator." });
    releaseStation = await req.app.locals.osEngine.acquireStationQueuePermit(station.station_id, getLockTimeoutMs());
    client = await pool.connect();
    await client.query("BEGIN"); transactionOpen = true;
    await setPostgresLockTimeout(client, getLockTimeoutMs());
    await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [station.station_id]);
    await client.query(
      `SELECT c.charger_id FROM chargers c JOIN reservations r ON r.charger_id = c.charger_id
       WHERE r.reservation_id = $1 AND c.station_id = $2 FOR UPDATE OF c`,
      [reservationId, station.station_id]
    );
    const result = await client.query(
      `SELECT r.reservation_id, r.booking_code, r.slot_start, r.slot_end, r.status, r.payment_status,
              r.checkin_code, v.user_id, c.charger_id, c.label AS charger_label, c.status AS charger_status,
              c.power_kw, s.station_id, s.name AS station_name, s.tariff_per_kwh
       FROM reservations r JOIN vehicles v ON v.vehicle_id = r.vehicle_id
       JOIN chargers c ON c.charger_id = r.charger_id JOIN stations s ON s.station_id = c.station_id
       WHERE r.reservation_id = $1 AND s.station_id = $2 FOR UPDATE OF r`,
      [reservationId, station.station_id]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(404).json({ ok: false, error: "Reservation not found at your assigned station." });
    }
    const booking = result.rows[0];
    if (!isReservationCheckinCodeMatch(booking.checkin_code, code)) {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(400).json({ ok: false, error: "Incorrect check-in code for this reservation." });
    }
    if (String(booking.status).toUpperCase() === "ACTIVE") {
      const existing = await client.query("SELECT session_id, start_time FROM charging_sessions WHERE reservation_id = $1", [reservationId]);
      await client.query("COMMIT"); transactionOpen = false;
      return res.json({ ok: true, duplicate: true, session: existing.rows[0] });
    }
    if (String(booking.status).toUpperCase() !== "CONFIRMED" || String(booking.payment_status).toUpperCase() !== "PAID") {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(409).json({ ok: false, error: "Only paid, confirmed reservations can be checked in." });
    }
    const time = await client.query("SELECT clock_timestamp() AS server_now");
    const now = new Date(time.rows[0].server_now);
    const start = new Date(booking.slot_start);
    const end = new Date(booking.slot_end);
    if (!isCheckinCodeWindowOpen(now, start, end)) {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(409).json({ ok: false, error: "Check-in code is valid only from slot start through the 15-minute grace period." });
    }
    if (String(booking.charger_status).toUpperCase() !== "AVAILABLE") {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(409).json({ ok: false, error: `Charger is ${booking.charger_status}.` });
    }
    await client.query("UPDATE reservations SET status = 'ACTIVE', checked_in_at = $2 WHERE reservation_id = $1", [reservationId, now]);
    await client.query("UPDATE waiting_queue_entries SET status = 'SERVED' WHERE offered_reservation_id = $1 AND UPPER(status) = 'ASSIGNED'", [reservationId]);
    await client.query("UPDATE chargers SET status = 'OCCUPIED' WHERE charger_id = $1", [booking.charger_id]);
    const session = await client.query(
      `INSERT INTO charging_sessions (reservation_id, start_time, end_time, energy_kwh, tariff_applied, end_reason)
       VALUES ($1, $2, NULL, 0, $3, NULL)
       ON CONFLICT (reservation_id) DO UPDATE
       SET start_time = EXCLUDED.start_time, end_time = NULL, energy_kwh = 0,
           tariff_applied = EXCLUDED.tariff_applied, end_reason = NULL
       RETURNING session_id, start_time, energy_kwh, tariff_applied`,
      [reservationId, now, booking.tariff_per_kwh || 18.5]
    );
    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       VALUES ($1, 'SESSION_STARTED', $2, $3)`,
      [booking.user_id, `Simulated charging started for ${booking.booking_code} at ${booking.station_name} (Bay ${booking.charger_label}).`, reservationId]
    );
    await client.query("COMMIT"); transactionOpen = false;
    publishToUser(booking.user_id, "SESSION_STARTED", { sessionId: session.rows[0].session_id, reservationId, stationName: booking.station_name, chargerLabel: booking.charger_label });
    publishToStationOperator(station.station_id, "SESSION_STARTED", { stationId: station.station_id, sessionId: session.rows[0].session_id, chargerId: booking.charger_id });
    publishToStationOperator(station.station_id, "CHARGER_STATUS_CHANGED", { stationId: station.station_id, chargerId: booking.charger_id, status: "OCCUPIED" });
    publishStationAvailability("CHARGER_STATUS_CHANGED", { stationId: station.station_id, chargerId: booking.charger_id, status: "OCCUPIED" });
    return res.json({ ok: true, session: session.rows[0], reservationId, stationId: station.station_id, chargerId: booking.charger_id });
  } catch (error) {
    if (client && transactionOpen) { try { await client.query("ROLLBACK"); } catch { /* preserve error */ } }
    console.error("Operator check-in error:", error);
    const concurrencyResponse = respondToConcurrencyError(res, error, "Station check-in");
    if (concurrencyResponse) return concurrencyResponse;
    return res.status(500).json({ ok: false, error: "Could not verify check-in." });
  } finally { client?.release(); releaseStation?.(); }
});

// An operator may only record NO_SHOW for a confirmed reservation assigned to
// their station, and only after the server-authoritative grace window expires.
router.post("/api/operator/bookings/:id/no-show", requireAuth, requireOperator, async (req, res) => {
  const reservationId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(reservationId)) return res.status(400).json({ ok: false, error: "Invalid reservation ID." });
  let client;
  let releaseStation;
  let transactionOpen = false;
  try {
    const station = await getOperatorStationId(req.user.userId);
    if (!station) return res.status(403).json({ ok: false, error: "No station assigned to operator." });
    releaseStation = await req.app.locals.osEngine.acquireStationQueuePermit(station.station_id, getLockTimeoutMs());
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;
    await setPostgresLockTimeout(client, getLockTimeoutMs());
    await client.query("SELECT station_id FROM stations WHERE station_id = $1 FOR UPDATE", [station.station_id]);
    const booking = await client.query(
      `SELECT r.reservation_id, r.booking_code, r.status, r.slot_start, r.vehicle_id, v.user_id, c.charger_id, c.station_id
       FROM reservations r JOIN vehicles v ON v.vehicle_id = r.vehicle_id
       JOIN chargers c ON c.charger_id = r.charger_id
       WHERE r.reservation_id = $1 AND c.station_id = $2 FOR UPDATE OF r`,
      [reservationId, station.station_id]
    );
    if (!booking.rowCount) {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(404).json({ ok: false, error: "Reservation not found at your station." });
    }
    const row = booking.rows[0];
    if (String(row.status).toUpperCase() === "NO_SHOW") {
      await client.query("COMMIT"); transactionOpen = false;
      return res.json({ ok: true, status: "NO_SHOW", duplicate: true });
    }
    if (String(row.status).toUpperCase() !== "CONFIRMED") {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(409).json({ ok: false, error: "Only confirmed reservations can be marked NO_SHOW." });
    }
    const clock = await client.query("SELECT clock_timestamp() AS server_now");
    if (!isCheckinGraceExpired(clock.rows[0].server_now, row.slot_start)) {
      await client.query("ROLLBACK"); transactionOpen = false;
      return res.status(409).json({ ok: false, error: "The 15-minute check-in grace window has not expired." });
    }
    await client.query("UPDATE reservations SET status = 'NO_SHOW' WHERE reservation_id = $1", [reservationId]);
    let queueEntry = (await client.query(
      `SELECT queue_id FROM waiting_queue_entries WHERE station_id = $1 AND vehicle_id = $2
       AND UPPER(status) IN ('WAITING', 'ASSIGNED') ORDER BY queue_id LIMIT 1 FOR UPDATE`,
      [station.station_id, row.vehicle_id]
    )).rows[0];
    if (!queueEntry) {
      queueEntry = (await client.query(
        `INSERT INTO waiting_queue_entries (station_id, vehicle_id, status) VALUES ($1, $2, 'WAITING') RETURNING queue_id`,
        [station.station_id, row.vehicle_id]
      )).rows[0];
    }
    await client.query(
      `INSERT INTO notifications (user_id, type, message, reservation_id)
       SELECT $1, 'NO_SHOW', $2, $3 WHERE NOT EXISTS
       (SELECT 1 FROM notifications WHERE user_id = $1 AND type = 'NO_SHOW' AND reservation_id = $3)`,
      [row.user_id, `Reservation ${row.booking_code} was marked NO_SHOW after its check-in window expired.`, reservationId]
    );
    const offer = await promoteNextQueuedUser(client, station.station_id, null);
    await client.query("COMMIT"); transactionOpen = false;
    publishToUser(row.user_id, "NOTIFICATION_CREATED", { type: "NO_SHOW", reservationId });
    publishToStationOperator(station.station_id, "BOOKING_NO_SHOW", { reservationId });
    publishToUser(row.user_id, "QUEUE_UPDATED", { stationId: station.station_id, queueId: queueEntry.queue_id });
    if (offer) emitQueueOfferEvents(offer);
    return res.json({ ok: true, status: "NO_SHOW" });
  } catch (error) {
    if (client && transactionOpen) { try { await client.query("ROLLBACK"); } catch { /* preserve error */ } }
    console.error("Operator no-show error:", error);
    return res.status(500).json({ ok: false, error: "Could not mark reservation NO_SHOW." });
  } finally { client?.release(); releaseStation?.(); }
});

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

    const [chargersRes, bookingsRes, queueRes, sessionStatsRes, sessionsListRes, revenueRes, stationDetailsRes, revenueSummaryRes] = await Promise.all([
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
           clock_timestamp() >= r.slot_start
             AND clock_timestamp() <= r.slot_start + INTERVAL '15 minutes'
             AND clock_timestamp() < r.slot_end AS can_check_in,
           (r.slot_start + INTERVAL '15 minutes') < clock_timestamp() AS can_mark_no_show,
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
        `SELECT cs.session_id, cs.reservation_id, cs.start_time, cs.end_time,
                cs.energy_kwh, cs.tariff_applied, cs.end_reason, r.status,
                r.booking_code, c.charger_id, c.label AS charger_label,
                v.registration_no, u.name AS user_name,
                EXTRACT(EPOCH FROM (COALESCE(cs.end_time, clock_timestamp()) - cs.start_time))::int AS duration_seconds
         FROM charging_sessions cs
         JOIN reservations r ON r.reservation_id = cs.reservation_id
         JOIN chargers c ON c.charger_id = r.charger_id
         JOIN vehicles v ON v.vehicle_id = r.vehicle_id
         JOIN users u ON u.user_id = v.user_id
         WHERE c.station_id = $1
         ORDER BY cs.start_time DESC
         LIMIT 100`,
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
      pool.query(
        `SELECT s.station_id, s.name, s.address, s.postcode, s.status,
                s.usage_type, s.tariff_per_kwh, t.name AS city, st.name AS state,
                COALESCE(json_agg(DISTINCT jsonb_build_object(
                  'code', ct.code, 'currentType', ct.current_type
                )) FILTER (WHERE ct.connector_type_id IS NOT NULL), '[]'::json) AS connector_types
         FROM stations s
         LEFT JOIN towns t ON t.town_id = s.town_id
         LEFT JOIN states st ON st.state_id = t.state_id
         LEFT JOIN chargers c ON c.station_id = s.station_id
         LEFT JOIN connector_types ct ON ct.connector_type_id = c.connector_type_id
         WHERE s.station_id = $1
         GROUP BY s.station_id, t.name, st.name`,
        [stationId]
      ),
      pool.query(
        `WITH local_clock AS (
           SELECT (clock_timestamp() AT TIME ZONE 'Asia/Kolkata') AS local_now
         )
         SELECT
           COALESCE(SUM(p.amount) FILTER (WHERE UPPER(p.status) = 'SUCCESS'
             AND (p.paid_at AT TIME ZONE 'Asia/Kolkata')::date = local_clock.local_now::date), 0)::numeric(12,2) AS today_revenue,
           COALESCE(SUM(p.amount) FILTER (WHERE UPPER(p.status) = 'SUCCESS'
             AND (p.paid_at AT TIME ZONE 'Asia/Kolkata')::date >= date_trunc('week', local_clock.local_now)::date), 0)::numeric(12,2) AS week_revenue,
           COALESCE(SUM(p.amount) FILTER (WHERE UPPER(p.status) = 'SUCCESS'
             AND (p.paid_at AT TIME ZONE 'Asia/Kolkata')::date >= date_trunc('month', local_clock.local_now)::date), 0)::numeric(12,2) AS month_revenue
         FROM payments p
         JOIN reservations r ON r.reservation_id = p.reservation_id
         JOIN chargers c ON c.charger_id = r.charger_id
         CROSS JOIN local_clock
         WHERE c.station_id = $1`,
        [stationId]
      ),
    ]);

    const chargers = chargersRes.rows;
    const availableChargers = chargers.filter((c) => String(c.status).toUpperCase() === "AVAILABLE").length;
    const occupiedChargers = chargers.filter((c) => String(c.status).toUpperCase() === "OCCUPIED").length;
    const faultyChargers = chargers.filter((c) => String(c.status).toUpperCase() === "FAULT").length;
    const offlineChargers = chargers.filter((c) => String(c.status).toUpperCase() === "OFFLINE").length;

    const sessRow = sessionStatsRes.rows[0] || {};
    const revRow = revenueRes.rows[0] || {};
    const revenueSummary = revenueSummaryRes.rows[0] || {};
    const stationDetails = stationDetailsRes.rows[0] || {};
    const nowResult = await pool.query("SELECT clock_timestamp() AS last_updated");
    const reservedChargers = await pool.query(
      `SELECT COUNT(DISTINCT c.charger_id)::int AS count
       FROM chargers c JOIN reservations r ON r.charger_id = c.charger_id
       WHERE c.station_id = $1 AND UPPER(r.status) IN ('CONFIRMED', 'ACTIVE')
         AND r.slot_start <= clock_timestamp() AND r.slot_end > clock_timestamp()`,
      [stationId]
    );

    res.json({
      ok: true,
      station: {
        stationId: station.station_id,
        name: station.name,
        address: station.address,
        status: station.status,
        tariffPerKwh: Number(station.tariff_per_kwh || 0),
      },
      stationDetails,
      lastUpdated: nowResult.rows[0]?.last_updated || null,
      stats: {
        totalStationsManaged: 1,
        totalChargers: chargers.length,
        availableChargers,
        occupiedChargers,
        faultyChargers,
        offlineChargers,
        reservedChargers: Number(reservedChargers.rows[0]?.count || 0),
        activeSessions: Number(sessRow.active_sessions || 0),
        queueLength: queueRes.rowCount,
        totalEnergyKwh: Number(sessRow.total_energy_kwh || 0),
        totalBilledRevenue: Number(sessRow.total_billed_revenue || 0),
        totalCollectedRevenue: Number(revRow.collected_revenue || 0),
        todayRevenue: Number(revenueSummary.today_revenue || 0),
        weekRevenue: Number(revenueSummary.week_revenue || 0),
        monthRevenue: Number(revenueSummary.month_revenue || 0),
        pendingPayments: Number(revRow.pending_payments || 0),
        failedPayments: Number(revRow.failed_payments || 0),
      },
      chargers,
      bookings: bookingsRes.rows,
      sessions: sessionsListRes.rows,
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

        const altRes = isActive ? { rowCount: 0, rows: [] } : await client.query(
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
            const faultClock = await client.query("SELECT clock_timestamp() AS server_now");
            const serverNow = faultClock.rows[0].server_now;
            const elapsedSeconds = Math.max(0, (new Date(serverNow).getTime() - new Date(activeSession.start_time).getTime()) / 1000);
            const faultReading = finalizeSimulatedSession({
              startTime: activeSession.start_time,
              serverNow,
              slotEnd: resv.slot_end,
              powerKw: charger.power_kw,
              storedEnergyKwh: activeSession.energy_kwh,
              requestedEnergyKwh: Number(charger.power_kw || 22) * elapsedSeconds / 60,
              tariff: activeSession.tariff_applied,
            });
            const finishRes = await client.query(
              `UPDATE charging_sessions
               SET end_time = $2, energy_kwh = $3, end_reason = 'CHARGER_FAULT'
               WHERE session_id = $1 AND end_time IS NULL
               RETURNING session_id, energy_kwh, tariff_applied`,
              [activeSession.session_id, faultReading.endTime, faultReading.energyKwh]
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
