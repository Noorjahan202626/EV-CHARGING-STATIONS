import React, { useEffect, useState } from "react";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";

const authHeaders = () => {
  try {
    const u = JSON.parse(localStorage.getItem("user") || "{}");
    const token = u.token || localStorage.getItem("token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch { return {}; }
};

function timeAgo(dt) {
  if (!dt) return "";
  const diff = Date.now() - new Date(dt).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mth ago`;
}

const iconMap = {
  BOOKING_CONFIRMED: { icon: "bi-calendar-check-fill", color: "#0F8A5F", bg: "#e8f5f0" },
  PAYMENT_SUCCESSFUL: { icon: "bi-credit-card-fill", color: "#0F8A5F", bg: "#e8f5f0" },
  PAYMENT_FAILED: { icon: "bi-x-circle-fill", color: "#d32f2f", bg: "#fff5f5" },
  UPCOMING_BOOKING: { icon: "bi-bell-fill", color: "#f59e0b", bg: "#fffbeb" },
  SESSION_STARTED: { icon: "bi-lightning-charge-fill", color: "#2563eb", bg: "#eff6ff" },
  SESSION_ENDED: { icon: "bi-check-circle-fill", color: "#0F8A5F", bg: "#e8f5f0" },
};

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = () => {
    fetch("/api/dashboard/all-notifications", { headers: authHeaders() })
      .then(r => r.json())
      .then(d => { setNotifications(d.notifications || []); setLoading(false); })
      .catch(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const markRead = async (id) => {
    await fetch(`/api/dashboard/notifications/${id}/read`, { method: "PATCH", headers: authHeaders() });
    load();
  };

  const unreadCount = notifications.filter(n => !n.is_read).length;

  return (
    <DashboardLayout>
      <div style={{ maxWidth: "760px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "24px" }}>
          <h4 style={{ fontWeight: 700, color: "#1a3a2a", margin: 0 }}>Notifications</h4>
          {unreadCount > 0 && (
            <span style={{ background: "#0F8A5F", color: "#fff", padding: "2px 10px", borderRadius: "20px", fontSize: "0.78rem", fontWeight: 600 }}>
              {unreadCount} unread
            </span>
          )}
        </div>

        {loading ? (
          <div className="text-center py-5"><div className="spinner-border" style={{ color: "#0F8A5F" }}></div></div>
        ) : notifications.length === 0 ? (
          <div style={{ textAlign: "center", padding: "60px", background: "#fff", borderRadius: "14px", border: "1px dashed #c3e6d8" }}>
            <div style={{ fontSize: "2.5rem", marginBottom: "12px" }}>🔔</div>
            <p style={{ color: "#888" }}>No notifications yet.</p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {notifications.map(n => {
              const { icon, color, bg } = iconMap[n.type] || { icon: "bi-info-circle-fill", color: "#888", bg: "#f5f5f5" };
              return (
                <div key={n.notification_id} style={{
                  background: "#fff", borderRadius: "12px", padding: "16px 20px",
                  boxShadow: "0 1px 6px rgba(0,0,0,0.06)", border: `1px solid ${n.is_read ? "#f0f0f0" : "#c3e6d8"}`,
                  display: "flex", gap: "14px", alignItems: "flex-start",
                  opacity: n.is_read ? 0.75 : 1
                }}>
                  <div style={{ width: "36px", height: "36px", borderRadius: "50%", background: bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <i className={`bi ${icon}`} style={{ color, fontSize: "0.95rem" }}></i>
                  </div>
                  <div style={{ flex: 1 }}>
                    <p style={{ color: "#1a3a2a", fontSize: "0.875rem", margin: "0 0 4px", lineHeight: 1.4 }}>{n.message}</p>
                    <p style={{ color: "#aaa", fontSize: "0.75rem", margin: 0 }}>{timeAgo(n.created_at)}</p>
                  </div>
                  {!n.is_read && (
                    <button onClick={() => markRead(n.notification_id)} style={{
                      background: "none", border: "1px solid #c3e6d8", color: "#0F8A5F",
                      borderRadius: "6px", padding: "3px 8px", fontSize: "0.75rem", cursor: "pointer", flexShrink: 0
                    }}>
                      Mark read
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
