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
  Sun
} from 'lucide-react';
import {
  NavLink,
  Outlet,
  useLocation,
  useNavigate
} from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { useLive } from '../contexts/LiveContext';
import { useToast } from '../contexts/ToastContext';
import { initials, roleLabel } from '../lib/format';
import { cn } from '@/lib/utils';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger
} from '@/components/ui/sheet';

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

function Brand() {
  return (
    <div className="flex items-center gap-3 px-2">
      <div className="bg-primary text-primary-foreground flex size-10 items-center justify-center rounded-xl shadow-sm">
        <Package className="size-[22px]" strokeWidth={2.2} />
      </div>
      <div className="flex flex-col">
        <span className="text-sm font-bold tracking-[0.14em]">CROSS CART</span>
        <span className="text-muted-foreground text-[11px]">
          Global Load Balancer
        </span>
      </div>
    </div>
  );
}

function NavItems({ role }: { role: string }) {
  return (
    <nav className="flex flex-col gap-1" aria-label="Primary navigation">
      <span className="text-muted-foreground px-3 pt-1 pb-2 text-[10px] font-semibold tracking-[0.16em] uppercase">
        Operations
      </span>
      {navigation
        .filter((item) => !item.superadminOnly || role === 'superadmin')
        .map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cn(
                  'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-primary/12 text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )
              }
            >
              <Icon className="size-[18px]" strokeWidth={2} />
              <span className="flex-1">{item.label}</span>
              {item.superadminOnly ? (
                <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[9px] font-semibold">
                  SA
                </span>
              ) : null}
            </NavLink>
          );
        })}
    </nav>
  );
}

function SidebarFooter({
  onLogout,
  loggingOut
}: {
  onLogout: () => void;
  loggingOut: boolean;
}) {
  const { user, session } = useAuth();
  if (!user) return null;
  return (
    <div className="mt-auto space-y-3 border-t px-2 pt-4">
      <div className="flex items-center gap-3">
        <Avatar>
          <AvatarFallback>{initials(user.username)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={user.username}>
            {user.name || user.username}
          </p>
          <p className="text-muted-foreground truncate text-xs">
            {roleLabel(user.role)}
            {user.backendName ? ` · via ${user.backendName}` : ''}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onLogout}
          disabled={loggingOut}
          aria-label="Sign out"
          title="Sign out"
        >
          <LogOut className="size-4" />
        </Button>
      </div>
      <div className="text-muted-foreground flex items-center justify-between px-1 pb-1 text-[10px]">
        <span>LCCG-LB v{session?.instance.version ?? '1.0.0'}</span>
        <span className="truncate">{session?.instance.id ?? 'gateway'}</span>
      </div>
    </div>
  );
}

export function Layout() {
  const { user, session, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { status } = useLive();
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
  }, [title]);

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

  const liveTone =
    status === 'live'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      : status === 'connecting'
        ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
        : 'border-border bg-muted text-muted-foreground';

  return (
    <div className="bg-background flex min-h-screen">
      <aside className="bg-sidebar sticky top-0 hidden h-screen w-64 shrink-0 flex-col gap-6 border-r px-3 py-5 lg:flex">
        <Brand />
        <div className="bg-muted/60 mx-2 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
          </span>
          <span className="text-muted-foreground flex-1">
            Control plane online
          </span>
          <Activity className="text-muted-foreground size-3.5" />
        </div>
        <NavItems role={user.role} />
        <SidebarFooter
          onLogout={() => void handleLogout()}
          loggingOut={loggingOut}
        />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="bg-background/85 sticky top-0 z-30 border-b backdrop-blur">
          <div className="flex items-center gap-3 px-4 py-3 lg:px-6">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="lg:hidden"
                  aria-label="Open navigation"
                >
                  <Menu className="size-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-72 p-0">
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <div className="flex h-full flex-col gap-6 px-3 py-5">
                  <Brand />
                  <NavItems role={user.role} />
                  <SidebarFooter
                    onLogout={() => void handleLogout()}
                    loggingOut={loggingOut}
                  />
                </div>
              </SheetContent>
            </Sheet>

            <div className="min-w-0 flex-1">
              <p className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
                <span>Control plane</span>
                <span>/</span>
                <span className="text-foreground font-medium">{title}</span>
              </p>
              <div className="flex items-baseline gap-3">
                <h1 className="truncate text-lg font-semibold tracking-tight lg:text-xl">
                  {title}
                </h1>
                <p className="text-muted-foreground hidden truncate text-xs xl:block">
                  {subtitle}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <Badge
                variant="outline"
                className={cn('hidden gap-1.5 sm:inline-flex', liveTone)}
                title="Admin event stream status"
              >
                <span className="size-1.5 rounded-full bg-current" />
                {status === 'live'
                  ? 'Live'
                  : status === 'connecting'
                    ? 'Connecting'
                    : 'Polling'}
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={toggleTheme}
                aria-label={
                  theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
                }
                title={
                  theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
                }
              >
                {theme === 'dark' ? (
                  <Sun className="size-[18px]" />
                ) : (
                  <Moon className="size-[18px]" />
                )}
              </Button>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-9 gap-2 px-1.5 sm:px-2"
                    aria-label="Account menu"
                  >
                    <Avatar className="size-7">
                      <AvatarFallback className="text-[10px]">
                        {initials(user.username)}
                      </AvatarFallback>
                    </Avatar>
                    <span className="hidden text-left sm:block">
                      <span className="block max-w-36 truncate text-xs font-medium">
                        {user.username}
                      </span>
                      <span className="text-muted-foreground block text-[10px]">
                        {roleLabel(user.role)}
                      </span>
                    </span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel>
                    <span className="block text-sm font-medium">
                      {user.name || user.username}
                    </span>
                    <span className="text-muted-foreground text-xs font-normal">
                      {roleLabel(user.role)}
                    </span>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled>
                    <Server className="size-4" />
                    {user.backendName
                      ? `${user.backendName} · ${user.region ?? 'backend'}`
                      : 'Emergency gateway login'}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled>
                    <ShieldCheck className="size-4" />
                    {user.backendRole ?? 'Gateway account'}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => void handleLogout()}
                    disabled={loggingOut}
                  >
                    <LogOut className="size-4" />
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 lg:px-6 lg:py-6">
          <Outlet />
        </main>

        <footer className="text-muted-foreground border-t px-4 py-3 text-[11px] lg:px-6">
          Cross Cart Global International Express · {session?.instance.id ?? 'LCCG-LB'}
        </footer>
      </div>
    </div>
  );
}
