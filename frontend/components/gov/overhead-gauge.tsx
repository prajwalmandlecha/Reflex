'use client';

interface OverheadGaugeProps {
  overheadMs: number;
  governanceMs?: number;
  totalMs: number;
}

export function OverheadGauge({ overheadMs, governanceMs, totalMs }: OverheadGaugeProps) {
  const pct = totalMs > 0 ? (overheadMs / totalMs) * 100 : 0;
  const clampedPct = Math.min(Math.max(pct, 0), 100);

  // Color coding
  let strokeColor = '#3DDC84'; // Green (< 25%)
  if (clampedPct >= 50) strokeColor = '#E5484D'; // Red
  else if (clampedPct >= 25) strokeColor = '#F5A623'; // Amber

  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (clampedPct / 100) * circumference;

  return (
    <div className="glass h-full flex flex-col items-center justify-center p-5 rounded-xl border-white/[0.08]">
      <div className="relative w-28 h-28 flex items-center justify-center">
        <svg className="w-full h-full transform -rotate-90">
          <circle
            cx="56"
            cy="56"
            r={radius}
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="8"
            fill="transparent"
          />
          <circle
            cx="56"
            cy="56"
            r={radius}
            stroke={strokeColor}
            strokeWidth="8"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            fill="transparent"
            className="transition-[stroke-dashoffset] duration-500 ease-out"
          />
        </svg>
        <div className="absolute flex flex-col items-center justify-center text-center">
          <span className="text-xl font-bold font-mono text-ink-primary tabular">{clampedPct.toFixed(1)}%</span>
          <span className="text-[11px] text-ink-secondary font-sans">Overhead</span>
        </div>
      </div>

      <div className="mt-3 text-center space-y-0.5">
        <p className="text-xs font-mono text-ink-secondary tabular">
          Proxy processing: <span className="font-semibold text-ink-primary">{overheadMs.toFixed(2)}ms</span>
        </p>
        <p className="text-[11px] text-ink-secondary/70 font-mono tabular">
          Out of <span className="text-ink-secondary">{totalMs.toFixed(2)}ms</span> total
        </p>
        {governanceMs !== undefined && (
          <p className="text-[11px] text-ink-secondary/70 font-mono tabular">
            Governance stage: <span className="text-ink-secondary">{governanceMs.toFixed(2)}ms</span>
          </p>
        )}
      </div>
    </div>
  );
}
