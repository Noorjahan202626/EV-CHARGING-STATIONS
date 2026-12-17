import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import DashboardLayout from "../components/Layout/DashboardLayout";
import { useWebSocketEvents } from "../utils/wsClient";

function getAuthInfo() {
  try {
    const user = JSON.parse(localStorage.getItem("user") || "{}");
    const token = localStorage.getItem("token") || user.token || null;
    return { token, user, role: String(user.role || "").toUpperCase() };
  } catch {
    return { token: null, user: {}, role: "" };
  }
}

export default function OperatorDashboard() {
  const navigate = useNavigate();
  const { token, role } = getAuthInfo();

  useEffect(() => {
    if (!token) {
      navigate("/login");
      return;
    }
    if (role !== "OPERATOR" && role !== "ADMIN") {
      navigate("/access-denied");
    }
  }, [token, role, navigate]);

  const authHeaders = useMemo(
    () => ({
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }),
    [token]
  );

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [updatingChargerId, setUpdatingChargerId] = useState(null);
  const [bookingFilter, setBookingFilter] = useState("ALL");
  const [toast, setToast] = useState(null);
  const [checkinCodes, setCheckinCodes] = useState({});

  const verifyCheckin = async (booking) => {
    try {
      const response = await fetch(`/api/operator/bookings/${booking.reservation_id}/checkin`, {
        method: "POST", headers: authHeaders,
        body: JSON.stringify({ code: checkinCodes[booking.reservation_id] || "" }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Check-in verification failed.");
      setToast(result.duplicate ? "This reservation is already active." : "Check-in verified; simulated session started.");
      setCheckinCodes((current) => ({ ...current, [booking.reservation_id]: "" }));
      setData((current) => current ? ({
        ...current,
        bookings: current.bookings.map((item) => item.reservation_id === booking.reservation_id
          ? { ...item, status: "ACTIVE", checked_in_at: result.session?.start_time || new Date().toISOString() }
          : item),
      }) : current);
      await fetchDashboard();
    } catch (error) { setToast(error.message); }
  };

  const markNoShow = async (booking) => {
    try {
      const response = await fetch(`/api/operator/bookings/${booking.reservation_id}/no-show`, {
        method: "POST", headers: authHeaders,
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Could not mark no-show.");
      setToast(result.duplicate ? "This reservation is already marked NO_SHOW." : "Reservation marked NO_SHOW; the user was notified.");
      setData((current) => current ? ({
        ...current,
        bookings: current.bookings.map((item) => item.reservation_id === booking.reservation_id
          ? { ...item, status: "NO_SHOW" }
          : item),
      }) : current);
      await fetchDashboard();
    } catch (error) { setToast(error.message); }
  };

  const fetchDashboard = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/operator/dashboard", { headers: authHeaders });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setError(json.error || `Failed to load operator dashboard (${res.status})`);
      } else {
        setData(json);
        setError(null);
      }
    } catch (err) {
      setError(err.message || "Network error loading operator dashboard.");
    } finally {
      setLoading(false);
    }
  }, [token, authHeaders]);

  useEffect(() => {
    fetchDashboard();
    // Eligibility for Verify / Mark NO SHOW changes as the slot clock advances,
    // even when no WebSocket event is sent. Refresh so the buttons unlock on time.
    const refreshTimer = window.setInterval(fetchDashboard, 30000);
    return () => window.clearInterval(refreshTimer);
  }, [fetchDashboard]);

  // Real-time WebSocket updates for this operator's station
  useWebSocketEvents(
    (event) => {
      if (
        [
          "BOOKING_CREATED",
          "BOOKING_CANCELLED",
          "CHARGER_STATUS_CHANGED",
          "QUEUE_UPDATED",
          "SESSION_STARTED",
          "SESSION_UPDATED",
          "SESSION_COMPLETED",
          "PAYMENT_UPDATED",
        ].includes(event)
      ) {
        fetchDashboard();
      }
    },
    fetchDashboard
  );

  const handleChargerStatusChange = async (charger, newStatus) => {
    const confirmed = window.confirm(
      `Confirm changing charger ${charger.label} from ${charger.status} to ${newStatus}?` +
        (newStatus !== "AVAILABLE"
          ? "\n\nAffected confirmed reservations will be reassigned to compatible chargers or moved to the waiting queue."
          : "")
    );
    if (!confirmed) return;

    setUpdatingChargerId(charger.charger_id);
    try {
      const res = await fetch(`/api/operator/chargers/${charger.charger_id}/status`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ status: newStatus }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        alert(json.error || "Failed to update charger status.");
      } else {
        setToast(json.message);
        setTimeout(() => setToast(null), 5000);
        fetchDashboard();
      }
    } catch (err) {
      alert("Error updating charger status: " + err.message);
    } finally {
      setUpdatingChargerId(null);
    }
  };

  const filteredBookings = useMemo(() => {
    const list = data?.bookings || [];
    if (bookingFilter === "ALL") return list;
    const now = Date.now();
    const dateInKolkata = (value) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
    if (bookingFilter === "TODAY") {
      const today = dateInKolkata(now);
      return list.filter((booking) => dateInKolkata(booking.slot_start) === today);
    }
    if (bookingFilter === "UPCOMING") return list.filter((booking) => new Date(booking.slot_start).getTime() > now && ["CONFIRMED", "ACTIVE"].includes(String(booking.status).toUpperCase()));
    return list.filter((b) => String(b.status).toUpperCase() === bookingFilter);
  }, [data, bookingFilter]);

  const chargerStatusBadge = (status) => {
    const s = String(status || "").toUpperCase();
    if (s === "AVAILABLE") return "bg-success-subtle text-success border border-success-subtle";
    if (s === "OCCUPIED") return "bg-primary-subtle text-primary border border-primary-subtle";
    if (s === "FAULT") return "bg-danger-subtle text-danger border border-danger-subtle";
    return "bg-secondary-subtle text-secondary border border-secondary-subtle";
  };

  const bookingStatusBadge = (status) => {
    const s = String(status || "").toUpperCase();
    if (s === "CONFIRMED") return "bg-success-subtle text-success border border-success-subtle";
    if (s === "ACTIVE") return "bg-primary-subtle text-primary border border-primary-subtle";
    if (s === "COMPLETED") return "bg-info-subtle text-info-emphasis border border-info-subtle";
    if (s === "NO_SHOW") return "bg-warning-subtle text-warning-emphasis border border-warning-subtle";
    return "bg-secondary-subtle text-secondary border border-secondary-subtle";
  };

  return (
    <DashboardLayout>
      <div className="container-fluid py-2">
        <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-4">
          <div>
            <h3 className="fw-bold mb-1" style={{ color: "#1a3a2a" }}>
              Operator Station Control Center
            </h3>
            <p className="text-muted small mb-0">
              {data?.station
                ? `${data.station.name} — ${data.station.address}`
                : "Real-time charger, booking, queue, and revenue management"}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-outline-success btn-sm"
            onClick={fetchDashboard}
          >
            <i className="bi bi-arrow-clockwise me-1"></i> Refresh
          </button>
        </div>
        {data?.lastUpdated && <p className="text-muted small mb-3">Last updated {new Date(data.lastUpdated).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</p>}

        {toast && (
          <div className="alert alert-success py-2 small shadow-sm">
            <i className="bi bi-check-circle-fill me-2"></i>
            {toast}
          </div>
        )}

        {loading ? (
          <div className="text-center py-5">
            <div className="spinner-border text-success" role="status"></div>
            <p className="text-muted mt-2 small">Loading operator station data...</p>
          </div>
        ) : error ? (
          <div className="alert alert-warning">
            <strong>Notice:</strong> {error}
          </div>
        ) : (
          <>
            {/* KPI Summary Cards */}
            <div className="row g-3 mb-4">
              {[
                { label: "Stations Managed", value: data.stats.totalStationsManaged, color: "#1a3a2a" },
                { label: "Total Chargers", value: data.stats.totalChargers, color: "#1a3a2a" },
                { label: "Available", value: data.stats.availableChargers, color: "#0F8A5F" },
                { label: "Occupied", value: data.stats.occupiedChargers, color: "#2563eb" },
                { label: "Reserved Now", value: data.stats.reservedChargers, color: "#d97706" },
                { label: "Faulty / Offline", value: data.stats.faultyChargers + data.stats.offlineChargers, color: "#dc2626" },
                { label: "Active Sessions", value: data.stats.activeSessions, color: "#0F8A5F" },
                { label: "Queue Length", value: data.stats.queueLength, color: "#d97706" },
                { label: "Energy (kWh)", value: data.stats.totalEnergyKwh.toFixed(1), color: "#1a3a2a" },
                { label: "Billed Revenue", value: `₹${data.stats.totalBilledRevenue.toLocaleString("en-IN")}`, color: "#1a3a2a" },
                { label: "Collected Revenue", value: `₹${data.stats.totalCollectedRevenue.toLocaleString("en-IN")}`, color: "#0F8A5F" },
                { label: "Today's Revenue", value: `₹${data.stats.todayRevenue.toLocaleString("en-IN")}`, color: "#0F8A5F" },
              ].map((kpi) => (
                <div className="col-6 col-md-4 col-xl-2" key={kpi.label}>
                  <div className="bg-white rounded-3 p-3 shadow-sm border h-100">
                    <div className="text-muted text-uppercase" style={{ fontSize: "0.7rem", fontWeight: 600 }}>
                      {kpi.label}
                    </div>
                    <div className="fs-4 fw-bold mt-1" style={{ color: kpi.color }}>
                      {kpi.value}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="bg-white rounded-4 p-4 shadow-sm border mb-4">
              <h5 className="fw-bold mb-3" style={{ color: "#1a3a2a" }}><i className="bi bi-building me-2 text-success" />Assigned Station Details</h5>
              <div className="row g-3 small">
                <div className="col-sm-6 col-lg-3"><span className="text-muted d-block">Station ID</span><strong>{data.stationDetails?.station_id ?? data.station.stationId}</strong></div>
                <div className="col-sm-6 col-lg-3"><span className="text-muted d-block">Address</span><strong>{data.stationDetails?.address || "Not recorded"}</strong></div>
                <div className="col-sm-6 col-lg-3"><span className="text-muted d-block">City / State</span><strong>{[data.stationDetails?.city, data.stationDetails?.state].filter(Boolean).join(", ") || "Not recorded"}</strong></div>
                <div className="col-sm-6 col-lg-3"><span className="text-muted d-block">Station status · tariff</span><strong>{data.stationDetails?.status || "Not recorded"} · ₹{Number(data.stationDetails?.tariff_per_kwh || 0).toFixed(2)}/kWh</strong></div>
                <div className="col-12"><span className="text-muted d-block">Installed connector types</span><strong>{(data.stationDetails?.connector_types || []).map((connector) => `${connector.code} (${connector.currentType || "type not recorded"})`).join(" · ") || "No connector data recorded"}</strong></div>
              </div>
            </div>

            {/* Charger Management Tiles */}
            <div className="bg-white rounded-4 p-4 shadow-sm border mb-4">
              <div className="d-flex justify-content-between align-items-center mb-3">
                <h5 className="fw-bold mb-0" style={{ color: "#1a3a2a" }}>
                  <i className="bi bi-ev-station me-2 text-success"></i>Charger Management
                </h5>
                <span className="text-muted small">{data.chargers.length} chargers</span>
              </div>
              <div className="row g-3">
                {data.chargers.map((ch) => {
                  const st = String(ch.status || "").toUpperCase();
                  const busy = updatingChargerId === ch.charger_id;
                  return (
                    <div className="col-md-6 col-lg-4 col-xl-3" key={ch.charger_id}>
                      <div className="border rounded-3 p-3 h-100 d-flex flex-column justify-content-between bg-light-subtle">
                        <div>
                          <div className="d-flex justify-content-between align-items-center mb-2">
                            <span className="fw-bold text-dark">{ch.label}</span>
                            <span className={`badge rounded-pill ${chargerStatusBadge(st)}`}>{st}</span>
                          </div>
                          <div className="small text-muted">
                            {ch.connector_code} ({ch.current_type}) · {ch.power_kw} kW
                          </div>
                        </div>
                        <div className="d-flex gap-2 mt-3 flex-wrap">
                          {st !== "FAULT" && (
                            <button
                              type="button"
                              disabled={busy}
                              className="btn btn-sm btn-outline-danger flex-grow-1"
                              onClick={() => handleChargerStatusChange(ch, "FAULT")}
                            >
                              Mark Fault
                            </button>
                          )}
                          {st !== "OFFLINE" && (
                            <button
                              type="button"
                              disabled={busy}
                              className="btn btn-sm btn-outline-secondary flex-grow-1"
                              onClick={() => handleChargerStatusChange(ch, "OFFLINE")}
                            >
                              Offline
                            </button>
                          )}
                          {(st === "FAULT" || st === "OFFLINE") && (
                            <button
                              type="button"
                              disabled={busy}
                              className="btn btn-sm btn-success flex-grow-1"
                              onClick={() => handleChargerStatusChange(ch, "AVAILABLE")}
                            >
                              Restore Available
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-white rounded-4 p-4 shadow-sm border mb-4">
              <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
                <h5 className="fw-bold mb-0" style={{ color: "#1a3a2a" }}><i className="bi bi-lightning-charge me-2 text-success" />Charging Sessions</h5>
                <span className="text-muted small">Recorded database sessions · {data.sessions?.length || 0} shown</span>
              </div>
              {!data.sessions?.length ? <p className="text-muted small mb-0">No charging sessions have been recorded for this station.</p> : (
                <div className="table-responsive"><table className="table table-hover align-middle small mb-0">
                  <thead className="table-light"><tr><th>Session</th><th>Customer</th><th>Charger</th><th>Started</th><th>Duration</th><th>Energy</th><th>Recorded cost</th><th>Status</th></tr></thead>
                  <tbody>{data.sessions.map((session) => <tr key={session.session_id}>
                    <td className="font-monospace">{session.session_id}</td><td>{session.user_name}<div className="text-muted">{session.registration_no || "Vehicle not recorded"}</div></td>
                    <td>{session.charger_label}</td><td>{new Date(session.start_time).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td>
                    <td>{Math.floor(Number(session.duration_seconds || 0) / 60)}m</td><td>{Number(session.energy_kwh).toFixed(2)} kWh</td>
                    <td>₹{(Number(session.energy_kwh) * Number(session.tariff_applied)).toFixed(2)}</td><td><span className={`badge ${session.end_time ? "bg-secondary" : "bg-primary"}`}>{session.end_time ? (session.status || "COMPLETED") : "ACTIVE"}</span></td>
                  </tr>)}</tbody>
                </table></div>
              )}
            </div>

            {/* All Station Bookings (fetched directly, no QR code) */}
            <div className="bg-white rounded-4 p-4 shadow-sm border mb-4">
              <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
                <h5 className="fw-bold mb-0" style={{ color: "#1a3a2a" }}>
                  <i className="bi bi-calendar-check me-2 text-success"></i>All Station Bookings
                </h5>
                <div className="btn-group btn-group-sm">
                  {["ALL", "TODAY", "UPCOMING", "CONFIRMED", "ACTIVE", "COMPLETED", "CANCELLED", "NO_SHOW"].map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      className={`btn ${bookingFilter === tab ? "btn-success" : "btn-outline-secondary"}`}
                      onClick={() => setBookingFilter(tab)}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              </div>

              {filteredBookings.length === 0 ? (
                <p className="text-muted small mb-0">No bookings match the selected filter.</p>
              ) : (
                <div className="table-responsive">
                  <table className="table table-hover align-middle small mb-0">
                    <thead className="table-light">
                      <tr>
                        <th>Booking Code</th>
                        <th>Customer</th>
                        <th>Vehicle</th>
                        <th>Charger</th>
                        <th>Slot Window</th>
                        <th>Status</th>
                        <th>Payment</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBookings.map((b) => (
                        <tr key={b.reservation_id}>
                          <td className="fw-semibold font-monospace">{b.booking_code}</td>
                          <td>
                            <div>{b.user_name}</div>
                            <div className="text-muted" style={{ fontSize: "0.75rem" }}>{b.user_email}</div>
                          </td>
                          <td>
                            {b.registration_no}{" "}
                            <span className="badge bg-light text-dark border">{b.vehicle_category}</span>
                          </td>
                          <td>
                            {b.charger_label} ({b.connector_code})
                          </td>
                          <td>
                            {new Date(b.slot_start).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                            {" – "}
                            {new Date(b.slot_end).toLocaleTimeString("en-IN", { timeStyle: "short" })}
                          </td>
                          <td>
                            <span className={`badge rounded-pill ${bookingStatusBadge(b.status)}`}>
                              {String(b.status).replaceAll("_", " ")}
                            </span>
                          </td>
                          <td>
                            <span
                              className={`badge rounded-pill ${
                                b.payment_status === "PAID"
                                  ? "bg-success-subtle text-success border border-success-subtle"
                                  : "bg-warning-subtle text-warning-emphasis border border-warning-subtle"
                              }`}
                            >
                              {b.payment_status}
                            </span>
                          </td>
                          <td>
                            {String(b.status).toUpperCase() === "CONFIRMED" && String(b.payment_status).toUpperCase() === "PAID" && (
                              <div className="d-flex gap-1 flex-wrap">
                                <input aria-label={`6-digit check-in code for ${b.booking_code}`} className="form-control form-control-sm font-monospace" inputMode="numeric" maxLength={6} placeholder="6-digit code" style={{ width: 110 }} value={checkinCodes[b.reservation_id] || ""} onChange={(event) => setCheckinCodes((current) => ({ ...current, [b.reservation_id]: event.target.value.replace(/\D/g, "").slice(0, 6) }))} />
                                <button type="button" className="btn btn-sm btn-outline-success" disabled={(checkinCodes[b.reservation_id] || "").length !== 6 || !b.can_check_in} title={b.can_check_in ? "Verify the customer's check-in code" : `Check-in opens at ${new Date(b.slot_start).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST`} onClick={() => verifyCheckin(b)}>Verify</button>
                                <button type="button" className="btn btn-sm btn-outline-warning" disabled={!b.can_mark_no_show} title={b.can_mark_no_show ? "Mark this booking as NO SHOW" : "Available after the 15-minute check-in grace period"} onClick={() => markNoShow(b)}>Mark NO SHOW</button>
                                {!b.can_check_in && !b.can_mark_no_show && <span className="small text-muted align-self-center">Verify opens at {new Date(b.slot_start).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST</span>}
                                {b.can_mark_no_show && <span className="small text-muted align-self-center">Check-in window ended</span>}
                              </div>
                            )}
                            {String(b.status).toUpperCase() === "ACTIVE" && <span className="small text-primary fw-semibold">Checked in</span>}
                            {String(b.status).toUpperCase() === "NO_SHOW" && <span className="small text-warning-emphasis fw-semibold">No-show recorded</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Queue Monitoring & Revenue Monitoring */}
            <div className="row g-4">
              <div className="col-lg-6">
                <div className="bg-white rounded-4 p-4 shadow-sm border h-100">
                  <h5 className="fw-bold mb-3" style={{ color: "#1a3a2a" }}>
                    <i className="bi bi-people me-2 text-success"></i>Live Waiting Queue
                  </h5>
                  {data.queue.length === 0 ? (
                    <p className="text-muted small mb-0">No vehicles currently waiting in queue.</p>
                  ) : (
                    <div className="table-responsive">
                      <table className="table table-sm align-middle small mb-0">
                        <thead className="table-light">
                          <tr>
                            <th>Pos</th>
                            <th>Customer</th>
                            <th>Vehicle</th>
                            <th>Priority</th>
                            <th>Status</th>
                            <th>Waiting</th>
                            <th>Expires</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.queue.map((q, idx) => (
                            <tr key={q.queue_id}>
                              <td className="fw-bold">#{idx + 1}</td>
                              <td>{q.user_name}</td>
                              <td>{q.registration_no}</td>
                              <td>
                                <span className="badge bg-light text-dark border">
                                  {q.category_code} (Rank {q.queue_rank})
                                </span>
                              </td>
                              <td>
                                <span
                                  className={`badge ${
                                    q.status === "ASSIGNED" ? "bg-success" : "bg-warning text-dark"
                                  }`}
                                >
                                  {q.status}
                                </span>
                              </td>
                              <td className="text-muted">{Math.max(0, Math.floor((Date.now() - new Date(q.join_time).getTime()) / 60000))} min</td>
                              <td className="text-muted">
                                {q.offer_expires_at
                                  ? new Date(q.offer_expires_at).toLocaleTimeString([], {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              <div className="col-lg-6">
                <div className="bg-white rounded-4 p-4 shadow-sm border h-100">
                  <div className="d-flex justify-content-between align-items-center mb-3">
                    <h5 className="fw-bold mb-0" style={{ color: "#1a3a2a" }}>
                      <i className="bi bi-cash-stack me-2 text-success"></i>Revenue Monitoring
                    </h5>
                    <div className="small text-muted">
                      Pending: <strong>{data.stats.pendingPayments}</strong> · Failed:{" "}
                      <strong className="text-danger">{data.stats.failedPayments}</strong>
                    </div>
                  </div>
                  <div className="d-flex flex-wrap gap-3 small mb-3">
                    <span>Today: <strong>₹{data.stats.todayRevenue.toLocaleString("en-IN")}</strong></span>
                    <span>This week: <strong>₹{data.stats.weekRevenue.toLocaleString("en-IN")}</strong></span>
                    <span>This month: <strong>₹{data.stats.monthRevenue.toLocaleString("en-IN")}</strong></span>
                  </div>
                  {data.payments.length === 0 ? (
                    <p className="text-muted small mb-0">No payment transactions recorded for this station yet.</p>
                  ) : (
                    <div className="table-responsive">
                      <table className="table table-sm align-middle small mb-0">
                        <thead className="table-light">
                          <tr>
                            <th>Txn ID</th>
                            <th>Booking</th>
                            <th>User</th>
                            <th>Amount</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.payments.slice(0, 15).map((p) => (
                            <tr key={p.payment_id}>
                              <td className="font-monospace">{p.transaction_id || "—"}</td>
                              <td>{p.booking_code}</td>
                              <td>{p.user_name}</td>
                              <td className="fw-semibold">₹{Number(p.amount).toLocaleString("en-IN")}</td>
                              <td>
                                <span
                                  className={`badge ${
                                    String(p.status).toUpperCase() === "SUCCESS"
                                      ? "bg-success-subtle text-success"
                                      : "bg-danger-subtle text-danger"
                                  }`}
                                >
                                  {p.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
