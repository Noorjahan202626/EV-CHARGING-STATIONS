import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import AuthLayout from "../components/Auth/AuthLayout";
import Field from "../components/Auth/Field";
import { validateEmail } from "../utils/authValidation";

export default function Login() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const [mode, setMode] = useState(searchParams.get("role")?.toUpperCase() === "OPERATOR" ? "OPERATOR" : "USER");
    const [form, setForm] = useState({ email: "", password: "" });
    const [operatorForm, setOperatorForm] = useState({ stationId: "", username: "", password: "" });
    const [errors, setErrors] = useState({});
    const [loading, setLoading] = useState(false);
    const [apiError, setApiError] = useState("");
    const [successMessage, setSuccessMessage] = useState("");
    const [showOperatorPassword, setShowOperatorPassword] = useState(false);

    const storeSession = (data, role) => {
        localStorage.setItem("user", JSON.stringify({ ...data.user, token: data.token }));
        localStorage.setItem("token", data.token);
        setSuccessMessage("Login successful! Redirecting...");
        const targetPath = role === "OPERATOR" ? "/operator" : role === "ADMIN" ? "/os-engine" : "/dashboard";
        setTimeout(() => navigate(targetPath), 500);
    };

    const change = (e) => {
        setForm({ ...form, [e.target.name]: e.target.value });
        if (errors[e.target.name]) setErrors({ ...errors, [e.target.name]: "" });
        if (apiError) setApiError("");
    };

    const submit = async (e) => {
        e.preventDefault();
        setApiError("");
        setSuccessMessage("");

        const err = {};
        const emailCheck = validateEmail(form.email);
        if (!emailCheck.valid) {
            err.email = emailCheck.error;
        }
        if (!form.password) err.password = "Password is required.";
        setErrors(err);
        if (Object.keys(err).length) return;

        setLoading(true);
        try {
            const res = await fetch("/api/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    email: emailCheck.normalized || form.email.trim().toLowerCase(),
                    password: form.password
                })
            });

            const data = await res.json();//React recieves response from backend The backend sends JSON data. The frontend uses .json() to read the response body and convert it into a JavaScript object.

            if (!res.ok || !data.ok) {
                setApiError(data.error || "Login failed. Please check your credentials.");
                return;
            }

            const roleUpper = String(data.user?.role || "USER").toUpperCase();
            storeSession(data, roleUpper);
        } catch (err) {
            console.error("Login request error:", err);
            setApiError("Unable to connect to the backend server.");
        } finally {
            setLoading(false);
        }
    };

    const submitOperator = async (e) => {
        e.preventDefault();
        setApiError("");
        setSuccessMessage("");
        const cleanStation = operatorForm.stationId.trim();
        const cleanUsername = operatorForm.username.trim();
        if (!/^\d+$/.test(cleanStation) || !cleanUsername || !operatorForm.password) {
            setApiError("Enter your assigned numeric Station ID, username, and password.");
            return;
        }
        setLoading(true);
        try {
            const res = await fetch("/api/operator/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ stationId: cleanStation, username: cleanUsername, password: operatorForm.password }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
                setApiError(data.error || "Operator login failed. Check your assigned station and credentials.");
                return;
            }
            storeSession(data, "OPERATOR");
        } catch (err) {
            console.error("Operator login request error:", err);
            setApiError("Unable to connect to the backend server.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <AuthLayout title="Welcome back" subtitle="Sign in to manage reservations and charging."
            footer={mode === "USER" ? <>New here? <Link to="/register?role=user">Create an account</Link></> : <>Need an operator account? <Link to="/register?role=operator">Register here</Link></>}>
            <div className="login-mode-toggle" role="tablist" aria-label="Choose account type">
                {["USER", "OPERATOR"].map((item) => (
                    <button key={item} type="button" role="tab" aria-selected={mode === item}
                        className={mode === item ? "active" : ""}
                        onClick={() => { setMode(item); setApiError(""); setSuccessMessage(""); }}>
                        {item === "USER" ? "User" : "Operator"}
                    </button>
                ))}
            </div>
            {apiError && (
                <div className="alert alert-danger d-flex align-items-center gap-2 py-2" role="alert">
                    <i className="bi bi-exclamation-triangle-fill flex-shrink-0" /><div>{apiError}</div>
                </div>
            )}
            {successMessage && (
                <div className="alert alert-success d-flex align-items-center gap-2 py-2" role="status">
                    <i className="bi bi-check-circle-fill flex-shrink-0" /><div>{successMessage}</div>
                </div>
            )}
            {mode === "USER" ? (
            <form className="auth-form" onSubmit={submit} noValidate>
                <Field id="email" name="email" type="email" label="Email" autoComplete="email"
                    value={form.email} onChange={change} error={errors.email} placeholder="you@example.com"
                    disabled={loading} />
                <Field id="password" name="password" type="password" label="Password" autoComplete="current-password"
                    value={form.password} onChange={change} error={errors.password} placeholder="••••••••"
                    disabled={loading} />

                <button className="btn-ev btn-ev-lg" type="submit" disabled={loading}>
                    {loading ? (
                        <>
                            <span className="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true" />
                            Signing in...
                        </>
                    ) : (
                        "Sign in"
                    )}
                </button>
            </form>
            ) : (
                <form className="auth-form" onSubmit={submitOperator} noValidate>
                    <div>
                        <label htmlFor="operator-station" className="ev-label">Station ID</label>
                        <input id="operator-station" className="ev-input" inputMode="numeric" autoComplete="off"
                            placeholder="Enter your assigned Station ID" value={operatorForm.stationId} disabled={loading}
                            onChange={(e) => setOperatorForm({ ...operatorForm, stationId: e.target.value })} />
                    </div>
                    <div>
                        <label htmlFor="operator-username" className="ev-label">Username</label>
                        <input id="operator-username" className="ev-input" autoComplete="username"
                            placeholder="Enter your operator username" value={operatorForm.username} disabled={loading}
                            onChange={(e) => setOperatorForm({ ...operatorForm, username: e.target.value })} />
                        <div className="form-text">Use the email address registered to your operator account.</div>
                    </div>
                    <div>
                        <label htmlFor="operator-password" className="ev-label">Password</label>
                        <div className="operator-password-wrap">
                            <input id="operator-password" className="ev-input" type={showOperatorPassword ? "text" : "password"}
                                autoComplete="current-password" placeholder="Enter your password" value={operatorForm.password}
                                disabled={loading} onChange={(e) => setOperatorForm({ ...operatorForm, password: e.target.value })} />
                            <button type="button" className="operator-password-toggle" aria-label={showOperatorPassword ? "Hide password" : "Show password"}
                                onClick={() => setShowOperatorPassword((visible) => !visible)}>
                                <i className={`bi ${showOperatorPassword ? "bi-eye-slash" : "bi-eye"}`} />
                            </button>
                        </div>
                    </div>
                    <button className="btn-ev btn-ev-lg" type="submit" disabled={loading}>
                        {loading ? <><span className="spinner-border spinner-border-sm me-2" role="status" />Signing in...</> : "Login as Operator"}
                    </button>
                </form>
            )}
        </AuthLayout>
    );
}
