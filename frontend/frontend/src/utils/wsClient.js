// frontend/src/utils/wsClient.js
import { useEffect, useRef } from "react";

function getToken() {
  let token = localStorage.getItem("token");
  if (!token) {
    try {
      token = JSON.parse(localStorage.getItem("user") || "{}").token;
    } catch {
      token = null;
    }
  }
  return token;
}

/**
 * React hook that maintains an authenticated WebSocket connection to /ws,
 * handles automatic reconnection, and invokes `onEvent(eventName, data)`
 * whenever a backend event arrives. Also invokes `onReconnect()` so pages
 * can refetch fresh state after a disconnect.
 */
export function useWebSocketEvents(onEvent, onReconnect) {
  const onEventRef = useRef(onEvent);
  const onReconnectRef = useRef(onReconnect);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    onReconnectRef.current = onReconnect;
  }, [onReconnect]);

  useEffect(() => {
    const token = getToken();
    if (!token) return;

    let ws = null;
    let reconnectTimer = null;
    let closedByCleanup = false;
    let hasConnectedOnce = false;
    let retryDelay = 2000;

    function connect() {
      if (closedByCleanup) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;

      try {
        ws = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        retryDelay = 2000;
        if (hasConnectedOnce && onReconnectRef.current) {
          onReconnectRef.current();
        }
        hasConnectedOnce = true;
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data);
          if (parsed?.event && onEventRef.current) {
            onEventRef.current(parsed.event, parsed.data || {});
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (!closedByCleanup) {
          scheduleReconnect();
        }
      };

      ws.onerror = () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      };
    }

    function scheduleReconnect() {
      if (closedByCleanup || reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        retryDelay = Math.min(retryDelay * 1.5, 15000);
        connect();
      }, retryDelay);
    }

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, []);
}
