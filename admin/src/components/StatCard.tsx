import type { LucideIcon } from 'lucide-react';

interface StatCardProps {
  label: string;
  value: string;
  hint?: string;
  icon: LucideIcon;
  tone?: 'green' | 'blue' | 'amber' | 'red' | 'neutral';
  alert?: boolean;
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'green',
  alert = false
}: StatCardProps) {
  return (
    <article className={`stat-card tone-${tone} ${alert ? 'alert' : ''}`}>
      <div className="stat-icon" aria-hidden="true">
        <Icon size={20} strokeWidth={2} />
      </div>
      <div className="stat-copy">
        <span className="stat-label">{label}</span>
        <strong className="stat-value">{value}</strong>
        {hint ? <span className="stat-hint">{hint}</span> : null}
      </div>
    </article>
  );
}
