import { useEffect, useState } from "react";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";

const authHeaders = () => {
  try {
    const u = JSON.parse(localStorage.getItem("user") || "{}");
    const token = u.token || localStorage.getItem("token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch { return {}; }
};

export default function VehiclesPage() {
  const [vehicles, setVehicles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [connectors, setConnectors] = useState([]);
  const [showModal, setShowModal] = useState(false);
  const [editingVehicle, setEditingVehicle] = useState(null);
  const [form, setForm] = useState({ registration_no: "", category_id: "1", model: "", manufacturer: "", connector_type_ids: [] });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");

  const categories = [
    { category_id: 1, code: "2W", label: "2 Wheeler" },
    { category_id: 2, code: "3W", label: "3 Wheeler" },
    { category_id: 3, code: "4W", label: "4 Wheeler" },
  ];

  const load = () => {
    setLoading(true);
    setLoadError("");
    fetch("/api/dashboard/vehicles", { headers: authHeaders() })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || "Could not load your vehicles.");
        setVehicles(Array.isArray(data.vehicles) ? data.vehicles : []);
      })
      .catch((loadFailure) => {
        setVehicles([]);
        setLoadError(loadFailure.message || "Could not load your vehicles.");
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    fetch("/api/connector-types", { headers: authHeaders() })
      .then(r => r.json())
      .then(d => setConnectors(d.connectorTypes || []))
      .catch(() => {});
  }, []);

  const toggle = id => setForm(f => ({
    ...f,
    connector_type_ids: f.connector_type_ids.includes(id)
      ? f.connector_type_ids.filter(x => x !== id)
      : [...f.connector_type_ids, id]
  }));

  const handleAdd = async () => {
    if (!form.registration_no.trim()) return setError("Registration number required");
    setSubmitting(true); setError("");
    try {
      const r = await fetch(editingVehicle ? `/api/me/vehicles/${editingVehicle.id}` : "/api/dashboard/vehicles", {
        method: editingVehicle ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ ...form, category_id: parseInt(form.category_id), connector_type_ids: form.connector_type_ids })
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error);
      setMsg(editingVehicle ? "Vehicle details updated." : "Vehicle added!"); setShowModal(false); setEditingVehicle(null);
      setForm({ registration_no: "", category_id: "1", model: "", manufacturer: "", connector_type_ids: [] });
      load();
    } catch (e) { setError(e.message); }
    finally { setSubmitting(false); }
  };

  const handleEdit = (vehicle) => {
    setEditingVehicle(vehicle);
    setForm({ registration_no: vehicle.registration_no, category_id: String(vehicle.category_id || "1"), model: vehicle.model || "", manufacturer: vehicle.manufacturer || "", connector_type_ids: (vehicle.connector_type_ids || []).map(Number) });
    setError(""); setShowModal(true);
  };

  const handleDelete = async (id) => {
    if (!window.confirm("Delete this vehicle?")) return;
    try {
      await fetch(`/api/dashboard/vehicles/${id}`, { method: "DELETE", headers: authHeaders() });
      load();
    } catch (e) { console.error(e); }
  };

  const handleSetDefault = async (id) => {
    await fetch(`/api/dashboard/vehicles/${id}/default`, { method: "PATCH", headers: authHeaders() });
    load();
  };

  return (
    <DashboardLayout>
      <div style={{ maxWidth: "900px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "24px" }}>
          <div>
            <h4 style={{ fontWeight: 700, color: "#1a3a2a", margin: 0 }}>My Vehicles</h4>
            <p style={{ color: "#888", fontSize: "0.875rem", margin: "4px 0 0" }}>Manage your registered EV fleet</p>
          </div>
          <button onClick={() => setShowModal(true)} className="btn" style={{ background: "#0F8A5F", color: "#fff", borderRadius: "8px", fontWeight: 600 }}>
            + Add Vehicle
          </button>
        </div>

        {msg && <div className="alert alert-success py-2 mb-3" style={{ fontSize: "0.85rem" }}>{msg}</div>}
        {loadError && <div className="alert alert-danger py-2 mb-3" role="alert">{loadError}</div>}

        {loading ? (
          <div className="text-center py-5"><div className="spinner-border" style={{ color: "#0F8A5F" }}></div></div>
        ) : vehicles.length === 0 ? (
          <div style={{ textAlign: "center", padding: "60px", background: "#fff", borderRadius: "14px", border: "1px dashed #c3e6d8" }}>
            <div style={{ fontSize: "3rem", marginBottom: "12px" }}>🚗</div>
            <p style={{ color: "#888" }}>No vehicles registered yet.</p>
            <button onClick={() => setShowModal(true)} className="btn" style={{ background: "#0F8A5F", color: "#fff" }}>Add Your First Vehicle</button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {vehicles.map(v => (
              <div key={v.id} style={{
                background: "#fff", borderRadius: "12px", padding: "20px 24px",
                boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: v.is_default ? "2px solid #0F8A5F" : "1px solid #f0f0f0",
                display: "flex", alignItems: "center", gap: "20px"
              }}>
                <div style={{ fontSize: "2.5rem" }}>🚗</div>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "4px" }}>
                    <span style={{ fontWeight: 700, color: "#1a3a2a" }}>{v.registration_no}</span>
                    {v.is_default && (
                      <span style={{ background: "#e8f5f0", color: "#0F8A5F", padding: "2px 8px", borderRadius: "10px", fontSize: "0.72rem", fontWeight: 600, border: "1px solid #c3e6d8" }}>Default</span>
                    )}
                    <span style={{ background: "#f5f5f5", color: "#666", padding: "2px 8px", borderRadius: "10px", fontSize: "0.72rem" }}>{v.category_code}</span>
                  </div>
                  {(v.manufacturer || v.model) && (
                    <p style={{ color: "#555", fontSize: "0.875rem", margin: "0 0 4px" }}>{[v.manufacturer, v.model].filter(Boolean).join(" ")}</p>
                  )}
                  {v.connector_types?.length > 0 && (
                    <p style={{ color: "#888", fontSize: "0.78rem", margin: 0 }}>
                      Connectors: {v.connector_types.map(c => c.code).join(", ")}
                    </p>
                  )}
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button onClick={() => handleEdit(v)} className="btn btn-sm btn-outline-primary" style={{ fontSize: "0.78rem" }}>Edit</button>
                  {!v.is_default && (
                    <button onClick={() => handleSetDefault(v.id)} className="btn btn-sm btn-outline-success" style={{ fontSize: "0.78rem" }}>
                      Set Default
                    </button>
                  )}
                  <button onClick={() => handleDelete(v.id)} className="btn btn-sm btn-outline-danger" style={{ fontSize: "0.78rem" }}>
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Modal */}
        {showModal && (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{ background: "#fff", borderRadius: "16px", padding: "32px", width: "480px", maxWidth: "95vw", maxHeight: "90vh", overflowY: "auto" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "20px" }}>
                <h5 style={{ fontWeight: 700, color: "#1a3a2a" }}>{editingVehicle ? "Edit Vehicle" : "Add Vehicle"}</h5>
                <button onClick={() => setShowModal(false)} style={{ background: "none", border: "none", fontSize: "1.2rem", cursor: "pointer", color: "#888" }}>✕</button>
              </div>
              {error && <div className="alert alert-danger py-2 mb-3" style={{ fontSize: "0.85rem" }}>{error}</div>}
              <div className="mb-3">
                <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Registration Number *</label>
                <input className="form-control" placeholder="e.g. KA01AB1234" value={form.registration_no}
                  onChange={e => setForm(f => ({ ...f, registration_no: e.target.value.toUpperCase() }))} />
              </div>
              <div className="mb-3">
                <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Category *</label>
                <select className="form-select" value={form.category_id} onChange={e => setForm(f => ({ ...f, category_id: e.target.value }))}>
                  {categories.map(c => <option key={c.category_id} value={c.category_id}>{c.label}</option>)}
                </select>
              </div>
              <div className="mb-3">
                <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Manufacturer</label>
                <input className="form-control" placeholder="e.g. Tata" value={form.manufacturer}
                  onChange={e => setForm(f => ({ ...f, manufacturer: e.target.value }))} />
              </div>
              <div className="mb-3">
                <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Model</label>
                <input className="form-control" placeholder="e.g. Nexon EV" value={form.model}
                  onChange={e => setForm(f => ({ ...f, model: e.target.value }))} />
              </div>
              <div className="mb-3">
                <label className="form-label" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Connector Types</label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                  {connectors.map(c => (
                    <label key={c.id} style={{
                      padding: "5px 12px", borderRadius: "20px", cursor: "pointer", fontSize: "0.8rem", fontWeight: 500,
                      border: form.connector_type_ids.includes(c.id) ? "2px solid #0F8A5F" : "1px solid #ddd",
                      background: form.connector_type_ids.includes(c.id) ? "#e8f5f0" : "#fafafa",
                      color: form.connector_type_ids.includes(c.id) ? "#0F8A5F" : "#555"
                    }}>
                      <input type="checkbox" style={{ display: "none" }} checked={form.connector_type_ids.includes(c.id)} onChange={() => toggle(c.id)} />
                      {c.code}
                    </label>
                  ))}
                </div>
              </div>
              <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
                <button onClick={() => { setShowModal(false); setEditingVehicle(null); }} className="btn btn-outline-secondary">Cancel</button>
                <button onClick={handleAdd} disabled={submitting} className="btn" style={{ background: "#0F8A5F", color: "#fff" }}>
                  {submitting ? "Saving…" : editingVehicle ? "Save Changes" : "Add Vehicle"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
