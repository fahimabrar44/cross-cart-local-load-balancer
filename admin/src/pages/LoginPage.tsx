import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  Globe2,
  KeyRound,
  Loader2,
  LockKeyhole,
  Moon,
  Package,
  ShieldCheck,
  Sun
} from 'lucide-react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { api, ApiError } from '../lib/api';
import type { AuthConfig } from '../types';
import { PageLoader } from '../components/Feedback';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';

interface LocationState {
  from?: { pathname?: string };
}

type Stage = 'password' | 'two-factor';

export function LoginPage() {
  const { user, loading, login, emergencyLogin, bootError } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [stage, setStage] = useState<Stage>('password');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [emergency, setEmergency] = useState(false);
  const [emergencyUser, setEmergencyUser] = useState('');
  const [emergencyPassword, setEmergencyPassword] = useState('');
  const fromPath =
    (location.state as LocationState | null)?.from?.pathname || '/';

  useEffect(() => {
    const controller = new AbortController();
    void api
      .authConfig(controller.signal)
      .then(setAuthConfig)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  if (loading) return <PageLoader label="Verifying control plane access" />;
  if (user) return <Navigate to={fromPath} replace />;

  const goHome = (): void => {
    navigate(fromPath, { replace: true });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);

    if (emergency) {
      if (!emergencyUser.trim() || !emergencyPassword) {
        setError('Enter the emergency gateway username and password.');
        return;
      }
      setSubmitting(true);
      try {
        await emergencyLogin(emergencyUser.trim(), emergencyPassword);
        goHome();
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : 'Emergency sign-in failed. Check the gateway connection.'
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!identifier.trim() || !password) {
      setError('Enter the phone number or email and password for your backend account.');
      return;
    }
    if (stage === 'two-factor') {
      if (useRecovery ? recoveryCode.trim().length < 6 : !/^\d{6}$/.test(totpCode)) {
        setError(
          useRecovery
            ? 'Enter a valid recovery code.'
            : 'Enter the 6-digit code from your authenticator app.'
        );
        return;
      }
    }

    setSubmitting(true);
    try {
      await login(
        identifier.trim(),
        password,
        stage === 'two-factor'
          ? useRecovery
            ? { recoveryCode: recoveryCode.trim() }
            : { totpCode: totpCode.trim() }
          : {}
      );
      goHome();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TWO_FACTOR_REQUIRED') {
        setStage('two-factor');
        setError(null);
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in. Check the gateway connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-background grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[#062117] text-white lg:flex lg:flex-col lg:justify-between lg:p-10">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            background:
              'radial-gradient(circle at 20% 20%, rgba(43,226,139,0.20), transparent 42%), radial-gradient(circle at 85% 75%, rgba(20,184,166,0.18), transparent 45%)'
          }}
        />
        <div className="relative flex items-center gap-3">
          <div className="flex size-11 items-center justify-center rounded-xl bg-[#2be28b] text-[#062117] shadow-lg shadow-emerald-500/20">
            <Package className="size-6" strokeWidth={2.2} />
          </div>
          <div>
            <p className="text-sm font-bold tracking-[0.18em]">CROSS CART</p>
            <p className="text-xs text-emerald-100/60">
              Global Load Balancer
            </p>
          </div>
        </div>

        <div className="relative max-w-xl space-y-6">
          <Badge
            variant="outline"
            className="border-emerald-300/25 bg-emerald-400/10 text-emerald-100"
          >
            <ShieldCheck className="size-3.5" />
            Administrative control plane
          </Badge>
          <h1 className="text-4xl leading-[1.05] font-semibold tracking-tight xl:text-5xl">
            One gateway.
            <br />
            <span className="text-[#2be28b]">Every node.</span>
            <br />
            Complete control.
          </h1>
          <p className="max-w-md text-sm leading-relaxed text-emerald-50/70">
            Sign in with the same account you use across the LCCG backend.
            The gateway verifies your role against a live backend and only
            admits Admin and Super Admin accounts.
          </p>

          <div className="grid max-w-md grid-cols-2 gap-3">
            {[
              ['6', 'LCCG backends'],
              ['ADMIN', 'Minimum role'],
              ['2FA', 'Supported'],
              ['SSE', 'Live telemetry']
            ].map(([value, label]) => (
              <div
                key={label}
                className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3"
              >
                <p className="text-lg font-semibold text-[#2be28b]">{value}</p>
                <p className="text-[11px] text-emerald-100/55">{label}</p>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 text-xs text-emerald-100/55">
            <Globe2 className="size-3.5" />
            Oregon · Ohio · Singapore · Frankfurt
          </div>
        </div>

        <div className="relative flex items-center gap-2 text-[11px] text-emerald-100/45">
          <span className="size-1.5 rounded-full bg-[#2be28b]" />
          Secure administrative access · Cross Cart Global International Express
        </div>
      </section>

      <section className="flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 lg:justify-end lg:px-8">
          <div className="flex items-center gap-2 lg:hidden">
            <div className="bg-primary text-primary-foreground flex size-9 items-center justify-center rounded-lg">
              <Package className="size-5" />
            </div>
            <div>
              <p className="text-xs font-bold tracking-[0.14em]">CROSS CART</p>
              <p className="text-muted-foreground text-[10px]">LCCG-LB</p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label={
              theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
            }
          >
            {theme === 'dark' ? <Sun /> : <Moon />}
          </Button>
        </div>

        <div className="flex flex-1 items-center justify-center px-5 pb-10">
          <Card className="w-full max-w-md shadow-none">
            <CardHeader className="space-y-2 px-6 pt-6">
              <div className="bg-primary/10 text-primary mb-1 flex size-11 items-center justify-center rounded-xl">
                {emergency ? (
                  <KeyRound className="size-5" />
                ) : (
                  <LockKeyhole className="size-5" />
                )}
              </div>
              <CardTitle className="text-xl">
                {emergency
                  ? 'Emergency gateway access'
                  : stage === 'two-factor'
                    ? 'Two-factor verification'
                    : 'Sign in to the control plane'}
              </CardTitle>
              <CardDescription>
                {emergency
                  ? 'Local gateway account for break-glass access when backend authentication is unavailable.'
                  : stage === 'two-factor'
                    ? `Signed in as ${identifier}. Enter the code from your authenticator app or use a recovery code.`
                    : 'Use your LCCG phone or email. Your role is checked against the backend before a gateway session is issued.'}
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 px-6 pb-6">
              {bootError ? (
                <Alert>
                  <ShieldCheck />
                  <div>
                    <AlertTitle>Gateway status</AlertTitle>
                    <AlertDescription>{bootError}</AlertDescription>
                  </div>
                </Alert>
              ) : null}

              {authConfig && !emergency ? (
                <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border bg-muted/40 px-3 py-2 text-[11px]">
                  <Badge
                    variant={authConfig.healthyBackends > 0 ? 'success' : 'destructive'}
                  >
                    {authConfig.healthyBackends}/{authConfig.totalBackends} backends
                  </Badge>
                  <span>Fleet authentication via {authConfig.instanceId}</span>
                </div>
              ) : null}

              {stage === 'two-factor' && !emergency ? (
                <div className="rounded-lg border bg-muted/40 px-3 py-2 text-xs">
                  <span className="text-muted-foreground">Account</span>{' '}
                  <strong>{identifier}</strong>
                </div>
              ) : null}

              <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
                {emergency ? (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="emergency-user">Gateway username</Label>
                      <Input
                        id="emergency-user"
                        autoComplete="username"
                        value={emergencyUser}
                        onChange={(event) => setEmergencyUser(event.target.value)}
                        placeholder="emergency-admin"
                        maxLength={64}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="emergency-password">Password</Label>
                      <Input
                        id="emergency-password"
                        type="password"
                        autoComplete="current-password"
                        value={emergencyPassword}
                        onChange={(event) => setEmergencyPassword(event.target.value)}
                        placeholder="Enter the emergency password"
                        maxLength={256}
                        required
                      />
                    </div>
                  </>
                ) : stage === 'password' ? (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="identifier">Phone or email</Label>
                      <Input
                        id="identifier"
                        name="identifier"
                        type="text"
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={identifier}
                        onChange={(event) => setIdentifier(event.target.value)}
                        placeholder="you@example.com or 01XXXXXXXXX"
                        maxLength={120}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="password">Password</Label>
                      <div className="relative">
                        <Input
                          id="password"
                          name="password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          placeholder="Enter your password"
                          maxLength={128}
                          className="pr-10"
                          required
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="absolute top-1/2 right-1.5 -translate-y-1/2"
                          onClick={() => setShowPassword((value) => !value)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                        >
                          {showPassword ? <EyeOff /> : <Eye />}
                        </Button>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="totp">
                        {useRecovery ? 'Recovery code' : 'Authenticator code'}
                      </Label>
                      {useRecovery ? (
                        <Input
                          id="totp"
                          value={recoveryCode}
                          onChange={(event) => setRecoveryCode(event.target.value)}
                          placeholder="Enter a recovery code"
                          autoComplete="one-time-code"
                          maxLength={32}
                          required
                        />
                      ) : (
                        <Input
                          id="totp"
                          value={totpCode}
                          onChange={(event) =>
                            setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="000000"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          className="text-center font-mono text-lg tracking-[0.4em]"
                          autoFocus
                          required
                        />
                      )}
                      <button
                        type="button"
                        className="text-primary text-xs underline-offset-4 hover:underline"
                        onClick={() => {
                          setUseRecovery((value) => !value);
                          setTotpCode('');
                          setRecoveryCode('');
                          setError(null);
                        }}
                      >
                        {useRecovery
                          ? 'Use an authenticator code instead'
                          : 'Use a recovery code instead'}
                      </button>
                    </div>
                  </>
                )}

                {error ? (
                  <Alert variant="destructive">
                    <ShieldCheck />
                    <div>
                      <AlertTitle>Sign-in failed</AlertTitle>
                      <AlertDescription>{error}</AlertDescription>
                    </div>
                  </Alert>
                ) : null}

                <Button type="submit" className="w-full" disabled={submitting}>
                  {submitting ? (
                    <>
                      <Loader2 className="animate-spin" />
                      Authenticating…
                    </>
                  ) : (
                    <>
                      {emergency
                        ? 'Enter emergency mode'
                        : stage === 'two-factor'
                          ? 'Verify and enter'
                          : 'Enter control plane'}
                      <ArrowRight />
                    </>
                  )}
                </Button>

                {stage === 'two-factor' && !emergency ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    onClick={() => {
                      setStage('password');
                      setTotpCode('');
                      setRecoveryCode('');
                      setUseRecovery(false);
                      setError(null);
                    }}
                  >
                    Back to password
                  </Button>
                ) : null}
              </form>

              {authConfig?.emergencyLoginEnabled ? (
                <>
                  <Separator />
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground flex w-full items-center justify-center gap-1.5 text-xs transition-colors"
                    onClick={() => {
                      setEmergency((value) => !value);
                      setError(null);
                      setStage('password');
                    }}
                  >
                    <KeyRound className="size-3.5" />
                    {emergency
                      ? 'Return to backend sign-in'
                      : 'Use emergency gateway access'}
                  </button>
                </>
              ) : null}

              <p className="text-muted-foreground text-center text-[11px] leading-relaxed">
                Sessions are signed, HTTP-only and expire automatically. Backend
                passwords are never stored by the gateway.
              </p>
            </CardContent>
          </Card>
        </div>

        <p className="text-muted-foreground px-6 pb-5 text-center text-[10px] leading-relaxed">
          Unauthorized access is prohibited. Cross Cart Global International
          Express security policy applies.
        </p>
      </section>
    </div>
  );
}
