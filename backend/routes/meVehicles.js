// backend/routes/meVehicles.js
import express from "express";
import { requireAuth } from "../middleware/auth.js";
import { pool } from "../db.js";
import { validateIndianVehicleNumber } from "../utils/vehicleValidation.js";

const router = express.Router();

router.put("/api/me/vehicles/:id", requireAuth, async (req, res) => {
  const vehicleId = Number.parseInt(req.params.id, 10);
  const { registration_no, category_id, manufacturer, model, connector_type_ids } = req.body || {};
  if (!Number.isInteger(vehicleId) || !Array.isArray(connector_type_ids)) {
    return res.status(400).json({ ok: false, error: "Vehicle ID and connector_type_ids are required." });
  }
  const registration = validateIndianVehicleNumber(registration_no);
  if (!registration.valid) return res.status(400).json({ ok: false, error: registration.error });
  const categoryId = Number(category_id);
  const connectorIds = [...new Set(connector_type_ids.map(Number))];
  if (!Number.isInteger(categoryId) || categoryId < 1 || !connectorIds.every((id) => Number.isInteger(id) && id > 0)) {
    return res.status(400).json({ ok: false, error: "Choose a valid category and connector types." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const owner = await client.query("SELECT vehicle_id FROM vehicles WHERE vehicle_id = $1 AND user_id = $2 FOR UPDATE", [vehicleId, req.user.userId]);
    if (!owner.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ ok: false, error: "Vehicle not found." }); }
    await client.query(
      `UPDATE vehicles SET registration_no = $3, category_id = $4, make = $5, model = $6
       WHERE vehicle_id = $1 AND user_id = $2`,
      [vehicleId, req.user.userId, registration.normalized, categoryId, String(manufacturer || "").trim() || null, String(model || "").trim() || null]
    );
    await client.query("DELETE FROM vehicle_connector_compatibility WHERE vehicle_id = $1", [vehicleId]);
    if (connectorIds.length) await client.query(
      `INSERT INTO vehicle_connector_compatibility (vehicle_id, connector_type_id)
       SELECT $1, UNNEST($2::int[])`, [vehicleId, connectorIds]
    );
    await client.query("COMMIT");
    return res.json({ ok: true, message: "Vehicle details updated." });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve error */ }
    if (error.code === "23503") return res.status(400).json({ ok: false, error: "Choose an existing vehicle category and connector type." });
    if (error.code === "23505") return res.status(409).json({ ok: false, error: "That registration number is already registered." });
    console.error("Update vehicle error:", error);
    return res.status(500).json({ ok: false, error: "Could not update vehicle." });
  } finally { client.release(); }
});

// GET /api/me/vehicles (requires auth)
router.get("/api/me/vehicles", requireAuth, async (req, res) => {
  try {
    const query = `
      SELECT
        v.vehicle_id AS id,
        v.registration_no,
        v.category_id,
        v.make AS manufacturer,
        v.model,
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
      GROUP BY v.vehicle_id, v.registration_no, v.category_id, v.make, v.model, vc.code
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
