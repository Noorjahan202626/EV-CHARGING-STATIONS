// backend/utils/wsServer.js
import { WebSocketServer, WebSocket } from "ws";
import jwt from "jsonwebtoken";
import { pool } from "../db.js";

let wss = null;

// Map<userId, Set<WebSocket>>
const userClients = new Map();
// Map<stationId, Set<WebSocket>> (for authorized operators of that station)
const operatorStationClients = new Map();

function addClient(map, key, ws) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(ws);
}

function removeClient(map, key, ws) {
  const set = map.get(key);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) map.delete(key);
}

/**
 * Attaches an authenticated WebSocket server to the HTTP server.
 * Clients connect with ws://host/ws?token=<JWT>
 */
export function initWebSocketServer(httpServer) {
  if (wss) return wss;

  wss = new WebSocketServer({ server: httpServer, path: "/ws" });

  wss.on("connection", async (ws, req) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const token = url.searchParams.get("token");

      if (!token) {
        ws.close(4001, "Authentication token required");
        return;
      }

      const payload = jwt.verify(token, process.env.JWT_SECRET_KEY);
      const userId = Number(payload.userId);
      const role = String(payload.role || "USER").toUpperCase();

      ws.userMeta = { userId, role, stationId: null };
      ws.isAlive = true;

      addClient(userClients, userId, ws);

      // If operator, resolve their assigned station from PostgreSQL
      if (role === "OPERATOR" || role === "ADMIN") {
        try {
          const opRes = await pool.query(
            `SELECT station_id FROM operators WHERE user_id = $1 LIMIT 1`,
            [userId]
          );
          if (opRes.rowCount > 0) {
            const stationId = Number(opRes.rows[0].station_id);
            ws.userMeta.stationId = stationId;
            addClient(operatorStationClients, stationId, ws);
          }
        } catch (err) {
          console.error("[WS] Operator station lookup failed:", err.message);
        }
      }

      ws.send(
        JSON.stringify({
          event: "WS_CONNECTED",
          data: {
            userId,
            role,
            stationId: ws.userMeta.stationId,
            timestamp: new Date().toISOString(),
          },
        })
      );

      ws.on("pong", () => {
        ws.isAlive = true;
      });

      ws.on("close", () => {
        removeClient(userClients, userId, ws);
        if (ws.userMeta?.stationId) {
          removeClient(operatorStationClients, ws.userMeta.stationId, ws);
        }
      });

      ws.on("error", (err) => {
        console.warn("[WS] Socket error:", err.message);
      });
    } catch (err) {
      ws.close(4002, "Invalid or expired token");
    }
  });

  // Periodic heartbeat to clean up dead sockets
  const heartbeat = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  wss.on("close", () => clearInterval(heartbeat));
  console.log("[WS] Authenticated WebSocket server initialized on /ws");
  return wss;
}

export async function closeWebSocketServer() {
  if (!wss) return;
  const current = wss;
  wss = null;
  for (const client of current.clients) client.terminate();
  userClients.clear();
  operatorStationClients.clear();
  await new Promise((resolve) => current.close(resolve));
}

/**
 * Send an event only to a specific authenticated user.
 */
export function publishToUser(userId, event, data = {}) {
  const uid = Number(userId);
  const clients = userClients.get(uid);
  if (!clients || clients.size === 0) return;

  const message = JSON.stringify({
    event,
    data,
    timestamp: new Date().toISOString(),
  });

  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  }
}

/**
 * Send an event only to authorized operators of a specific station.
 */
export function publishToStationOperator(stationId, event, data = {}) {
  const sid = Number(stationId);
  const clients = operatorStationClients.get(sid);
  if (!clients || clients.size === 0) return;

  const message = JSON.stringify({
    event,
    data,
    timestamp: new Date().toISOString(),
  });

  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  }
}

/**
 * Broadcast public non-sensitive station/charger availability updates to all connected users.
 * (Never includes personal user, reservation, or payment info).
 */
export function publishStationAvailability(event, { stationId, chargerId, status }) {
  if (!wss) return;
  const message = JSON.stringify({
    event,
    data: { stationId, chargerId, status },
    timestamp: new Date().toISOString(),
  });

  for (const ws of wss.clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  }
}
