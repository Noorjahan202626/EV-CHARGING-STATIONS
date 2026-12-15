// backend/routes/meVehicles.js
import express from "express";
import { requireAuth } from "../middleware/auth.js";
import { pool } from "../db.js";

const router = express.Router();

// GET /api/me/vehicles (requires auth)
router.get("/api/me/vehicles", requireAuth, async (req, res) => {
  try {
    const query = `
      SELECT
        v.vehicle_id AS id,
        v.registration_no,
        vc.code AS category_code,
        COALESCE(
          array_agg(DISTINCT ct.connector_type_id)
          FILTER (WHERE ct.connector_type_id IS NOT NULL),
          '{}'
        ) AS connector_type_ids,
        COALESCE(
          jsonb_agg(
            DISTINCT jsonb_build_object(
              'id', ct.connector_type_id,
              'code', ct.code,
              'current_type', ct.current_type,
              'description', ct.description
            )
          ) FILTER (WHERE ct.connector_type_id IS NOT NULL),
          '[]'::jsonb
        ) AS connector_types
      FROM vehicles v
      LEFT JOIN vehicle_categories vc ON v.category_id = vc.category_id
      LEFT JOIN vehicle_connector_compatibility vcc ON v.vehicle_id = vcc.vehicle_id
      LEFT JOIN connector_types ct ON vcc.connector_type_id = ct.connector_type_id
      WHERE v.user_id = $1
      GROUP BY v.vehicle_id, v.registration_no, vc.code
      ORDER BY v.vehicle_id;
    `;

    const result = await pool.query(query, [req.user.userId]);
    res.json({ ok: true, vehicles: result.rows });
  } catch (e) {
    console.error("Get vehicles error:", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PUT /api/vehicles/:id/connectors (replace connectors for a vehicle)
router.put("/api/vehicles/:id/connectors", requireAuth, async (req, res) => {
  const vehicleId = parseInt(req.params.id, 10);
  const { connectorTypeIds } = req.body;

  if (!Number.isInteger(vehicleId)) {
    return res.status(400).json({ ok: false, error: "Invalid vehicle id" });
  }
  if (!Array.isArray(connectorTypeIds)) {
    return res.status(400).json({ ok: false, error: "connectorTypeIds must be an array" });
  }

  // Validate + dedupe ids
  const ids = [...new Set(connectorTypeIds.map(Number))];
  if (!ids.every((n) => Number.isInteger(n) && n > 0)) {
    return res.status(400).json({ ok: false, error: "connectorTypeIds must be positive integers" });
  }

  // Dedicated client so BEGIN/COMMIT run on the same connection
  const client = await pool.connect();
  try {
    // Verify ownership
    const ownerCheck = await client.query(
      `SELECT 1 FROM vehicles WHERE vehicle_id = $1 AND user_id = $2`,
      [vehicleId, req.user.userId]
    );
    if (ownerCheck.rowCount === 0) {
      return res.status(403).json({ ok: false, error: "Not authorized for this vehicle" });
    }

    await client.query("BEGIN");

    await client.query(
      `DELETE FROM vehicle_connector_compatibility WHERE vehicle_id = $1`,
      [vehicleId]
    );

    if (ids.length > 0) {
      await client.query(
        `INSERT INTO vehicle_connector_compatibility (vehicle_id, connector_type_id)
         SELECT $1, UNNEST($2::int[])
         ON CONFLICT DO NOTHING`,
        [vehicleId, ids]
      );
    }

    await client.query("COMMIT");
    res.json({ ok: true, message: "Connectors updated" });
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore rollback errors */
    }
    // 23503 = foreign key violation (unknown connector_type_id)
    if (e.code === "23503") {
      return res.status(400).json({ ok: false, error: "One or more connector types do not exist" });
    }
    console.error("Update connectors error:", e);
    res.status(500).json({ ok: false, error: e.message });
  } finally {
    client.release();
  }
});

export default router;