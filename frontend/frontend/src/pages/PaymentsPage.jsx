import React, { useEffect, useState } from "react";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";

const authHeaders = () => {
  try {
    const u = JSON.parse(localStorage.getItem("user") || "{}");
    const token = u.token || localStorage.getItem("token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch { return {}; }
};

export default function PaymentsPage() {
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/dashboard/recent-transactions", { headers: authHeaders() })
      .then(r => r.json())
      .then(d => { setTransactions(d.transactions || []); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  return (
    <DashboardLayout>
      <div style={{ maxWidth: "900px" }}>
        <h4 style={{ fontWeight: 700, color: "#1a3a2a", marginBottom: "6px" }}>Payment History</h4>
        <p style={{ color: "#888", fontSize: "0.875rem", marginBottom: "24px" }}>Completed and attempted payments for your bookings</p>

        {loading ? (
          <div className="text-center py-5"><div className="spinner-border" style={{ color: "#0F8A5F" }}></div></div>
        ) : (
          <div style={{ background: "#fff", borderRadius: "14px", padding: "24px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
            {transactions.length === 0 ? (
              <p style={{ color: "#888", textAlign: "center", padding: "32px" }}>No payment transactions yet.</p>
            ) : (
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" }}>
                <thead>
                  <tr style={{ borderBottom: "2px solid #f0f0f0" }}>
                    {["Txn ID", "Date", "Station", "Booking", "Amount", "Method", "Status"].map(h => (
                      <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: "#888", fontWeight: 600 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {transactions.map(t => (
                    <tr key={t.payment_id} style={{ borderBottom: "1px solid #f5f5f5" }}>
                      <td style={{ padding: "12px", color: "#555", fontSize: "0.78rem", fontFamily: "monospace" }}>{t.transaction_id || "—"}</td>
                      <td style={{ padding: "12px", color: "#555" }}>{t.paid_at ? new Date(t.paid_at).toLocaleDateString("en-IN") : "—"}</td>
                      <td style={{ padding: "12px", color: "#1a3a2a" }}>{t.station_name || "—"}</td>
                      <td style={{ padding: "12px", color: "#555", fontSize: "0.78rem" }}>{t.booking_code || "—"}</td>
                      <td style={{ padding: "12px", color: "#1a3a2a", fontWeight: 600 }}>₹{Number(t.amount).toLocaleString("en-IN")}</td>
                      <td style={{ padding: "12px", color: "#555" }}>{t.payment_method || "—"}</td>
                      <td style={{ padding: "12px" }}>
                        <span style={{
                          color: t.status === "SUCCESS" ? "#0F8A5F" : "#d32f2f",
                          background: t.status === "SUCCESS" ? "#e8f5f0" : "#fff5f5",
                          padding: "3px 10px", borderRadius: "20px", fontSize: "0.78rem", fontWeight: 600,
                          border: `1px solid ${t.status === "SUCCESS" ? "#c3e6d8" : "#f5c6cb"}`
                        }}>
                          {t.status === "SUCCESS" ? "Completed" : t.status}
                        </span>
                      </td>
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
