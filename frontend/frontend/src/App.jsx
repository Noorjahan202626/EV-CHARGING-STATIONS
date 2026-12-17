import { Routes, Route, Navigate } from "react-router-dom";
import DashboardHome from "./pages/DashboardHome.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import VehiclesPage from "./pages/VehiclesPage.jsx";
import PaymentsPage from "./pages/PaymentsPage.jsx";
import ChargingHistoryPage from "./pages/ChargingHistoryPage.jsx";
import NotificationsPage from "./pages/NotificationsPage.jsx";
import ProfilePage from "./pages/ProfilePage.jsx";
import OperatorDashboard from "./pages/OperatorDashboard.jsx";
import BookingPage from "./pages/BookingPage.jsx";
import MyBookingsPage from "./pages/MyBookingsPage.jsx";
import PaymentPage from "./pages/PaymentPage.jsx";
import Landing from "./pages/Landing.jsx";
import Login from "./pages/Login.jsx";
import Register from "./pages/Register.jsx";
import AccessDenied from "./pages/AccessDenied.jsx";
import HaversinePage from "./pages/Haversinepages.jsx";
import OsEngine from "./pages/OsEngine.jsx";
import RequireRole from "./components/Auth/RequireRole.jsx";
import "./styles/auth.css";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/dashboard" element={<RequireRole roles={["USER"]}><DashboardHome /></RequireRole>} />
      <Route path="/stations" element={<RequireRole roles={["USER"]}><Dashboard /></RequireRole>} />
      <Route path="/vehicles" element={<RequireRole roles={["USER"]}><VehiclesPage /></RequireRole>} />
      <Route path="/payments" element={<RequireRole roles={["USER"]}><PaymentsPage /></RequireRole>} />
      <Route path="/charging-history" element={<RequireRole roles={["USER"]}><ChargingHistoryPage /></RequireRole>} />
      <Route path="/notifications" element={<RequireRole roles={["USER", "OPERATOR"]}><NotificationsPage /></RequireRole>} />
      <Route path="/profile" element={<RequireRole roles={["USER", "OPERATOR"]}><ProfilePage /></RequireRole>} />
      <Route path="/settings" element={<Navigate to="/profile" replace />} />
      <Route path="/operator" element={<RequireRole roles={["OPERATOR"]}><OperatorDashboard /></RequireRole>} />
      <Route path="/os-engine" element={<RequireRole roles={["ADMIN"]}><OsEngine /></RequireRole>} />
      <Route path="/booking" element={<RequireRole roles={["USER"]}><BookingPage /></RequireRole>} />
      <Route path="/payment/:reservationId" element={<RequireRole roles={["USER"]}><PaymentPage /></RequireRole>} />
      <Route path="/payment" element={<Navigate to="/payments" replace />} />
      <Route path="/my-bookings" element={<RequireRole roles={["USER"]}><MyBookingsPage /></RequireRole>} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/access-denied" element={<AccessDenied />} />
      <Route path="/nearby" element={<RequireRole roles={["USER"]}><HaversinePage /></RequireRole>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
