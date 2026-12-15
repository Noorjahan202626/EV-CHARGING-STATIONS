import React, { useEffect, useMemo, useState } from "react";
import "./CompatibilityFilter.css";

// Fallback connector list matching actual PostgreSQL connector_types catalog
const CONNECTOR_TYPES = [
  { id: 1, code: "CCS2", description: "CCS 2 (DC Fast)", current_type: "DC" },
  { id: 2, code: "CHADEMO", description: "CHAdeMO (DC Fast)", current_type: "DC" },
  { id: 3, code: "TYPE2_AC", description: "Type 2 (AC)", current_type: "AC" },
  { id: 4, code: "BHARAT_AC001", description: "Bharat AC-001 (AC)", current_type: "AC" },
  { id: 5, code: "BHARAT_DC001", description: "Bharat DC-001 (DC)", current_type: "DC" },
  { id: 6, code: "LEV_AC", description: "Light EV AC (2W/3W)", current_type: "AC" },
  { id: 7, code: "LEV_DC", description: "Light EV DC (2W/3W)", current_type: "DC" },
];

const getConnectorCurrentType = (ct) => {
  if (!ct) return null;
  if (ct.current_type) return String(ct.current_type).toUpperCase();
  if (ct.currentType) return String(ct.currentType).toUpperCase();
  const text = `${ct.id || ""} ${ct.code || ""} ${ct.description || ""}`.toUpperCase();
  if (/\bDC\b|CCS|CHADEMO|GB[\s/_-]*T/.test(text)) return "DC";
  if (/\bAC\b|TYPE[\s_-]*2|15A|SOCKET/.test(text)) return "AC";
  return null;
};

const VEHICLE_TYPES = [
  { id: "ALL", label: "All Categories" },
  { id: "2W", label: "2 Wheeler (2W)" },
  { id: "3W", label: "3 Wheeler (3W)" },
  { id: "4W", label: "4 Wheeler (4W)" },
];

const getAuthHeaders = () => {
  let token = localStorage.getItem("token");
  if (!token) {
    try {
      token = JSON.parse(localStorage.getItem("user") || "{}").token;
    } catch {
      token = null;
    }
  }
  return token ? { Authorization: `Bearer ${token}` } : {};
};

const pickList = (d, key) => {
  if (Array.isArray(d)) return d;
  if (!d || typeof d !== "object") return [];
  const list = d[key] || d.data || d.results || [];
  return Array.isArray(list) ? list : [];
};

/**
 * CompatibilityFilter – calls `onFiltersChange` with:
 *   vehicleId, vehicleType,
 *   connectorTypeId   – the ONE selected connector id (or null = any)
 *   connectorCode     – its display code, e.g. "CCS2" (or null)
 *   connectorTypeIds  – [connectorTypeId] or []
 *   currentType       – null | "AC" | "DC"
 *   availableOnly     – boolean
 */
export default function CompatibilityFilter({ onFiltersChange }) {
  const [vehicles, setVehicles] = useState([]);
  const [connectorTypes, setConnectorTypes] = useState([]);
  const [selectedVehicle, setSelectedVehicle] = useState(null);
  const [selectedConnector, setSelectedConnector] = useState(""); // single id as string, "" = any
  const [vehicleType, setVehicleType] = useState("ALL");
  const [currentType, setCurrentType] = useState("ALL");
  const [availableOnly, setAvailableOnly] = useState(false);

  const connectorList = connectorTypes.length ? connectorTypes : CONNECTOR_TYPES;

  // Load vehicles
  useEffect(() => {
    fetch("/api/me/vehicles", { headers: getAuthHeaders() })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${r.statusText}`))))
      .then((d) => {
        const list = pickList(d, "vehicles");
        setVehicles(list);
        if (list.length) {
          const v = list.find((x) => x.is_default) || list[0];
          setSelectedVehicle(v.id);
          if (v.category_code) setVehicleType(v.category_code);
          const first = (v.connector_type_ids || [])[0];
          if (first != null) {
            setSelectedConnector(String(first));
          }
        }
      })
      .catch((e) => {
        console.warn("Vehicles load failed:", e);
        setVehicles([]);
      });
  }, []);

  // Load connector catalogue (public)
  useEffect(() => {
    fetch("/api/connector-types", { headers: getAuthHeaders() })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${r.statusText}`))))
      .then((d) => {
        const list = pickList(d, "connectorTypes");
        if (list.length > 0) {
          setConnectorTypes(list);
        }
      })
      .catch((e) => {
        console.warn("Connector types load failed, using fallback list:", e);
      });
  }, []);

  const filteredConnectorList = useMemo(() => {
    if (!currentType || currentType === "ALL") return connectorList;
    return connectorList.filter((ct) => {
      const type = getConnectorCurrentType(ct);
      return !type || type === currentType;
    });
  }, [connectorList, currentType]);

  // When currentType changes, reset selected connector if it does not belong to the filtered list
  useEffect(() => {
    if (!selectedConnector) return;
    const exists = filteredConnectorList.some((ct) => String(ct.id) === String(selectedConnector));
    if (!exists) {
      setSelectedConnector("");
    }
  }, [filteredConnectorList, selectedConnector]);

  const selectedConnectorObj = useMemo(
    () => connectorList.find((ct) => String(ct.id) === String(selectedConnector)) || null,
    [connectorList, selectedConnector]
  );

  // Push filter changes upstream
  useEffect(() => {
    if (!onFiltersChange) return;
    onFiltersChange({
      vehicleId: selectedVehicle,
      vehicleType: vehicleType === "ALL" ? null : vehicleType,
      connectorTypeId: selectedConnectorObj ? selectedConnectorObj.id : null,
      connectorCode: selectedConnectorObj ? selectedConnectorObj.code : null,
      connectorTypeIds: selectedConnectorObj ? [selectedConnectorObj.id] : [],
      currentType: currentType === "ALL" ? null : currentType,
      availableOnly,
    });
  }, [selectedVehicle, vehicleType, selectedConnectorObj, currentType, availableOnly, onFiltersChange]);

  const handleResetFilters = () => {
    setSelectedConnector("");
    setCurrentType("ALL");
    setAvailableOnly(false);
    setVehicleType("ALL");
  };

  return (
    <div className="compatibility-filter p-3 border rounded bg-white shadow-sm">
      <div className="d-flex align-items-center justify-content-between mb-3 border-bottom pb-2">
        <h6 className="mb-0 fw-bold text-dark d-flex align-items-center gap-2">
          <span>⚡</span> Compatibility Filter
        </h6>
        <button
          type="button"
          className="btn btn-link btn-sm text-decoration-none p-0 text-muted"
          onClick={handleResetFilters}
          style={{ fontSize: "0.78rem" }}
        >
          Reset
        </button>
      </div>

      {/* Vehicle selector */}
      <div className="mb-3">
        {vehicles.length === 0 ? (
          <div className="text-muted small">No vehicles registered yet</div>
        ) : (
          <>
            <label htmlFor="vehicleSelect" className="form-label small fw-semibold text-muted mb-1">
              My Vehicle
            </label>
            <select
              id="vehicleSelect"
              className="form-select form-select-sm"
              value={selectedVehicle ?? ""}
              onChange={(e) => {
                const id = Number(e.target.value);
                setSelectedVehicle(id);
                const v = vehicles.find((x) => x.id === id);
                if (v) {
                  if (v.category_code) setVehicleType(v.category_code);
                  const first = (v.connector_type_ids || [])[0];
                  setSelectedConnector(first != null ? String(first) : "");
                }
              }}
            >
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.registration_no} ({v.category_code || "EV"})
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      {/* Vehicle category */}
      <div className="mb-3">
        <label htmlFor="vehicleTypeSelect" className="form-label small fw-semibold text-muted mb-1">
          Vehicle Category
        </label>
        <select
          id="vehicleTypeSelect"
          className="form-select form-select-sm"
          value={vehicleType}
          onChange={(e) => setVehicleType(e.target.value)}
        >
          {VEHICLE_TYPES.map((vt) => (
            <option key={vt.id} value={vt.id}>
              {vt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Current Type (AC / DC) */}
      <div className="mb-3">
        <label htmlFor="currentType" className="form-label small fw-semibold text-muted mb-1">
          Current Type
        </label>
        <select
          id="currentType"
          className="form-select form-select-sm"
          value={currentType}
          onChange={(e) => setCurrentType(e.target.value)}
        >
          <option value="ALL">All (AC & DC)</option>
          <option value="AC">AC (Alternating Current)</option>
          <option value="DC">DC (Fast / Direct Current)</option>
        </select>
      </div>

      {/* Connector type: radio buttons */}
      <div className="mb-3">
        <div className="d-flex justify-content-between align-items-center mb-1">
          <label className="form-label small fw-semibold text-muted mb-0">
            Connector Type
          </label>
          {currentType !== "ALL" && (
            <span className="badge bg-success-subtle text-success border border-success-subtle" style={{ fontSize: "0.68rem" }}>
              {currentType} only
            </span>
          )}
        </div>
        <div className="d-flex flex-column gap-1 mt-1" style={{ maxHeight: "200px", overflowY: "auto" }}>
          <div className="form-check small">
            <input
              className="form-check-input"
              type="radio"
              name="connectorType"
              id="conn-any"
              checked={selectedConnector === ""}
              onChange={() => setSelectedConnector("")}
            />
            <label className="form-check-label text-dark" htmlFor="conn-any">
              Any {currentType !== "ALL" ? `${currentType} ` : ""}connector
            </label>
          </div>
          {filteredConnectorList.length === 0 ? (
            <div className="text-muted small ps-1 py-1">
              No {currentType} connectors available
            </div>
          ) : (
            filteredConnectorList.map((ct) => {
              const ctType = getConnectorCurrentType(ct);
              return (
                <div className="form-check d-flex align-items-center justify-content-between small py-1" key={ct.id}>
                  <div>
                    <input
                      className="form-check-input"
                      type="radio"
                      name="connectorType"
                      id={`conn-${ct.id}`}
                      checked={String(selectedConnector) === String(ct.id)}
                      onChange={() => setSelectedConnector(String(ct.id))}
                    />
                    <label className="form-check-label ms-1 text-dark" htmlFor={`conn-${ct.id}`}>
                      {ct.code}
                    </label>
                  </div>
                  {ctType && currentType === "ALL" && (
                    <span
                      className={`badge ${
                        ctType === "DC"
                          ? "bg-info-subtle text-info border border-info-subtle"
                          : "bg-success-subtle text-success border border-success-subtle"
                      }`}
                      style={{ fontSize: "0.65rem", padding: "2px 6px" }}
                    >
                      {ctType}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Availability */}
      <div className="form-check border-top pt-2 mt-2">
        <input
          className="form-check-input"
          type="checkbox"
          id="availableOnly"
          checked={availableOnly}
          onChange={(e) => setAvailableOnly(e.target.checked)}
        />
        <label className="form-check-label small fw-semibold text-dark" htmlFor="availableOnly">
          Available now only
        </label>
      </div>
    </div>
  );
}
