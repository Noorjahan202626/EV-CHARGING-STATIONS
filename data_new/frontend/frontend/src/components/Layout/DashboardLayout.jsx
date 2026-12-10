import React from 'react';
import Sidebar from '../Sidebar';
import NotificationCenter from '../Notifications/NotificationCenter';
import '../../styles/dashboardLayout.css';

export default function DashboardLayout({ children }) {
  const user = (() => {
    try {
      return JSON.parse(localStorage.getItem("user") || "{}");
    } catch {
      return {};
    }
  })();

  return (
    <div className="dashboard-root">
      <Sidebar />
      <main className="dashboard-main">
        <div className="d-flex align-items-center justify-content-between pb-3 mb-3 border-bottom">
          <div className="d-flex align-items-center gap-2">
            <span className="badge bg-success-subtle text-success border border-success-subtle px-3 py-1 rounded-pill small">
              ⚡ EV Charging Network Platform
            </span>
          </div>
          <div className="d-flex align-items-center gap-3">
            <NotificationCenter />
            {user?.name && (
              <div className="d-flex align-items-center gap-2 ps-2 border-start">
                <div
                  className="rounded-circle text-white d-flex align-items-center justify-content-center fw-bold shadow-sm"
                  style={{ width: "34px", height: "34px", fontSize: "0.85rem", backgroundColor: "#064e3b" }}
                >
                  {user.name.charAt(0).toUpperCase()}
                </div>
                <span className="small fw-semibold text-dark d-none d-sm-inline">{user.name}</span>
              </div>
            )}
          </div>
        </div>
        {children}
      </main>
    </div>
  );
}
