// backend/routes/routing.js
import express from "express";
import { calculateDijkstraRoute, calculateDijkstraRoutes } from "../utils/dijkstraRouting.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

/**
 * POST /api/routing/dijkstra
 * 
 * Computes shortest path road routing using Dijkstra's algorithm.
 * Input:
 *   - origin: [lat, lng] or { lat, lng }
 *   - destination: one station; or destinations: up to 8 stations
 * 
 * Output:
 *   - Shortest path through the fetched OpenStreetMap road graph, estimated drive time,
 *     reachability status, and route polyline coordinates.
 */
router.post("/api/routing/dijkstra", requireAuth, async (req, res) => {
  const { origin, destination, destinations } = req.body;

  if (!origin || (!destination && !Array.isArray(destinations))) {
    return res.status(400).json({
      ok: false,
      error: "Provide an origin and either one destination or a destinations array."
    });
  }
  if (Array.isArray(destinations) && destinations.length > 8) {
    return res.status(400).json({ ok: false, error: "Request at most 8 destination stations per route calculation." });
  }

  try {
    if (destination) {
      const route = await calculateDijkstraRoute(origin, destination);
      return res.json({ ok: true, route });
    }
    const results = await calculateDijkstraRoutes(origin, destinations);
    res.json({
      ok: true,
      results
    });
  } catch (err) {
    console.error("Dijkstra routing error:", err);
    res.status(503).json({
      ok: false,
      error: "Failed to calculate Dijkstra routes: " + err.message
    });
  }
});

export default router;
