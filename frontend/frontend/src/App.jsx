import { Routes, Route, Navigate } from "react-router-dom";
import DashboardHome from "./pages/DashboardHome.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import VehiclesPage from "./pages/VehiclesPage.jsx";
import PaymentsPage from "./pages/PaymentsPage.jsx";
import ChargingHistoryPage from "./pages/ChargingHistoryPage.jsx";
import NotificationsPage from "./pages/NotificationsPage.jsx";
import ProfilePage from "./pages/ProfilePage.jsx";
import SettingsPage from "./pages/SettingsPage.jsx";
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
import "./styles/auth.css";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/dashboard" element={<DashboardHome />} />
      <Route path="/stations" element={<Dashboard />} />
      <Route path="/vehicles" element={<VehiclesPage />} />
      <Route path="/payments" element={<PaymentsPage />} />
      <Route path="/charging-history" element={<ChargingHistoryPage />} />
      <Route path="/notifications" element={<NotificationsPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/operator" element={<OperatorDashboard />} />
      <Route path="/os-engine" element={<OsEngine />} />
      <Route path="/booking" element={<BookingPage />} />
      <Route path="/payment/:reservationId" element={<PaymentPage />} />
      <Route path="/payment" element={<PaymentPage />} />
      <Route path="/my-bookings" element={<MyBookingsPage />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/access-denied" element={<AccessDenied />} />
      <Route path="/nearby" element={<HaversinePage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
