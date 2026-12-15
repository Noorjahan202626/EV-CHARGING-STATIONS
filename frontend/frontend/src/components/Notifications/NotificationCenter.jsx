// frontend/src/components/Notifications/NotificationCenter.jsx
import React, { useEffect, useState, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useWebSocketEvents } from "../../utils/wsClient";

export default function NotificationCenter() {
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const dropdownRef = useRef(null);

  const token =
    localStorage.getItem("token") ||
    (() => {
      try {
        return JSON.parse(localStorage.getItem("user") || "{}").token;
      } catch {
        return null;
      }
    })();

  const fetchNotifications = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/notifications", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.ok) {
          setNotifications(data.notifications || []);
          setUnreadCount(data.unreadCount || 0);
        }
      }
    } catch (err) {
      console.warn("Failed to fetch notifications:", err.message);
    }
  }, [token]);

  useEffect(() => {
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 60000); // fallback safety poll
    return () => clearInterval(interval);
  }, [fetchNotifications]);

  // Real-time WebSocket updates for notifications & queue offers
  useWebSocketEvents(
    (event) => {
      if (
        [
          "NOTIFICATION_CREATED",
          "QUEUE_OFFER_CREATED",
          "QUEUE_OFFER_EXPIRED",
          "BOOKING_CREATED",
          "BOOKING_CANCELLED",
          "PAYMENT_UPDATED",
          "SESSION_COMPLETED",
        ].includes(event)
      ) {
        fetchNotifications();
      }
    },
    fetchNotifications
  );

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  const handleMarkAsRead = async (id, e) => {
    if (e) e.stopPropagation();
    try {
      const res = await fetch(`/api/notifications/${id}/read`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setNotifications((prev) =>
          prev.map((n) => (n.notification_id === id ? { ...n, is_read: true } : n))
        );
        setUnreadCount((prev) => Math.max(0, prev - 1));
      }
    } catch (err) {
      console.error("Mark read error:", err);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await fetch("/api/notifications/read-all", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
        setUnreadCount(0);
      }
    } catch (err) {
      console.error("Mark all read error:", err);
    }
  };

  const handleNotificationClick = (item) => {
    if (!item.is_read) {
      handleMarkAsRead(item.notification_id);
    }
    setIsOpen(false);
    if (item.reservation_id) {
      navigate("/my-bookings");
    }
  };

  const getTypeIcon = (type) => {
    const t = String(type || "").toUpperCase();
    if (t.includes("PAYMENT_SUCCESS")) {
      return <i className="bi bi-wallet2 text-success fs-5"></i>;
    }
    if (t.includes("PAYMENT_FAIL")) {
      return <i className="bi bi-x-circle text-danger fs-5"></i>;
    }
    if (t.includes("BOOKING_CONFIRMED")) {
      return <i className="bi bi-check-circle-fill text-success fs-5"></i>;
    }
    if (t.includes("UPCOMING")) {
      return <i className="bi bi-clock-history text-primary fs-5"></i>;
    }
    if (t.includes("CHARGING_REMINDER") || t.includes("SESSION")) {
      return <i className="bi bi-lightning-charge-fill text-warning fs-5"></i>;
    }
    if (t.includes("CANCEL")) {
      return <i className="bi bi-x-octagon-fill text-secondary fs-5"></i>;
    }
    if (t.includes("COMPLETE")) {
      return <i className="bi bi-patch-check-fill text-info fs-5"></i>;
    }
    return <i className="bi bi-bell-fill text-primary fs-5"></i>;
  };

  const formatTimeAgo = (dateStr) => {
    try {
      const d = new Date(dateStr);
      const diffSecs = Math.floor((new Date() - d) / 1000);
      if (diffSecs < 60) return "Just now";
      if (diffSecs < 3600) return `${Math.floor(diffSecs / 60)}m ago`;
      if (diffSecs < 86400) return `${Math.floor(diffSecs / 3600)}h ago`;
      return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      return dateStr;
    }
  };

  if (!token) return null;

  return (
    <div className="position-relative d-inline-block" ref={dropdownRef}>
      {/* BELL TRIGGER BUTTON */}
      <button
        type="button"
        className="btn btn-light position-relative p-2 rounded-circle border shadow-sm d-flex align-items-center justify-content-center"
        style={{ width: "40px", height: "40px", backgroundColor: "#ffffff" }}
        onClick={() => {
          setIsOpen(!isOpen);
          if (!isOpen) fetchNotifications();
        }}
        aria-label="Notification Center"
      >
        <i className="bi bi-bell-fill text-dark fs-5"></i>
        {unreadCount > 0 && (
          <span
            className="position-absolute top-0 start-100 translate-middle badge rounded-pill bg-danger"
            style={{ fontSize: "0.7rem", padding: "0.25em 0.5em" }}
          >
            {unreadCount > 99 ? "99+" : unreadCount}
            <span className="visually-hidden">unread notifications</span>
          </span>
        )}
      </button>

      {/* DROPDOWN MENU */}
      {isOpen && (
        <div
          className="card shadow-lg border-0 position-absolute end-0 mt-2"
          style={{
            width: "360px",
            maxWidth: "90vw",
            zIndex: 1050,
            borderRadius: "14px",
            overflow: "hidden",
            boxShadow: "0 10px 30px rgba(0,0,0,0.15)",
          }}
        >
          {/* Header */}
          <div className="card-header bg-white py-3 px-3 border-bottom d-flex align-items-center justify-content-between">
            <div className="d-flex align-items-center gap-2">
              <h6 className="fw-bold mb-0 text-dark">Notifications</h6>
              {unreadCount > 0 && (
                <span className="badge bg-success rounded-pill px-2" style={{ backgroundColor: "#059669" }}>
                  {unreadCount} new
                </span>
              )}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                className="btn btn-link btn-sm p-0 text-decoration-none text-muted"
                style={{ fontSize: "0.8rem" }}
                onClick={handleMarkAllRead}
              >
                Mark all read
              </button>
            )}
          </div>

          {/* List Content */}
          <div style={{ maxHeight: "380px", overflowY: "auto" }}>
            {notifications.length === 0 ? (
              <div className="text-center py-5 px-3">
                <i className="bi bi-bell-slash fs-2 text-muted mb-2 d-block"></i>
                <p className="text-muted small mb-0">No notifications yet.</p>
              </div>
            ) : (
              notifications.map((item) => (
                <div
                  key={item.notification_id}
                  onClick={() => handleNotificationClick(item)}
                  className={`p-3 border-bottom d-flex align-items-start gap-3 transition-colors ${
                    !item.is_read ? "bg-light" : "bg-white"
                  }`}
                  style={{
                    cursor: "pointer",
                    backgroundColor: !item.is_read ? "#ecfdf5" : "#ffffff",
                    transition: "background-color 0.15s ease",
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.backgroundColor = !item.is_read ? "#e0f2fe" : "#f9fafb";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.backgroundColor = !item.is_read ? "#ecfdf5" : "#ffffff";
                  }}
                >
                  <div className="mt-1 flex-shrink-0">{getTypeIcon(item.type)}</div>
                  <div className="flex-grow-1 min-w-0">
                    <div className="d-flex align-items-center justify-content-between gap-1 mb-1">
                      <span className="fw-semibold text-dark small text-truncate" style={{ fontSize: "0.85rem" }}>
                        {item.type.replace(/_/g, " ")}
                      </span>
                      <small className="text-muted" style={{ fontSize: "0.72rem" }}>
                        {formatTimeAgo(item.created_at)}
                      </small>
                    </div>
                    <p className="text-secondary small mb-1" style={{ fontSize: "0.8rem", lineHeight: "1.3" }}>
                      {item.message}
                    </p>
                    {item.booking_code && (
                      <span className="badge bg-light text-dark border font-monospace" style={{ fontSize: "0.7rem" }}>
                        {item.booking_code}
                      </span>
                    )}
                  </div>
                  {!item.is_read && (
                    <button
                      type="button"
                      className="btn btn-sm btn-link p-0 text-success flex-shrink-0"
                      title="Mark as read"
                      onClick={(e) => handleMarkAsRead(item.notification_id, e)}
                    >
                      <i className="bi bi-circle-fill" style={{ fontSize: "0.55rem", color: "#059669" }}></i>
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Footer */}
          <div className="card-footer bg-white text-center py-2 border-top">
            <button
              type="button"
              className="btn btn-link btn-sm text-decoration-none text-success fw-semibold p-0"
              onClick={() => {
                setIsOpen(false);
                navigate("/my-bookings");
              }}
            >
              View All Bookings →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
