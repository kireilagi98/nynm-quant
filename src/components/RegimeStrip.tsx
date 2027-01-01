import { useEffect, useState } from 'react';
import {
  ChartBar,
  Pulse,
  ShieldCheck,
  WarningDiamond,
} from '@phosphor-icons/react';
import type { ScanResponse } from '../../shared/types';
import { formatPct, formatRelativeTime } from '../utils/format';

interface RegimeStripProps {
  data: ScanResponse | null;
  isScanning: boolean;
}

export function RegimeStrip({ data, isScanning }: RegimeStripProps) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 15_000);
    return () => window.clearInterval(id);
  }, []);

  if (!data) {
    return (
      <section className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 sm:gap-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="surface-card h-[84px] animate-pulse rounded-xl p-3.5"
          />
        ))}
      </section>
    );
  }

  const { marketBreadth: mb, btcContext: btc } = data;
  const total = Math.max(1, data.analyzedCount);
  const longPct = Math.round((mb.bullishCount / total) * 100);
  const shortPct = Math.round((mb.bearishCount / total) * 100);
  const neutralPct = Math.max(0, 100 - longPct - shortPct);

  const volEnv =
    mb.avgAtrPct >= 0.45 && mb.avgAtrPct <= 1.75
      ? { label: 'Optimal Scalping', cls: 'text-emerald-300' }
      : mb.avgAtrPct < 0.45
        ? { label: 'Volatilitas Rendah', cls: 'text-amber-300' }
        : { label: 'Volatilitas Tinggi', cls: 'text-rose-300' };

  return (
    <section className="space-y-2.5">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 sm:gap-3">
        {/* Card 1: Prime Setups */}
        <div className="surface-card rounded-xl px-3 py-2.5 sm:px-4 sm:py-3">
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-medium uppercase tracking-wider text-slate-400 sm:text-[11px]">
              Setup Layak
            </span>
            <ShieldCheck size={15} className="shrink-0 text-emerald-300" weight="bold" />
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="num text-xl font-bold text-slate-100 sm:text-2xl">{mb.primeCount}</span>
            <span className="text-[11px] font-medium text-emerald-300 sm:text-xs">Prime A+/A</span>
            <span className="num hidden text-xs text-slate-400 sm:inline">
              · {mb.actionableCount} B+
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500 sm:text-[11px]">
            <span className="num truncate">
              {data.analyzedCount} pair · {(data.durationMs / 1000).toFixed(1)}d
            </span>
            <span className="shrink-0">{isScanning ? 'Sync...' : formatRelativeTime(data.scannedAt)}</span>
          </div>
        </div>

        {/* Card 2: Market Breadth */}
        <div className="surface-card rounded-xl px-3 py-2.5 sm:px-4 sm:py-3">
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-medium uppercase tracking-wider text-slate-400 sm:text-[11px]">
              Breadth M15
            </span>
            <ChartBar size={15} className="shrink-0 text-teal-300" weight="bold" />
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 text-[11px] sm:text-xs">
            <span className="num font-semibold text-emerald-300">L {mb.bullishCount}</span>
            <span className="num font-semibold text-rose-300">S {mb.bearishCount}</span>
            <span className="num text-slate-400">W {mb.neutralCount}</span>
          </div>
          <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div style={{ width: `${longPct}%` }} className="bg-emerald-400/85" />
            <div style={{ width: `${neutralPct}%` }} className="bg-slate-500/70" />
            <div style={{ width: `${shortPct}%` }} className="bg-rose-400/85" />
          </div>
          <div className="mt-1 flex justify-between text-[10px] text-slate-500 sm:text-[11px]">
            <span className="num">{longPct}% Bull</span>
            <span className="num">{shortPct}% Bear</span>
          </div>
        </div>

        {/* Card 3: Volatility & Spread */}
        <div className="surface-card rounded-xl px-3 py-2.5 sm:px-4 sm:py-3">
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-medium uppercase tracking-wider text-slate-400 sm:text-[11px]">
              Volatilitas &amp; Biaya
            </span>
            <Pulse size={15} className="shrink-0 text-teal-300" weight="bold" />
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="num text-xl font-bold text-slate-100 sm:text-2xl">
              {mb.avgAtrPct.toFixed(2)}%
            </span>
            <span className="text-[11px] text-slate-400">ATR</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] sm:text-[11px]">
            <span className={volEnv.cls}>{volEnv.label}</span>
            <span className="num text-slate-400">{mb.avgSpreadBps.toFixed(1)} bps</span>
          </div>
        </div>

        {/* Card 4: BTC Benchmark & Funding */}
        <div className="surface-card rounded-xl px-3 py-2.5 sm:px-4 sm:py-3">
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-medium uppercase tracking-wider text-slate-400 sm:text-[11px]">
              BTC &amp; Funding
            </span>
            <span className="num hidden text-[10px] text-slate-500 sm:inline">
              {data.usedWeight1m !== null ? `API ${data.usedWeight1m}/2400` : 'Direct Binance'}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {(['H4', 'H1', 'M15'] as const).map((tf) => {
              const b = tf === 'H4' ? btc.h4Bias : tf === 'H1' ? btc.h1Bias : btc.m15Bias;
              const cls =
                b === 'LONG'
                  ? 'border-emerald-400/30 bg-emerald-400/12 text-emerald-200'
                  : b === 'SHORT'
                    ? 'border-rose-400/30 bg-rose-400/12 text-rose-200'
                    : 'border-white/10 bg-white/[0.04] text-slate-400';
              return (
                <span key={tf} className={`num rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${cls}`}>
                  {tf}:{b === 'NEUTRAL' ? 'F' : b[0]}
                </span>
              );
            })}
            <span className="num ml-auto text-[11px] text-slate-300">
              ER {btc.kaufmanER.toFixed(2)}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400 sm:text-[11px]">
            <span className="num">1h {formatPct(btc.change1hPct, 2)}</span>
            <span className="num">
              Fund {mb.avgFundingBps >= 0 ? '+' : ''}
              {mb.avgFundingBps.toFixed(1)}b
            </span>
          </div>
        </div>
      </div>

      {btc.warning && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-100">
          <WarningDiamond size={16} weight="fill" className="mt-0.5 shrink-0 text-amber-300" />
          <span>
            <strong className="font-semibold text-amber-200">Peringatan Rezim BTC:</strong>{' '}
            {btc.warning}
          </span>
        </div>
      )}
    </section>
  );
}
