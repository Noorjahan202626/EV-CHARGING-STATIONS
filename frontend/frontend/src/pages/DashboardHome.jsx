import React, { useEffect, useState, useCallback } from "react";
import { useNavigate, Link } from "react-router-dom";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";
import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer
} from "recharts";

import { getValidAuthSession, clearAuthSession } from "../utils/authSession.js";

const getAuth = () => {
  const { isAuthenticated, token, user } = getValidAuthSession();
  return {
    isAuthenticated,
    token,
    name: user?.name || "User",
  };
};

const authHeaders = () => {
  const { token } = getAuth();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

function fetchApi(url) {
  return fetch(url, { headers: authHeaders() }).then(async (r) => {
    if (r.status === 401) {
      clearAuthSession();
      throw Object.assign(new Error("Session expired"), { status: 401 });
    }
    return r.json();
  });
}

function formatCurrency(amount) {
  return `₹${Number(amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function formatDateTime(dt) {
  if (!dt) return "—";
  return new Date(dt).toLocaleString("en-IN", {
    dateStyle: "medium", timeStyle: "short"
  });
}

function timeAgo(dt) {
  if (!dt) return "";
  const diff = Date.now() - new Date(dt).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const mths = Math.floor(days / 30);
  return `${mths}mth ago`;
}

// --- Sub-components ---

function WelcomeBanner({ name }) {
  return (
    <div style={{
      background: "linear-gradient(135deg, #e8f5f0 0%, #f0faf5 100%)",
      border: "1px solid #c3e6d8",
      borderRadius: "16px",
      padding: "28px 32px",
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: "24px",
      position: "relative",
      overflow: "hidden"
    }}>
      <div style={{ zIndex: 1 }}>
        <p style={{ color: "#0F8A5F", fontWeight: 600, fontSize: "0.9rem", marginBottom: "6px" }}>
          WELCOME BANNER
        </p>
        <h2 style={{ color: "#1a3a2a", fontWeight: 700, fontSize: "1.6rem", marginBottom: "16px" }}>
          Power your journey with smart EV charging.
        </h2>
        <Link to="/stations" className="btn" style={{
          background: "#0F8A5F", color: "#fff", borderRadius: "8px",
          padding: "10px 22px", fontWeight: 600, textDecoration: "none", fontSize: "0.9rem"
        }}>
          Find Charging Stations
        </Link>
      </div>
      <div style={{ fontSize: "5rem", opacity: 0.15, position: "absolute", right: "24px", top: "50%", transform: "translateY(-50%)" }}>
        🚗⚡
      </div>
    </div>
  );
}

function StatCard({ label, value, icon, color }) {
  return (
    <div style={{
      background: "#fff", borderRadius: "14px", padding: "20px 24px",
      boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0", flex: 1, minWidth: "150px"
    }}>
      <p style={{ color: "#888", fontSize: "0.78rem", fontWeight: 500, marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px" }}>
        {label}
      </p>
      <p style={{ color: color || "#1a3a2a", fontSize: "2rem", fontWeight: 700, margin: 0 }}>{value}</p>
    </div>
  );
}

function UpcomingBookingCard({ booking }) {
  if (!booking) {
    return (
      <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
        <p style={{ fontWeight: 600, color: "#1a3a2a", marginBottom: "16px", textTransform: "uppercase", fontSize: "0.78rem", letterSpacing: "0.5px" }}>UPCOMING BOOKING</p>
        <p style={{ color: "#888", fontSize: "0.9rem" }}>No upcoming confirmed bookings.</p>
        <Link to="/booking" className="btn btn-sm mt-2" style={{ background: "#0F8A5F", color: "#fff", borderRadius: "8px" }}>Book Now</Link>
      </div>
    );
  }
  const rows = [
    ["Station name", booking.stationName],
    ["Location", booking.stationAddress],
    ["Vehicle", booking.vehicleRegNo],
    ["Date/Time", `${formatDateTime(booking.slotStart)} – ${new Date(booking.slotEnd).toLocaleTimeString("en-IN", { timeStyle: "short" })}`],
    ["Charger", booking.chargerLabel || "—"],
  ];
  return (
    <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
      <p style={{ fontWeight: 600, color: "#1a3a2a", marginBottom: "16px", textTransform: "uppercase", fontSize: "0.78rem", letterSpacing: "0.5px" }}>UPCOMING BOOKING CARD</p>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" }}>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k} style={{ borderBottom: "1px solid #f5f5f5" }}>
              <td style={{ padding: "7px 0", color: "#888", width: "120px", whiteSpace: "nowrap" }}>{k}</td>
              <td style={{ padding: "7px 0", color: "#1a3a2a", fontWeight: 500 }}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ marginTop: "14px", display: "flex", alignItems: "center", gap: "12px" }}>
        <span style={{ background: "#e8f5f0", color: "#0F8A5F", padding: "3px 10px", borderRadius: "20px", fontSize: "0.78rem", fontWeight: 600, border: "1px solid #c3e6d8" }}>
          {booking.status?.toUpperCase()}
        </span>
        <Link to={`/payment/${booking.reservationId}`} className="btn btn-sm ms-auto"
          style={{ background: "#0F8A5F", color: "#fff", borderRadius: "8px" }}>
          View Booking
        </Link>
      </div>
    </div>
  );
}

function VehiclesPanel({ vehicles, onAddVehicle, onSetDefault }) {
  return (
    <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
        <p style={{ fontWeight: 600, color: "#1a3a2a", textTransform: "uppercase", fontSize: "0.78rem", letterSpacing: "0.5px", margin: 0 }}>MY VEHICLES</p>
        {vehicles.some(v => v.is_default) && (
          <span style={{ background: "#e8f5f0", color: "#0F8A5F", padding: "2px 10px", borderRadius: "20px", fontSize: "0.75rem", fontWeight: 600, border: "1px solid #c3e6d8" }}>
            ● Default Vehicle
          </span>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
        {vehicles.length === 0 ? (
          <p style={{ color: "#888", fontSize: "0.875rem" }}>No vehicles registered.</p>
        ) : vehicles.map(v => (
          <div key={v.id} onClick={() => onSetDefault(v.id)} style={{
            border: v.is_default ? "2px solid #0F8A5F" : "1px solid #e0e0e0",
            borderRadius: "10px", padding: "12px 16px", cursor: "pointer",
            background: v.is_default ? "#f0faf5" : "#fafafa",
            minWidth: "160px", flex: "1 1 160px",
            transition: "border 0.15s, background 0.15s"
          }}>
            <div style={{ fontSize: "1.5rem", marginBottom: "6px" }}>🚗</div>
            <p style={{ fontWeight: 600, fontSize: "0.875rem", color: "#1a3a2a", margin: "0 0 2px" }}>
              {v.manufacturer ? `${v.manufacturer} ${v.model || ""}`.trim() : v.registration_no}
            </p>
            <p style={{ fontSize: "0.78rem", color: "#888", margin: 0 }}>{v.registration_no}</p>
            {v.connector_types?.length > 0 && (
              <p style={{ fontSize: "0.75rem", color: "#666", margin: "4px 0 0" }}>
                Connector: {v.connector_types[0]?.code}
              </p>
            )}
          </div>
        ))}
        <div onClick={onAddVehicle} style={{
          border: "2px dashed #c3e6d8", borderRadius: "10px", padding: "12px 16px",
          cursor: "pointer", background: "#fafafa", minWidth: "120px",
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "6px",
          color: "#0F8A5F", fontWeight: 600, fontSize: "0.875rem",
          transition: "background 0.15s"
        }}>
          <span style={{ fontSize: "1.5rem" }}>+</span>
          Add Vehicle
        </div>
      </div>
    </div>
  );
}

function AnalyticsSection({ energy, expenses }) {
  const hasEnergy = energy && energy.length > 0;
  const hasExpenses = expenses && expenses.length > 0;
  return (
    <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
      <p style={{ fontWeight: 600, color: "#1a3a2a", textTransform: "uppercase", fontSize: "0.78rem", letterSpacing: "0.5px", marginBottom: "20px" }}>
        MONTHLY ANALYTICS
      </p>
      <div style={{ display: "flex", gap: "24px", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: "250px" }}>
          <p style={{ fontSize: "0.875rem", fontWeight: 600, color: "#444", marginBottom: "8px" }}>Energy Consumption (kWh)</p>
          {hasEnergy ? (
            <ResponsiveContainer width="100%" height={160}>
              <LineChart data={energy}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#888" }} />
                <YAxis tick={{ fontSize: 11, fill: "#888" }} />
                <Tooltip formatter={(v) => [`${v} kWh`, "Energy"]} />
                <Line type="monotone" dataKey="value" stroke="#0F8A5F" strokeWidth={2} dot={{ fill: "#0F8A5F", r: 4 }} />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div style={{ height: 160, display: "flex", alignItems: "center", justifyContent: "center", color: "#bbb", fontSize: "0.875rem", border: "1px dashed #e0e0e0", borderRadius: "8px" }}>
              No charging data yet
            </div>
          )}
        </div>
        <div style={{ flex: 1, minWidth: "250px" }}>
          <p style={{ fontSize: "0.875rem", fontWeight: 600, color: "#444", marginBottom: "8px" }}>Charging Expenses (₹)</p>
          {hasExpenses ? (
            <ResponsiveContainer width="100%" height={160}>
              <BarChart data={expenses}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#888" }} />
                <YAxis tick={{ fontSize: 11, fill: "#888" }} />
                <Tooltip formatter={(v) => [`₹${v}`, "Expenses"]} />
                <Bar dataKey="value" fill="#0F8A5F" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div style={{ height: 160, display: "flex", alignItems: "center", justifyContent: "center", color: "#bbb", fontSize: "0.875rem", border: "1px dashed #e0e0e0", borderRadius: "8px" }}>
              No expense data yet
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RecentNotifications({ notifications }) {
  const iconMap = {
    BOOKING_CONFIRMED: { icon: "bi-calendar-check-fill", color: "#0F8A5F" },
    PAYMENT_SUCCESSFUL: { icon: "bi-credit-card-fill", color: "#0F8A5F" },
    PAYMENT_FAILED: { icon: "bi-x-circle-fill", color: "#d32f2f" },
    UPCOMING_BOOKING: { icon: "bi-bell-fill", color: "#f59e0b" },
    SESSION_STARTED: { icon: "bi-lightning-charge-fill", color: "#2563eb" },
    SESSION_ENDED: { icon: "bi-check-circle-fill", color: "#0F8A5F" },
  };
  return (
    <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0", flex: 1 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
        <p style={{ fontWeight: 600, color: "#1a3a2a", textTransform: "uppercase", fontSize: "0.78rem", letterSpacing: "0.5px", margin: 0 }}>Recent Notifications</p>
        <Link to="/notifications" style={{ fontSize: "0.78rem", color: "#0F8A5F", textDecoration: "none" }}>View all</Link>
      </div>
      {notifications.length === 0 ? (
        <p style={{ color: "#888", fontSize: "0.875rem" }}>No notifications yet.</p>
      ) : notifications.map(n => {
        const { icon, color } = iconMap[n.type] || { icon: "bi-info-circle-fill", color: "#888" };
        return (
          <div key={n.notification_id} style={{ display: "flex", gap: "12px", padding: "10px 0", borderBottom: "1px solid #f5f5f5" }}>
            <i className={`bi ${icon}`} style={{ color, fontSize: "1rem", marginTop: "2px" }}></i>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ fontSize: "0.82rem", color: "#1a3a2a", margin: "0 0 2px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {n.message}
              </p>
              <p style={{ fontSize: "0.75rem", color: "#aaa", margin: 0 }}>{timeAgo(n.created_at)}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function RecentTransactions({ transactions }) {
  return (
    <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0", flex: 1 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
        <p style={{ fontWeight: 600, color: "#1a3a2a", textTransform: "uppercase", fontSize: "0.78rem", letterSpacing: "0.5px", margin: 0 }}>Recent Payment Transactions</p>
        <Link to="/payments" style={{ fontSize: "0.78rem", color: "#0F8A5F", textDecoration: "none" }}>View all</Link>
      </div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
        <thead>
          <tr>
            {["Date", "Description", "Amount", "Status"].map(h => (
              <th key={h} style={{ textAlign: "left", padding: "6px 8px 10px", color: "#888", fontWeight: 600, borderBottom: "1px solid #f0f0f0" }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {transactions.length === 0 ? (
            <tr><td colSpan={4} style={{ padding: "16px 8px", color: "#bbb" }}>No transactions yet.</td></tr>
          ) : transactions.map(t => (
            <tr key={t.payment_id} style={{ borderBottom: "1px solid #f5f5f5" }}>
              <td style={{ padding: "9px 8px", color: "#555" }}>
                {t.paid_at ? new Date(t.paid_at).toLocaleDateString("en-IN") : "—"}
              </td>
              <td style={{ padding: "9px 8px", color: "#1a3a2a" }}>{t.station_name || "Charging Session"}</td>
              <td style={{ padding: "9px 8px", color: "#1a3a2a" }}>₹{Number(t.amount).toLocaleString("en-IN")}</td>
              <td style={{ padding: "9px 8px" }}>
                <span style={{ color: t.status === "SUCCESS" ? "#0F8A5F" : "#d32f2f", fontWeight: 600 }}>
                  {t.status === "SUCCESS" ? "Completed" : t.status}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// --- Add Vehicle Modal ---
function AddVehicleModal({ onClose, onAdded }) {
  const [form, setForm] = useState({ registration_no: "", category_id: "1", model: "", manufacturer: "", connector_type_ids: [] });
  const [categories, setCategories] = useState([]);
  const [connectors, setConnectors] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchApi("/api/connector-types").then(d => setConnectors(d.connectorTypes || [])).catch(() => {});
    fetch("/api/connector-types", { headers: authHeaders() })
      .then(r => r.json())
      .then(d => setConnectors(d.connectorTypes || []));
    // Get categories from a vehicle already in DB or use static list
    setCategories([
      { category_id: 1, code: "2W", label: "2 Wheeler" },
      { category_id: 2, code: "3W", label: "3 Wheeler" },
      { category_id: 3, code: "4W", label: "4 Wheeler" },
    ]);
  }, []);

  const toggle = (id) => {
    setForm(f => ({
      ...f,
      connector_type_ids: f.connector_type_ids.includes(id)
        ? f.connector_type_ids.filter(x => x !== id)
        : [...f.connector_type_ids, id]
    }));
  };

  const submit = async () => {
    if (!form.registration_no.trim()) return setError("Registration number is required");
    setLoading(true); setError("");
    try {
      const r = await fetch("/api/dashboard/vehicles", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          registration_no: form.registration_no,
          category_id: parseInt(form.category_id),
          model: form.model,
          manufacturer: form.manufacturer,
          connector_type_ids: form.connector_type_ids
        })
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error);
      onAdded();
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ background: "#fff", borderRadius: "16px", padding: "32px", width: "480px", maxWidth: "95vw", maxHeight: "90vh", overflowY: "auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "20px" }}>
          <h5 style={{ fontWeight: 700, color: "#1a3a2a" }}>Add New Vehicle</h5>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: "1.2rem", cursor: "pointer", color: "#888" }}>✕</button>
        </div>
        {error && <div className="alert alert-danger py-2 mb-3" style={{ fontSize: "0.85rem" }}>{error}</div>}
        <div className="mb-3">
          <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Registration Number *</label>
          <input className="form-control" placeholder="e.g. KA01AB1234" value={form.registration_no}
            onChange={e => setForm(f => ({ ...f, registration_no: e.target.value.toUpperCase() }))} />
        </div>
        <div className="mb-3">
          <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Vehicle Category *</label>
          <select className="form-select" value={form.category_id} onChange={e => setForm(f => ({ ...f, category_id: e.target.value }))}>
            {categories.map(c => <option key={c.category_id} value={c.category_id}>{c.label} ({c.code})</option>)}
          </select>
        </div>
        <div className="mb-3">
          <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Manufacturer</label>
          <input className="form-control" placeholder="e.g. Tata, Hyundai" value={form.manufacturer}
            onChange={e => setForm(f => ({ ...f, manufacturer: e.target.value }))} />
        </div>
        <div className="mb-3">
          <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Model</label>
          <input className="form-control" placeholder="e.g. Nexon EV, Kona" value={form.model}
            onChange={e => setForm(f => ({ ...f, model: e.target.value }))} />
        </div>
        <div className="mb-3">
          <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Connector Types</label>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            {connectors.map(c => (
              <label key={c.id} style={{
                padding: "5px 12px", borderRadius: "20px", cursor: "pointer", fontSize: "0.8rem", fontWeight: 500,
                border: form.connector_type_ids.includes(c.id) ? "2px solid #0F8A5F" : "1px solid #ddd",
                background: form.connector_type_ids.includes(c.id) ? "#e8f5f0" : "#fafafa",
                color: form.connector_type_ids.includes(c.id) ? "#0F8A5F" : "#555"
              }}>
                <input type="checkbox" style={{ display: "none" }} checked={form.connector_type_ids.includes(c.id)} onChange={() => toggle(c.id)} />
                {c.code}
              </label>
            ))}
          </div>
        </div>
        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button onClick={onClose} className="btn btn-outline-secondary">Cancel</button>
          <button onClick={submit} disabled={loading} className="btn" style={{ background: "#0F8A5F", color: "#fff" }}>
            {loading ? "Adding…" : "Add Vehicle"}
          </button>
        </div>
      </div>
    </div>
  );
}

// --- Main Dashboard Page ---
export default function DashboardHomePage() {
  const navigate = useNavigate();
  const { name } = getAuth();
  const [summary, setSummary] = useState(null);
  const [upcomingBooking, setUpcomingBooking] = useState(null);
  const [vehicles, setVehicles] = useState([]);
  const [analytics, setAnalytics] = useState({ energy: [], expenses: [] });
  const [notifications, setNotifications] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddVehicle, setShowAddVehicle] = useState(false);

  const { isAuthenticated } = getAuth();
  useEffect(() => {
    if (!isAuthenticated) navigate("/login");
  }, [isAuthenticated, navigate]);

  const loadAll = useCallback(() => {
    if (!getAuth().isAuthenticated) return;
    setLoading(true);
    Promise.all([
      fetchApi("/api/dashboard/summary"),
      fetchApi("/api/dashboard/upcoming-booking"),
      fetchApi("/api/dashboard/vehicles"),
      fetchApi("/api/dashboard/analytics?months=6"),
      fetchApi("/api/dashboard/recent-notifications"),
      fetchApi("/api/dashboard/recent-transactions"),
    ]).then(([sum, ub, veh, ana, notif, txns]) => {
      if (sum.ok) setSummary(sum);
      if (ub.ok) setUpcomingBooking(ub.booking);
      if (veh.ok) setVehicles(veh.vehicles || []);
      if (ana.ok) setAnalytics({ energy: ana.energy || [], expenses: ana.expenses || [] });
      if (notif.ok) setNotifications(notif.notifications || []);
      if (txns.ok) setTransactions(txns.transactions || []);
    }).catch(e => {
      if (e?.status === 401) {
        navigate("/login");
        return;
      }
      console.error("Dashboard load error:", e);
    })
      .finally(() => setLoading(false));
  }, [navigate]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const handleSetDefault = useCallback(async (vehicleId) => {
    try {
      await fetch(`/api/dashboard/vehicles/${vehicleId}/default`, {
        method: "PATCH", headers: authHeaders()
      });
      loadAll();
    } catch (e) { console.error(e); }
  }, [loadAll]);

  if (loading) {
    return (
      <DashboardLayout>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "60vh" }}>
          <div className="spinner-border" style={{ color: "#0F8A5F" }} role="status"></div>
          <span style={{ marginLeft: "12px", color: "#555" }}>Loading dashboard…</span>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      {showAddVehicle && (
        <AddVehicleModal
          onClose={() => setShowAddVehicle(false)}
          onAdded={loadAll}
        />
      )}

      {/* Stats */}
      <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", marginBottom: "24px" }}>
        <StatCard label="Total Bookings" value={summary?.totalBookings ?? "—"} />
        <StatCard label="Upcoming Bookings" value={summary?.upcomingBookings ?? "—"} />
        <StatCard label="My Vehicles" value={summary?.myVehicles ?? "—"} />
        <StatCard label="Total Amount Spent" value={summary ? formatCurrency(summary.totalAmountSpent) : "—"} color="#0F8A5F" />
      </div>

      {/* Upcoming booking + vehicles row */}
      <div style={{ display: "flex", gap: "24px", flexWrap: "wrap", marginBottom: "24px" }}>
        <div style={{ flex: "1 1 320px" }}>
          <UpcomingBookingCard booking={upcomingBooking} />
        </div>
        <div style={{ flex: "1 1 320px" }}>
          <VehiclesPanel
            vehicles={vehicles}
            onAddVehicle={() => setShowAddVehicle(true)}
            onSetDefault={handleSetDefault}
          />
        </div>
      </div>

      {/* Analytics */}
      <div style={{ marginBottom: "24px" }}>
        <AnalyticsSection energy={analytics.energy} expenses={analytics.expenses} />
      </div>

      {/* Notifications + Transactions */}
      <div style={{ display: "flex", gap: "24px", flexWrap: "wrap" }}>
        <RecentNotifications notifications={notifications} />
        <RecentTransactions transactions={transactions} />
      </div>
    </DashboardLayout>
  );
}
