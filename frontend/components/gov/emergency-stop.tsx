'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { ShieldAlert, Octagon, Play } from 'lucide-react';

/**
 * Emergency Stop control — a deliberately weighty, two-stage control.
 * Stage 1: Press and hold the button (1.5s) to "arm".
 * Stage 2: Confirm in the overlay that appears.
 * Never a single accidental click.
 */
export function EmergencyStopControl({
  onConfirm,
  compact = false,
  isStopped = false,
}: {
  onConfirm: () => void;
  compact?: boolean;
  isStopped?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [earlyReleaseHint, setEarlyReleaseHint] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdStart = useRef<number>(0);
  const HOLD_DURATION = 1500;

  const startHold = useCallback(() => {
    setEarlyReleaseHint(false);
    if (hintTimer.current) {
      clearTimeout(hintTimer.current);
      hintTimer.current = null;
    }
    setHolding(true);
    holdStart.current = Date.now();
    holdTimer.current = setInterval(() => {
      const elapsed = Date.now() - holdStart.current;
      const p = Math.min(100, (elapsed / HOLD_DURATION) * 100);
      setProgress(p);
      if (p >= 100) {
        if (holdTimer.current) clearInterval(holdTimer.current);
        setArmed(true);
        setHolding(false);
        setProgress(0);
      }
    }, 16);
  }, []);

  const cancelHold = useCallback((showHint = false) => {
    if (holdTimer.current) clearInterval(holdTimer.current);
    setHolding((wasHolding) => {
      if (wasHolding && showHint) {
        setEarlyReleaseHint(true);
        if (hintTimer.current) clearTimeout(hintTimer.current);
        hintTimer.current = setTimeout(() => setEarlyReleaseHint(false), 2000);
      }
      return false;
    });
    setProgress(0);
  }, []);

  useEffect(() => {
    return () => {
      if (holdTimer.current) clearInterval(holdTimer.current);
      if (hintTimer.current) clearTimeout(hintTimer.current);
    };
  }, []);

  if (isStopped) {
    return (
      <button
        onClick={onConfirm}
        className={cn(
          'flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/20 px-4 py-2',
          'font-mono text-xs font-bold text-emerald-400',
          'backdrop-blur-md transition-[background-color,color,border-color] hover:bg-emerald-500 hover:text-black shadow-[0_0_20px_-4px_rgba(52,211,153,0.4)] cursor-pointer',
          compact && 'px-3 py-1.5 text-[11px]'
        )}
      >
        <Play className={cn(compact ? 'h-3.5 w-3.5' : 'h-4 w-4')} />
        Start / Resume Fleet
      </button>
    );
  }

  if (armed) {
    return (
      <div className="flex items-center gap-2">
        <button
          onClick={() => {
            setArmed(false);
            onConfirm();
          }}
          className={cn(
            'group flex items-center gap-2 rounded-xl border border-signal-stopped/30 bg-signal-stopped/15 px-4 py-2 cursor-pointer',
            'font-mono text-xs font-semibold text-signal-stopped',
            'backdrop-blur-md transition-[background-color,color,border-color] hover:bg-signal-stopped hover:text-white',
            'shadow-[0_0_20px_-4px_rgba(229,72,77,0.4)]',
            compact && 'px-3 py-1.5 text-[11px]'
          )}
        >
          <Octagon className={cn(compact ? 'h-3.5 w-3.5' : 'h-4 w-4')} />
          Confirm Stop
        </button>
        <button
          onClick={() => setArmed(false)}
          className={cn(
            'rounded-xl border border-white/[0.08] bg-white/5 px-3 py-2 font-mono text-xs text-ink-secondary backdrop-blur-md cursor-pointer',
            'transition-colors hover:text-ink-primary',
            compact && 'px-2 py-1.5 text-[11px]'
          )}
        >
          Disarm
        </button>
      </div>
    );
  }

  return (
    <div className="relative">
      <button
        onMouseDown={startHold}
        onMouseUp={() => cancelHold(true)}
        onMouseLeave={() => cancelHold(false)}
        onBlur={() => cancelHold(false)}
        onTouchStart={startHold}
        onTouchEnd={() => cancelHold(true)}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
            e.preventDefault();
            startHold();
          }
        }}
        onKeyUp={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            cancelHold(true);
          }
        }}
        className={cn(
          'group relative flex items-center gap-2 overflow-hidden rounded-xl border px-4 py-2 cursor-pointer',
          'font-mono text-xs font-semibold backdrop-blur-md transition-[background-color,color,border-color]',
          compact && 'px-3 py-1.5 text-[11px]',
          holding
            ? 'border-signal-stopped/40 bg-signal-stopped/10 text-signal-stopped shadow-[0_0_24px_-4px_rgba(229,72,77,0.4)]'
            : 'border-signal-stopped/20 bg-signal-stopped/5 text-signal-stopped/80 hover:border-signal-stopped/40 hover:bg-signal-stopped/10 hover:text-signal-stopped'
        )}
        title="Press and hold 1.5s to arm emergency stop"
        aria-label="Emergency stop — press and hold 1.5s to arm"
      >
        <ShieldAlert className={cn(compact ? 'h-3.5 w-3.5' : 'h-4 w-4')} />
        <span>Emergency Stop</span>
        {holding && (
          <span
            className="absolute bottom-0 left-0 h-0.5 bg-signal-stopped transition-[width] duration-150 ease-out"
            style={{ width: `${progress}%` }}
          />
        )}
      </button>
      {(holding || earlyReleaseHint) && (
        <span className="pointer-events-none absolute top-full right-0 mt-1.5 z-50 whitespace-nowrap rounded-md border border-signal-stopped/30 bg-[#0b1018]/95 px-2.5 py-1 shadow-lg font-mono text-[11px] text-signal-stopped">
          {holding ? 'Keep holding to arm…' : 'Press and hold 1.5s to arm emergency stop'}
        </span>
      )}
    </div>
  );
}
