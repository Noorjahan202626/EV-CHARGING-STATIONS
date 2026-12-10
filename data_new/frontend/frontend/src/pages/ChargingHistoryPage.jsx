import React, { useEffect, useState } from "react";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";

const authHeaders = () => {
  try {
    const u = JSON.parse(localStorage.getItem("user") || "{}");
    const token = u.token || localStorage.getItem("token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch { return {}; }
};

export default function ChargingHistoryPage() {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/dashboard/charging-history", { headers: authHeaders() })
      .then(r => r.json())
      .then(d => { setSessions(d.sessions || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  return (
    <DashboardLayout>
      <div style={{ maxWidth: "900px" }}>
        <h4 style={{ fontWeight: 700, color: "#1a3a2a", marginBottom: "6px" }}>Charging History</h4>
        <p style={{ color: "#888", fontSize: "0.875rem", marginBottom: "24px" }}>Your past charging sessions</p>

        {loading ? (
          <div className="text-center py-5"><div className="spinner-border" style={{ color: "#0F8A5F" }}></div></div>
        ) : (
          <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
            {sessions.length === 0 ? (
              <div style={{ textAlign: "center", padding: "48px", color: "#888" }}>
                <div style={{ fontSize: "2.5rem", marginBottom: "12px" }}>⚡</div>
                <p>No charging sessions yet.</p>
              </div>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" }}>
                <thead>
                  <tr style={{ borderBottom: "2px solid #f0f0f0" }}>
                    {["Station", "Charger", "Start", "End", "Energy (kWh)", "Tariff (₹/kWh)", "End Reason"].map(h => (
                      <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: "#888", fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sessions.map(s => (
                    <tr key={s.session_id} style={{ borderBottom: "1px solid #f5f5f5" }}>
                      <td style={{ padding: "12px", color: "#1a3a2a", fontWeight: 500 }}>{s.station_name}</td>
                      <td style={{ padding: "12px", color: "#555" }}>{s.charger_label}</td>
                      <td style={{ padding: "12px", color: "#555", whiteSpace: "nowrap" }}>
                        {s.start_time ? new Date(s.start_time).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" }) : "—"}
                      </td>
                      <td style={{ padding: "12px", color: "#555", whiteSpace: "nowrap" }}>
                        {s.end_time ? new Date(s.end_time).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" }) : "—"}
                      </td>
                      <td style={{ padding: "12px", color: "#0F8A5F", fontWeight: 600 }}>
                        {s.energy_kwh ? Number(s.energy_kwh).toFixed(2) : "—"}
                      </td>
                      <td style={{ padding: "12px", color: "#555" }}>{s.tariff_applied ? `₹${s.tariff_applied}` : "—"}</td>
                      <td style={{ padding: "12px", color: "#888", fontSize: "0.78rem" }}>{s.end_reason || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
