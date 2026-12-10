import React, { useEffect, useState } from "react";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";

const authHeaders = () => {
  try {
    const u = JSON.parse(localStorage.getItem("user") || "{}");
    const token = u.token || localStorage.getItem("token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch { return {}; }
};

export default function ProfilePage() {
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  const load = () => {
    fetch("/api/dashboard/profile", { headers: authHeaders() })
      .then(r => r.json())
      .then(d => { if (d.ok) { setProfile(d.profile); setName(d.profile.name); } setLoading(false); })
      .catch(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const handleSave = async () => {
    if (!name.trim()) return setError("Name is required");
    setSaving(true); setError("");
    try {
      const r = await fetch("/api/dashboard/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ name })
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error);
      setProfile(d.profile);
      // Also update local storage name
      try {
        const u = JSON.parse(localStorage.getItem("user") || "{}");
        u.name = d.profile.name;
        localStorage.setItem("user", JSON.stringify(u));
      } catch {}
      setMsg("Profile updated!"); setEditing(false);
      setTimeout(() => setMsg(""), 3000);
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  };

  return (
    <DashboardLayout>
      <div style={{ maxWidth: "560px" }}>
        <h4 style={{ fontWeight: 700, color: "#1a3a2a", marginBottom: "24px" }}>My Profile</h4>

        {loading ? (
          <div className="text-center py-5"><div className="spinner-border" style={{ color: "#0F8A5F" }}></div></div>
        ) : !profile ? (
          <p style={{ color: "#888" }}>Could not load profile.</p>
        ) : (
          <div style={{ background: "#fff", borderRadius: "16px", padding: "32px", boxShadow: "0 1px 8px rgba(0,0,0,0.07)", border: "1px solid #f0f0f0" }}>
            {/* Avatar */}
            <div style={{ display: "flex", alignItems: "center", gap: "20px", marginBottom: "32px" }}>
              <div style={{
                width: "72px", height: "72px", borderRadius: "50%", background: "#0F8A5F",
                display: "flex", alignItems: "center", justifyContent: "center",
                color: "#fff", fontSize: "1.8rem", fontWeight: 700, flexShrink: 0
              }}>
                {profile.name?.charAt(0)?.toUpperCase()}
              </div>
              <div>
                <h5 style={{ fontWeight: 700, color: "#1a3a2a", margin: "0 0 4px" }}>{profile.name}</h5>
                <p style={{ color: "#888", fontSize: "0.875rem", margin: 0 }}>{profile.role}</p>
              </div>
            </div>

            {msg && <div className="alert alert-success py-2 mb-3" style={{ fontSize: "0.85rem" }}>{msg}</div>}
            {error && <div className="alert alert-danger py-2 mb-3" style={{ fontSize: "0.85rem" }}>{error}</div>}

            <div className="mb-3">
              <label style={{ fontSize: "0.78rem", fontWeight: 600, color: "#888", textTransform: "uppercase", letterSpacing: "0.5px" }}>Full Name</label>
              {editing ? (
                <input className="form-control mt-1" value={name} onChange={e => setName(e.target.value)} />
              ) : (
                <p style={{ fontSize: "1rem", color: "#1a3a2a", fontWeight: 500, margin: "4px 0 0" }}>{profile.name}</p>
              )}
            </div>
            <div className="mb-3">
              <label style={{ fontSize: "0.78rem", fontWeight: 600, color: "#888", textTransform: "uppercase", letterSpacing: "0.5px" }}>Email Address</label>
              <p style={{ fontSize: "1rem", color: "#1a3a2a", fontWeight: 500, margin: "4px 0 0" }}>{profile.email}</p>
            </div>
            <div className="mb-4">
              <label style={{ fontSize: "0.78rem", fontWeight: 600, color: "#888", textTransform: "uppercase", letterSpacing: "0.5px" }}>Member Since</label>
              <p style={{ fontSize: "1rem", color: "#1a3a2a", fontWeight: 500, margin: "4px 0 0" }}>
                {profile.created_at ? new Date(profile.created_at).toLocaleDateString("en-IN", { dateStyle: "long" }) : "—"}
              </p>
            </div>

            {editing ? (
              <div style={{ display: "flex", gap: "10px" }}>
                <button onClick={() => { setEditing(false); setError(""); setName(profile.name); }} className="btn btn-outline-secondary">Cancel</button>
                <button onClick={handleSave} disabled={saving} className="btn" style={{ background: "#0F8A5F", color: "#fff" }}>
                  {saving ? "Saving…" : "Save Changes"}
                </button>
              </div>
            ) : (
              <button onClick={() => setEditing(true)} className="btn" style={{ background: "#0F8A5F", color: "#fff", borderRadius: "8px" }}>
                Edit Profile
              </button>
            )}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
