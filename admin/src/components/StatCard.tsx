import type { LucideIcon } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface StatCardProps {
  label: string;
  value: string;
  hint?: string;
  icon: LucideIcon;
  tone?: 'green' | 'blue' | 'amber' | 'red' | 'neutral';
  alert?: boolean;
}

const tones: Record<NonNullable<StatCardProps['tone']>, string> = {
  green: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
  blue: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
  amber: 'bg-amber-500/12 text-amber-600 dark:text-amber-400',
  red: 'bg-red-500/12 text-red-600 dark:text-red-400',
  neutral: 'bg-muted text-muted-foreground'
};

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'green',
  alert = false
}: StatCardProps) {
  return (
    <Card
      className={cn(
        'gap-0 py-0 shadow-none transition-colors',
        alert && 'border-amber-500/40'
      )}
    >
      <CardContent className="flex items-start gap-3 px-4 py-4">
        <div
          className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-lg',
            tones[tone]
          )}
          aria-hidden="true"
        >
          <Icon className="size-[18px]" />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            {label}
          </p>
          <p className="text-2xl leading-none font-semibold tracking-tight">
            {value}
          </p>
          {hint ? (
            <p className="text-muted-foreground truncate text-xs" title={hint}>
              {hint}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
