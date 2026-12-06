import { useEffect, useState } from 'react';
import {
  Activity,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  ScrollText,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  X
} from 'lucide-react';
import {
  NavLink,
  Outlet,
  useLocation,
  useNavigate
} from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { useToast } from '../contexts/ToastContext';
import { initials, roleLabel } from '../lib/format';

const navigation = [
  {
    to: '/',
    label: 'Overview',
    icon: LayoutDashboard,
    end: true,
    superadminOnly: false
  },
  {
    to: '/backends',
    label: 'Backends',
    icon: Server,
    end: false,
    superadminOnly: false
  },
  {
    to: '/logs',
    label: 'Requests & errors',
    icon: ScrollText,
    end: false,
    superadminOnly: false
  },
  {
    to: '/settings',
    label: 'Routing & settings',
    icon: SlidersHorizontal,
    end: false,
    superadminOnly: false
  },
  {
    to: '/audit',
    label: 'Audit trail',
    icon: ShieldCheck,
    end: false,
    superadminOnly: true
  }
] as const;

const pageTitles: Array<[string, string, string]> = [
  ['/backends', 'Backend fleet', 'Health, capacity and circuit state for every node'],
  ['/logs', 'Requests & errors', 'Live traffic telemetry and failure forensics'],
  ['/settings', 'Routing & settings', 'Control how traffic is distributed'],
  ['/audit', 'Audit trail', 'Administrative actions on this gateway'],
  ['/', 'Network overview', 'Global traffic control for Cross Cart infrastructure']
];

function titleFor(pathname: string): [string, string] {
  const match =
    pageTitles.find(([path]) => path !== '/' && pathname.startsWith(path)) ??
    pageTitles[pageTitles.length - 1];
  return [match?.[1] ?? 'Overview', match?.[2] ?? ''];
}

export function Layout() {
  const { user, session, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { push } = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [title, subtitle] = titleFor(location.pathname);

  useEffect(() => {
    setMobileOpen(false);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [location.pathname]);

  useEffect(() => {
    document.title = `${title} · LCCG-LB`;
    return () => undefined;
  }, [title]);

  useEffect(() => {
    document.body.classList.toggle('nav-open', mobileOpen);
    return () => document.body.classList.remove('nav-open');
  }, [mobileOpen]);

  const handleLogout = async (): Promise<void> => {
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch {
      push('Signed out locally. The gateway could not be reached.', 'warning');
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  if (!user) return null;

  return (
    <div className="app-shell">
      <div
        className={`sidebar-overlay ${mobileOpen ? 'visible' : ''}`}
        onClick={() => setMobileOpen(false)}
        aria-hidden="true"
      />
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-mark" aria-hidden="true">
            <Package size={24} strokeWidth={2.2} />
          </div>
          <div className="brand-copy">
            <span className="brand-name">CROSS CART</span>
            <span className="brand-sub">Global Load Balancer</span>
          </div>
          <button
            type="button"
            className="icon-button sidebar-close"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} />
          </button>
        </div>

        <div className="sidebar-status">
          <span className="live-dot" />
          <span>Control plane online</span>
          <Activity size={14} aria-hidden="true" />
        </div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          <span className="nav-section-label">Operations</span>
          {navigation
            .filter((item) => !item.superadminOnly || user.role === 'superadmin')
            .map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `nav-link ${isActive ? 'active' : ''}`
                  }
                >
                  <Icon size={18} strokeWidth={2} aria-hidden="true" />
                  <span>{item.label}</span>
                  {item.superadminOnly ? (
                    <span className="nav-lock">SA</span>
                  ) : null}
                </NavLink>
              );
            })}
        </nav>

        <div className="sidebar-footer">
          <div className="account-card">
            <div className="avatar">{initials(user.username)}</div>
            <div className="account-copy">
              <span className="account-name">{user.username}</span>
              <span className={`role-chip ${user.role}`}>
                {roleLabel(user.role)}
              </span>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => void handleLogout()}
              aria-label="Sign out"
              title="Sign out"
              disabled={loggingOut}
            >
              <LogOut size={17} />
            </button>
          </div>
          <div className="sidebar-version">
            <span>LCCG-LB v{session?.instance.version ?? '1.0.0'}</span>
            <span>{session?.instance.id ?? 'gateway'}</span>
          </div>
        </div>
      </aside>

      <div className="main-shell">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-button menu-button"
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
            >
              <Menu size={20} />
            </button>
            <div className="page-heading">
              <div className="breadcrumb">
                <span>Control plane</span>
                <span className="breadcrumb-sep">/</span>
                <span>{title}</span>
              </div>
              <h1>{title}</h1>
              <p>{subtitle}</p>
            </div>
          </div>
          <div className="topbar-actions">
            <div className="live-pill" title="Dashboard data refreshes automatically">
              <span className="live-dot" />
              Live
            </div>
            <button
              type="button"
              className="icon-button theme-toggle"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <div className="topbar-account" title={user.username}>
              <div className="avatar small">{initials(user.username)}</div>
              <div className="topbar-account-copy">
                <span>{user.username}</span>
                <small>{roleLabel(user.role)}</small>
              </div>
            </div>
          </div>
        </header>

        <main className="page">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
