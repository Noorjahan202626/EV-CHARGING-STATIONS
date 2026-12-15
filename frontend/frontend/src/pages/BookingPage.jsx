// frontend/src/pages/BookingPage.jsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import DashboardLayout from "../components/Layout/DashboardLayout";
import StationMap from "../components/Map/StationMap";
import { calculateDijkstraRoute } from "../utils/dijkstraRouting";
import QRCode from "qrcode";

export default function BookingPage() {
  const navigate = useNavigate();
  const location = useLocation();

  // Authentication check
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

  // -------------------------------------------------------------
  // STATE: Step Navigation (1 to 5)
  // 1: Vehicle Selection
  // 2: Station Selection
  // 3: Dijkstra Route Inspection
  // 4: Charger & Slot Selection
  // 5: Booking Details & Confirmation
  // -------------------------------------------------------------
  const [currentStep, setCurrentStep] = useState(1);

  // User GPS Location
  const [userLocation, setUserLocation] = useState(null);
  const [locating, setLocating] = useState(true);
  const [locationError, setLocationError] = useState(null);

  // 1. Vehicle Selection State
  const [vehicles, setVehicles] = useState([]);
  const [loadingVehicles, setLoadingVehicles] = useState(true);
  const [selectedVehicle, setSelectedVehicle] = useState(null);

  // 2. Station Selection State
  const [stations, setStations] = useState([]);
  const [loadingStations, setLoadingStations] = useState(false);
  const [radiusKm, setRadiusKm] = useState(15);
  const [selectedStation, setSelectedStation] = useState(null);

  // 3. Dijkstra Route State
  const [isRouting, setIsRouting] = useState(false);
  const [dijkstraRoute, setDijkstraRoute] = useState(null);
  const [routingError, setRoutingError] = useState(null);
  const routingRequestId = useRef(0);
  const paidRouteRequestedKey = useRef(null);

  // 4. Charger and Slot Selection State
  const [chargers, setChargers] = useState([]);
  const [loadingChargers, setLoadingChargers] = useState(false);
  const [selectedCharger, setSelectedCharger] = useState(null);

  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split("T")[0]);
  const [slots, setSlots] = useState([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState(null);

  // 5. Booking Confirmation State
  const [isSubmittingBooking, setIsSubmittingBooking] = useState(false);
  const [bookingError, setBookingError] = useState(null);
  const [confirmedBooking, setConfirmedBooking] = useState(null);
  const [demoQr, setDemoQr] = useState("");
  const [demoCode, setDemoCode] = useState("");
  const [checkinError, setCheckinError] = useState("");
  const [activeDemoSession, setActiveDemoSession] = useState(null);
  const [demoReading, setDemoReading] = useState({ energy: 0, battery: 20, elapsed: 0, power: 0 });
  const demoReadingRef = useRef({ energy: 0, battery: 20, elapsed: 0, power: 0 });
  const [receipt, setReceipt] = useState(null);
  const [tracking, setTracking] = useState(false);
  const [cameraMessage, setCameraMessage] = useState("");
  const scanVideoRef = useRef(null);
  const scanStreamRef = useRef(null);
  const trackingRouteRef = useRef("");
  const stoppingDemoRef = useRef(false);

  // -------------------------------------------------------------
  // A. GPS Location Acquisition
  // -------------------------------------------------------------
  useEffect(() => {
    if (!("geolocation" in navigator)) {
      setLocationError("Geolocation is not supported by your browser.");
      setLocating(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserLocation([pos.coords.latitude, pos.coords.longitude]);
        setLocating(false);
      },
      (err) => {
        console.warn("Geolocation warning:", err.message);
        setLocationError("Please enable location access in your browser to calculate routes to charging stations.");
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  }, []);

  // -------------------------------------------------------------
  // B. Fetch User's Registered Vehicles (Step 1)
  // -------------------------------------------------------------
  useEffect(() => {
    if (!token) return;
    setLoadingVehicles(true);
    fetch("/api/me/vehicles", { headers: authHeaders })
      .then((r) => r.json())
      .then((data) => {
        const list = Array.isArray(data) ? data : data.vehicles || [];
        setVehicles(list);
        if (list.length > 0) {
          // Pre-select first vehicle by default
          setSelectedVehicle(list[0]);
        }
      })
      .catch((e) => console.error("Error fetching vehicles:", e))
      .finally(() => setLoadingVehicles(false));
  }, [token, authHeaders]);

  // -------------------------------------------------------------
  // C. Fetch Stations Compatible with Selected Vehicle (Step 2)
  // -------------------------------------------------------------
  useEffect(() => {
    if (!userLocation || !selectedVehicle) return;

    setLoadingStations(true);
    const [lat, lng] = userLocation;
    const query = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
      radius: String(radiusKm)
    });

    fetch(`/api/stations?${query.toString()}`, { headers: authHeaders })
      .then((r) => r.json())
      .then((data) => {
        const list = Array.isArray(data) ? data : data.stations || [];
        setStations(list);
      })
      .catch((e) => console.error("Error loading stations:", e))
      .finally(() => setLoadingStations(false));
  }, [userLocation, selectedVehicle, radiusKm, authHeaders]);

  // Filter stations strictly compatible with selected vehicle's connector types
  const compatibleStations = useMemo(() => {
    if (!selectedVehicle || !stations.length) return stations;
    const vehicleConnIds = (selectedVehicle.connector_type_ids || []).map(Number);
    if (vehicleConnIds.length === 0) return stations;

    return stations.filter((st) => {
      // Check if station has connectors matching vehicle connectors
      const stConnectors = st.connectors || [];
      const stConnTypes = st.connectorTypes || [];
      if (stConnectors.length > 0) {
        return stConnectors.some((c) => vehicleConnIds.includes(Number(c.id || c.connector_type_id)));
      }
      return true;
    });
  }, [stations, selectedVehicle]);

  // Handle pre-selected station from navigation state (e.g. from Dashboard or Map)
  useEffect(() => {
    if (location.state?.selectedStation && selectedVehicle && !selectedStation && !locating) {
      handleSelectStation(location.state.selectedStation);
    }
  }, [location.state, selectedVehicle, selectedStation, locating, userLocation]);

  // Handle paid reservation return from PaymentPage
  useEffect(() => {
    if (location.state?.paidReservation) {
      const paid = location.state.paidReservation;
      setConfirmedBooking({
        ...paid,
        reservation_id: paid.reservation_id ?? paid.reservationId,
        booking_code: paid.booking_code ?? paid.bookingCode,
        stationName: paid.stationName ?? paid.station?.name,
        chargerLabel: paid.chargerLabel ?? paid.charger?.label,
        powerKw: paid.powerKw ?? paid.charger?.powerKw,
        vehicleRegNo: paid.vehicleRegNo ?? paid.vehicle?.registrationNo,
      });
      setCurrentStep(5);
      const station = paid.station;
      if (station?.id && Number.isFinite(Number(station.latitude)) && Number.isFinite(Number(station.longitude))) {
        setSelectedStation({
          id: station.id,
          name: station.name,
          address: station.address,
          latitude: Number(station.latitude),
          longitude: Number(station.longitude),
          position: [Number(station.latitude), Number(station.longitude)],
        });
      } else if (paid.reservationId || paid.reservation_id) {
        const id = paid.reservationId ?? paid.reservation_id;
        fetch(`/api/reservations/${id}/payment-details`, { headers: authHeaders })
          .then((response) => response.json())
          .then((data) => {
            if (!data.ok || !data.reservation?.station) return;
            const details = data.reservation;
            setConfirmedBooking((current) => ({
              ...current,
              stationName: details.station.name,
              chargerLabel: details.charger.label,
              powerKw: details.charger.powerKw,
              vehicleRegNo: details.vehicle.registrationNo,
            }));
            setSelectedStation({
              id: details.station.id,
              name: details.station.name,
              address: details.station.address,
              latitude: Number(details.station.latitude),
              longitude: Number(details.station.longitude),
              position: [Number(details.station.latitude), Number(details.station.longitude)],
            });
          })
          .catch((error) => console.warn("Could not load paid booking station coordinates:", error));
      }
    }
  }, [location.state, authHeaders]);

  // -------------------------------------------------------------
  // D. Calculate Dijkstra Shortest Path when Station is Selected
  // -------------------------------------------------------------
  const handleSelectStation = async (station) => {
    const requestId = ++routingRequestId.current;
    setSelectedStation(station);
    setSelectedCharger(null);
    setSelectedSlot(null);
    setConfirmedBooking(null);
    setRoutingError(null);
    setDijkstraRoute(null);

    if (!userLocation) {
      setRoutingError("Your location is unavailable. Enable location access to calculate a road route, or continue without route guidance.");
      setCurrentStep(3);
      return;
    }

    setIsRouting(true);
    setCurrentStep(3); // Move to Route View

    try {
      const routeResult = await calculateDijkstraRoute(userLocation, station, authHeaders);
      if (requestId === routingRequestId.current) setDijkstraRoute(routeResult);
    } catch (err) {
      console.warn("Dijkstra calculation error:", err);
      if (requestId === routingRequestId.current) {
        setRoutingError(`Could not calculate a road route: ${err.message}`);
      }
    } finally {
      if (requestId === routingRequestId.current) setIsRouting(false);
    }
  };

  const retrySelectedStationRoute = async () => {
    if (!userLocation || !selectedStation) return;
    const requestId = ++routingRequestId.current;
    setIsRouting(true);
    setRoutingError(null);
    try {
      const route = await calculateDijkstraRoute(userLocation, selectedStation, authHeaders);
      if (requestId === routingRequestId.current) setDijkstraRoute(route);
    } catch (error) {
      if (requestId === routingRequestId.current) setRoutingError(`Road route unavailable: ${error.message}`);
    } finally {
      if (requestId === routingRequestId.current) setIsRouting(false);
    }
  };

  // Rebuild route guidance when returning from payment (the booking page remounts).
  useEffect(() => {
    if (!location.state?.paidReservation || !userLocation || !selectedStation) return;
    const requestKey = `${selectedStation.id}:${userLocation.join(",")}`;
    if (paidRouteRequestedKey.current === requestKey) return;
    paidRouteRequestedKey.current = requestKey;
    let cancelled = false;
    setIsRouting(true);
    setRoutingError(null);
    calculateDijkstraRoute(userLocation, selectedStation, authHeaders)
      .then((route) => { if (!cancelled) setDijkstraRoute(route); })
      .catch((error) => { if (!cancelled) setRoutingError(`Booking confirmed; road route unavailable: ${error.message}`); })
      .finally(() => { if (!cancelled) setIsRouting(false); });
    return () => { cancelled = true; };
  }, [location.state, userLocation, selectedStation, authHeaders]);

  // -------------------------------------------------------------
  // E. Fetch Compatible Chargers for Selected Station (Step 4)
  // -------------------------------------------------------------
  useEffect(() => {
    if (!selectedStation) {
      setChargers([]);
      return;
    }

    setLoadingChargers(true);
    const vehicleParam = selectedVehicle?.id ? `?vehicleId=${selectedVehicle.id}` : "";

    fetch(`/api/stations/${selectedStation.id}/chargers${vehicleParam}`, { headers: authHeaders })
      .then((r) => r.json())
      .then((data) => {
        if (data.ok && Array.isArray(data.chargers)) {
          // Filter to compatible and operational chargers
          const filtered = data.chargers.filter((c) => c.isCompatible !== false && c.isOperational !== false);
          setChargers(filtered);
          if (filtered.length > 0) {
            setSelectedCharger(filtered[0]);
          } else {
            setSelectedCharger(null);
          }
        } else {
          setChargers([]);
        }
      })
      .catch((e) => console.error("Error fetching chargers:", e))
      .finally(() => setLoadingChargers(false));
  }, [selectedStation, selectedVehicle, authHeaders]);

  // -------------------------------------------------------------
  // F. Fetch Time Slots for Selected Charger (Step 4)
  // -------------------------------------------------------------
  useEffect(() => {
    if (!selectedCharger) {
      setSlots([]);
      return;
    }

    setLoadingSlots(true);
    fetch(`/api/chargers/${selectedCharger.id}/slots?date=${selectedDate}`, { headers: authHeaders })
      .then((r) => r.json())
      .then((data) => {
        if (data.ok && Array.isArray(data.slots)) {
          setSlots(data.slots);
        } else {
          setSlots([]);
        }
      })
      .catch((e) => console.error("Error fetching slots:", e))
      .finally(() => setLoadingSlots(false));
  }, [selectedCharger, selectedDate, authHeaders]);

  // -------------------------------------------------------------
  // G. Atomic Booking Submission with Transaction (Step 5)
  // -------------------------------------------------------------
  const handleConfirmBooking = async () => {
    if (!selectedVehicle || !selectedStation || !selectedCharger || !selectedSlot) {
      setBookingError("Please complete all selection steps before confirming.");
      return;
    }

    setIsSubmittingBooking(true);
    setBookingError(null);

    try {
      const response = await fetch("/api/bookings", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          vehicleId: selectedVehicle.id,
          chargerId: selectedCharger.id,
          slotStart: selectedSlot.slotStart,
          slotEnd: selectedSlot.slotEnd
        })
      });

      const data = await response.json();

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Reservation failed. Please try again.");
      }

      // Booking confirmed
      setConfirmedBooking(data.booking);
      setCurrentStep(5);
    } catch (err) {
      console.error("Booking error:", err);
      setBookingError(err.message);
    } finally {
      setIsSubmittingBooking(false);
    }
  };

  const checkInDemo = async (rawCode = demoCode) => {
    setCheckinError("");
    try {
      const payload = JSON.parse(rawCode);
      const response = await fetch(`/api/bookings/${confirmedBooking.reservation_id ?? confirmedBooking.reservationId}/checkin`, {
        method: "POST", headers: authHeaders, body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Check-in failed.");
      stoppingDemoRef.current = false;
      setActiveDemoSession({ ...data.session, slotEnd: confirmedBooking.slot_end, powerKw: confirmedBooking.powerKw, stationName: confirmedBooking.stationName, chargerLabel: confirmedBooking.chargerLabel });
    } catch (error) { setCheckinError(error.message || "Enter the demo check-in code shown in the QR."); }
  };

  const scanDemoQr = async () => {
    setCameraMessage("");
    if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
      setCameraMessage("Camera QR scanning is unavailable in this browser. Use the manual demo-code fallback.");
      return;
    }
    try {
      const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      scanStreamRef.current = stream;
      const video = scanVideoRef.current;
      video.srcObject = stream;
      await video.play();
      setCameraMessage("Camera ready. Point it at the station QR code.");
      const scan = async () => {
        if (!scanStreamRef.current) return;
        const codes = await detector.detect(video).catch(() => []);
        if (codes[0]?.rawValue) {
          scanStreamRef.current.getTracks().forEach((track) => track.stop());
          scanStreamRef.current = null;
          setCameraMessage("QR code read. Verifying the reservation…");
          await checkInDemo(codes[0].rawValue);
          return;
        }
        requestAnimationFrame(scan);
      };
      scan();
    } catch (error) { setCameraMessage(`Camera unavailable: ${error.message}. Use the manual demo-code fallback.`); }
  };

  const stopDemoCharging = async (reason = "USER_STOP") => {
    if (!activeDemoSession || stoppingDemoRef.current) return;
    stoppingDemoRef.current = true;
    try {
      const response = await fetch(`/api/sessions/${activeDemoSession.session_id}/stop`, { method: "POST", headers: authHeaders, body: JSON.stringify({ endReason: reason, simulatedEnergyKwh: demoReadingRef.current.energy }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not stop demo charging.");
      setReceipt({ ...data.session, stationName: activeDemoSession.stationName, chargerLabel: activeDemoSession.chargerLabel, elapsedSeconds: demoReadingRef.current.elapsed, simulated: true });
      setActiveDemoSession(null);
    } catch (error) { stoppingDemoRef.current = false; setCheckinError(error.message); }
  };

  useEffect(() => {
    if (!confirmedBooking) return;
    const stationId = confirmedBooking.stationId ?? selectedStation?.id;
    const chargerId = confirmedBooking.chargerId ?? selectedCharger?.id;
    if (!stationId || !chargerId) return;
    const code = JSON.stringify({ stationId: Number(stationId), chargerId: Number(chargerId) });
    setDemoCode(code);
    QRCode.toDataURL(code, { width: 220, margin: 1 }).then(setDemoQr).catch(() => setDemoQr(""));
  }, [confirmedBooking, selectedStation, selectedCharger]);

  useEffect(() => {
    if (!activeDemoSession) return undefined;
    const start = new Date(activeDemoSession.start_time).getTime();
    const power = Math.max(0, Number(activeDemoSession.powerKw) || 0);
    const update = () => {
      const elapsed = Math.max(0, Math.floor((Date.now() - start) / 1000));
      const energy = power * elapsed / 60;
      const battery = Math.min(100, 20 + energy / 48 * 100);
      const reading = { energy: Number(energy.toFixed(3)), battery: Number(battery.toFixed(1)), elapsed, power: energy > 0 ? power : 0 };
      demoReadingRef.current = reading;
      setDemoReading(reading);
      if (Date.now() >= end) stopDemoCharging("SLOT_END");
      else if (battery >= 100) stopDemoCharging("BATTERY_FULL");
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [activeDemoSession]);

  // Live browser location tracking; reroute when the user is more than ~150 m from the current road polyline.
  useEffect(() => {
    if (!confirmedBooking || !selectedStation || !navigator.geolocation || !dijkstraRoute?.coordinates?.length) return undefined;
    const watchId = navigator.geolocation.watchPosition(async (position) => {
      const next = [position.coords.latitude, position.coords.longitude];
      setUserLocation(next);
      const coords = dijkstraRoute.coordinates;
      const distance = Math.min(...coords.map(([lat, lng]) => Math.hypot((lat - next[0]) * 111000, (lng - next[1]) * 111000 * Math.cos(next[0] * Math.PI / 180))));
      if (distance > 150 && Date.now() - Number(trackingRouteRef.current || 0) > 20000) {
        trackingRouteRef.current = String(Date.now());
        try { setDijkstraRoute(await calculateDijkstraRoute(next, selectedStation, authHeaders)); } catch (error) { setRoutingError(`Live reroute unavailable: ${error.message}`); }
      }
    }, () => setTracking(false), { enableHighAccuracy: true, maximumAge: 3000 });
    setTracking(true);
    return () => { navigator.geolocation.clearWatch(watchId); setTracking(false); };
  }, [confirmedBooking, selectedStation, dijkstraRoute, authHeaders]);

  return (
    <DashboardLayout>
      <div className="container-fluid py-3 px-4">
        {/* Page Header */}
        <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-4 pb-2 border-bottom">
          <div>
            <h3 className="fw-bold text-dark mb-1">Book an EV Charger</h3>
            <p className="text-muted small mb-0">
              End-to-end booking flow: Vehicle ➔ Station ➔ Dijkstra Shortest Path ➔ Charger & Slot ➔ Confirmation
            </p>
          </div>
          <div className="d-flex gap-2">
            <Link to="/my-bookings" className="btn btn-outline-secondary btn-sm d-flex align-items-center gap-1">
              <i className="bi bi-clock-history"></i> Your Bookings
            </Link>
            <Link to="/dashboard" className="btn btn-outline-primary btn-sm">
              View All Stations
            </Link>
          </div>
        </div>

        {/* STEP PROGRESS INDICATOR */}
        <div className="card shadow-sm border-0 mb-4 bg-white" style={{ borderRadius: "12px" }}>
          <div className="card-body py-3 px-4">
            <div className="d-flex align-items-center justify-content-between flex-wrap gap-2">
              {[
                { step: 1, title: "1. Vehicle", icon: "bi-car-front-fill" },
                { step: 2, title: "2. Station", icon: "bi-ev-station-fill" },
                { step: 3, title: "3. Dijkstra Route", icon: "bi-signpost-2-fill" },
                { step: 4, title: "4. Charger & Slot", icon: "bi-lightning-charge-fill" },
                { step: 5, title: "5. Confirmed", icon: "bi-check-circle-fill" }
              ].map((s) => {
                const isActive = currentStep === s.step;
                const isPassed = currentStep > s.step;
                return (
                  <div
                    key={s.step}
                    className={`d-flex align-items-center gap-2 px-3 py-2 rounded ${
                      isActive
                        ? "bg-primary text-white fw-bold shadow-sm"
                        : isPassed
                        ? "text-success fw-semibold"
                        : "text-muted"
                    }`}
                    style={{ cursor: isPassed ? "pointer" : "default" }}
                    onClick={() => isPassed && setCurrentStep(s.step)}
                  >
                    <i className={`bi ${s.icon} fs-5`}></i>
                    <span className="small">{s.title}</span>
                    {isPassed && <i className="bi bi-check2 ms-1"></i>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* STEP 1: VEHICLE SELECTION */}
        <div className={`card shadow-sm border-0 mb-4 ${currentStep === 1 ? "border-primary" : ""}`} style={{ borderRadius: "12px" }}>
          <div className="card-header bg-white py-3 border-bottom d-flex align-items-center justify-content-between">
            <h5 className="mb-0 fw-bold d-flex align-items-center gap-2">
              <span className="badge bg-primary rounded-circle px-2">1</span> Select Registered Vehicle
            </h5>
            {selectedVehicle && currentStep > 1 && (
              <span className="badge bg-success-subtle text-success border border-success-subtle px-3 py-2">
                ✓ {selectedVehicle.registration_no} ({selectedVehicle.category_code})
              </span>
            )}
          </div>
          <div className="card-body p-4">
            {loadingVehicles ? (
              <div className="text-muted py-3 text-center">
                <span className="spinner-border spinner-border-sm me-2"></span> Loading your vehicles...
              </div>
            ) : vehicles.length === 0 ? (
              <div className="alert alert-warning d-flex align-items-center justify-content-between">
                <div>
                  <strong>No vehicles registered!</strong> You must have a registered EV to reserve charging slots.
                </div>
                <Link to="/register" className="btn btn-sm btn-primary">
                  Register Vehicle
                </Link>
              </div>
            ) : (
              <div>
                <p className="text-muted small mb-3">
                  Select your vehicle. Its category and supported connectors will filter compatible chargers automatically.
                </p>
                <div className="row g-3">
                  {vehicles.map((v) => {
                    const isSelected = selectedVehicle?.id === v.id;
                    return (
                      <div className="col-md-4 col-sm-6" key={v.id}>
                        <div
                          className={`card h-100 p-3 border-2 transition-all ${
                            isSelected ? "border-primary bg-primary-subtle shadow-sm" : "border-light bg-light"
                          }`}
                          style={{ cursor: "pointer", borderRadius: "10px" }}
                          onClick={() => setSelectedVehicle(v)}
                        >
                          <div className="d-flex align-items-center justify-content-between mb-2">
                            <span className="badge bg-dark px-2 py-1 fs-6">{v.registration_no}</span>
                            <span className="badge bg-secondary">{v.category_code || "EV"}</span>
                          </div>
                          <div className="small text-muted mb-2">
                            <strong>Category:</strong> {v.category_name || `${v.category_code} Electric Vehicle`}
                          </div>
                          <div className="small text-muted">
                            <strong>Connectors:</strong>{" "}
                            {v.connector_types && v.connector_types.length > 0 ? (
                              v.connector_types.map((ct) => (
                                <span key={ct.id} className="badge bg-white text-dark border me-1">
                                  {ct.code}
                                </span>
                              ))
                            ) : (
                              <span className="badge bg-white text-muted border">Standard</span>
                            )}
                          </div>
                          {isSelected && (
                            <div className="mt-3 text-primary fw-bold small text-end">
                              <i className="bi bi-check-circle-fill me-1"></i> Selected Vehicle
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {currentStep === 1 && (
                  <div className="mt-4 pt-2 text-end">
                    <button
                      type="button"
                      className="btn btn-primary px-4 fw-semibold"
                      disabled={!selectedVehicle}
                      onClick={() => setCurrentStep(2)}
                    >
                      Next: Select Station ➔
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* STEP 2 & 3: STATION SELECTION & DIJKSTRA ROUTE */}
        {(currentStep === 2 || currentStep === 3) && (
          <div className="card shadow-sm border-0 mb-4" style={{ borderRadius: "12px" }}>
            <div className="card-header bg-white py-3 border-bottom d-flex align-items-center justify-content-between flex-wrap gap-2">
              <h5 className="mb-0 fw-bold d-flex align-items-center gap-2">
                <span className="badge bg-primary rounded-circle px-2">2</span>
                {currentStep === 2 ? "Select Charging Station" : "Dijkstra Shortest Path Route"}
              </h5>
              <div className="d-flex align-items-center gap-2">
                <span className="text-muted small">Search Radius:</span>
                {[5, 10, 20, 50].map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`btn btn-sm ${radiusKm === d ? "btn-primary" : "btn-outline-secondary"}`}
                    onClick={() => setRadiusKm(d)}
                  >
                    {d} km
                  </button>
                ))}
              </div>
            </div>

            <div className="card-body p-3">
              {/* DIJKSTRA ROUTE HIGHLIGHT PANEL (STEP 3) */}
              {selectedStation && dijkstraRoute && (
                <div
                  className="alert alert-success border-0 shadow-sm p-3 mb-3 d-flex align-items-center justify-content-between flex-wrap gap-3"
                  style={{ backgroundColor: "#ecfdf5", borderLeft: "5px solid #059669" }}
                >
                  <div className="d-flex align-items-center gap-3">
                    <div
                      className="rounded-circle d-flex align-items-center justify-content-center text-white"
                      style={{ width: "45px", height: "45px", backgroundColor: "#059669" }}
                    >
                      <i className="bi bi-signpost-split fs-4"></i>
                    </div>
                    <div>
                      <h6 className="fw-bold mb-0 text-dark">
                        Shortest Road Route to {selectedStation.name}
                      </h6>
                      <span className="text-muted small">
              Calculated by <strong>Dijkstra's Algorithm</strong> over drivable OpenStreetMap road data
                      </span>
                    </div>
                  </div>

                  <div className="d-flex align-items-center gap-4">
                    <div>
                      <span className="text-muted small d-block">Road Distance</span>
                      <strong className="fs-5 text-dark">🛣️ {dijkstraRoute.distanceKm} km</strong>
                    </div>
                    <div>
                      <span className="text-muted small d-block">Drive Time</span>
                      <strong className="fs-5 text-dark">⏱️ {dijkstraRoute.durationMinutes} mins</strong>
                    </div>
                    <div>
                      <span className="text-muted small d-block">Road Status</span>
                      <span className="badge bg-success">Reachable via Road</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-success fw-bold px-3 py-2"
                      onClick={() => setCurrentStep(4)}
                    >
                      Next: Choose Charger & Slot ➔
                    </button>
                  </div>
                </div>
              )}

              {isRouting && (
                <div className="alert alert-info py-2 d-flex align-items-center gap-2">
                  <span className="spinner-border spinner-border-sm"></span>
                  <span>Executing Dijkstra's algorithm over road graph intersections...</span>
                </div>
              )}

              {routingError && (
                <div className="alert alert-warning py-2 small d-flex align-items-center justify-content-between flex-wrap gap-2">
                  <span>⚠️ {routingError}</span>
                  {selectedStation && !isRouting && (
                    <button type="button" className="btn btn-sm btn-outline-dark" onClick={() => setCurrentStep(4)}>
                      Continue without route guidance
                    </button>
                  )}
                </div>
              )}

              {/* Leaflet Map Reused Component */}
              <div style={{ height: "480px", width: "100%", borderRadius: "8px", overflow: "hidden" }}>
                <StationMap
                  stationsData={compatibleStations}
                  userLocation={userLocation}
                  radiusKm={radiusKm}
                  onRadiusChange={setRadiusKm}
                  onStationSelect={handleSelectStation}
                  selectedStationId={selectedStation?.id}
                  routeData={dijkstraRoute}
                />
              </div>

              {/* Station List Selector */}
              <div className="mt-3">
                <h6 className="fw-bold text-dark mb-2">
                  Compatible Stations within {radiusKm} km
                  <span className="text-muted fw-normal ms-2 small">({compatibleStations.length} found)</span>
                </h6>
                <div style={{ maxHeight: "340px", overflowY: "auto" }}>
                  {compatibleStations.length === 0 && (
                    <div className="text-muted small py-3 text-center">
                      No compatible stations found within {radiusKm} km. Try expanding the radius.
                    </div>
                  )}
                  {compatibleStations.map((st) => {
                    const isSelected = selectedStation?.id === st.id;
                    const price = st.price ?? st.tariff_per_kwh ?? "N/A";
                    const avail = st.availableChargers ?? 0;
                    const total = st.totalChargers ?? 0;
                    const load = st.loadPercent ?? (total > 0 ? Math.round(((total - avail) / total) * 100) : 0);
                    const queueLen = st.queueLength ?? 0;
                    const connTypes = st.connectorTypes || [];
                    const currTypes = st.currentTypes || [];
                    const statusStr = String(st.status || "OPERATIONAL").toUpperCase();
                    const isOperational = statusStr === "OPERATIONAL" || statusStr === "AVAILABLE";
                    const dist = st._distKm;

                    // Availability badge
                    let availBadge = "bg-success";
                    let availLabel = "Available";
                    if (avail === 0) { availBadge = "bg-danger"; availLabel = "Full"; }
                    else if (avail < total) { availBadge = "bg-warning text-dark"; availLabel = "Partial"; }

                    return (
                      <div
                        key={st.id}
                        className={`card mb-2 border-2 ${isSelected ? "border-primary shadow" : "border-light"}`}
                        style={{ cursor: "pointer", borderRadius: "10px", transition: "all 0.15s" }}
                        onClick={() => handleSelectStation(st)}
                      >
                        <div className={`card-body py-2 px-3 ${isSelected ? "bg-primary-subtle" : "bg-white"}`}
                          style={{ borderRadius: "10px" }}>
                          {/* Row 1: Name + status badges + distance */}
                          <div className="d-flex align-items-center justify-content-between flex-wrap gap-1 mb-1">
                            <div className="d-flex align-items-center flex-wrap gap-1">
                              <strong className={isSelected ? "text-primary" : "text-dark"}>{st.name}</strong>
                              <span className={`badge small ${isOperational ? "bg-success" : "bg-warning text-dark"}`}
                                style={{ fontSize: "0.72rem" }}>
                                {st.status || "Operational"}
                              </span>
                              <span className={`badge small ${availBadge}`} style={{ fontSize: "0.72rem" }}>
                                {availLabel}
                              </span>
                            </div>
                            <div className="d-flex align-items-center gap-2">
                              {dist != null && (
                                <span className="badge bg-primary rounded-pill px-2 py-1">
                                  {dist.toFixed(1)} km
                                </span>
                              )}
                              <button
                                type="button"
                                className={`btn btn-sm ${isSelected ? "btn-primary" : "btn-outline-primary"}`}
                                onClick={(e) => { e.stopPropagation(); handleSelectStation(st); }}
                              >
                                {isSelected ? <><i className="bi bi-check2 me-1"></i>Selected</> : "Select"}
                              </button>
                            </div>
                          </div>

                          {/* Row 2: Address */}
                          <small className="text-muted d-block mb-1">
                            <i className="bi bi-geo-alt me-1"></i>{st.address}
                          </small>

                          {/* Row 3: Stats */}
                          <div className="d-flex gap-3 flex-wrap small text-muted mb-1">
                            <span>
                              <i className="bi bi-lightning-charge me-1 text-warning"></i>
                              <strong>{avail}</strong>/{total} chargers free
                            </span>
                            <span>
                              <i className="bi bi-currency-rupee me-1 text-success"></i>
                              {price !== "N/A" ? `₹${price}/kWh` : "N/A"}
                            </span>
                            {queueLen > 0 && (
                              <span>
                                <i className="bi bi-people me-1 text-info"></i>
                                {queueLen} in queue
                              </span>
                            )}
                            <span>
                              <i className="bi bi-bar-chart me-1"></i>
                              Load: {load}%
                            </span>
                          </div>

                          {/* Row 4: Load bar */}
                          {total > 0 && (
                            <div className="mb-2" style={{ height: "4px", backgroundColor: "#e9ecef", borderRadius: "2px" }}>
                              <div
                                style={{
                                  height: "100%",
                                  width: `${Math.min(load, 100)}%`,
                                  backgroundColor: load >= 80 ? "#dc3545" : load >= 50 ? "#ffc107" : "#198754",
                                  borderRadius: "2px",
                                  transition: "width 0.3s"
                                }}
                              />
                            </div>
                          )}

                          {/* Row 5: Connector type badges */}
                          {connTypes.length > 0 && (
                            <div className="d-flex flex-wrap gap-1">
                              {connTypes.map((code) => {
                                const isDC = currTypes.includes("DC") ||
                                  ["CCS2","CHADEMO","BHARAT_DC001","LEV_DC"].includes(code);
                                return (
                                  <span
                                    key={code}
                                    className={`badge small ${isDC ? "bg-danger" : "bg-info text-dark"}`}
                                    style={{ fontSize: "0.70rem" }}
                                  >
                                    {isDC ? "⚡DC" : "〜AC"} {code}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* STEP 4: CHARGER AND SLOT SELECTION */}
        {currentStep >= 4 && selectedStation && (
          <div className="card shadow-sm border-0 mb-4" style={{ borderRadius: "12px" }}>
            <div className="card-header bg-white py-3 border-bottom d-flex align-items-center justify-content-between">
              <h5 className="mb-0 fw-bold d-flex align-items-center gap-2">
                <span className="badge bg-primary rounded-circle px-2">4</span>
                Select Charger Bay & Time Slot at {selectedStation.name}
              </h5>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={() => setCurrentStep(2)}
              >
                Change Station
              </button>
            </div>

            <div className="card-body p-4">
              {/* Charger Selection */}
              <h6 className="fw-bold text-dark mb-3">
                1. Select Operational Charger (Compatible with {selectedVehicle?.registration_no})
              </h6>

              {loadingChargers ? (
                <div className="text-muted py-2">
                  <span className="spinner-border spinner-border-sm me-2"></span> Loading chargers...
                </div>
              ) : chargers.length === 0 ? (
                <div className="alert alert-warning">
                  No operational chargers with compatible connector types found at this station for your vehicle.
                </div>
              ) : (
                <div className="row g-3 mb-4">
                  {chargers.map((ch) => {
                    const isSelected = selectedCharger?.id === ch.id;
                    return (
                      <div className="col-md-4 col-sm-6" key={ch.id}>
                        <div
                          className={`card p-3 border-2 h-100 ${
                            isSelected ? "border-success bg-success-subtle shadow-sm" : "border-light bg-light"
                          }`}
                          style={{ cursor: "pointer", borderRadius: "10px" }}
                          onClick={() => {
                            setSelectedCharger(ch);
                            setSelectedSlot(null);
                          }}
                        >
                          <div className="d-flex justify-content-between align-items-center mb-1">
                            <strong className="fs-5 text-dark">Bay {ch.label}</strong>
                            <span className="badge bg-success">{ch.status}</span>
                          </div>
                          <div className="text-muted small">
                            <strong>Connector:</strong> {ch.connector_code} ({ch.current_type || "Fast"})
                          </div>
                          <div className="text-muted small">
                            <strong>Power:</strong> {ch.power_kw} kW Fast Charging
                          </div>
                          <div className="text-muted small">
                            <strong>Tariff:</strong> ₹{ch.tariff_per_kwh}/kWh
                          </div>
                          {isSelected && (
                            <div className="mt-2 text-success fw-bold small text-end">
                              ✓ Selected Charger
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Date Selection */}
              {selectedCharger && (
                <>
                  <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mb-3 pt-3 border-top">
                    <h6 className="fw-bold text-dark mb-0">2. Select Reservation Date & Time Slot</h6>
                    <div className="d-flex align-items-center gap-2">
                      <label htmlFor="slotDate" className="small fw-semibold text-muted">
                        Date:
                      </label>
                      <input
                        type="date"
                        id="slotDate"
                        min={new Date().toISOString().split("T")[0]}
                        value={selectedDate}
                        onChange={(e) => setSelectedDate(e.target.value)}
                        className="form-control form-control-sm"
                        style={{ width: "160px" }}
                      />
                    </div>
                  </div>

                  {/* Slot Visual State Legend */}
                  <div className="d-flex align-items-center gap-3 mb-3 flex-wrap small text-muted">
                    <span className="d-flex align-items-center gap-1">
                      <span style={{ width: 14, height: 14, backgroundColor: "#f3f4f6", border: "1px solid #d1d5db", borderRadius: 3 }}></span>
                      Available (Light Grey)
                    </span>
                    <span className="d-flex align-items-center gap-1">
                      <span style={{ width: 14, height: 14, backgroundColor: "#374151", borderRadius: 3 }}></span>
                      Occupied (Dark Grey)
                    </span>
                    <span className="d-flex align-items-center gap-1">
                      <span style={{ width: 14, height: 14, backgroundColor: "#059669", borderRadius: 3 }}></span>
                      Selected (Emerald Green)
                    </span>
                    <span className="d-flex align-items-center gap-1">
                      <span style={{ width: 14, height: 14, backgroundColor: "#e5e7eb", borderRadius: 3 }}></span>
                      Disabled (Muted Grey)
                    </span>
                  </div>

                  {/* Slots Grid */}
                  {loadingSlots ? (
                    <div className="text-muted py-3 text-center">
                      <span className="spinner-border spinner-border-sm me-2"></span> Checking slot availability in PostgreSQL...
                    </div>
                  ) : slots.length === 0 ? (
                    <div className="text-muted py-3">No slots found for this date.</div>
                  ) : (
                    <div className="row g-2 mb-4">
                      {slots.map((s) => {
                        const isSelected = selectedSlot?.slotId === s.slotId;

                        // Visual state classes
                        let btnStyle = {
                          backgroundColor: "#f3f4f6",
                          color: "#1f2937",
                          border: "1px solid #d1d5db"
                        };

                        if (isSelected) {
                          btnStyle = {
                            backgroundColor: "#059669",
                            color: "#ffffff",
                            border: "2px solid #047857",
                            boxShadow: "0 0 0 3px rgba(5, 150, 105, 0.25)"
                          };
                        } else if (s.isOccupied) {
                          btnStyle = {
                            backgroundColor: "#374151",
                            color: "#9ca3af",
                            border: "1px solid #4b5563",
                            cursor: "not-allowed"
                          };
                        } else if (s.isPast) {
                          btnStyle = {
                            backgroundColor: "#e5e7eb",
                            color: "#9ca3af",
                            border: "1px solid #e5e7eb",
                            cursor: "not-allowed"
                          };
                        }

                        return (
                          <div className="col-lg-2 col-md-3 col-sm-4 col-6" key={s.slotId}>
                            <button
                              type="button"
                              className="btn w-100 py-2 text-center transition-all fw-semibold"
                              style={{ ...btnStyle, borderRadius: "8px" }}
                              disabled={s.isOccupied || s.isPast}
                              onClick={() => setSelectedSlot(s)}
                            >
                              <div style={{ fontSize: "0.95rem" }}>
                                {s.startTimeStr} - {s.endTimeStr}
                              </div>
                              <div style={{ fontSize: "0.72rem", opacity: 0.85 }}>
                                {s.isOccupied ? "Occupied" : s.isPast ? "Past" : isSelected ? "Selected" : "Available"}
                              </div>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Proceed to Booking Details Button */}
                  {selectedSlot && currentStep === 4 && (
                    <div className="text-end pt-3 border-top">
                      <button
                        type="button"
                        className="btn btn-primary px-4 py-2 fw-semibold"
                        onClick={() => setCurrentStep(5)}
                      >
                        Next: Review Booking Details ➔
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* STEP 5: BOOKING DETAILS & CONFIRMATION */}
        {currentStep === 5 && (
          <div className="card shadow-sm border-0 mb-4" style={{ borderRadius: "12px" }}>
            <div className="card-header bg-white py-3 border-bottom d-flex align-items-center justify-content-between">
              <h5 className="mb-0 fw-bold d-flex align-items-center gap-2">
                <span className="badge bg-primary rounded-circle px-2">5</span> Review & Confirm Booking
              </h5>
              {!confirmedBooking && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={() => setCurrentStep(4)}
                >
                  Edit Slot
                </button>
              )}
            </div>

            <div className="card-body p-4">
              {confirmedBooking ? (
                /* CONFIRMED BOOKING SUCCESS VOUCHER */
                <div className="p-4 rounded-3 text-center" style={{ backgroundColor: "#ecfdf5", border: "2px dashed #059669" }}>
                  <div
                    className="rounded-circle d-flex align-items-center justify-content-center text-white mx-auto mb-3"
                    style={{ width: "65px", height: "65px", backgroundColor: "#059669" }}
                  >
                    <i className="bi bi-check-lg fs-1"></i>
                  </div>
                  <h3 className="fw-bold text-dark mb-1">
                    {confirmedBooking.paymentStatus === "PAID" || confirmedBooking.payment
                      ? "Booking & Payment Confirmed!"
                      : "Reservation Confirmed!"}
                  </h3>
                  <p className="text-muted mb-3">
                    {confirmedBooking.paymentStatus === "PAID" || confirmedBooking.payment
                      ? "Your payment was verified and your charging bay is secured in PostgreSQL."
                      : "Your charging slot has been atomically locked and reserved in PostgreSQL."}
                  </p>

                  {dijkstraRoute?.coordinates?.length > 1 && selectedStation && (
                    <div className="text-start bg-white rounded-3 shadow-sm p-3 mb-4">
                      <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
                        <div>
                          <h5 className="fw-bold mb-1">Road route to your charging station</h5>
                          <div className="text-muted small">Dijkstra shortest path on OpenStreetMap road data · © OpenStreetMap contributors</div>
                        </div>
                        <div className="text-end">
                          <strong>{dijkstraRoute.distanceKm} km</strong>
                          <span className="text-muted"> · about {dijkstraRoute.durationMinutes} min</span>
                        </div>
                      </div>
                      <div style={{ height: "500px", width: "100%", borderRadius: "8px", overflow: "hidden" }}>
                        <StationMap
                          stationsData={[selectedStation]}
                          userLocation={userLocation}
                          radiusKm={radiusKm}
                          selectedStationId={selectedStation.id}
                          routeData={dijkstraRoute}
                        />
                      </div>
                      {dijkstraRoute.roads?.length > 0 && (
                        <details className="mt-3">
                          <summary className="fw-semibold">Road segments</summary>
                          <ol className="small text-muted mt-2 mb-0">
                            {dijkstraRoute.roads.slice(0, 12).map((road, index) => (
                              <li key={`${road.name}-${index}`}>{road.name} · {road.distanceKm} km</li>
                            ))}
                          </ol>
                        </details>
                      )}
                    </div>
                  )}
                  {routingError && <div className="alert alert-warning small">{routingError}</div>}
                  <div className="alert alert-info py-2 small">Live location: {tracking ? "tracking enabled" : "waiting for route/location"}. Route recalculates when you move off the road path. Battery and charger readings below are simulated estimates only.</div>
                  {!dijkstraRoute && selectedStation && userLocation && !isRouting && (
                    <button type="button" className="btn btn-outline-success mb-3" onClick={retrySelectedStationRoute}>
                      Retry Dijkstra road route
                    </button>
                  )}
                  {isRouting && <div className="text-muted small mb-3">Calculating your OSM road route…</div>}

                  <div className="bg-white p-3 rounded shadow-sm d-inline-block text-start mb-4" style={{ minWidth: "340px" }}>
                    <div className="d-flex justify-content-between border-bottom pb-2 mb-2">
                      <span className="text-muted small">Booking Code:</span>
                      <strong className="text-primary font-monospace fs-5">{confirmedBooking.booking_code}</strong>
                    </div>
                    <div className="d-flex justify-content-between border-bottom pb-2 mb-2">
                      <span className="text-muted small">Vehicle:</span>
                      <strong>{confirmedBooking.vehicleRegNo}</strong>
                    </div>
                    <div className="d-flex justify-content-between border-bottom pb-2 mb-2">
                      <span className="text-muted small">Station:</span>
                      <strong>{confirmedBooking.stationName}</strong>
                    </div>
                    <div className="d-flex justify-content-between border-bottom pb-2 mb-2">
                      <span className="text-muted small">Charger Bay:</span>
                      <strong>Bay {confirmedBooking.chargerLabel} ({confirmedBooking.powerKw} kW)</strong>
                    </div>
                    <div className="d-flex justify-content-between border-bottom pb-2 mb-2">
                      <span className="text-muted small">Time Slot:</span>
                      <strong>
                        {new Date(confirmedBooking.slot_start).toLocaleDateString()} ·{" "}
                        {new Date(confirmedBooking.slot_start).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} -{" "}
                        {new Date(confirmedBooking.slot_end).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </strong>
                    </div>
                    <div className="d-flex justify-content-between border-bottom pb-2 mb-2">
                      <span className="text-muted small">Status:</span>
                      <span className="badge bg-success">CONFIRMED</span>
                    </div>
                    <div className="d-flex justify-content-between">
                      <span className="text-muted small">Payment:</span>
                      {confirmedBooking.paymentStatus === "PAID" || confirmedBooking.payment ? (
                        <span className="badge text-white" style={{ backgroundColor: "#059669" }}>
                          PAID ({confirmedBooking.payment?.paymentMethod || "ONLINE"})
                        </span>
                      ) : (
                        <span className="badge bg-warning text-dark">PENDING</span>
                      )}
                    </div>
                    {(confirmedBooking.payment?.transactionId || location.state?.transactionId) && (
                      <div className="d-flex justify-content-between border-top pt-2 mt-2">
                        <span className="text-muted small">Txn ID:</span>
                        <code className="text-dark small font-monospace">
                          {confirmedBooking.payment?.transactionId || location.state?.transactionId}
                        </code>
                      </div>
                    )}
                  </div>

                  {!activeDemoSession && !receipt && confirmedBooking.stationId && confirmedBooking.chargerId && (
                    <div className="bg-white border rounded-3 p-3 mb-4 mx-auto" style={{ maxWidth: 560 }}>
                      <h5 className="fw-bold">Demo charger check-in</h5>
                      <p className="small text-muted">Scan this reservation-specific code at the reserved charger. The backend checks the reservation owner, station, charger, and check-in window.</p>
                      {demoQr && <img src={demoQr} alt="QR check-in code identifying reserved station and charger" width="180" height="180" className="mb-2" />}
                      <div className="small">Station {confirmedBooking.stationId} · Charger {confirmedBooking.chargerId} (Bay {confirmedBooking.chargerLabel})</div>
                      <div><button type="button" className="btn btn-outline-primary btn-sm mt-2" onClick={scanDemoQr}>Scan station QR with camera</button></div>
                      <video ref={scanVideoRef} className={scanStreamRef.current ? "d-block mt-2 rounded" : "d-none"} style={{ maxWidth: 260 }} muted playsInline />
                      {cameraMessage && <div className="small text-muted mt-2">{cameraMessage}</div>}
                      <label className="form-label small mt-2" htmlFor="demo-code">Manual demo-code fallback</label>
                      <textarea id="demo-code" className="form-control font-monospace small" rows="2" value={demoCode} onChange={(event) => setDemoCode(event.target.value)} />
                      {checkinError && <div className="text-danger small mt-2">{checkinError}</div>}
                      <button type="button" className="btn btn-primary mt-2" onClick={() => checkInDemo()}>Verify code and check in</button>
                    </div>
                  )}

                  {activeDemoSession && (
                    <div className="bg-white border rounded-3 p-4 mb-4 mx-auto text-start" style={{ maxWidth: 650 }}>
                      <h5 className="fw-bold text-success">Demo charging session active</h5>
                      <p className="small text-muted">All battery and charger readings are simulated/estimated. No vehicle or charger hardware is connected.</p>
                      <div className="row g-3">
                        <div className="col-6"><span className="small text-muted">Estimated battery</span><div className="fs-4 fw-bold">{demoReading.battery}%</div></div>
                        <div className="col-6"><span className="small text-muted">Simulated charging power</span><div className="fs-4 fw-bold">{demoReading.power} kW</div></div>
                        <div className="col-6"><span className="small text-muted">Estimated energy delivered</span><div className="fs-5 fw-semibold">{demoReading.energy} kWh</div></div>
                        <div className="col-6"><span className="small text-muted">Elapsed time</span><div className="fs-5 fw-semibold">{Math.floor(demoReading.elapsed / 60)}m {demoReading.elapsed % 60}s</div></div>
                        <div className="col-12"><span className="small text-muted">Running estimated cost</span><div className="fs-4 fw-bold text-success">₹{(demoReading.energy * Number(confirmedBooking.tariff || selectedCharger?.tariff_per_kwh || 0)).toFixed(2)}</div></div>
                      </div>
                      {checkinError && <div className="text-danger small">{checkinError}</div>}
                      <button type="button" className="btn btn-outline-danger mt-3" onClick={() => stopDemoCharging("USER_STOP")}>Stop charging</button>
                    </div>
                  )}
                  {receipt && (
                    <div className="bg-white border border-success rounded-3 p-4 mb-4 mx-auto text-start" style={{ maxWidth: 560 }}>
                      <h5 className="fw-bold text-success">Demo charging receipt</h5>
                      <p className="small text-muted">Estimated session readings · simulated demo</p>
                      <div>Station: {receipt.stationName} · Bay {receipt.chargerLabel}</div>
                      <div>Energy: {Number(receipt.energyKwh).toFixed(3)} kWh × ₹{receipt.tariff}/kWh</div>
                      <div>Elapsed: {Math.floor(receipt.elapsedSeconds / 60)}m {receipt.elapsedSeconds % 60}s</div>
                      <div className="fs-4 fw-bold mt-2">Total: ₹{Number(receipt.finalCost).toFixed(2)}</div>
                    </div>
                  )}

                  {/* PROCEED TO PAYMENT CTA IF PENDING */}
                  {confirmedBooking.paymentStatus !== "PAID" && !confirmedBooking.payment && (
                    <div className="mb-4">
                      <Link
                        to={`/payment/${confirmedBooking.reservation_id}`}
                        className="btn btn-success btn-lg px-5 py-3 fw-bold shadow-sm"
                        style={{ backgroundColor: "#059669" }}
                      >
                        ⚡ Proceed to Complete Payment
                      </Link>
                      <div className="text-muted small mt-2">
                        Complete payment to secure your charging session receipt and notifications.
                      </div>
                    </div>
                  )}

                  <div className="d-flex justify-content-center gap-3">
                    <Link to="/my-bookings" className="btn btn-primary px-4 fw-semibold">
                      View in Your Bookings
                    </Link>
                    <button
                      type="button"
                      className="btn btn-outline-secondary px-3"
                      onClick={() => {
                        setSelectedStation(null);
                        setSelectedCharger(null);
                        setSelectedSlot(null);
                        setConfirmedBooking(null);
                        setCurrentStep(2);
                      }}
                    >
                      Book Another Station
                    </button>
                  </div>
                </div>
              ) : (
                /* PRE-BOOKING SUMMARY */
                <div>
                  {bookingError && (
                    <div className="alert alert-danger mb-4">
                      <strong>Booking failed:</strong> {bookingError}
                    </div>
                  )}

                  <div className="row g-4 mb-4">
                    <div className="col-md-6">
                      <div className="p-3 bg-light rounded h-100">
                        <h6 className="fw-bold text-dark border-bottom pb-2 mb-3">Vehicle & Station Details</h6>
                        <div className="mb-2">
                          <span className="text-muted small d-block">Selected Vehicle:</span>
                          <strong>{selectedVehicle.registration_no}</strong> ({selectedVehicle.category_code})
                        </div>
                        <div className="mb-2">
                          <span className="text-muted small d-block">Selected Station:</span>
                          <strong>{selectedStation.name}</strong>
                          <div className="text-muted small">{selectedStation.address}</div>
                        </div>
                        {dijkstraRoute && (
                          <div className="mb-2">
                            <span className="text-muted small d-block">Dijkstra Road Distance:</span>
                            <strong>{dijkstraRoute.distanceKm} km</strong> (~{dijkstraRoute.durationMinutes} mins drive)
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="col-md-6">
                      <div className="p-3 bg-light rounded h-100">
                        <h6 className="fw-bold text-dark border-bottom pb-2 mb-3">Charger & Tariff Details</h6>
                        <div className="mb-2">
                          <span className="text-muted small d-block">Charger Bay:</span>
                          <strong>Bay {selectedCharger.label}</strong> ({selectedCharger.power_kw} kW Fast Charger)
                        </div>
                        <div className="mb-2">
                          <span className="text-muted small d-block">Connector Standard:</span>
                          <span className="badge bg-primary me-1">{selectedCharger.connector_code}</span>
                          <span className="badge bg-secondary">{selectedCharger.current_type || "DC"}</span>
                        </div>
                        <div className="mb-2">
                          <span className="text-muted small d-block">Reserved Slot:</span>
                          <strong>
                            {selectedDate} · {selectedSlot.startTimeStr} to {selectedSlot.endTimeStr}
                          </strong>
                        </div>
                        <div className="mb-2">
                          <span className="text-muted small d-block">Applicable Tariff:</span>
                          <strong>₹{selectedCharger.tariff_per_kwh}/kWh</strong>
                        </div>
                        <div className="pt-2 border-top">
                          <span className="text-muted small d-block">Estimated Session Cost:</span>
                          <strong className="fs-5 text-success">~ ₹{selectedSlot.estimatedCost}</strong>
                          <span className="text-muted small d-block" style={{ fontSize: "0.75rem" }}>
                            (Estimated for 45-min fast charging session; actual charged on metered kWh consumption)
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="alert alert-info py-2 small d-flex align-items-center gap-2">
                    <i className="bi bi-shield-check fs-5 text-primary"></i>
                    <span>
                      Slot will be atomically verified and locked in PostgreSQL with overlap prevention before confirmation.
                    </span>
                  </div>

                  <div className="d-flex justify-content-between align-items-center pt-3 border-top">
                    <button
                      type="button"
                      className="btn btn-outline-secondary"
                      onClick={() => setCurrentStep(4)}
                    >
                      ← Back to Slot Selection
                    </button>
                    <button
                      type="button"
                      className="btn btn-success btn-lg px-4 fw-bold"
                      disabled={isSubmittingBooking}
                      onClick={handleConfirmBooking}
                    >
                      {isSubmittingBooking ? (
                        <>
                          <span className="spinner-border spinner-border-sm me-2"></span>
                          Locking & Reserving Slot...
                        </>
                      ) : (
                        <>⚡ Confirm Reservation</>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
