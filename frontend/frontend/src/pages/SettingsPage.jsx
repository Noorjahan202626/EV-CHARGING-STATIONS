import React from "react";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";

export default function SettingsPage() {
  return (
    <DashboardLayout>
      <div style={{ maxWidth: "560px" }}>
        <h4 style={{ fontWeight: 700, color: "#1a3a2a", marginBottom: "6px" }}>Settings</h4>
        <p style={{ color: "#888", fontSize: "0.875rem", marginBottom: "24px" }}>Manage your account preferences</p>

        <div style={{ background: "#fff", borderRadius: "16px", padding: "32px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
          {[
            { label: "Email Notifications", desc: "Receive booking and payment alerts via email", default: true },
            { label: "SMS Reminders", desc: "Get SMS reminders before your charging session", default: false },
            { label: "Push Notifications", desc: "Browser push notifications for real-time updates", default: true },
          ].map((s, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 0", borderBottom: i < 2 ? "1px solid #f0f0f0" : "none" }}>
              <div>
                <p style={{ fontWeight: 600, color: "#1a3a2a", margin: "0 0 2px", fontSize: "0.9rem" }}>{s.label}</p>
                <p style={{ color: "#888", fontSize: "0.78rem", margin: 0 }}>{s.desc}</p>
              </div>
              <div className="form-check form-switch mb-0">
                <input className="form-check-input" type="checkbox" defaultChecked={s.default}
                  style={{ width: "2.5em", height: "1.3em", cursor: "pointer" }} />
              </div>
            </div>
          ))}
        </div>

        <div style={{ background: "#fff", borderRadius: "16px", padding: "32px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0", marginTop: "16px" }}>
          <h6 style={{ fontWeight: 700, color: "#1a3a2a", marginBottom: "16px" }}>Account</h6>
          <button className="btn btn-outline-danger btn-sm" onClick={() => alert("Please contact support to delete your account.")}>
            Delete Account
          </button>
        </div>
      </div>
    </DashboardLayout>
  );
}
