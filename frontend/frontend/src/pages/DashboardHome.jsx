import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import DashboardLayout from "../components/Layout/DashboardLayout.jsx";
import { getValidAuthSession, clearAuthSession } from "../utils/authSession.js";

export default function DashboardHome() {
  const navigate = useNavigate();
  const session = getValidAuthSession();
  const [booking, setBooking] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!session.isAuthenticated) { navigate("/login"); return; }
    if (["OPERATOR", "ADMIN"].includes(String(session.user?.role || "").toUpperCase())) {
      navigate("/operator"); return;
    }
    fetch("/api/dashboard/upcoming-booking", { headers: { Authorization: `Bearer ${session.token}` } })
      .then(async (response) => {
        if (response.status === 401) { clearAuthSession(); navigate("/login"); return null; }
        return response.json();
      })
      .then((data) => { if (data?.ok) setBooking(data.booking); })
      .catch((error) => console.error("Dashboard load error:", error))
      .finally(() => setLoading(false));
  }, [navigate, session.isAuthenticated, session.token, session.user?.role]);

  return (
    <DashboardLayout>
      <section className="bg-white rounded-4 border shadow-sm p-4 p-md-5 mb-4">
        <p className="text-success fw-semibold small text-uppercase">Welcome, {session.user?.name || "Driver"}</p>
        <h2 className="fw-bold" style={{ color: "#1a3a2a" }}>Ready for your next drive?</h2>
        <p className="text-muted">Find a nearby charging station, check your saved vehicle compatibility, and reserve a time.</p>
        <Link to="/stations" className="btn btn-success">Find Stations</Link>
        <Link to="/vehicles" className="btn btn-outline-success ms-2">My Vehicle</Link>
      </section>
      <section className="bg-white rounded-4 border shadow-sm p-4">
        <div className="d-flex justify-content-between align-items-center mb-3">
          <h3 className="h5 fw-bold mb-0">Upcoming booking</h3>
          <Link to="/my-bookings">My bookings</Link>
        </div>
        {loading ? <p className="text-muted mb-0">Loading booking…</p> : booking ? (
          <div className="row g-2">
            <div className="col-md-6"><strong>{booking.stationName}</strong><div className="text-muted">{booking.stationAddress}</div></div>
            <div className="col-md-6">{new Date(booking.slotStart).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</div>
            <div className="col-12"><span className="badge text-bg-success me-2">{booking.status}</span><Link to={`/payment/${booking.reservationId}`}>View booking</Link></div>
          </div>
        ) : <p className="text-muted mb-0">No upcoming confirmed bookings. <Link to="/booking">Book a charger</Link>.</p>}
      </section>
    </DashboardLayout>
  );
}
