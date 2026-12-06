import { Component, type ErrorInfo, type ReactNode } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation
} from 'react-router-dom';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { ToastProvider } from './contexts/ToastContext';
import { LiveProvider } from './contexts/LiveContext';
import { Layout } from './components/Layout';
import { PageLoader } from './components/Feedback';
import { AccessDenied } from './components/AccessDenied';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { BackendsPage } from './pages/BackendsPage';
import { LogsPage } from './pages/LogsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AuditPage } from './pages/AuditPage';
import { Button } from './components/ui/button';

class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Admin UI render failure', error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="bg-background flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="bg-destructive/12 text-destructive flex size-14 items-center justify-center rounded-2xl">
            <AlertTriangle className="size-7" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight">
            The control plane hit an unexpected error
          </h1>
          <p className="text-muted-foreground max-w-md text-sm">
            {this.state.error.message}
          </p>
          <Button type="button" onClick={() => window.location.reload()}>
            <RefreshCw /> Reload dashboard
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

function ProtectedShell() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <PageLoader label="Verifying administrator session" />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return (
    <LiveProvider>
      <Layout />
    </LiveProvider>
  );
}

function SuperAdminOnly({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== 'superadmin') return <AccessDenied />;
  return <>{children}</>;
}

function AppRoutes() {
  const basename = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';
  return (
    <BrowserRouter basename={basename}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<ProtectedShell />}>
          <Route index element={<OverviewPage />} />
          <Route path="backends" element={<BackendsPage />} />
          <Route path="logs" element={<LogsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route
            path="audit"
            element={
              <SuperAdminOnly>
                <AuditPage />
              </SuperAdminOnly>
            }
          />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <AppRoutes />
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
