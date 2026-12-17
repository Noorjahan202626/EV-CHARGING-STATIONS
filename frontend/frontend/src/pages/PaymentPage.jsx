// frontend/src/pages/PaymentPage.jsx
import { useEffect, useState, useMemo } from "react";
import { useParams, useNavigate, useLocation, Link } from "react-router-dom";
import Navbar from "../components/Landing/Navbar";

export default function PaymentPage() {
  const { reservationId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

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

  const authHeaders = useMemo(
    () => ({
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }),
    [token]
  );

  // Reservation details from backend
  const [reservation, setReservation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(null);

  // This is an explicitly simulated payment; no card or UPI credentials are collected.
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [paymentError, setPaymentError] = useState(null);

  // Fetch actual reservation details from PostgreSQL
  useEffect(() => {
    if (!reservationId || !token) return;

    setLoading(true);
    setFetchError(null);

    fetch(`/api/reservations/${reservationId}/payment-details`, {
      headers: authHeaders,
    })
      .then((res) => {
        return res.json().catch(() => ({})).then((data) => {
          if (!res.ok) throw new Error(data.error || `Failed to load reservation details (${res.status})`);
          return data;
        });
      })
      .then((data) => {
        if (data.ok && data.reservation) {
          setReservation(data.reservation);

          // If reservation is already paid, redirect to confirmation with paid details
          if (data.reservation.paymentStatus === "PAID") {
            navigate("/booking", {
              state: {
                paidReservation: data.reservation,
                transactionId: data.reservation.payment?.transactionId,
              },
              replace: true,
            });
          }
        } else {
          setFetchError(data.error || "Could not retrieve reservation details.");
        }
      })
      .catch((err) => {
        setFetchError(err.message || "Network error loading reservation.");
      })
      .finally(() => setLoading(false));
  }, [reservationId, token]);

  // Handle Payment Submission
  const handlePaymentSubmit = async (e) => {
    e.preventDefault();
    setPaymentError(null);

    if (isSubmitting) return;

    setIsSubmitting(true);

    try {
      const payload = {
        reservationId: parseInt(reservationId, 10),
        paymentMethod: "DEMO",
      };

      const res = await fetch("/api/payments", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (res.ok && data.ok) {
        // Successful payment: Redirect to existing Booking Confirmation page with payment details
        navigate("/booking", {
          state: {
            paidReservation: {
              ...data.reservation,
              payment: data.payment,
              tariff: reservation.pricing?.tariff,
              powerKw: reservation.charger?.powerKw,
            },
            transactionId: data.payment.transactionId,
          },
          replace: true,
        });
      } else {
        setPaymentError(data.error || "Payment processing failed. Please try again.");
      }
    } catch (err) {
      setPaymentError("Network error processing payment: " + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatDate = (dateStr) => {
    try {
      return new Date(dateStr).toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    } catch {
      return dateStr;
    }
  };

  const formatTime = (dateStr) => {
    try {
      return new Date(dateStr).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return dateStr;
    }
  };

  return (
    <div style={{ backgroundColor: "#F4F8F5", minHeight: "100vh", fontFamily: "'Inter', sans-serif" }}>
      {/* 1. TOP NAVBAR */}
      <Navbar />

      <div className="container py-5" style={{ marginTop: "70px", maxWidth: "1140px" }}>
        {/* 2. THREE-STEP PROGRESS INDICATOR */}
        <div className="row justify-content-center mb-5">
          <div className="col-12 col-md-10">
            <div className="d-flex align-items-center justify-content-between position-relative px-3">
              {/* Step 1 */}
              <div className="d-flex flex-column align-items-center text-center" style={{ zIndex: 2 }}>
                <div
                  className="rounded-circle d-flex align-items-center justify-content-center fw-bold text-white mb-2 shadow-sm"
                  style={{ width: "38px", height: "38px", backgroundColor: "#059669" }}
                >
                  <i className="bi bi-check-lg fs-5"></i>
                </div>
                <span className="small fw-semibold text-dark">Vehicle & Station</span>
              </div>

              <div
                className="position-absolute"
                style={{
                  top: "19px",
                  left: "15%",
                  right: "50%",
                  height: "3px",
                  backgroundColor: "#059669",
                  zIndex: 1,
                }}
              />

              {/* Step 2 */}
              <div className="d-flex flex-column align-items-center text-center" style={{ zIndex: 2 }}>
                <div
                  className="rounded-circle d-flex align-items-center justify-content-center fw-bold text-white mb-2 shadow-sm"
                  style={{ width: "38px", height: "38px", backgroundColor: "#059669" }}
                >
                  <i className="bi bi-check-lg fs-5"></i>
                </div>
                <span className="small fw-semibold text-dark">Slot Reserved</span>
              </div>

              <div
                className="position-absolute"
                style={{
                  top: "19px",
                  left: "50%",
                  right: "15%",
                  height: "3px",
                  backgroundColor: "#059669",
                  zIndex: 1,
                }}
              />

              {/* Step 3 */}
              <div className="d-flex flex-column align-items-center text-center" style={{ zIndex: 2 }}>
                <div
                  className="rounded-circle d-flex align-items-center justify-content-center fw-bold text-white mb-2 shadow-sm"
                  style={{ width: "38px", height: "38px", backgroundColor: "#064e3b" }}
                >
                  3
                </div>
                <span className="small fw-bold" style={{ color: "#064e3b" }}>
                  Complete Payment
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* LOADING & ERROR STATES */}
        {loading ? (
          <div className="text-center py-5">
            <div className="spinner-border text-success" role="status" style={{ width: "3rem", height: "3rem" }}>
              <span className="visually-hidden">Loading reservation...</span>
            </div>
            <p className="text-muted mt-3 fw-medium">Retrieving verified reservation & tariff details...</p>
          </div>
        ) : fetchError ? (
          <div className="alert alert-danger shadow-sm text-center py-4 rounded-3">
            <i className="bi bi-exclamation-triangle-fill fs-2 mb-2 d-block"></i>
            <h5 className="fw-bold">Unable to Load Reservation</h5>
            <p className="mb-3">{fetchError}</p>
            <Link to="/booking" className="btn btn-outline-danger fw-semibold">
              ← Return to Stations
            </Link>
          </div>
        ) : !reservation ? null : (
          <div className="row g-4">
            {/* LEFT SECTION – RESERVATION DETAILS */}
            <div className="col-12 col-lg-5">
              <div
                className="card border-0 shadow-sm p-4 h-100"
                style={{ borderRadius: "16px", backgroundColor: "#ffffff" }}
              >
                <div className="border-bottom pb-3 mb-4">
                  <span
                    className="badge mb-2 px-3 py-1 rounded-pill"
                    style={{ backgroundColor: "#ecfdf5", color: "#059669", fontWeight: "600" }}
                  >
                    Slot Confirmed · Pending Payment
                  </span>
                  <h4 className="fw-bold mb-1" style={{ color: "#064e3b" }}>
                    Reservation Summary
                  </h4>
                  <p className="text-muted small mb-0">
                    Booking Code: <strong className="text-dark font-monospace">{reservation.bookingCode}</strong>
                  </p>
                </div>

                {/* Station Info */}
                <div className="mb-4">
                  <span className="text-muted small text-uppercase fw-semibold d-block mb-1">
                    Charging Station
                  </span>
                  <h6 className="fw-bold mb-1 text-dark d-flex align-items-center gap-2">
                    <i className="bi bi-geo-alt-fill text-danger"></i>
                    {reservation.station.name}
                  </h6>
                  <p className="text-secondary small mb-1 ps-4">{reservation.station.address}</p>
                  <div className="ps-4">
                    <span className="badge bg-light text-dark border">
                      Tariff: ₹{Number(reservation.pricing.tariff).toFixed(2)}/kWh
                    </span>
                  </div>
                </div>

                {/* Vehicle & Charger Details */}
                <div
                  className="p-3 mb-4 rounded-3"
                  style={{ backgroundColor: "#F9FAF9", border: "1px solid #E5E7EB" }}
                >
                  <div className="row g-3 small">
                    <div className="col-6">
                      <span className="text-muted d-block">Vehicle</span>
                      <strong className="text-dark">
                        🚗 {reservation.vehicle.registrationNo} ({reservation.vehicle.category})
                      </strong>
                    </div>
                    <div className="col-6">
                      <span className="text-muted d-block">Bay Allocation</span>
                      <strong className="text-dark">
                        ⚡ Bay {reservation.charger.label} ({reservation.charger.powerKw} kW)
                      </strong>
                    </div>
                    <div className="col-6">
                      <span className="text-muted d-block">Connector Standard</span>
                      <span className="badge bg-white text-dark border mt-1">
                        {reservation.charger.connectorCode} ({reservation.charger.currentType || "DC"})
                      </span>
                    </div>
                    <div className="col-6">
                      <span className="text-muted d-block">Session Date</span>
                      <strong className="text-dark mt-1 d-block">{formatDate(reservation.slotStart)}</strong>
                    </div>
                    <div className="col-12 border-top pt-2 mt-2">
                      <span className="text-muted d-block">Reserved Slot Time</span>
                      <strong className="text-dark">
                        ⏰ {formatTime(reservation.slotStart)} – {formatTime(reservation.slotEnd)}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="mt-auto pt-3 border-top text-center text-muted small">
                  <i className="bi bi-shield-lock-fill text-success me-1"></i>
                  Slot atomically reserved in PostgreSQL database.
                </div>
              </div>
            </div>

            {/* RIGHT SECTION – COMPLETE PAYMENT */}
            <div className="col-12 col-lg-7">
              <div
                className="card border-0 shadow-sm p-4"
                style={{ borderRadius: "16px", backgroundColor: "#ffffff" }}
              >
                <div className="d-flex align-items-center justify-content-between border-bottom pb-3 mb-4 flex-wrap gap-2">
                  <div>
                    <h3 className="fw-bold mb-1" style={{ color: "#064e3b" }}>
                      Complete Payment
                    </h3>
                    <p className="text-muted small mb-0">
                      Choose your preferred payment method to finalize your charging session reservation.
                    </p>
                  </div>
                  <span className="badge bg-light text-muted border px-2 py-1 small">
                    Academic Simulation
                  </span>
                </div>

                {/* Error Banner */}
                {paymentError && (
                  <div className="alert alert-danger shadow-sm mb-4 d-flex align-items-center gap-2">
                    <i className="bi bi-exclamation-circle-fill fs-5"></i>
                    <div>{paymentError}</div>
                  </div>
                )}

                {/* Price Breakdown */}
                <div
                  className="p-3 rounded-3 mb-4"
                  style={{ backgroundColor: "#F0FDF4", border: "1px solid #BBF7D0" }}
                >
                  <div className="d-flex justify-content-between mb-2 small">
                    <span className="text-secondary">Fixed Booking & Slot Lock Fee:</span>
                    <span className="fw-semibold text-dark">
                      ₹{reservation.pricing.bookingFee.toFixed(2)}
                    </span>
                  </div>
                  <div className="d-flex justify-content-between mb-2 small">
                    <span className="text-secondary">
                      Estimated Charging Cost (~{reservation.pricing.estimatedEnergyKwh} kWh @ ₹{reservation.pricing.tariff}/kWh):
                    </span>
                    <span className="fw-semibold text-dark">
                      ₹{reservation.pricing.chargingCost.toFixed(2)}
                    </span>
                  </div>
                  <div className="d-flex justify-content-between pt-2 border-top mt-2">
                    <strong className="fs-5" style={{ color: "#064e3b" }}>
                      Total Amount Due:
                    </strong>
                    <strong className="fs-4 text-success" style={{ color: "#059669" }}>
                      ₹{reservation.pricing.totalAmount.toFixed(2)}
                    </strong>
                  </div>
                </div>

                <form onSubmit={handlePaymentSubmit}>
                  <div className="alert alert-info d-flex align-items-start gap-2 mb-4" role="status">
                    <i className="bi bi-info-circle-fill mt-1"></i>
                    <div>
                      <strong>Demo payment</strong>
                      <div>No card number, expiry date, CVV, name, or UPI credentials are needed. Press the button to simulate payment for this reservation.</div>
                    </div>
                  </div>

                  {/* Submit Button */}
                  <div className="d-grid gap-2">
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="btn btn-success btn-lg fw-bold py-3 shadow-sm"
                      style={{ backgroundColor: "#059669", borderColor: "#059669" }}
                    >
                      {isSubmitting ? (
                        <>
                          <span className="spinner-border spinner-border-sm me-2"></span>
                          Processing Demo Payment...
                        </>
                      ) : (
                        `Simulate Demo Payment · ₹${reservation.pricing.totalAmount.toFixed(2)}`
                      )}
                    </button>
                    <Link
                      to="/booking"
                      className="btn btn-link text-decoration-none text-muted text-center small mt-1"
                    >
                      Cancel and return to Station Map
                    </Link>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
