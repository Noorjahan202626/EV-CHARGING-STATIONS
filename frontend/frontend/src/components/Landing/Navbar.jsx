import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "motion/react";
import NotificationCenter from "../Notifications/NotificationCenter";
import { clearAuthSession, getValidAuthSession } from "../../utils/authSession";

const links = [
  ["About", "#about"],
  ["Features", "#features"],
  ["How It Works", "#how"],
  ["Platform", "#platform"],
  ["Network", "#network"],
];

export const Brand = ({ light = false }) => (
  <Link to="/" className={`ev-brand ${light ? "light" : ""}`} aria-label="EV Charge Network home">
    <span className="ev-logo"><i className="bi bi-lightning-charge-fill" /></span>
    <span>EV Charge<b>Network</b></span>
  </Link>
);

export default function Navbar() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [session, setSession] = useState(() => getValidAuthSession());

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const syncSession = () => setSession(getValidAuthSession());
    window.addEventListener("storage", syncSession);
    return () => window.removeEventListener("storage", syncSession);
  }, []);

  const dashboardPath =
    session.role === "OPERATOR" || session.role === "ADMIN" ? "/operator" : "/dashboard";

  const handleLogout = () => {
    clearAuthSession();
    setSession({ isAuthenticated: false, token: null, user: null, role: "" });
    setOpen(false);
    navigate("/login");
  };

  return (
    <motion.header className={`lp-nav ${scrolled ? "scrolled" : ""}`}
      initial={{ y: -24, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}>
      <div className="container">
        <div className="lp-nav-bar">
          <Brand />
          <nav className="lp-nav-links" aria-label="Primary">
            {links.map(([t, h]) => <a key={t} href={h}>{t}</a>)}
          </nav>
          <div className="lp-nav-cta">
            {session.isAuthenticated ? (
              <div className="d-flex align-items-center gap-2">
                <NotificationCenter />
                <Link to={dashboardPath} className="lp-btn lp-btn-solid lp-btn-sm">
                  {session.role === "OPERATOR" || session.role === "ADMIN" ? "Operator Panel" : "Dashboard"}
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="lp-btn lp-btn-outline lp-btn-sm"
                >
                  Logout
                </button>
              </div>
            ) : (
              <>
                <Link to="/login" className="lp-btn lp-btn-outline lp-btn-sm">Login</Link>
                <Link to="/register" className="lp-btn lp-btn-solid lp-btn-sm">Register</Link>
              </>
            )}
          </div>
          <button className="lp-burger" type="button" aria-label="Toggle navigation"
            aria-expanded={open} onClick={() => setOpen(!open)}>
            <i className={`bi ${open ? "bi-x-lg" : "bi-list"}`} />
          </button>
        </div>

        <AnimatePresence>
          {open && (
            <motion.div className="lp-mobile" initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.25 }}>
              <nav aria-label="Mobile">
                {links.map(([t, h]) => <a key={t} href={h} onClick={() => setOpen(false)}>{t}</a>)}
                <div className="lp-mobile-cta">
                  {session.isAuthenticated ? (
                    <>
                      <Link to={dashboardPath} className="lp-btn lp-btn-solid" onClick={() => setOpen(false)}>
                        {session.role === "OPERATOR" || session.role === "ADMIN" ? "Operator Panel" : "Dashboard"}
                      </Link>
                      <button type="button" className="lp-btn lp-btn-outline" onClick={handleLogout}>
                        Logout
                      </button>
                    </>
                  ) : (
                    <>
                      <Link to="/login" className="lp-btn lp-btn-outline" onClick={() => setOpen(false)}>Login</Link>
                      <Link to="/register" className="lp-btn lp-btn-solid" onClick={() => setOpen(false)}>Register</Link>
                    </>
                  )}
                </div>
              </nav>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.header>
  );
}
