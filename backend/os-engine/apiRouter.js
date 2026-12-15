import express from "express";
import { requireAuth } from "../middleware/auth.js";
import { scheduleProcesses } from "./scheduler.js";
import { queueCategoryOrderSql, queueDisplacementOrderSql } from "./queuePolicy.js";

export function createOsEngineRouter({ pool }) {
  const router = express.Router();
  const operatorOnly = (req, res, next) => {
    if (!["OPERATOR", "ADMIN"].includes(String(req.user?.role).toUpperCase())) {
      return res.status(403).json({ ok: false, error: "OS Engine access is limited to operators and admins." });
    }
    next();
  };

  router.get("/api/os-engine/status", requireAuth, operatorOnly, (req, res) => {
    res.json({ ok: true, engine: req.app.locals.osEngine.status() });
  });

  router.get("/api/os-engine/queue-preview", requireAuth, operatorOnly, async (req, res) => {
    try {
      const role = String(req.user.role || "").toUpperCase();
      const requestedStationId = req.query.stationId === undefined ? null : Number(req.query.stationId);
      let stationId = requestedStationId;
      if (role !== "ADMIN") {
        const assigned = await pool.query("SELECT station_id FROM operators WHERE user_id = $1 LIMIT 1", [req.user.userId]);
        if (!assigned.rowCount) return res.status(403).json({ ok: false, error: "No station is assigned to this operator." });
        stationId = Number(assigned.rows[0].station_id);
        if (requestedStationId !== null && (!Number.isInteger(requestedStationId) || requestedStationId !== stationId)) {
          return res.status(403).json({ ok: false, error: "You can preview only your assigned station's queue." });
        }
      } else if (!Number.isInteger(stationId) || stationId < 1) {
        return res.status(400).json({ ok: false, error: "Admins must provide a valid stationId." });
      }

      const result = await pool.query(
        `SELECT wq.queue_id, wq.join_time, wq.reservation_id, v.registration_no, vc.code AS vehicle_category,
                vc.queue_rank, COUNT(*) OVER()::int AS total_waiting,
                GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - wq.join_time)) / 60))::int AS wait_minutes
           FROM waiting_queue_entries wq
           JOIN vehicles v ON v.vehicle_id = wq.vehicle_id
           JOIN vehicle_categories vc ON vc.category_id = v.category_id
          WHERE wq.station_id = $1 AND UPPER(wq.status) = 'WAITING'
          ORDER BY ${queueDisplacementOrderSql("wq")} ASC,
                   wq.join_time ASC,
                   ${queueCategoryOrderSql("vc")} ASC,
                   vc.queue_rank ASC,
                   wq.queue_id ASC
          LIMIT 12`,
        [stationId]
      );
      const jobs = result.rows.map((entry) => ({
        pid: `Q${entry.queue_id}`,
        arrivalTime: 0,
        burstTime: 1,
        priority: entry.reservation_id ? 0 : 1,
        workUnits: 1,
      }));
      const schedule = jobs.length ? scheduleProcesses({ algorithm: "PRIORITY", jobs }) : null;
      const order = new Map((schedule?.segments ?? []).map((segment, index) => [segment.pid, index + 1]));
      const entries = result.rows
        .map((entry) => ({ ...entry, dispatchPosition: order.get(`Q${entry.queue_id}`) }))
        .sort((a, b) => a.dispatchPosition - b.dispatchPosition);
      res.json({
        ok: true,
        stationId,
        schedulingPolicy: "Fault-displaced first, then FIFO, then 2W < 3W < 4W",
        totalWaiting: Number(result.rows[0]?.total_waiting || 0),
        previewed: entries.length,
        entries,
        readOnly: true,
        note: "This preview does not change queue entries. Live allocation remains protected by the PostgreSQL queue transaction and row locks.",
      });
    } catch (error) {
      console.error("OS queue preview failed:", error);
      res.status(500).json({ ok: false, error: "Could not analyze this station queue." });
    }
  });

  router.post("/api/os-engine/simulate", requireAuth, operatorOnly, async (req, res) => {
    try {
      const result = await req.app.locals.osEngine.simulate(req.body ?? {});
      res.json({ ok: true, result });
    } catch (error) {
      if (/queue is full/i.test(error.message)) {
        res.set("Retry-After", "1").status(503).json({ ok: false, code: "WORKER_QUEUE_FULL", error: "The OS worker queue is full. Please retry shortly." });
        return;
      }
      const clientError = error instanceof TypeError;
      res.status(clientError ? 400 : 503).json({ ok: false, error: error.message || "OS simulation failed." });
    }
  });

  return router;
}
