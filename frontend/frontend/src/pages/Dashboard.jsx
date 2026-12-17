import { useEffect, useMemo, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import StationMap from "../components/Map/StationMap";
import NearbyDistance from "../components/Map/NearbyDistance.jsx";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";
import { getValidAuthSession } from "../utils/authSession.js";
import { rankStationsByCompatibilityAndDistance } from "../utils/stationRanking.js";

// Pulls the station array out of whatever shape the API returns
const extractStations = (d) => {
  if (Array.isArray(d)) return d;
  if (!d || typeof d !== "object") return [];
  return d.stations || d.data || d.results || [];
};

export default function Dashboard() {
  const navigate = useNavigate();
  const { isAuthenticated, token } = getValidAuthSession();

  const [checkCompatibility, setCheckCompatibility] = useState(false);
  const [vehicles, setVehicles] = useState([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState("");
  const [vehiclesError, setVehiclesError] = useState(null);
  const [loadingVehicles, setLoadingVehicles] = useState(false);
  const [stations, setStations] = useState([]);
  const [stationsError, setStationsError] = useState(null);
  const [loadingStations, setLoadingStations] = useState(false);
  const [userLocation, setUserLocation] = useState(null); // [lat, lng] detected from user's GPS
  const [locationLoading, setLocationLoading] = useState(true);
  const [locationError, setLocationError] = useState(null);
  const [radiusKm, setRadiusKm] = useState(5);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    setLoadingVehicles(true);
    fetch("/api/me/vehicles", { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok === false) throw new Error(data.error || `Could not load vehicles (${response.status}).`);
        return Array.isArray(data.vehicles) ? data.vehicles : [];
      })
      .then((list) => {
        setVehicles(list);
        setSelectedVehicleId((current) => list.some((item) => String(item.id) === current) ? current : String(list[0]?.id || ""));
        setVehiclesError(null);
      })
      .catch((error) => {
        if (error.name === "AbortError") return;
        setVehicles([]);
        setVehiclesError(error.message || "Could not load vehicles.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoadingVehicles(false); });
    return () => controller.abort();
  }, [token]);

  const vehicle = useMemo(() => vehicles.find((item) => String(item.id) === selectedVehicleId) || null, [vehicles, selectedVehicleId]);

  // Redirect if not logged in
  useEffect(() => {
    if (!isAuthenticated) navigate("/login");
  }, [isAuthenticated, navigate]);

  // Get the user's location once
  useEffect(() => {
    if (!("geolocation" in navigator)) {
      setLocationError("Geolocation is not supported by your browser. Please use a browser that supports location services.");
      setLocationLoading(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserLocation([pos.coords.latitude, pos.coords.longitude]);
        setLocationLoading(false);
        setLocationError(null);
      },
      (err) => {
        console.warn("Geolocation failed:", err);
        setLocationError("Please enable location access in your browser to view charging stations near your location.");
        setLocationLoading(false);
        setUserLocation(null);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  }, []);

  // Fetch stations filtered by location and radius from backend
  useEffect(() => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const controller = new AbortController();

    setLoadingStations(true);
    const queryParams = new URLSearchParams({ radius: String(radiusKm) });
    if (Array.isArray(userLocation)) {
      queryParams.set("lat", String(userLocation[0]));
      queryParams.set("lng", String(userLocation[1]));
    }

    fetch(`/api/stations?${queryParams.toString()}`, { headers, signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        return r.json();
      })
      .then((d) => {
        const list = extractStations(d);
        setStations(list);
        setStationsError(null);
      })
      .catch((e) => {
        if (e.name === "AbortError") return;
        console.error("Stations fetch failed:", e);
        setStations([]);
        setStationsError(e.message || "Could not load stations");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingStations(false);
      });

    return () => controller.abort();
  }, [userLocation, radiusKm, token]);

  const filteredStations = useMemo(() => {
    return rankStationsByCompatibilityAndDistance(stations, vehicle?.connector_type_ids || [],
      (vehicle?.connector_types || []).map((item) => item.code), checkCompatibility);
  }, [stations, vehicle, checkCompatibility]);
  const canCheckCompatibility = Boolean(vehicle && ((vehicle.connector_type_ids || []).length || (vehicle.connector_types || []).length));

  const handleStationBookingSelect = (station) => {
    navigate("/booking", { state: { selectedStation: station } });
  };

  return (
    <DashboardLayout>
      <div className="container-fluid my-2">
        <div className="d-flex align-items-center justify-content-between mb-3 flex-wrap gap-2">
          <div>
            <h2 className="mb-1 fw-bold text-dark">EV Charging Stations</h2>
            <p className="text-muted mb-0 small">
              Nearby stations are ordered by straight-line distance. Select a station to plan a road route.
            </p>
          </div>
          <div>
            <Link to="/booking" className="btn btn-success fw-bold px-3 py-2 shadow-sm">
              ? Book a Charger
            </Link>
          </div>
        </div>

        {stationsError && (
          <div className="alert alert-danger">Could not load stations: {stationsError}</div>
        )}

        <div className="d-flex flex-column flex-lg-row gap-3" style={{ minHeight: "500px" }}>
          <div className="flex-grow-1" style={{ minWidth: 0 }}>
            <button type="button" className={`btn btn-sm mb-2 ${checkCompatibility ? "btn-success" : "btn-outline-success"}`} disabled={!canCheckCompatibility} onClick={() => setCheckCompatibility((value) => !value)}>{checkCompatibility ? "Compatibility ranking on" : "Check compatibility"}</button>
            {vehicles.length > 1 && <label className="small text-muted ms-2">Vehicle <select className="form-select form-select-sm d-inline-block ms-1" style={{ width: "auto", maxWidth: 220 }} value={selectedVehicleId} onChange={(event) => setSelectedVehicleId(event.target.value)}>{vehicles.map((item) => <option key={item.id} value={item.id}>{item.registration_no}</option>)}</select></label>}
            {loadingVehicles && <span className="small text-muted ms-2">Loading vehicles…</span>}
            {vehiclesError && <span className="small text-danger ms-2">{vehiclesError}</span>}
            {!loadingVehicles && !vehiclesError && !canCheckCompatibility && <span className="small text-muted ms-2">Add a vehicle and connector types in My Vehicles to check compatibility.</span>}
            <div className="map-wrapper" style={{ width: "100%" }}>
              {/* Stations are already filtered above, so `filter` is not passed to the map */}
              <StationMap
                stationsData={filteredStations}
                userLocation={userLocation}
                radiusKm={radiusKm}
                onRadiusChange={setRadiusKm}
                onStationSelect={handleStationBookingSelect}
                prioritizeCompatibility={checkCompatibility}
              />
            </div>
          </div>
        </div>

        <div className="mt-4" style={{ width: "100%" }}>
          {locationError && <div className="alert alert-warning">{locationError}</div>}
          {locationError && <div className="small text-muted mb-2">Showing stations without proximity sorting; straight-line distance is unavailable until location access is enabled.</div>}
          {locationLoading ? (
            <div className="text-muted py-2 d-flex align-items-center">
              <span className="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>
              Detecting your location...
            </div>
          ) : loadingStations ? (
            <div className="text-muted py-2 d-flex align-items-center">
              <span className="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>
              Loading stations near you...
            </div>
          ) : (
            <NearbyDistance
              stations={filteredStations}
              userLocation={userLocation}
              radiusKm={radiusKm}
              onStationSelect={handleStationBookingSelect}
              prioritizeCompatibility={checkCompatibility}
            />
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
