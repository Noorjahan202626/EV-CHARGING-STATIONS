import React from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import '../styles/sidebar.css';

const USER_NAV_ITEMS = [
  { to: '/dashboard', icon: 'bi-house-fill', label: 'Dashboard' },
  { to: '/stations', icon: 'bi-geo-alt-fill', label: 'Find Stations' },
  { to: '/my-bookings', icon: 'bi-calendar-check-fill', label: 'My Bookings' },
  { to: '/vehicles', icon: 'bi-car-front-fill', label: 'My Vehicles' },
  { to: '/payments', icon: 'bi-credit-card-fill', label: 'Payments & Transactions' },
  { to: '/charging-history', icon: 'bi-lightning-charge-fill', label: 'Charging History' },
  { to: '/notifications', icon: 'bi-bell-fill', label: 'Notifications' },
  { to: '/profile', icon: 'bi-person-fill', label: 'My Profile' },
  { to: '/settings', icon: 'bi-gear-fill', label: 'Settings' },
];

const OPERATOR_NAV_ITEMS = [
  { to: '/operator', icon: 'bi-speedometer2', label: 'Operator Control' },
  { to: '/stations', icon: 'bi-geo-alt-fill', label: 'Station Map' },
  { to: '/notifications', icon: 'bi-bell-fill', label: 'Notifications' },
  { to: '/profile', icon: 'bi-person-fill', label: 'My Profile' },
  { to: '/settings', icon: 'bi-gear-fill', label: 'Settings' },
];

export default function Sidebar() {
  const navigate = useNavigate();
  const role = (() => {
    try {
      return String(JSON.parse(localStorage.getItem('user') || '{}').role || 'USER').toUpperCase();
    } catch {
      return 'USER';
    }
  })();

  const navItems = role === 'OPERATOR' || role === 'ADMIN' ? OPERATOR_NAV_ITEMS : USER_NAV_ITEMS;

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    navigate('/login');
  };

  return (
    <aside className="sidebar">
      <div className="logo">
        <span style={{ color: '#0F8A5F', fontSize: '1.4rem', marginRight: '8px' }}>⚡</span>
        EV Charge Network
      </div>
      <nav className="sidebar-nav">
        {navItems.map(item => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => isActive ? 'active' : undefined}
          >
            <i className={`bi ${item.icon} me-2`}></i>
            {item.label}
          </NavLink>
        ))}
      </nav>
      <div className="sidebar-footer">
        <button className="btn-logout" onClick={handleLogout}>
          <i className="bi bi-box-arrow-left me-2"></i>Logout
        </button>
      </div>
    </aside>
  );
}
