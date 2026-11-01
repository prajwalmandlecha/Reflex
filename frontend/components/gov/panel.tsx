'use client';

import { cn } from '@/lib/utils';

export function Panel({
  children,
  className,
  title,
  action,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
  action?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'glass relative flex flex-col rounded-xl',
        className
      )}
    >
      {title && (
        <div className="flex items-center justify-between px-5 pt-4 pb-1">
          <h3 className="text-[13px] font-medium text-ink-primary">{title}</h3>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

export function StatTile({
  label,
  value,
  sub,
  accent,
  className,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  accent?: 'healthy' | 'caution' | 'stopped' | 'accent';
  className?: string;
}) {
  const accentStyles = {
    healthy: { dot: 'bg-emerald-500' },
    caution: { dot: 'bg-amber-500' },
    stopped: { dot: 'bg-rose-500' },
    accent: { dot: 'bg-cyan-500' },
  };

  const currentAccent = accent ? accentStyles[accent] : null;

  return (
    <div
      className={cn(
        'glass relative flex flex-col gap-1 rounded-xl p-5 transition-colors duration-200',
        className
      )}
    >
      <span className="flex items-center gap-2 text-xs text-ink-secondary">
        {currentAccent && (
          <span className={cn('h-1.5 w-1.5 rounded-full', currentAccent.dot)} />
        )}
        {label}
      </span>
      {/* The data is the loudest element on the tile — number first. */}
      <span className="text-[26px] font-medium leading-tight text-ink-primary tabular">
        {value}
      </span>
      {sub && <span className="text-xs text-ink-secondary">{sub}</span>}
    </div>
  );
}
