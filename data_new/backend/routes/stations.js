// backend/routes/stations.js
import express from "express";
import { pool } from "../db.js";
import { haversineSql } from "../utils/geoSql.js";

const router = express.Router();

function parseIds(param) {
  if (!param) return null;
  const ids = String(param)
    .split(",")
    .map((s) => parseInt(s, 10))
    .filter((n) => !Number.isNaN(n));
  return ids.length > 0 ? ids : null;
}

/**
 * Single unified Stations API: GET /api/stations
 * Supports optional geo radius (lat, lng, radius | radiusKm),
 * connectorTypeIds, currentType, minKw, availableOnly, and limit.
 */
router.get("/stations", async (req, res) => {
  try {
    const {
      lat,
      lng,
      radius,
      radiusKm,
      connectorTypeIds,
      currentType,
      minKw,
      availableOnly,
      limit,
    } = req.query;

    const qLat = parseFloat(lat);
    const qLng = parseFloat(lng);
    const qRadius = parseFloat(radius ?? radiusKm);

    const hasCenter = !Number.isNaN(qLat) && !Number.isNaN(qLng);
    const hasGeoFilter = hasCenter && !Number.isNaN(qRadius) && qRadius > 0;

    let whereClause = `
      WHERE s.latitude IS NOT NULL AND s.longitude IS NOT NULL
        AND s.latitude::float <> 0 AND s.longitude::float <> 0
    `;
    const queryParams = [];
    let paramIdx = 1;

    const distanceExpr = hasCenter
      ? haversineSql("$1::float", "$2::float", "s.latitude::float", "s.longitude::float")
      : `NULL::float`;

    if (hasCenter) {
      queryParams.push(qLat, qLng);
      paramIdx = 3;
    }

    if (hasGeoFilter) {
      const latDelta = qRadius / 111.0;
      const cosLat = Math.cos((qLat * Math.PI) / 180);
      const lngDelta = cosLat > 0.0001 ? qRadius / (111.0 * cosLat) : qRadius / 111.0;

      const radIdx = paramIdx;
      const latDeltaIdx = paramIdx + 1;
      const lngDeltaIdx = paramIdx + 2;
      queryParams.push(qRadius, latDelta, lngDelta);
      paramIdx += 3;

      whereClause += `
        AND s.latitude::float BETWEEN ($1::float - $${latDeltaIdx}::float) AND ($1::float + $${latDeltaIdx}::float)
        AND s.longitude::float BETWEEN ($2::float - $${lngDeltaIdx}::float) AND ($2::float + $${lngDeltaIdx}::float)
        AND ${distanceExpr} <= $${radIdx}::float
      `;
    }

    const connIds = parseIds(connectorTypeIds);
    if (connIds) {
      whereClause += `
        AND EXISTS (
          SELECT 1 FROM chargers cx
          WHERE cx.station_id = s.station_id
            AND cx.connector_type_id = ANY($${paramIdx}::int[])
        )
      `;
      queryParams.push(connIds);
      paramIdx++;
    }

    if (currentType) {
      whereClause += `
        AND EXISTS (
          SELECT 1 FROM chargers cx
          JOIN connector_types ctx ON cx.connector_type_id = ctx.connector_type_id
          WHERE cx.station_id = s.station_id
            AND UPPER(ctx.current_type) = UPPER($${paramIdx})
        )
      `;
      queryParams.push(String(currentType).trim());
      paramIdx++;
    }

    const minKwNum = parseFloat(minKw);
    if (!Number.isNaN(minKwNum) && minKwNum > 0) {
      whereClause += `
        AND EXISTS (
          SELECT 1 FROM chargers cx
          WHERE cx.station_id = s.station_id
            AND cx.power_kw >= $${paramIdx}
        )
      `;
      queryParams.push(minKwNum);
      paramIdx++;
    }

    const havingClause =
      String(availableOnly).toLowerCase() === "true"
        ? `HAVING COUNT(DISTINCT CASE WHEN UPPER(c.status) = 'AVAILABLE' THEN c.charger_id END) > 0`
        : "";

    const orderByClause = hasCenter ? `ORDER BY distance_km ASC NULLS LAST, s.station_id ASC` : `ORDER BY s.station_id ASC`;

    let limitClause = "";
    const limitNum = parseInt(limit, 10);
    if (!Number.isNaN(limitNum) && limitNum > 0) {
      limitClause = `LIMIT $${paramIdx}`;
      queryParams.push(Math.min(limitNum, 500));
      paramIdx++;
    }

    const query = `
      SELECT
        s.station_id AS id,
        s.name,
        s.address,
        t.name AS town,
        s.latitude,
        s.longitude,
        ${distanceExpr} AS distance_km,
        s.tariff_per_kwh AS price,
        s.tariff_per_kwh,
        s.status,
        COUNT(DISTINCT c.charger_id)::int AS "totalChargers",
        COUNT(DISTINCT CASE WHEN UPPER(c.status) = 'AVAILABLE' THEN c.charger_id END)::int AS "availableChargers",
        COUNT(DISTINCT CASE WHEN UPPER(c.status) = 'OCCUPIED' THEN c.charger_id END)::int AS "occupiedChargers",
        (
          SELECT COUNT(*)::int
          FROM waiting_queue_entries wq
          WHERE wq.station_id = s.station_id
            AND UPPER(wq.status) IN ('WAITING', 'ASSIGNED')
        ) AS "queueLength",
        COALESCE(ARRAY_AGG(DISTINCT ct.code) FILTER (WHERE ct.code IS NOT NULL), '{}') AS "connectorTypes",
        COALESCE(ARRAY_AGG(DISTINCT ct.current_type) FILTER (WHERE ct.current_type IS NOT NULL), '{}') AS "currentTypes",
        COALESCE(
          JSON_AGG(
            DISTINCT jsonb_build_object(
              'id', ct.connector_type_id,
              'code', ct.code,
              'current_type', ct.current_type
            )
          ) FILTER (WHERE ct.code IS NOT NULL),
          '[]'
        ) AS connectors
      FROM stations s
      LEFT JOIN towns t ON s.town_id = t.town_id
      LEFT JOIN chargers c ON s.station_id = c.station_id
      LEFT JOIN connector_types ct ON c.connector_type_id = ct.connector_type_id
      ${whereClause}
      GROUP BY s.station_id, t.name
      ${havingClause}
      ${orderByClause}
      ${limitClause};
    `;

    const result = await pool.query(query, queryParams);

    const stations = result.rows.map((r) => {
      const latVal = Number(r.latitude);
      const lngVal = Number(r.longitude);
      const hasValidCoords = Number.isFinite(latVal) && Number.isFinite(lngVal) && latVal !== 0 && lngVal !== 0;
      const distVal = r.distance_km != null ? Math.round(Number(r.distance_km) * 100) / 100 : null;
      const total = r.totalChargers || 0;
      const available = r.availableChargers || 0;

      return {
        id: r.id,
        name: r.name || "Unknown Station",
        address: r.address || "Address not provided",
        town: r.town || "",
        latitude: latVal,
        longitude: lngVal,
        position: hasValidCoords ? [latVal, lngVal] : null,
        ...(distVal !== null ? { distanceKm: distVal, distance_km: distVal } : {}),
        price: Number(r.price ?? r.tariff_per_kwh) || 0,
        tariff_per_kwh: Number(r.tariff_per_kwh ?? r.price) || 0,
        status: r.status || "Unknown",
        totalChargers: total,
        availableChargers: available,
        freeChargers: available,
        occupiedChargers: r.occupiedChargers || 0,
        queueLength: r.queueLength || 0,
        loadPercent: total > 0 ? Math.round(((total - available) / total) * 100) : 0,
        connectorTypes: r.connectorTypes || [],
        currentTypes: r.currentTypes || [],
        connectors: r.connectors || [],
      };
    });

    res.json({ ok: true, count: stations.length, stations });
  } catch (e) {
    console.error("Stations API error:", e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * Single station details: GET /api/stations/:id
 */
router.get("/stations/:id", async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const stationId = parseInt(req.params.id, 10);

  try {
    const result = await pool.query(
      `SELECT
         s.station_id AS id,
         s.name,
         s.address,
         t.name AS town,
         s.latitude,
         s.longitude,
         s.tariff_per_kwh AS price,
         s.tariff_per_kwh,
         s.status,
         COUNT(DISTINCT c.charger_id)::int AS "totalChargers",
         COUNT(DISTINCT CASE WHEN UPPER(c.status) = 'AVAILABLE' THEN c.charger_id END)::int AS "availableChargers"
       FROM stations s
       LEFT JOIN towns t ON s.town_id = t.town_id
       LEFT JOIN chargers c ON s.station_id = c.station_id
       WHERE s.station_id = $1
       GROUP BY s.station_id, t.name`,
      [stationId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ ok: false, error: "Station not found" });
    }

    const r = result.rows[0];
    res.json({
      ok: true,
      station: {
        ...r,
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        price: Number(r.price ?? r.tariff_per_kwh) || 0,
        tariff_per_kwh: Number(r.tariff_per_kwh ?? r.price) || 0,
      },
    });
  } catch (e) {
    console.error("Get station error:", e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
