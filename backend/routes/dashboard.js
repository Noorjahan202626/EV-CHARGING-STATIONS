// backend/routes/dashboard.js
import express from "express";
import { pool } from "../db.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

// GET /api/dashboard/summary
router.get("/api/dashboard/summary", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const [bookings, upcoming, vehicles, spent] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) AS total FROM reservations r
         JOIN vehicles v ON r.vehicle_id = v.vehicle_id
         WHERE v.user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT COUNT(*) AS total FROM reservations r
         JOIN vehicles v ON r.vehicle_id = v.vehicle_id
         WHERE v.user_id = $1 AND UPPER(r.status) = 'CONFIRMED'
           AND r.slot_start > NOW()`,
        [userId]
      ),
      pool.query(
        `SELECT COUNT(*) AS total FROM vehicles WHERE user_id = $1`,
        [userId]
      ),
      pool.query(
        `SELECT COALESCE(SUM(p.amount), 0) AS total
         FROM payments p
         JOIN reservations r ON p.reservation_id = r.reservation_id
         JOIN vehicles v ON r.vehicle_id = v.vehicle_id
         WHERE v.user_id = $1 AND UPPER(p.status) = 'SUCCESS'`,
        [userId]
      ),
    ]);
    res.json({
      ok: true,
      totalBookings: Number(bookings.rows[0].total),
      upcomingBookings: Number(upcoming.rows[0].total),
      myVehicles: Number(vehicles.rows[0].total),
      totalAmountSpent: parseFloat(spent.rows[0].total),
    });
  } catch (e) {
    console.error("Dashboard summary error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/upcoming-booking
router.get("/api/dashboard/upcoming-booking", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT
         r.reservation_id,
         r.booking_code,
         r.slot_start,
         r.slot_end,
         r.status,
         v.registration_no,
         vc.code AS vehicle_category,
         c.label AS charger_label,
         c.power_kw,
         ct.code AS connector_code,
         s.name AS station_name,
         s.address AS station_address
       FROM reservations r
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN vehicle_categories vc ON v.category_id = vc.category_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE v.user_id = $1
         AND UPPER(r.status) = 'CONFIRMED'
         AND r.slot_start > NOW()
       ORDER BY r.slot_start ASC
       LIMIT 1`,
      [userId]
    );
    if (result.rowCount === 0) {
      return res.json({ ok: true, booking: null });
    }
    const row = result.rows[0];
    res.json({
      ok: true,
      booking: {
        reservationId: row.reservation_id,
        bookingCode: row.booking_code,
        slotStart: row.slot_start,
        slotEnd: row.slot_end,
        status: row.status,
        stationName: row.station_name,
        stationAddress: row.station_address,
        vehicleRegNo: row.registration_no,
        vehicleCategory: row.vehicle_category,
        chargerLabel: row.charger_label,
        powerKw: row.power_kw,
        connectorCode: row.connector_code,
      },
    });
  } catch (e) {
    console.error("Upcoming booking error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/vehicles
router.get("/api/dashboard/vehicles", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT
         v.vehicle_id AS id,
         v.registration_no,
         v.model,
         v.make AS manufacturer,
         v.is_default,
         v.category_id,
         vc.code AS category_code,
         COALESCE(array_agg(DISTINCT ct.connector_type_id) FILTER (WHERE ct.connector_type_id IS NOT NULL), '{}') AS connector_type_ids,
         COALESCE(
           jsonb_agg(
             DISTINCT jsonb_build_object(
               'id', ct.connector_type_id,
               'code', ct.code,
               'current_type', ct.current_type
             )
           ) FILTER (WHERE ct.connector_type_id IS NOT NULL),
           '[]'::jsonb
         ) AS connector_types
       FROM vehicles v
       LEFT JOIN vehicle_categories vc ON v.category_id = vc.category_id
       LEFT JOIN vehicle_connector_compatibility vcc ON v.vehicle_id = vcc.vehicle_id
       LEFT JOIN connector_types ct ON vcc.connector_type_id = ct.connector_type_id
       WHERE v.user_id = $1
       GROUP BY v.vehicle_id, v.registration_no, v.model, v.make, v.is_default, v.category_id, vc.code
       ORDER BY v.is_default DESC, v.vehicle_id ASC`,
      [userId]
    );
    res.json({ ok: true, vehicles: result.rows });
  } catch (e) {
    console.error("Dashboard vehicles error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/dashboard/vehicles
router.post("/api/dashboard/vehicles", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  const { registration_no, category_id, model, manufacturer, connector_type_ids } = req.body;
  if (!registration_no || !category_id) {
    return res.status(400).json({ ok: false, error: "registration_no and category_id are required" });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const vRes = await client.query(
      `INSERT INTO vehicles (registration_no, user_id, category_id, model, make)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING vehicle_id`,
      [registration_no.toUpperCase(), userId, category_id, model || null, manufacturer || null]
    );
    const vehicleId = vRes.rows[0].vehicle_id;
    if (Array.isArray(connector_type_ids) && connector_type_ids.length > 0) {
      await client.query(
        `INSERT INTO vehicle_connector_compatibility (vehicle_id, connector_type_id)
         SELECT $1, UNNEST($2::int[])
         ON CONFLICT DO NOTHING`,
        [vehicleId, connector_type_ids]
      );
    }
    await client.query("COMMIT");
    res.status(201).json({ ok: true, vehicleId });
  } catch (e) {
    await client.query("ROLLBACK");
    if (e.code === "23505") {
      return res.status(409).json({ ok: false, error: "Vehicle registration number already exists." });
    }
    console.error("Add vehicle error:", e);
    res.status(500).json({ ok: false, error: e.message });
  } finally {
    client.release();
  }
});

// DELETE /api/dashboard/vehicles/:id
router.delete("/api/dashboard/vehicles/:id", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  const vehicleId = parseInt(req.params.id, 10);
  if (isNaN(vehicleId)) return res.status(400).json({ ok: false, error: "Invalid vehicle id" });
  try {
    const check = await pool.query(
      `SELECT 1 FROM vehicles WHERE vehicle_id = $1 AND user_id = $2`,
      [vehicleId, userId]
    );
    if (check.rowCount === 0) {
      return res.status(403).json({ ok: false, error: "Not authorized" });
    }
    await pool.query(`DELETE FROM vehicles WHERE vehicle_id = $1`, [vehicleId]);
    res.json({ ok: true, message: "Vehicle deleted" });
  } catch (e) {
    console.error("Delete vehicle error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PATCH /api/dashboard/vehicles/:id/default
router.patch("/api/dashboard/vehicles/:id/default", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  const vehicleId = parseInt(req.params.id, 10);
  if (isNaN(vehicleId)) return res.status(400).json({ ok: false, error: "Invalid vehicle id" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE vehicles SET is_default = FALSE WHERE user_id = $1`,
      [userId]
    );
    const res2 = await client.query(
      `UPDATE vehicles SET is_default = TRUE WHERE vehicle_id = $1 AND user_id = $2 RETURNING vehicle_id`,
      [vehicleId, userId]
    );
    if (res2.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(403).json({ ok: false, error: "Not authorized" });
    }
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("Set default vehicle error:", e);
    res.status(500).json({ ok: false, error: e.message });
  } finally {
    client.release();
  }
});

// GET /api/dashboard/analytics
router.get("/api/dashboard/analytics", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  const months = parseInt(req.query.months, 10) || 6;
  try {
    const energy = await pool.query(
      `SELECT
         TO_CHAR(DATE_TRUNC('month', cs.start_time), 'Mon') AS month,
         DATE_TRUNC('month', cs.start_time) AS month_date,
         COALESCE(SUM(cs.energy_kwh), 0) AS energy_kwh
       FROM charging_sessions cs
       JOIN reservations r ON cs.reservation_id = r.reservation_id
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       WHERE v.user_id = $1
         AND cs.start_time >= DATE_TRUNC('month', NOW()) - INTERVAL '${months - 1} months'
       GROUP BY DATE_TRUNC('month', cs.start_time)
       ORDER BY month_date ASC`,
      [userId]
    );
    const expenses = await pool.query(
      `SELECT
         TO_CHAR(DATE_TRUNC('month', p.paid_at), 'Mon') AS month,
         DATE_TRUNC('month', p.paid_at) AS month_date,
         COALESCE(SUM(p.amount), 0) AS amount
       FROM payments p
       JOIN reservations r ON p.reservation_id = r.reservation_id
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       WHERE v.user_id = $1
         AND UPPER(p.status) = 'SUCCESS'
         AND p.paid_at >= DATE_TRUNC('month', NOW()) - INTERVAL '${months - 1} months'
       GROUP BY DATE_TRUNC('month', p.paid_at)
       ORDER BY month_date ASC`,
      [userId]
    );
    res.json({
      ok: true,
      energy: energy.rows.map(r => ({ month: r.month, value: parseFloat(r.energy_kwh) })),
      expenses: expenses.rows.map(r => ({ month: r.month, value: parseFloat(r.amount) })),
    });
  } catch (e) {
    console.error("Analytics error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/recent-notifications
router.get("/api/dashboard/recent-notifications", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT notification_id, type, message, created_at, is_read, reservation_id
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 5`,
      [userId]
    );
    res.json({ ok: true, notifications: result.rows });
  } catch (e) {
    console.error("Recent notifications error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/recent-transactions
router.get("/api/dashboard/recent-transactions", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT
         p.payment_id,
         p.transaction_id,
         p.amount,
         p.status,
         p.paid_at,
         p.payment_method,
         r.booking_code,
         s.name AS station_name
       FROM payments p
       JOIN reservations r ON p.reservation_id = r.reservation_id
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE v.user_id = $1
       ORDER BY p.paid_at DESC NULLS LAST
       LIMIT 5`,
      [userId]
    );
    res.json({ ok: true, transactions: result.rows });
  } catch (e) {
    console.error("Recent transactions error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/bookings
router.get("/api/dashboard/bookings", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT
         r.reservation_id,
         r.booking_code,
         r.slot_start,
         r.slot_end,
         r.status,
         r.payment_status,
         v.registration_no,
         vc.code AS vehicle_category,
         c.label AS charger_label,
         ct.code AS connector_code,
         s.name AS station_name,
         s.address AS station_address
       FROM reservations r
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN vehicle_categories vc ON v.category_id = vc.category_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE v.user_id = $1
       ORDER BY r.created_at DESC
       LIMIT 20`,
      [userId]
    );
    res.json({ ok: true, bookings: result.rows });
  } catch (e) {
    console.error("Dashboard bookings error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/charging-history
router.get("/api/dashboard/charging-history", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT
         cs.session_id,
         cs.start_time,
         cs.end_time,
         cs.energy_kwh,
         cs.tariff_applied,
         cs.end_reason,
         r.booking_code,
         s.name AS station_name,
         c.label AS charger_label
       FROM charging_sessions cs
       JOIN reservations r ON cs.reservation_id = r.reservation_id
       JOIN vehicles v ON r.vehicle_id = v.vehicle_id
       JOIN chargers c ON r.charger_id = c.charger_id
       JOIN stations s ON c.station_id = s.station_id
       WHERE v.user_id = $1
       ORDER BY cs.start_time DESC
       LIMIT 20`,
      [userId]
    );
    res.json({ ok: true, sessions: result.rows });
  } catch (e) {
    console.error("Charging history error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/all-notifications
router.get("/api/dashboard/all-notifications", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT notification_id, type, message, created_at, is_read, reservation_id
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId]
    );
    res.json({ ok: true, notifications: result.rows });
  } catch (e) {
    console.error("All notifications error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PATCH /api/dashboard/notifications/:id/read
router.patch("/api/dashboard/notifications/:id/read", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  const notifId = parseInt(req.params.id, 10);
  if (isNaN(notifId)) return res.status(400).json({ ok: false, error: "Invalid id" });
  try {
    await pool.query(
      `UPDATE notifications SET is_read = TRUE, read_at = NOW()
       WHERE notification_id = $1 AND user_id = $2`,
      [notifId, userId]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/dashboard/profile
router.get("/api/dashboard/profile", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  try {
    const result = await pool.query(
      `SELECT user_id, name, email, role, created_at FROM users WHERE user_id = $1`,
      [userId]
    );
    if (result.rowCount === 0) return res.status(404).json({ ok: false, error: "User not found" });
    res.json({ ok: true, profile: result.rows[0] });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PATCH /api/dashboard/profile
router.patch("/api/dashboard/profile", requireAuth, async (req, res) => {
  const userId = req.user.userId;
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ ok: false, error: "Name is required" });
  try {
    const result = await pool.query(
      `UPDATE users SET name = $1 WHERE user_id = $2 RETURNING user_id, name, email, role`,
      [name.trim(), userId]
    );
    res.json({ ok: true, profile: result.rows[0] });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
