import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  Globe2,
  LockKeyhole,
  Moon,
  Package,
  ShieldCheck,
  Sun
} from 'lucide-react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { ApiError } from '../lib/api';
import { PageLoader } from '../components/Feedback';

interface LocationState {
  from?: { pathname?: string };
}

export function LoginPage() {
  const { user, loading, login, bootError } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (loading) return <PageLoader label="Verifying control plane access" />;
  if (user) return <Navigate to="/" replace />;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError('Enter your administrator username and password.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await login(username.trim(), password);
      const state = location.state as LocationState | null;
      navigate(state?.from?.pathname || '/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in. Check the gateway connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-shell">
      <section className="login-brand">
        <div className="login-brand-top">
          <div className="login-logo">
            <span className="brand-mark large">
              <Package size={28} strokeWidth={2.2} />
            </span>
            <div>
              <strong>CROSS CART</strong>
              <span>Global Load Balancer</span>
            </div>
          </div>
          <button
            type="button"
            className="icon-button login-theme"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </div>

        <div className="login-hero">
          <span className="eyebrow">
            <ShieldCheck size={15} />
            Administrative control plane
          </span>
          <h1>
            One gateway.
            <br />
            <em>Every node.</em>
            <br />
            Complete control.
          </h1>
          <p>
            Monitor, route and protect every Cross Cart API request from a
            single operational command center.
          </p>

          <div className="network-visual" aria-hidden="true">
            <svg viewBox="0 0 560 250" role="presentation">
              <defs>
                <linearGradient id="lineGradient" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#2be28b" stopOpacity="0.7" />
                  <stop offset="100%" stopColor="#2be28b" stopOpacity="0.06" />
                </linearGradient>
                <radialGradient id="nodeGlow">
                  <stop offset="0%" stopColor="#2be28b" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="#2be28b" stopOpacity="0" />
                </radialGradient>
              </defs>
              <path d="M82 174 C150 96, 210 88, 280 126 S420 186, 486 84" fill="none" stroke="url(#lineGradient)" strokeWidth="1.5" strokeDasharray="6 6" />
              <path d="M82 174 C156 196, 240 202, 280 126" fill="none" stroke="url(#lineGradient)" strokeWidth="1.5" strokeDasharray="4 8" />
              <path d="M280 126 C342 52, 432 44, 486 84" fill="none" stroke="url(#lineGradient)" strokeWidth="1.5" strokeDasharray="4 8" />
              <circle cx="82" cy="174" r="54" fill="url(#nodeGlow)" />
              <circle cx="280" cy="126" r="64" fill="url(#nodeGlow)" />
              <circle cx="486" cy="84" r="50" fill="url(#nodeGlow)" />
              <g className="network-node">
                <circle cx="82" cy="174" r="7" fill="#2be28b" />
                <circle cx="82" cy="174" r="15" fill="none" stroke="#2be28b" strokeOpacity="0.35" />
                <text x="82" y="214" textAnchor="middle">OREGON</text>
              </g>
              <g className="network-node">
                <circle cx="280" cy="126" r="9" fill="#2be28b" />
                <circle cx="280" cy="126" r="23" fill="none" stroke="#2be28b" strokeOpacity="0.4" />
                <circle cx="280" cy="126" r="38" fill="none" stroke="#2be28b" strokeOpacity="0.15" />
                <text x="280" y="180" textAnchor="middle">GATEWAY</text>
              </g>
              <g className="network-node">
                <circle cx="486" cy="84" r="7" fill="#2be28b" />
                <circle cx="486" cy="84" r="15" fill="none" stroke="#2be28b" strokeOpacity="0.35" />
                <text x="486" y="124" textAnchor="middle">FRANKFURT</text>
              </g>
            </svg>
            <div className="network-region-pill">
              <Globe2 size={13} />
              Oregon · Ohio · Singapore · Frankfurt
            </div>
          </div>
        </div>

        <div className="login-brand-footer">
          <span className="live-dot" />
          Secure administrative access · Cross Cart Global International Express
        </div>
      </section>

      <section className="login-form-side">
        <div className="login-card">
          <div className="login-card-icon">
            <LockKeyhole size={22} />
          </div>
          <span className="eyebrow">Restricted access</span>
          <h2>Sign in to the control plane</h2>
          <p className="login-card-lede">
            Only <strong>Admin</strong> and <strong>Super Admin</strong> accounts
            may access routing, backend controls and operational telemetry.
          </p>

          {bootError ? (
            <div className="login-alert warning" role="status">
              {bootError}
            </div>
          ) : null}

          <form onSubmit={(event) => void handleSubmit(event)} className="login-form">
            <label htmlFor="username">
              Administrator username
              <div className="input-wrap">
                <input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="your-admin-username"
                  maxLength={64}
                  required
                />
              </div>
            </label>

            <label htmlFor="password">
              Password
              <div className="input-wrap password-wrap">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  maxLength={256}
                  required
                />
                <button
                  type="button"
                  className="input-action"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </label>

            {error ? (
              <div className="login-alert error" role="alert">
                {error}
              </div>
            ) : null}

            <button type="submit" className="button primary login-submit" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  Authenticating…
                </>
              ) : (
                <>
                  Enter control plane
                  <ArrowRight size={17} />
                </>
              )}
            </button>
          </form>

          <div className="login-security-note">
            <ShieldCheck size={15} />
            <span>
              Sessions are signed, HTTP-only and expire automatically. All
              actions are attributed to your administrator account.
            </span>
          </div>
        </div>
        <p className="login-legal">
          Unauthorized access is prohibited. Cross Cart Global International
          Express security policy applies.
        </p>
      </section>
    </div>
  );
}
