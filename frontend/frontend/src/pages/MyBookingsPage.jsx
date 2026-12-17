// frontend/src/pages/MyBookingsPage.jsx
import { useEffect, useState, useMemo, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import DashboardLayout from "../components/Layout/DashboardLayout";

export default function MyBookingsPage() {
  const navigate = useNavigate();

  const token =
    localStorage.getItem("token") ||
    (() => {
      try {
        return JSON.parse(localStorage.getItem("user") || "{}").token;
      } catch {
        return null;
      }
    })();

  useEffect(() => {
    if (!token) {
      navigate("/login");
    }
  }, [token, navigate]);

  const authHeaders = useMemo(() => ({
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  }), [token]);

  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [filterTab, setFilterTab] = useState("ALL");
  const [cancellingId, setCancellingId] = useState(null);
  const [checkingInId, setCheckingInId] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);
  const [toastType, setToastType] = useState("info");
  const [queueEntries, setQueueEntries] = useState([]);
  const [activeSession, setActiveSession] = useState(null);
  const [stoppingSession, setStoppingSession] = useState(false);
  const [now, setNow] = useState(new Date());

  const fetchBookings = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/me/bookings", { headers: authHeaders });
      if (!res.ok) {
        throw new Error(`Failed to load bookings (${res.status})`);
      }
      const data = await res.json();
      if (data.ok) {
        setBookings(data.bookings || []);
      } else {
        setError(data.error || "Could not retrieve bookings.");
      }
    } catch (err) {
      setError(err.message || "Network error loading reservations.");
    } finally {
      setLoading(false);
    }
  };

  const fetchQueue = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/queue/my", { headers: authHeaders });
      const data = await res.json();
      if (data.ok) setQueueEntries(data.queueEntries || data.queue || []);
    } catch {}
  }, [token, authHeaders]);

  const fetchActiveSession = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/sessions/active", { headers: authHeaders });
      const data = await res.json();
      if (data.ok && (data.sessions?.length || data.session)) setActiveSession(data.sessions?.[0] || data.session);
      else setActiveSession(null);
    } catch {}
  }, [token, authHeaders]);

  useEffect(() => {
    if (token) {
      fetchBookings();
      fetchQueue();
      fetchActiveSession();
    }
  }, [token]);

  // Tick clock every second for check-in eligibility
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 10000);
    return () => clearInterval(timer);
  }, []);

  const handleCancelBooking = async (id, bookingCode) => {
    if (!window.confirm(`Are you sure you want to cancel booking ${bookingCode}?`)) {
      return;
    }

    setCancellingId(id);
    try {
      const res = await fetch(`/api/bookings/${id}/cancel`, {
        method: "POST",
        headers: authHeaders,
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setToastMessage(`Booking ${bookingCode} has been cancelled successfully.`);
        setToastType("info");
        // Update local state
        setBookings((prev) =>
          prev.map((b) => (b.id === id ? { ...b, status: "CANCELLED" } : b))
        );
        setTimeout(() => setToastMessage(null), 5000);
      } else {
        alert(data.error || "Failed to cancel booking.");
      }
    } catch (err) {
      alert("Error cancelling booking: " + err.message);
    } finally {
      setCancellingId(null);
    }
  };

  const handleCheckin = async (id, bookingCode, stationId, chargerId) => {
    setCheckingInId(id);
    try {
      const res = await fetch(`/api/bookings/${id}/checkin`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ stationId, chargerId }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (data.lateArrival) {
          setToastMessage(data.message || `Booking ${bookingCode} passed its check-in window and was returned to the station queue.`);
          setToastType("info");
          fetchBookings();
          fetchQueue();
        } else {
          setToastMessage(`Check-in successful for booking ${bookingCode}! Charging session started.`);
          setToastType("success");
          fetchBookings();
          fetchActiveSession();
        }
        setTimeout(() => setToastMessage(null), 7000);
      } else {
        alert(data.error || "Check-in failed. Please try again.");
      }
    } catch (err) {
      alert("Check-in error: " + err.message);
    } finally {
      setCheckingInId(null);
    }
  };

  const handleQueueAccept = async (queueId) => {
    try {
      const res = await fetch(`/api/queue/${queueId}/accept`, {
        method: "POST",
        headers: authHeaders,
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setToastMessage("Queue offer accepted! Your held reservation is ready for check-in.");
        setToastType("success");
        fetchQueue();
        fetchBookings();
        setTimeout(() => setToastMessage(null), 7000);
      } else {
        alert(data.error || "Could not accept queue offer.");
      }
    } catch (err) {
      alert("Error: " + err.message);
    }
  };

  const handleQueueDecline = async (queueId) => {
    try {
      const res = await fetch(`/api/queue/${queueId}/decline`, {
        method: "POST",
        headers: authHeaders,
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setToastMessage("Queue offer declined. You have been removed from the queue.");
        setToastType("info");
        fetchQueue();
        setTimeout(() => setToastMessage(null), 5000);
      } else {
        alert(data.error || "Could not decline offer.");
      }
    } catch (err) {
      alert("Error: " + err.message);
    }
  };

  const handleStopSession = async () => {
    if (!activeSession) return;
    if (!window.confirm("Are you sure you want to stop this charging session?")) return;
    setStoppingSession(true);
    try {
      const res = await fetch(`/api/sessions/${activeSession.session_id}/stop`, {
        method: "POST",
        headers: authHeaders,
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setToastMessage(`Charging session stopped. Total energy: ${data.session?.energy_kwh ?? "N/A"} kWh.`);
        setToastType("success");
        setActiveSession(null);
        fetchBookings();
        setTimeout(() => setToastMessage(null), 7000);
      } else {
        alert(data.error || "Could not stop session.");
      }
    } catch (err) {
      alert("Error: " + err.message);
    } finally {
      setStoppingSession(false);
    }
  };

  // Check-in is allowed within 15 minutes before slot_start and up to slot_end
  const canCheckin = (b) => {
    if (String(b.status).toUpperCase() !== "CONFIRMED") return false;
    const slotStart = new Date(b.slot_start);
    const slotEnd = new Date(b.slot_end);
    const windowStart = new Date(slotStart.getTime() - 15 * 60 * 1000);
    return now >= windowStart && now <= slotEnd;
  };

  const canCancel = (b) => String(b.status).toUpperCase() === "CONFIRMED"
    && now.getTime() < new Date(b.slot_start).getTime() - 30 * 60 * 1000;

  const filteredBookings = useMemo(() => {
    if (filterTab === "ALL") return bookings;
    if (filterTab === "CONFIRMED") {
      return bookings.filter((b) => String(b.status).toUpperCase() === "CONFIRMED");
    }
    if (filterTab === "ACTIVE") {
      return bookings.filter((b) => String(b.status).toUpperCase() === "ACTIVE");
    }
    if (filterTab === "COMPLETED") {
      return bookings.filter((b) => String(b.status).toUpperCase() === "COMPLETED");
    }
    if (filterTab === "CANCELLED") {
      return bookings.filter((b) => String(b.status).toUpperCase() === "CANCELLED");
    }
    return bookings;
  }, [bookings, filterTab]);

  const formatSlotTime = (startStr, endStr) => {
    try {
      const start = new Date(startStr);
      const end = new Date(endStr);
      const datePart = start.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric"
      });
      const startTime = start.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const endTime = end.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return { datePart, timeSpan: `${startTime} - ${endTime}` };
    } catch {
      return { datePart: startStr, timeSpan: endStr };
    }
  };

  const getStatusBadge = (status) => {
    const s = String(status || "").toUpperCase();
    if (s === "CONFIRMED") {
      return <span className="badge px-3 py-2 text-white" style={{ backgroundColor: "#059669" }}>CONFIRMED</span>;
    }
    if (s === "ACTIVE") {
      return <span className="badge px-3 py-2 bg-primary"><i className="bi bi-lightning-charge-fill me-1"></i>ACTIVE</span>;
    }
    if (s === "COMPLETED") {
      return <span className="badge px-3 py-2 bg-primary">COMPLETED</span>;
    }
    if (s === "CANCELLED") {
      return <span className="badge px-3 py-2 bg-secondary">CANCELLED</span>;
    }
    return <span className="badge px-3 py-2 bg-dark">{s}</span>;
  };

  return (
    <DashboardLayout>
      <div className="container-fluid px-0 py-2" style={{ maxWidth: "1200px" }}>
        {/* HEADER */}
        <div className="d-flex align-items-center justify-content-between mb-4 flex-wrap gap-3">
          <div>
            <h2 className="fw-bold mb-1" style={{ color: "#111827" }}>
              My EV Charging Reservations
            </h2>
            <p className="text-muted mb-0">
              Track your confirmed charging slots, bay allocations, and booking history.
            </p>
          </div>
          <div className="d-flex align-items-center gap-2">
            <button
              onClick={() => { fetchBookings(); fetchQueue(); fetchActiveSession(); }}
              className="btn btn-outline-secondary d-flex align-items-center gap-2"
              disabled={loading}
            >
              <i className={`bi bi-arrow-clockwise ${loading ? "spin" : ""}`}></i>
              Refresh
            </button>
            <Link to="/booking" className="btn btn-success fw-bold px-3 py-2">
              ⚡ Book New Slot
            </Link>
          </div>
        </div>

        {/* TOAST MESSAGE */}
        {toastMessage && (
          <div className={`alert alert-${toastType === "success" ? "success" : "info"} alert-dismissible fade show shadow-sm`} role="alert">
            <i className={`bi ${toastType === "success" ? "bi-check-circle-fill" : "bi-info-circle-fill"} me-2`}></i>
            {toastMessage}
            <button
              type="button"
              className="btn-close"
              onClick={() => setToastMessage(null)}
              aria-label="Close"
            ></button>
          </div>
        )}

        {/* ACTIVE CHARGING SESSION WIDGET */}
        {activeSession && (
          <div className="card shadow border-0 mb-4" style={{ borderRadius: "12px", borderLeft: "5px solid #2563eb" }}>
            <div className="card-body d-flex align-items-center justify-content-between flex-wrap gap-3 p-4"
              style={{ backgroundColor: "#eff6ff" }}>
              <div className="d-flex align-items-center gap-3">
                <div className="rounded-circle d-flex align-items-center justify-content-center text-white"
                  style={{ width: 50, height: 50, backgroundColor: "#2563eb" }}>
                  <i className="bi bi-lightning-charge-fill fs-4"></i>
                </div>
                <div>
                  <h6 className="fw-bold mb-0 text-dark">
                    <span className="badge bg-primary me-2">CHARGING</span>
                    Active Session at {activeSession.station_name}
                  </h6>
                  <small className="text-muted">
                    Bay {activeSession.charger_label} · Started: {new Date(activeSession.start_time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </small>
                </div>
              </div>
              <div className="d-flex align-items-center gap-4 flex-wrap">
                <div className="text-center">
                  <span className="text-muted small d-block">Energy Used</span>
                  <strong className="text-dark">{Number(activeSession.energy_kwh || 0).toFixed(2)} kWh</strong>
                </div>
                <div className="text-center">
                  <span className="text-muted small d-block">Est. Cost</span>
                  <strong className="text-success">₹{Number(activeSession.current_cost || 0).toFixed(2)}</strong>
                </div>
                <button
                  className="btn btn-danger fw-bold px-3"
                  disabled={stoppingSession}
                  onClick={handleStopSession}
                >
                  {stoppingSession
                    ? <><span className="spinner-border spinner-border-sm me-2"></span>Stopping...</>
                    : <><i className="bi bi-stop-circle me-1"></i>Stop Charging</>}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* QUEUE ENTRIES WIDGET */}
        {queueEntries.length > 0 && (
          <div className="card shadow-sm border-warning border-2 mb-4" style={{ borderRadius: "12px" }}>
            <div className="card-header bg-warning-subtle border-0 py-2 px-4">
              <h6 className="fw-bold mb-0 text-dark">
                <i className="bi bi-hourglass-split me-2 text-warning"></i>
                Queue Status — {queueEntries.length} active queue {queueEntries.length === 1 ? "entry" : "entries"}
              </h6>
            </div>
            <div className="card-body p-3">
              {queueEntries.map((q) => (
                <div key={q.queue_id ?? q.id} className="d-flex align-items-center justify-content-between flex-wrap gap-2 py-2 border-bottom">
                  <div>
                    <strong className="text-dark">{q.station_name}</strong>
                    <span className="text-muted small ms-2">· Position #{q.position ?? q.queue_position} · Bay {q.offered_charger_label || q.charger_label || "—"}</span>
                    {q.offer_expires_at && (
                      <span className="badge bg-warning text-dark ms-2 small">
                        Offer expires: {new Date(q.offer_expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    )}
                  </div>
                  <div className="d-flex gap-2">
                    {String(q.status).toUpperCase() === "ASSIGNED" && (
                      <>
                        <button className="btn btn-success btn-sm fw-bold"
                          onClick={() => handleQueueAccept(q.queue_id ?? q.id)}>
                          <i className="bi bi-check-circle me-1"></i>Accept
                        </button>
                        <button className="btn btn-outline-danger btn-sm"
                          onClick={() => handleQueueDecline(q.queue_id ?? q.id)}>
                          Decline
                        </button>
                      </>
                    )}
                    {String(q.status).toUpperCase() === "WAITING" && (
                      <span className="badge bg-secondary px-3 py-2">Waiting</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ERROR STATE */}
        {error && (
          <div className="alert alert-danger shadow-sm mb-4">
            <strong>Error:</strong> {error}
          </div>
        )}

        {/* FILTER TABS */}
        <div className="d-flex gap-2 mb-4 border-bottom pb-3 flex-wrap">
          {[
            { id: "ALL", label: `All (${bookings.length})` },
            {
              id: "CONFIRMED",
              label: `Confirmed (${bookings.filter((b) => String(b.status).toUpperCase() === "CONFIRMED").length})`
            },
            {
              id: "ACTIVE",
              label: `Active (${bookings.filter((b) => String(b.status).toUpperCase() === "ACTIVE").length})`
            },
            {
              id: "COMPLETED",
              label: `Completed (${bookings.filter((b) => String(b.status).toUpperCase() === "COMPLETED").length})`
            },
            {
              id: "CANCELLED",
              label: `Cancelled (${bookings.filter((b) => String(b.status).toUpperCase() === "CANCELLED").length})`
            }
          ].map((tab) => (
            <button
              key={tab.id}
              className={`btn btn-sm px-3 rounded-pill fw-medium ${
                filterTab === tab.id ? "btn-dark text-white shadow-sm" : "btn-light text-muted"
              }`}
              onClick={() => setFilterTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* CONTENT */}
        {loading ? (
          <div className="text-center py-5">
            <div className="spinner-border text-success" role="status">
              <span className="visually-hidden">Loading bookings...</span>
            </div>
            <p className="text-muted mt-3">Retrieving your charging reservations...</p>
          </div>
        ) : filteredBookings.length === 0 ? (
          <div className="card shadow-sm border-0 text-center py-5 px-3" style={{ borderRadius: "12px" }}>
            <div
              className="rounded-circle d-flex align-items-center justify-content-center mx-auto mb-3"
              style={{ width: "64px", height: "64px", backgroundColor: "#f3f4f6" }}
            >
              <i className="bi bi-calendar-x fs-2 text-muted"></i>
            </div>
            <h5 className="fw-bold mb-2">No Reservations Found</h5>
            <p className="text-muted mb-4" style={{ maxWidth: "450px", margin: "0 auto" }}>
              {filterTab === "ALL"
                ? "You haven't made any EV charging reservations yet. Select your vehicle and find a nearby station to get started."
                : `You don't have any bookings in the '${filterTab}' state.`}
            </p>
            <div>
              <Link to="/booking" className="btn btn-success fw-bold px-4 py-2">
                ⚡ Book Your First Slot
              </Link>
            </div>
          </div>
        ) : (
          <div className="row g-3">
            {filteredBookings.map((b) => {
              const { datePart, timeSpan } = formatSlotTime(b.slot_start, b.slot_end);
              const isConfirmed = String(b.status).toUpperCase() === "CONFIRMED";
              const isActive = String(b.status).toUpperCase() === "ACTIVE";
              const isPast = new Date(b.slot_end) < new Date();
              const checkinEligible = canCheckin(b);

              return (
                <div key={b.id} className="col-12 col-lg-6">
                  <div
                    className="card shadow-sm border-0 h-100"
                    style={{
                      borderRadius: "14px",
                      overflow: "hidden",
                      borderLeft: isActive
                        ? "5px solid #2563eb"
                        : isConfirmed
                        ? "5px solid #059669"
                        : "5px solid #9ca3af"
                    }}
                  >
                    <div className="card-header bg-white py-3 d-flex align-items-center justify-content-between flex-wrap gap-2 border-bottom">
                      <div>
                        <span className="text-muted small d-block">Booking Reference</span>
                        <code className="fs-6 fw-bold text-dark">{b.booking_code}</code>
                      </div>
                      <div className="d-flex align-items-center gap-2">
                        {String(b.payment_status).toUpperCase() === "PAID" ? (
                          <span className="badge text-white px-2 py-1" style={{ backgroundColor: "#059669" }}>
                            <i className="bi bi-check2 me-1"></i>PAID
                          </span>
                        ) : (
                          <span className="badge bg-warning-subtle text-dark border border-warning px-2 py-1">
                            PENDING PAYMENT
                          </span>
                        )}
                        {getStatusBadge(b.status)}
                      </div>
                    </div>

                    <div className="card-body p-3">
                      {/* Station details */}
                      <div className="mb-3">
                        <h6 className="fw-bold mb-1 text-dark d-flex align-items-center gap-2">
                          <i className="bi bi-geo-alt-fill text-danger"></i>
                          {b.station_name}
                        </h6>
                        <p className="text-muted small mb-0 ps-4">
                          {b.station_address || "Charging Station Address"}
                        </p>
                      </div>

                      {/* Grid info */}
                      <div
                        className="p-3 mb-3"
                        style={{ backgroundColor: "#f9fafb", borderRadius: "10px" }}
                      >
                        <div className="row g-2 text-sm">
                          <div className="col-6">
                            <span className="text-muted small d-block">Date</span>
                            <span className="fw-semibold text-dark">{datePart}</span>
                          </div>
                          <div className="col-6">
                            <span className="text-muted small d-block">Time Slot</span>
                            <span className="fw-semibold text-dark">⏰ {timeSpan}</span>
                          </div>
                          <div className="col-6 mt-2">
                            <span className="text-muted small d-block">Charger Bay</span>
                            <span className="fw-semibold text-dark">
                              {b.charger_label} ({b.power_kw} kW {b.current_type})
                            </span>
                          </div>
                          <div className="col-6 mt-2">
                            <span className="text-muted small d-block">Connector</span>
                            <span className="badge bg-light text-dark border">
                              {b.connector_code}
                            </span>
                          </div>
                          <div className="col-6 mt-2">
                            <span className="text-muted small d-block">Vehicle</span>
                            <span className="fw-semibold text-dark">
                              🚗 {b.registration_no} ({b.vehicle_category})
                            </span>
                          </div>
                          <div className="col-6 mt-2">
                            <span className="text-muted small d-block">Tariff Rate</span>
                            <span className="fw-semibold text-success">
                              ₹{Number(b.tariff_per_kwh).toFixed(2)} / kWh
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Check-in eligibility notice */}
                          {isConfirmed && !isPast && !checkinEligible && (
                        <div className="alert alert-light border small py-2 mb-3 d-flex align-items-center gap-2">
                          <i className="bi bi-clock text-muted"></i>
                          Check-in opens 15 minutes before your slot starts.
                        </div>
                      )}
                      {isConfirmed && String(b.payment_status).toUpperCase() === "PAID" && b.checkin_code && (
                        <div className="alert alert-success border-0 small py-2 mb-3 d-flex align-items-center justify-content-between flex-wrap gap-2">
                          <span><i className="bi bi-shield-check me-2" />Show this check-in code to the station operator</span>
                          <code className="fs-5 fw-bold text-success font-monospace" aria-label="Six-digit check-in code">{String(b.checkin_code).padStart(6, "0")}</code>
                        </div>
                      )}
                      {isConfirmed && String(b.payment_status).toUpperCase() === "PAID" && !b.checkin_code && (
                        <div className="alert alert-warning small py-2 mb-3">No check-in code is stored for this booking. Contact support before arriving.</div>
                      )}
                      {checkinEligible && (
                        <div className="alert alert-success border-0 small py-2 mb-3 d-flex align-items-center gap-2">
                          <i className="bi bi-lightning-charge-fill text-success"></i>
                          <strong>You can check in now!</strong> Your slot is active.
                        </div>
                      )}

                      {/* Actions */}
                      <div className="d-flex align-items-center justify-content-between pt-2 border-top flex-wrap gap-2">
                        <div>
                          <small className="text-muted d-block">
                            Booked on: {new Date(b.created_at).toLocaleDateString()}
                          </small>
                          {b.transaction_id && (
                            <small className="text-success font-monospace" style={{ fontSize: "0.72rem" }}>
                              Txn: {b.transaction_id}
                            </small>
                          )}
                        </div>
                        <div className="d-flex align-items-center gap-2 flex-wrap">
                          {/* Pay now */}
                          {isConfirmed && String(b.payment_status).toUpperCase() !== "PAID" && (
                            <Link
                              to={`/payment/${b.id}`}
                              className="btn btn-success btn-sm fw-bold px-3"
                              style={{ backgroundColor: "#059669" }}
                            >
                              ⚡ Pay Now
                            </Link>
                          )}
                          {/* Check-in button */}
                          {checkinEligible && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm fw-bold px-3"
                              disabled={checkingInId === b.id}
                              onClick={() => handleCheckin(b.id, b.booking_code, b.station_id, b.charger_id)}
                            >
                              {checkingInId === b.id ? (
                                <><span className="spinner-border spinner-border-sm me-1"></span>Checking In...</>
                              ) : (
                                <><i className="bi bi-box-arrow-in-right me-1"></i>Check In</>
                              )}
                            </button>
                          )}
                          {isConfirmed && !isPast && !canCancel(b) && (
                            <div className="small text-muted mt-2">Cancellation closed at 30 minutes before the slot starts.</div>
                          )}
                          {/* Cancel button */}
                          {isConfirmed && !isPast && (
                            <button
                              type="button"
                              className="btn btn-outline-danger btn-sm"
                              disabled={cancellingId === b.id || !canCancel(b)}
                              onClick={() => handleCancelBooking(b.id, b.booking_code)}
                            >
                              {cancellingId === b.id ? (
                                <>
                                  <span className="spinner-border spinner-border-sm me-1"></span>
                                  Cancelling...
                                </>
                              ) : (
                                "Cancel"
                              )}
                            </button>
                          )}
                          {/* View payment for completed */}
                          {String(b.status).toUpperCase() === "COMPLETED" && (
                            <Link
                              to={`/payment/${b.id}`}
                              className="btn btn-outline-secondary btn-sm"
                            >
                              <i className="bi bi-receipt me-1"></i>Receipt
                            </Link>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
