import { Navigate } from "react-router-dom";
import { getValidAuthSession } from "../../utils/authSession";

export default function RequireRole({ roles, children }) {
  const session = getValidAuthSession();
  if (!session.isAuthenticated) return <Navigate to="/login" replace />;
  if (!roles.includes(session.role)) {
    const destination = session.role === "OPERATOR" ? "/operator" : session.role === "ADMIN" ? "/os-engine" : "/dashboard";
    return <Navigate to={destination} replace />;
  }
  return children;
}
