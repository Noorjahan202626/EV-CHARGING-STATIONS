// backend/routes/notifications.js
import express from "express";
import { pool } from "../db.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

// -------------------------------------------------------------
// 1. GET /api/notifications
// Retrieves user notifications ordered by newest first, with unread count
// -------------------------------------------------------------
router.get("/api/notifications", requireAuth, async (req, res) => {
  const userId = req.user.userId;

  try {
    const listQuery = `
      SELECT
        n.notification_id,
        n.type,
        n.message,
        n.created_at,
        n.delivered_at,
        COALESCE(n.is_read, FALSE) AS is_read,
        n.read_at,
        n.reservation_id,
        r.booking_code
      FROM notifications n
      LEFT JOIN reservations r ON n.reservation_id = r.reservation_id
      WHERE n.user_id = $1
      ORDER BY n.created_at DESC
      LIMIT 50;
    `;

    const countQuery = `
      SELECT COUNT(*)::int AS unread_count
      FROM notifications
      WHERE user_id = $1 AND COALESCE(is_read, FALSE) = FALSE;
    `;

    const [listRes, countRes] = await Promise.all([
      pool.query(listQuery, [userId]),
      pool.query(countQuery, [userId]),
    ]);

    res.json({
      ok: true,
      notifications: listRes.rows,
      unreadCount: countRes.rows[0]?.unread_count || 0,
    });
  } catch (err) {
    console.error("Get notifications error:", err);
    res.status(500).json({ ok: false, error: "Database error: " + err.message });
  }
});

// -------------------------------------------------------------
// 2. POST /api/notifications/:id/read
// Marks a single notification as read
// -------------------------------------------------------------
router.post("/api/notifications/:id/read", requireAuth, async (req, res) => {
  const notificationId = parseInt(req.params.id, 10);
  const userId = req.user.userId;

  if (isNaN(notificationId)) {
    return res.status(400).json({ ok: false, error: "Invalid notification ID." });
  }

  try {
    const updateRes = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE, read_at = NOW()
       WHERE notification_id = $1 AND user_id = $2
       RETURNING notification_id, is_read, read_at`,
      [notificationId, userId]
    );

    if (updateRes.rowCount === 0) {
      return res.status(404).json({ ok: false, error: "Notification not found." });
    }

    res.json({
      ok: true,
      message: "Notification marked as read.",
      notification: updateRes.rows[0],
    });
  } catch (err) {
    console.error("Mark notification read error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// -------------------------------------------------------------
// 3. POST /api/notifications/read-all
// Marks all unread notifications as read for the user
// -------------------------------------------------------------
router.post("/api/notifications/read-all", requireAuth, async (req, res) => {
  const userId = req.user.userId;

  try {
    const updateRes = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE, read_at = NOW()
       WHERE user_id = $1 AND COALESCE(is_read, FALSE) = FALSE
       RETURNING notification_id`,
      [userId]
    );

    res.json({
      ok: true,
      message: "All notifications marked as read.",
      updatedCount: updateRes.rowCount,
    });
  } catch (err) {
    console.error("Mark all notifications read error:", err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

export default router;
