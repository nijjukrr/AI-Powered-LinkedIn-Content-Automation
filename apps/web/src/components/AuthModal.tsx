import React, { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { WandSparkles, Lock, Mail, User, AlertCircle, ArrowRight, ShieldCheck } from "lucide-react";

export const AuthModal: React.FC = () => {
  const { login, register, error, clearError } = useAuth();
  const [isRegister, setIsRegister] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showOwnerApproval, setShowOwnerApproval] = useState(false);
  const [ownerApprovalPassword, setOwnerApprovalPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();

    if (!email || !password) {
      setLocalError("Please enter both email and password.");
      return;
    }

    if (isRegister && password.length < 12) {
      setLocalError("Password must be at least 12 characters long.");
      return;
    }

    setSubmitting(true);
    try {
      if (isRegister) {
        await register(email, password, displayName || undefined, ownerApprovalPassword || undefined);
      } else {
        await login(email, password, ownerApprovalPassword || undefined);
      }
    } catch (err: any) {
      if (err?.message?.toLowerCase().includes("owner's approval")) {
        setShowOwnerApproval(true);
      }
      setLocalError(err.message || "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-overlay">
      <div className="auth-card">
        <div className="auth-header">
          <div className="brand-mark">
            <WandSparkles size={20} />
          </div>
          <h2>{isRegister ? "Create your workspace account" : "Sign in to LinkedIn AI Studio"}</h2>
          <p>
            {isRegister
              ? "Start managing persistent multi-mode content schedules."
              : "Enter your credentials to manage your schedules and automated content."}
          </p>
        </div>

        {(localError || error) && (
          <div className="auth-error-banner">
            <AlertCircle size={16} />
            <span>{localError || error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="auth-form">
          {isRegister && (
            <div className="form-group">
              <label htmlFor="displayName">Display Name</label>
              <div className="input-wrap">
                <User size={16} className="input-icon" />
                <input
                  id="displayName"
                  type="text"
                  placeholder="e.g. Alex Hunter"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  disabled={submitting}
                />
              </div>
            </div>
          )}

          <div className="form-group">
            <label htmlFor="email">Email address</label>
            <div className="input-wrap">
              <Mail size={16} className="input-icon" />
              <input
                id="email"
                type="email"
                required
                placeholder="name@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting}
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="password">
              Password {isRegister && <small>(min 12 characters)</small>}
            </label>
            <div className="input-wrap">
              <Lock size={16} className="input-icon" />
              <input
                id="password"
                type="password"
                required
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
              />
            </div>
          </div>

          <div className="form-group">
            <button
              type="button"
              className="outline"
              style={{ width: "100%", justifyContent: "center", gap: 8 }}
              onClick={() => setShowOwnerApproval((prev) => !prev)}
              disabled={submitting}
            >
              <ShieldCheck size={15} />
              {showOwnerApproval ? "Hide Owner's Approval Password" : "Owner's Approval"}
            </button>
          </div>

          {showOwnerApproval && (
            <div className="form-group">
              <label htmlFor="ownerApprovalPassword">Owner&apos;s Approval Password</label>
              <div className="input-wrap">
                <ShieldCheck size={16} className="input-icon" />
                <input
                  id="ownerApprovalPassword"
                  type="password"
                  placeholder="Enter owner's approval password"
                  value={ownerApprovalPassword}
                  onChange={(e) => setOwnerApprovalPassword(e.target.value)}
                  disabled={submitting}
                />
              </div>
            </div>
          )}

          <button type="submit" className="primary auth-submit-btn" disabled={submitting}>
            {submitting ? "Processing..." : isRegister ? "Create Account" : "Sign In"}{" "}
            <ArrowRight size={16} />
          </button>
        </form>

        <div className="auth-footer">
          {isRegister ? (
            <p>
              Already have an account?{" "}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setIsRegister(false);
                  setLocalError(null);
                  clearError();
                }}
              >
                Sign In
              </button>
            </p>
          ) : (
            <p>
              Don't have an account yet?{" "}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setIsRegister(true);
                  setLocalError(null);
                  clearError();
                }}
              >
                Register
              </button>
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
