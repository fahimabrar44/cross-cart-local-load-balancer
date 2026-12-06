import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react';
import { ApiError, api, type LoginCodes } from '../lib/api';
import type { AuthMe, Capabilities, User } from '../types';

interface AuthContextValue {
  user: User | null;
  capabilities: Capabilities | null;
  session: AuthMe | null;
  loading: boolean;
  bootError: string | null;
  login: (identifier: string, password: string, codes?: LoginCodes) => Promise<void>;
  emergencyLogin: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthMe | null>(null);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const loadSession = useCallback(async (): Promise<void> => {
    try {
      const me = await api.me();
      setSession(me);
      setBootError(null);
    } catch (error) {
      setSession(null);
      if (error instanceof ApiError && error.status !== 401 && error.status !== 0) {
        setBootError(error.message);
      } else if (error instanceof ApiError && error.status === 0) {
        setBootError(error.message);
      }
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    void loadSession().finally(() => {
      if (mounted) setLoading(false);
    });
    const onUnauthorized = (): void => setSession(null);
    window.addEventListener('lccg:unauthorized', onUnauthorized);
    return () => {
      mounted = false;
      window.removeEventListener('lccg:unauthorized', onUnauthorized);
    };
  }, [loadSession]);

  useEffect(() => {
    if (!session) return;
    const check = (): void => {
      if (new Date(session.user.expiresAt).getTime() <= Date.now()) {
        setSession(null);
      }
    };
    const timer = window.setInterval(check, 30_000);
    return () => window.clearInterval(timer);
  }, [session]);

  const login = useCallback(
    async (
      identifier: string,
      password: string,
      codes?: LoginCodes
    ): Promise<void> => {
      await api.login(identifier, password, codes);
      const me = await api.me();
      setSession(me);
      setBootError(null);
    },
    []
  );

  const emergencyLogin = useCallback(
    async (username: string, password: string): Promise<void> => {
      await api.emergencyLogin(username, password);
      const me = await api.me();
      setSession(me);
      setBootError(null);
    },
    []
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await api.logout();
    } finally {
      setSession(null);
    }
  }, []);

  const refreshSession = useCallback(async (): Promise<void> => {
    await loadSession();
  }, [loadSession]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      capabilities: session?.capabilities ?? null,
      session,
      loading,
      bootError,
      login,
      emergencyLogin,
      logout,
      refreshSession
    }),
    [session, loading, bootError, login, emergencyLogin, logout, refreshSession]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
