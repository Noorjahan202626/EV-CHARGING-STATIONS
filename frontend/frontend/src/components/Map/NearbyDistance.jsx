// src/components/Map/NearbyDistance.jsx
import { useEffect, useMemo, useState } from "react";
import { haversineKm, fmtDistance } from "./mapUtils";

/**
 * Props
 *  - stations: array of station objects coming from /api/stations
 *  - userLocation: [lat, lng]
 *  - radiusKm: number – maximum radius the user wants to see
 */

// Set to false once everything works
const DEBUG = true;
const PAGE_SIZE = 50;

// Try every common field name and return [lat, lng] or null if invalid
function getStationPosition(s) {
  let lat = Number(
    s.latitude ?? s.lat ?? s.position?.[0] ?? s.location?.lat ?? s.location?.latitude
  );
  let lng = Number(
    s.longitude ?? s.lng ?? s.lon ?? s.position?.[1] ?? s.location?.lng ?? s.location?.longitude
  );

  // If those did not yield valid numbers, fall back to a GeoJSON-style coordinates array [lng, lat]
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    const coords = s.coordinates ?? s.location?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      lng = Number(coords[0]);
      lat = Number(coords[1]);
    }
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return [lat, lng];
}

// Accept [lat, lng] or { lat, lng } / { latitude, longitude }
function normalizeLocation(loc) {
  if (!loc) return null;
  if (Array.isArray(loc)) {
    const lat = Number(loc[0]);
    const lng = Number(loc[1]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
  }
  const lat = Number(loc.lat ?? loc.latitude);
  const lng = Number(loc.lng ?? loc.lon ?? loc.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
}

export default function NearbyDistance({ stations, userLocation, radiusKm, onStationSelect, selectedStationId, prioritizeCompatibility = false }) {
  const [displayLimit, setDisplayLimit] = useState(PAGE_SIZE);
  const [sortBy, setSortBy] = useState("distance"); // distance | available | wait | load

  // Reset pagination when radius or stations list changes
  useEffect(() => {
    setDisplayLimit(PAGE_SIZE);
  }, [radiusKm, stations]);

  // -----------------------------------------------------------------
  // Compute the filtered list + distance + sort (memoised)
  // -----------------------------------------------------------------
  const nearby = useMemo(() => {
    const origin = normalizeLocation(userLocation);
    const radius = Number(radiusKm);

    if (!Array.isArray(stations) || !stations.length) {
      if (DEBUG) console.warn("Skipping: missing stations or invalid userLocation", { stations, origin });
      return [];
    }

    if (!origin) return stations.map((station) => ({ ...station, _pos: getStationPosition(station), _distKm: null }));

    const all = stations.map((s) => {
      const pos = getStationPosition(s);
      const dist = pos ? haversineKm(origin, pos) : NaN;
      return { ...s, _pos: pos, _distKm: dist };
    });

    return all
      .filter((s) => s._pos && s._distKm <= radius) // valid coords + inside radius
      .sort((a, b) => {
        if (prioritizeCompatibility && a.vehicleCompatible !== b.vehicleCompatible) return a.vehicleCompatible ? -1 : 1;
        if (prioritizeCompatibility) return a._distKm - b._distKm;
        if (sortBy === "available") {
          const diff = (Number(b.availableChargers) || 0) - (Number(a.availableChargers) || 0);
          return diff !== 0 ? diff : a._distKm - b._distKm;
        }
        if (sortBy === "wait") {
          const diff = (Number(a.queueLength) || 0) - (Number(b.queueLength) || 0);
          return diff !== 0 ? diff : a._distKm - b._distKm;
        }
        if (sortBy === "load") {
          const diff = (Number(a.loadPercent) || 0) - (Number(b.loadPercent) || 0);
          return diff !== 0 ? diff : a._distKm - b._distKm;
        }
        return a._distKm - b._distKm;
      });
  }, [stations, userLocation, radiusKm, sortBy, prioritizeCompatibility]);

  // Track co-located stations sharing coordinates
  const { uniqueLocationsCount, coLocatedKeys } = useMemo(() => {
    const locCounts = new Map();
    for (const st of nearby) {
      if (st._pos) {
        const key = `${st._pos[0].toFixed(6)}_${st._pos[1].toFixed(6)}`;
        locCounts.set(key, (locCounts.get(key) || 0) + 1);
      }
    }
    const sharedKeys = new Set();
    for (const [key, count] of locCounts.entries()) {
      if (count > 1) sharedKeys.add(key);
    }
    return {
      uniqueLocationsCount: locCounts.size,
      coLocatedKeys: sharedKeys,
    };
  }, [nearby]);

  const hasSharedLocations = uniqueLocationsCount < nearby.length;
  const visibleStations = nearby.slice(0, displayLimit);

  // -----------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------
  return (
    <div className="card shadow-sm border-0 mt-3" style={{ borderRadius: "10px", overflow: "hidden" }}>
      <div className="card-header bg-white py-3 border-bottom d-flex justify-content-between align-items-center flex-wrap gap-2">
        <h5 className="mb-0 fw-bold text-dark" style={{ fontSize: "1.05rem" }}>
          {normalizeLocation(userLocation) ? `Nearby Stations within ${fmtDistance(Number(radiusKm) || 0)}` : "Stations · location unavailable"}
          <span className="text-muted fw-normal ms-2 small">
            ({normalizeLocation(userLocation) ? `${nearby.length} total` : `${nearby.length} stations · distances unavailable`})
          </span>
        </h5>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          <label htmlFor="stationSortSelect" className="small text-muted mb-0">Sort by:</label>
          <select
            id="stationSortSelect"
            className="form-select form-select-sm"
            style={{ width: "auto" }}
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
          >
            <option value="distance">Nearest Station</option>
            <option value="available">Most Available Chargers</option>
            <option value="wait">Shortest Waiting Time</option>
            <option value="load">Lowest Load</option>
          </select>
          {nearby.length > displayLimit && (
            <span className="badge bg-secondary">
              Showing top {visibleStations.length} of {nearby.length}
            </span>
          )}
        </div>
      </div>

      {hasSharedLocations && (
        <div className="alert alert-info py-2 px-3 m-3 mb-0 small d-flex align-items-center gap-2">
          <span>
            ℹ️ <strong>Marker sync notice:</strong> {nearby.length} stations found across{" "}
            <strong>{uniqueLocationsCount} distinct physical locations</strong>. Stations sharing the same address/coordinates have distinct markers placed side-by-side on the map.
          </span>
        </div>
      )}

      <ul className="list-group list-group-flush">
          {!normalizeLocation(userLocation) && nearby.length === 0 ? (
          <li className="list-group-item text-muted py-4 text-center">
            <div className="spinner-border spinner-border-sm text-primary me-2" role="status"></div>
            Waiting for your location... Please enable location permissions in your browser.
          </li>
        ) : nearby.length === 0 ? (
          <li className="list-group-item text-muted py-4 text-center">
            No stations found within {fmtDistance(Number(radiusKm) || 0)}. Try increasing your search distance.
          </li>
        ) : (
          visibleStations.map((st, i) => {
          const isCoLocated =
            st._pos && coLocatedKeys.has(`${st._pos[0].toFixed(6)}_${st._pos[1].toFixed(6)}`);
          const price = st.price ?? st.tariff_per_kwh ?? "N/A";
          return (
            <li
              key={st.id ?? `${st.name}-${i}`}
              className="list-group-item d-flex justify-content-between align-items-start py-3"
            >
              <div>
                <div className="d-flex align-items-center flex-wrap gap-1">
                  <strong className="text-dark">{st.name}</strong>
                  {typeof st.vehicleCompatible === "boolean" && (
                    <span className={`badge small ${st.vehicleCompatible ? "bg-success" : "bg-secondary"}`}>
                      {st.vehicleCompatibilityReason}
                    </span>
                  )}
                  {isCoLocated && (
                    <span className="badge bg-light text-secondary border small">
                      Shared site
                    </span>
                  )}
                  {st.status && (
                    <span
                      className={`badge small ms-1 ${
                        String(st.status).toUpperCase() === "OPERATIONAL" || String(st.status).toUpperCase() === "AVAILABLE"
                          ? "bg-success"
                          : "bg-warning text-dark"
                      }`}
                      style={{ fontSize: "0.75rem" }}
                    >
                      {st.status}
                    </span>
                  )}
                </div>
                <small className="text-muted d-block mt-1">{st.address}</small>
                <div className="text-muted small mt-1 d-flex gap-3 flex-wrap">
                  <span>
                    <strong>Tariff:</strong> {price !== "N/A" ? `₹${price}/kWh` : "N/A"}
                  </span>
                  <span>
                    <strong>Chargers:</strong> {st.availableChargers ?? 0} / {st.totalChargers ?? 0} free
                  </span>
                </div>
                {onStationSelect && (
                  <div className="mt-2">
                    <button
                      type="button"
                      className={`btn btn-sm ${selectedStationId === (st.id ?? st._id) ? "btn-success" : "btn-outline-primary"}`}
                      onClick={() => onStationSelect(st)}
                    >
                      {selectedStationId === (st.id ?? st._id) ? "✓ Station Selected" : "⚡ Select Station for Booking"}
                    </button>
                  </div>
                )}
              </div>
              <span className="badge bg-primary rounded-pill px-3 py-2">
                {Number.isFinite(st._distKm) ? fmtDistance(st._distKm) : "Distance unavailable"}
              </span>
            </li>
          );
        })
      )}
      </ul>

      {nearby.length > displayLimit && (
        <div className="p-3 text-center bg-light border-top">
          <button
            type="button"
            className="btn btn-sm btn-outline-primary px-4"
            onClick={() => setDisplayLimit((prev) => prev + PAGE_SIZE)}
          >
            Show more ({nearby.length - displayLimit} remaining)
          </button>
        </div>
      )}
    </div>
  );
}
