import type { Direction, EntryReadiness, GateStatus, Grade, SignalFreshness } from '../../shared/types';

export function formatLocalClock(timestampMs: number | null | undefined): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '—';
  const d = new Date(timestampMs);
  return d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function freshnessBadgeClass(f: SignalFreshness): string {
  switch (f) {
    case 'FRESH':
      return 'bg-emerald-400/16 text-emerald-200 border-emerald-400/35';
    case 'CONTINUATION':
      return 'bg-teal-400/14 text-teal-200 border-teal-400/30';
    case 'LATE':
      return 'bg-amber-400/14 text-amber-200 border-amber-400/30';
    case 'NONE':
      return 'bg-white/[0.04] text-slate-400 border-white/10';
  }
}

export function readinessBadgeClass(r: EntryReadiness): string {
  switch (r) {
    case 'IN_ZONE':
      return 'bg-emerald-400/15 text-emerald-200 border-emerald-400/30';
    case 'WAIT_PULLBACK':
      return 'bg-sky-400/14 text-sky-200 border-sky-400/30';
    case 'OVEREXTENDED':
      return 'bg-rose-400/15 text-rose-200 border-rose-400/30';
    case 'NO_SETUP':
      return 'bg-white/[0.04] text-slate-400 border-white/10';
  }
}

export function formatPrice(value: number, precision?: number): string {
  if (!Number.isFinite(value)) return '—';
  if (typeof precision === 'number' && precision >= 0 && precision <= 8) {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: Math.min(precision, 6),
      maximumFractionDigits: Math.min(precision, 8),
    });
  }
  if (value >= 1000) return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (value >= 1) return value.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 4 });
  return value.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(0)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function formatPct(value: number, decimals = 2, showSign = true): string {
  if (!Number.isFinite(value)) return '—';
  const sign = showSign && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(decimals)}%`;
}

export function formatFundingCountdown(nextFundingTime: number): string {
  if (!nextFundingTime) return '—';
  const diffMs = Math.max(0, nextFundingTime - Date.now());
  const totalMin = Math.floor(diffMs / 60_000);
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `${hrs}j ${String(mins).padStart(2, '0')}m`;
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 5) return 'baru saja';
  if (diffSec < 60) return `${diffSec}d lalu`;
  const min = Math.floor(diffSec / 60);
  return `${min}m lalu`;
}

export function gradeBadgeClass(grade: Grade): string {
  switch (grade) {
    case 'A+':
      return 'bg-emerald-400/16 text-emerald-200 border-emerald-400/35';
    case 'A':
      return 'bg-teal-400/16 text-teal-200 border-teal-400/35';
    case 'B':
      return 'bg-sky-400/14 text-sky-200 border-sky-400/30';
    case 'C':
      return 'bg-amber-400/14 text-amber-200 border-amber-400/30';
    case 'AVOID':
      return 'bg-rose-400/14 text-rose-200 border-rose-400/30';
  }
}

export function directionBadgeClass(dir: Direction): string {
  switch (dir) {
    case 'LONG':
      return 'bg-emerald-400/14 text-emerald-200 border-emerald-400/30';
    case 'SHORT':
      return 'bg-rose-400/14 text-rose-200 border-rose-400/30';
    case 'NEUTRAL':
      return 'bg-slate-400/12 text-slate-300 border-slate-400/20';
  }
}

export function gateColorClass(status: GateStatus): string {
  switch (status) {
    case 'PASS':
      return 'bg-emerald-400/90';
    case 'WARN':
      return 'bg-amber-300/90';
    case 'FAIL':
      return 'bg-rose-400/90';
  }
}

export function gatePillClass(status: GateStatus): string {
  switch (status) {
    case 'PASS':
      return 'bg-emerald-400/14 text-emerald-200 border-emerald-400/30';
    case 'WARN':
      return 'bg-amber-400/14 text-amber-200 border-amber-400/30';
    case 'FAIL':
      return 'bg-rose-400/14 text-rose-200 border-rose-400/30';
  }
}
