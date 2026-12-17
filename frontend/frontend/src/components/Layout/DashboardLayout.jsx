import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import Sidebar from '../Sidebar';
import NotificationCenter from '../Notifications/NotificationCenter';
import '../../styles/dashboardLayout.css';

const TITLES = {
  '/dashboard': 'Good to see you',
  '/stations': 'Find a charging station',
  '/my-bookings': 'My bookings',
  '/vehicles': 'My vehicles',
  '/payments': 'Payment history',
  '/charging-history': 'Charging history',
  '/notifications': 'Notifications',
  '/profile': 'My profile',
  '/operator': 'Operator control',
  '/os-engine': 'OS Engine Lab',
};

export default function DashboardLayout({ children }) {
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const user = (() => {
    try {
      return JSON.parse(localStorage.getItem('user') || '{}');
    } catch {
      return {};
    }
  })();
  const operatorView = ['OPERATOR', 'ADMIN'].includes(String(user?.role || '').toUpperCase());

  return (
    <div className="dashboard-root">
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <main className="dashboard-main">
        <header className="dashboard-header">
          <div className="dashboard-heading">
            <button type="button" className="mobile-menu-button" aria-label="Open navigation" onClick={() => setSidebarOpen(true)}>
              <i className="bi bi-list" />
            </button>
            <div>
              <p className="dashboard-eyebrow">EV Charge Network</p>
              <h1>{TITLES[location.pathname] || 'Your charging dashboard'}</h1>
              <p className="dashboard-subtitle">Manage your charging journey in one place.</p>
            </div>
          </div>
          <div className="dashboard-actions">
            {!operatorView && <Link to="/booking" className="dashboard-book-button">
              <i className="bi bi-plus-lg" aria-hidden="true" />
              <span>Book a charger</span>
            </Link>}
            <NotificationCenter />
            {user?.name && (
              <div className="dashboard-user">
                <div className="dashboard-avatar" aria-hidden="true">{user.name.charAt(0).toUpperCase()}</div>
                <span>{user.name}</span>
              </div>
            )}
          </div>
        </header>
        {children}
      </main>
    </div>
  );
}
