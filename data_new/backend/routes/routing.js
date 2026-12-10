// backend/routes/routing.js
import express from "express";
import { calculateDijkstraRoutes } from "../utils/dijkstraRouting.js";

const router = express.Router();

/**
 * POST /api/routing/dijkstra
 * 
 * Computes shortest path road routing using Dijkstra's algorithm.
 * Input:
 *   - origin: [lat, lng] or { lat, lng }
 *   - destinations: Array<{ id, lat, lng, name }>
 * 
 * Output:
 *   - Ranked list of stations with exact road distance (km), estimated duration,
 *     reachability status, and road polyline coordinates.
 */
router.post("/api/routing/dijkstra", async (req, res) => {
  const { origin, destinations } = req.body;

  if (!origin || !destinations || !Array.isArray(destinations)) {
    return res.status(400).json({
      ok: false,
      error: "Both 'origin' [lat, lng] and an array of 'destinations' are required."
    });
  }

  try {
    const results = await calculateDijkstraRoutes(origin, destinations);
    res.json({
      ok: true,
      results
    });
  } catch (err) {
    console.error("Dijkstra routing error:", err);
    res.status(500).json({
      ok: false,
      error: "Failed to calculate Dijkstra routes: " + err.message
    });
  }
});

export default router;
