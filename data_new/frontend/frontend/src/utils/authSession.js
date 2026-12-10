// src/utils/authSession.js

export function parseJwtPayload(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}

export function isTokenValid(token) {
  if (!token || token === "null" || token === "undefined") return false;
  const payload = parseJwtPayload(token);
  if (!payload || typeof payload.exp !== "number") return false;
  return payload.exp * 1000 > Date.now();
}

export function clearAuthSession() {
  localStorage.removeItem("token");
  localStorage.removeItem("user");
}

export function getValidAuthSession() {
  let storedUser = null;
  try {
    const raw = localStorage.getItem("user");
    storedUser = raw ? JSON.parse(raw) : null;
  } catch {
    storedUser = null;
  }

  const rawToken = localStorage.getItem("token") || storedUser?.token || null;
  if (!isTokenValid(rawToken)) {
    if (rawToken || storedUser) {
      clearAuthSession();
    }
    return { isAuthenticated: false, token: null, user: null, role: "" };
  }

  const role = String(storedUser?.role || parseJwtPayload(rawToken)?.role || "USER").toUpperCase();
  return {
    isAuthenticated: true,
    token: rawToken,
    user: storedUser,
    role,
  };
}
