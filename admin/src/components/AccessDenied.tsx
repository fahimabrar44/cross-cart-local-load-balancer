import { ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';

export function AccessDenied() {
  return (
    <div className="mx-auto flex min-h-[55vh] max-w-md flex-col items-center justify-center gap-3 text-center">
      <div className="bg-amber-500/12 text-amber-600 dark:text-amber-400 flex size-14 items-center justify-center rounded-2xl">
        <ShieldAlert className="size-7" />
      </div>
      <span className="text-muted-foreground text-xs font-semibold tracking-[0.2em] uppercase">
        403 · Super Admin only
      </span>
      <h2 className="text-xl font-semibold tracking-tight">
        This area requires elevated access
      </h2>
      <p className="text-muted-foreground text-sm leading-relaxed">
        Your Admin account can operate the gateway, but the audit trail and
        security-sensitive controls are restricted to Super Admin sessions.
      </p>
      <Button asChild className="mt-2">
        <Link to="/">Return to overview</Link>
      </Button>
    </div>
  );
}
