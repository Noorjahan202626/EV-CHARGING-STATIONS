// frontend/src/pages/PaymentPage.jsx
import React, { useEffect, useState, useMemo } from "react";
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

  // Payment form state
  const [paymentMethod, setPaymentMethod] = useState("CARD"); // 'CARD' or 'UPI'
  const [cardNumber, setCardNumber] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvv, setCvv] = useState("");
  const [cardholderName, setCardholderName] = useState("");
  const [upiId, setUpiId] = useState("");

  // Validation errors
  const [errors, setErrors] = useState({});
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
        if (!res.ok) {
          throw new Error(`Failed to load reservation details (${res.status})`);
        }
        return res.json();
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

  // Card formatting helpers
  const handleCardNumberChange = (e) => {
    const raw = e.target.value.replace(/\D/g, "").slice(0, 16);
    const formatted = raw.replace(/(\d{4})/g, "$1 ").trim();
    setCardNumber(formatted);
    if (errors.cardNumber) setErrors((prev) => ({ ...prev, cardNumber: null }));
  };

  const handleExpiryChange = (e) => {
    let raw = e.target.value.replace(/\D/g, "").slice(0, 4);
    if (raw.length >= 3) {
      raw = raw.slice(0, 2) + "/" + raw.slice(2);
    }
    setExpiry(raw);
    if (errors.expiry) setErrors((prev) => ({ ...prev, expiry: null }));
  };

  const handleCvvChange = (e) => {
    const raw = e.target.value.replace(/\D/g, "").slice(0, 3);
    setCvv(raw);
    if (errors.cvv) setErrors((prev) => ({ ...prev, cvv: null }));
  };

  // Client-side validations
  const validateForm = () => {
    const newErrors = {};

    if (paymentMethod === "CARD") {
      const cleanNum = cardNumber.replace(/\s/g, "");
      if (!cleanNum || cleanNum.length !== 16) {
        newErrors.cardNumber = "Please enter a valid 16-digit card number.";
      }

      if (!expiry || !/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) {
        newErrors.expiry = "Enter a valid expiry date (MM/YY).";
      } else {
        const [m, y] = expiry.split("/");
        const expDate = new Date(2000 + parseInt(y, 10), parseInt(m, 10), 0, 23, 59, 59);
        if (expDate < new Date()) {
          newErrors.expiry = "Card has expired.";
        }
      }

      if (!cvv || cvv.length !== 3) {
        newErrors.cvv = "Enter 3-digit CVV.";
      }

      if (!cardholderName.trim() || cardholderName.trim().length < 3) {
        newErrors.cardholderName = "Cardholder name must be at least 3 characters.";
      }
    } else if (paymentMethod === "UPI") {
      const upiRegex = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;
      if (!upiId.trim() || !upiRegex.test(upiId.trim())) {
        newErrors.upiId = "Please enter a valid UPI ID (e.g. username@bank).";
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // Handle Payment Submission
  const handlePaymentSubmit = async (e) => {
    e.preventDefault();
    setPaymentError(null);

    if (!validateForm()) return;
    if (isSubmitting) return;

    setIsSubmitting(true);

    try {
      const payload = {
        reservationId: parseInt(reservationId, 10),
        paymentMethod,
        ...(paymentMethod === "CARD"
          ? {
              cardDetails: {
                cardNumber: cardNumber.replace(/\s/g, ""),
                expiry,
                cvv,
                cardholderName: cardholderName.trim(),
              },
            }
          : { upiId: upiId.trim() }),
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

                {/* Payment Method Tabs */}
                <div className="mb-4">
                  <label className="form-label fw-bold text-dark mb-2">Select Payment Method</label>
                  <div className="row g-2">
                    <div className="col-6">
                      <button
                        type="button"
                        className={`btn w-100 py-3 text-start d-flex align-items-center justify-content-between ${
                          paymentMethod === "CARD" ? "border-success shadow-sm" : "border"
                        }`}
                        style={{
                          backgroundColor: paymentMethod === "CARD" ? "#ecfdf5" : "#ffffff",
                          borderWidth: paymentMethod === "CARD" ? "2px" : "1px",
                          borderRadius: "10px",
                        }}
                        onClick={() => {
                          setPaymentMethod("CARD");
                          setErrors({});
                        }}
                      >
                        <div className="d-flex align-items-center gap-2">
                          <i className="bi bi-credit-card-2-front-fill fs-4 text-success"></i>
                          <div>
                            <div className="fw-bold text-dark small">Credit / Debit Card</div>
                            <small className="text-muted" style={{ fontSize: "0.75rem" }}>
                              Visa, Mastercard, RuPay
                            </small>
                          </div>
                        </div>
                        <input
                          type="radio"
                          className="form-check-input"
                          checked={paymentMethod === "CARD"}
                          readOnly
                        />
                      </button>
                    </div>

                    <div className="col-6">
                      <button
                        type="button"
                        className={`btn w-100 py-3 text-start d-flex align-items-center justify-content-between ${
                          paymentMethod === "UPI" ? "border-success shadow-sm" : "border"
                        }`}
                        style={{
                          backgroundColor: paymentMethod === "UPI" ? "#ecfdf5" : "#ffffff",
                          borderWidth: paymentMethod === "UPI" ? "2px" : "1px",
                          borderRadius: "10px",
                        }}
                        onClick={() => {
                          setPaymentMethod("UPI");
                          setErrors({});
                        }}
                      >
                        <div className="d-flex align-items-center gap-2">
                          <i className="bi bi-phone-fill fs-4 text-primary"></i>
                          <div>
                            <div className="fw-bold text-dark small">UPI Payment</div>
                            <small className="text-muted" style={{ fontSize: "0.75rem" }}>
                              GPay, PhonePe, Paytm
                            </small>
                          </div>
                        </div>
                        <input
                          type="radio"
                          className="form-check-input"
                          checked={paymentMethod === "UPI"}
                          readOnly
                        />
                      </button>
                    </div>
                  </div>
                </div>

                {/* PAYMENT FORM */}
                <form onSubmit={handlePaymentSubmit}>
                  {paymentMethod === "CARD" && (
                    <div className="space-y-3">
                      {/* Card Number */}
                      <div className="mb-3">
                        <label className="form-label small fw-semibold text-dark">
                          Card Number
                        </label>
                        <div className="input-group">
                          <span className="input-group-text bg-white border-end-0">
                            <i className="bi bi-credit-card text-muted"></i>
                          </span>
                          <input
                            type="text"
                            className={`form-control border-start-0 ${
                              errors.cardNumber ? "is-invalid" : ""
                            }`}
                            placeholder="4532 0123 4567 8910"
                            value={cardNumber}
                            onChange={handleCardNumberChange}
                            maxLength={19}
                          />
                          <span className="input-group-text bg-white gap-2">
                            <span className="badge bg-primary text-white" style={{ fontSize: "0.65rem" }}>
                              VISA
                            </span>
                            <span className="badge bg-danger text-white" style={{ fontSize: "0.65rem" }}>
                              MC
                            </span>
                          </span>
                        </div>
                        {errors.cardNumber && (
                          <div className="text-danger small mt-1">{errors.cardNumber}</div>
                        )}
                      </div>

                      {/* Expiry & CVV */}
                      <div className="row g-3 mb-3">
                        <div className="col-6">
                          <label className="form-label small fw-semibold text-dark">
                            Expiry Date
                          </label>
                          <input
                            type="text"
                            className={`form-control ${errors.expiry ? "is-invalid" : ""}`}
                            placeholder="MM/YY"
                            value={expiry}
                            onChange={handleExpiryChange}
                            maxLength={5}
                          />
                          {errors.expiry && (
                            <div className="text-danger small mt-1">{errors.expiry}</div>
                          )}
                        </div>

                        <div className="col-6">
                          <label className="form-label small fw-semibold text-dark">
                            CVV
                          </label>
                          <input
                            type="password"
                            className={`form-control ${errors.cvv ? "is-invalid" : ""}`}
                            placeholder="•••"
                            value={cvv}
                            onChange={handleCvvChange}
                            maxLength={3}
                          />
                          {errors.cvv && (
                            <div className="text-danger small mt-1">{errors.cvv}</div>
                          )}
                        </div>
                      </div>

                      {/* Cardholder Name */}
                      <div className="mb-4">
                        <label className="form-label small fw-semibold text-dark">
                          Cardholder Name
                        </label>
                        <input
                          type="text"
                          className={`form-control ${errors.cardholderName ? "is-invalid" : ""}`}
                          placeholder="Name as printed on card"
                          value={cardholderName}
                          onChange={(e) => {
                            setCardholderName(e.target.value);
                            if (errors.cardholderName)
                              setErrors((prev) => ({ ...prev, cardholderName: null }));
                          }}
                        />
                        {errors.cardholderName && (
                          <div className="text-danger small mt-1">{errors.cardholderName}</div>
                        )}
                      </div>
                    </div>
                  )}

                  {paymentMethod === "UPI" && (
                    <div className="mb-4">
                      <label className="form-label small fw-semibold text-dark">
                        Virtual Payment Address (UPI ID)
                      </label>
                      <div className="input-group">
                        <span className="input-group-text bg-white border-end-0">
                          <i className="bi bi-qr-code text-muted"></i>
                        </span>
                        <input
                          type="text"
                          className={`form-control border-start-0 ${
                            errors.upiId ? "is-invalid" : ""
                          }`}
                          placeholder="UPI ID (e.g. username@bank)"
                          value={upiId}
                          onChange={(e) => {
                            setUpiId(e.target.value);
                            if (errors.upiId) setErrors((prev) => ({ ...prev, upiId: null }));
                          }}
                        />
                      </div>
                      <small className="text-muted d-block mt-1">
                        Supported handles: @okaxis, @okhdfcbank, @oksbi, @paytm, @ybl, etc.
                      </small>
                      {errors.upiId && (
                        <div className="text-danger small mt-1">{errors.upiId}</div>
                      )}
                    </div>
                  )}

                  {/* Security Notice */}
                  <div className="d-flex align-items-center gap-2 p-2 bg-light rounded mb-4 text-muted small">
                    <i className="bi bi-shield-check text-success fs-5"></i>
                    <span>
                      Simulated secure academic transaction. Raw CVV is never stored in PostgreSQL.
                    </span>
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
                          Processing Secure Payment...
                        </>
                      ) : (
                        `Pay ₹${reservation.pricing.totalAmount.toFixed(2)} & Confirm`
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
