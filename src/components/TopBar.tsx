import { useState } from 'react';
import {
  ArrowsClockwise,
  DownloadSimple,
  Pulse,
  SlidersHorizontal,
} from '@phosphor-icons/react';
import type { BtcContext } from '../../shared/types';
import { formatPct, formatPrice } from '../utils/format';

interface TopBarProps {
  btcContext: BtcContext | null;
  universeLimit: number;
  minVolumeM: number;
  autoRefreshSec: number;
  nextRefreshIn: number | null;
  isScanning: boolean;
  showInstallButton?: boolean;
  onChangeUniverseLimit: (limit: number) => void;
  onChangeMinVolumeM: (vol: number) => void;
  onChangeAutoRefresh: (sec: number) => void;
  onScanNow: () => void;
  onInstallClick?: () => void;
}

export function TopBar({
  btcContext,
  universeLimit,
  minVolumeM,
  autoRefreshSec,
  nextRefreshIn,
  isScanning,
  showInstallButton,
  onChangeUniverseLimit,
  onChangeMinVolumeM,
  onChangeAutoRefresh,
  onScanNow,
  onInstallClick,
}: TopBarProps) {
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);

  const btcTone =
    btcContext?.regime === 'TRENDING_UP'
      ? 'text-emerald-200 border-emerald-400/30 bg-emerald-400/10'
      : btcContext?.regime === 'TRENDING_DOWN'
        ? 'text-rose-200 border-rose-400/30 bg-rose-400/10'
        : btcContext?.regime === 'VOLATILE_CHOP'
          ? 'text-amber-200 border-amber-400/30 bg-amber-400/10'
          : 'text-slate-300 border-white/10 bg-white/[0.04]';

  return (
    <header
      className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#121720]/90 backdrop-blur-lg"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="mx-auto max-w-[1680px] px-3 py-2.5 sm:px-4">
        <div className="flex items-center justify-between gap-2.5">
          {/* Brand with matching App Icon */}
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src="/favicon.svg"
              alt="NYNM Quant Icon"
              className="h-8 w-8 shrink-0 rounded-lg shadow-sm"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold tracking-tight text-slate-100">
                  NYNM Quant
                </span>
                <span className="hidden whitespace-nowrap rounded-md border border-teal-400/25 bg-teal-400/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-teal-200 lg:inline-block">
                  BINANCE USD-M · M15
                </span>
              </div>
              <p className="truncate text-[11px] text-slate-400">
                <span className="sm:hidden">Binance Futures · M15</span>
                <span className="hidden sm:inline">
                  6-Pillar Scalping &amp; Order Flow Desk
                </span>
              </p>
            </div>
          </div>

          {/* Desktop Live BTC Benchmark Pill */}
          {btcContext && (
            <div className="hidden items-center gap-2.5 rounded-lg border border-white/[0.07] bg-[#181F2B] px-3 py-1.5 xl:flex">
              <div className="flex items-center gap-1.5 text-xs text-slate-400">
                <Pulse size={14} className="text-teal-300" weight="bold" />
                <span className="font-mono font-semibold text-slate-200">BTC</span>
              </div>
              <span className="num text-xs font-semibold text-slate-100">
                ${formatPrice(btcContext.price, 1)}
              </span>
              <span
                className={`num text-xs font-medium ${
                  btcContext.change4hPct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                4h {formatPct(btcContext.change4hPct, 2)}
              </span>
              <span className="num text-[11px] text-slate-400">
                ATR {btcContext.m15AtrPct.toFixed(2)}%
              </span>
              <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${btcTone}`}>
                {btcContext.regimeLabel}
              </span>
            </div>
          )}

          {/* Controls: Desktop inline, Mobile compact buttons */}
          <div className="flex shrink-0 items-center gap-2">
            {/* Desktop filter selectors */}
            <div className="hidden items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#181F2B] px-2.5 py-1.5 text-xs md:flex">
              <SlidersHorizontal size={13} className="text-slate-400" />
              <label htmlFor="universe-limit" className="text-[11px] text-slate-400">
                Top
              </label>
              <select
                id="universe-limit"
                value={universeLimit}
                onChange={(e) => onChangeUniverseLimit(Number(e.target.value))}
                className="num cursor-pointer bg-transparent font-medium text-slate-100 focus:outline-none"
              >
                <option value={16} className="bg-[#151B24]">16 Pair</option>
                <option value={20} className="bg-[#151B24]">20 Pair</option>
                <option value={30} className="bg-[#151B24]">30 Pair</option>
                <option value={40} className="bg-[#151B24]">40 Pair</option>
              </select>
              <span className="mx-1 text-white/10">|</span>
              <label htmlFor="min-vol" className="text-[11px] text-slate-400">
                Vol
              </label>
              <select
                id="min-vol"
                value={minVolumeM}
                onChange={(e) => onChangeMinVolumeM(Number(e.target.value))}
                className="num cursor-pointer bg-transparent font-medium text-slate-100 focus:outline-none"
              >
                <option value={15} className="bg-[#151B24]">$15M+</option>
                <option value={25} className="bg-[#151B24]">$25M+</option>
                <option value={50} className="bg-[#151B24]">$50M+</option>
                <option value={100} className="bg-[#151B24]">$100M+</option>
              </select>
            </div>

            <div className="hidden items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#181F2B] px-2.5 py-1.5 text-xs md:flex">
              <label htmlFor="auto-refresh" className="text-[11px] text-slate-400">
                Auto
              </label>
              <select
                id="auto-refresh"
                value={autoRefreshSec}
                onChange={(e) => onChangeAutoRefresh(Number(e.target.value))}
                className="num cursor-pointer bg-transparent font-medium text-slate-100 focus:outline-none"
              >
                <option value={0} className="bg-[#151B24]">Manual</option>
                <option value={60} className="bg-[#151B24]">60d</option>
                <option value={120} className="bg-[#151B24]">120d</option>
                <option value={300} className="bg-[#151B24]">5m</option>
              </select>
              {autoRefreshSec > 0 && nextRefreshIn !== null && !isScanning && (
                <span className="num text-[11px] text-teal-300">{nextRefreshIn}d</span>
              )}
            </div>

            {/* Mobile settings drawer toggle */}
            <button
              type="button"
              onClick={() => setMobileSettingsOpen((v) => !v)}
              aria-label="Pengaturan scan"
              aria-expanded={mobileSettingsOpen}
              className={`inline-flex cursor-pointer items-center justify-center rounded-lg border p-2 transition md:hidden ${
                mobileSettingsOpen
                  ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                  : 'border-white/[0.08] bg-[#181F2B] text-slate-300'
              }`}
            >
              <SlidersHorizontal size={16} />
            </button>

            {showInstallButton && onInstallClick && (
              <button
                type="button"
                onClick={onInstallClick}
                title="Install NYNM Quant sebagai aplikasi (PWA)"
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.1] bg-[#181F2B] px-2 py-1.5 text-xs font-medium text-slate-200 transition hover:border-teal-400/40 hover:text-teal-200 sm:px-2.5"
              >
                <DownloadSimple size={14} weight="bold" className="text-teal-300" />
                <span className="hidden sm:inline">Install</span>
              </button>
            )}

            <button
              type="button"
              onClick={onScanNow}
              disabled={isScanning}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-teal-300/40 bg-teal-400/90 px-3 py-1.5 text-xs font-semibold text-[#081519] shadow-sm transition hover:bg-teal-300 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 sm:px-3.5"
            >
              <ArrowsClockwise size={14} weight="bold" className={isScanning ? 'animate-spin' : ''} />
              <span>{isScanning ? 'Scanning...' : 'Scan Live'}</span>
            </button>
          </div>
        </div>

        {/* Mobile/Tablet compact live BTC telemetry strip */}
        {btcContext && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#171E2A] px-2.5 py-1.5 text-[11px] xl:hidden">
            <div className="flex items-center gap-2">
              <Pulse size={13} className="shrink-0 text-teal-300" weight="bold" />
              <span className="num font-semibold text-slate-100">
                BTC ${formatPrice(btcContext.price, 0)}
              </span>
              <span
                className={`num ${
                  btcContext.change4hPct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {formatPct(btcContext.change4hPct, 1)}
              </span>
            </div>
            <span className={`truncate rounded border px-1.5 py-0.5 text-[10px] font-medium ${btcTone}`}>
              {btcContext.regimeLabel}
            </span>
          </div>
        )}

        {/* Collapsible Mobile Scan Settings */}
        {mobileSettingsOpen && (
          <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg border border-white/[0.07] bg-[#171E2A] p-2.5 text-xs md:hidden">
            <div>
              <label htmlFor="m-limit" className="block text-[10px] text-slate-400">
                Jumlah Pair
              </label>
              <select
                id="m-limit"
                value={universeLimit}
                onChange={(e) => onChangeUniverseLimit(Number(e.target.value))}
                className="num mt-1 w-full rounded-md border border-white/10 bg-[#10151E] px-2 py-1.5 text-xs text-slate-100"
              >
                <option value={16}>Top 16</option>
                <option value={20}>Top 20</option>
                <option value={30}>Top 30</option>
                <option value={40}>Top 40</option>
              </select>
            </div>
            <div>
              <label htmlFor="m-vol" className="block text-[10px] text-slate-400">
                Min Volume
              </label>
              <select
                id="m-vol"
                value={minVolumeM}
                onChange={(e) => onChangeMinVolumeM(Number(e.target.value))}
                className="num mt-1 w-full rounded-md border border-white/10 bg-[#10151E] px-2 py-1.5 text-xs text-slate-100"
              >
                <option value={15}>$15M+</option>
                <option value={25}>$25M+</option>
                <option value={50}>$50M+</option>
                <option value={100}>$100M+</option>
              </select>
            </div>
            <div>
              <label htmlFor="m-auto" className="block text-[10px] text-slate-400">
                Auto Scan
              </label>
              <select
                id="m-auto"
                value={autoRefreshSec}
                onChange={(e) => onChangeAutoRefresh(Number(e.target.value))}
                className="num mt-1 w-full rounded-md border border-white/10 bg-[#10151E] px-2 py-1.5 text-xs text-slate-100"
              >
                <option value={0}>Manual</option>
                <option value={60}>60 detik</option>
                <option value={120}>120 detik</option>
                <option value={300}>5 menit</option>
              </select>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
