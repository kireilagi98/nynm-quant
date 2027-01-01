import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUp,
  ChartLineUp,
  CheckCircle,
  Clock,
  ClockCounterClockwise,
  CurrencyDollar,
  Flame,
  Lightning,
  Play,
  SlidersHorizontal,
  Stop,
  Trash,
  Warning,
  XCircle,
} from '@phosphor-icons/react';
import type {
  BacktestConfig,
  BacktestEquityPoint,
  BacktestMinGrade,
  BacktestResult,
  PaperAccountState,
  PaperCloseReason,
  PaperConfig,
  PaperTradeRecord,
} from '../../shared/paperTypes';
import {
  computeAccountMetrics,
  computePositionUnrealizedPnl,
} from '../../shared/paperEngine';
import { runHistoricalBacktest, type BacktestProgress } from '../../shared/backtestEngine';
import { browserBinanceClient } from '../services/dataClient';
import type { BinanceStreamStatus } from '../hooks/useBinanceDynamicStream';
import { formatLocalClock, formatPrice, gradeBadgeClass } from '../utils/format';

type TerminalTab = 'POSITIONS' | 'PENDING' | 'HISTORY' | 'BACKTEST';

interface PaperTerminalProps {
  account: PaperAccountState;
  streamStatus?: BinanceStreamStatus;
  onUpdateConfig: (patch: Partial<PaperConfig>) => void;
  onResetAccount: (initialBalance: number) => void;
  onCancelPending: (orderId: string) => void;
  onClosePosition: (positionId: string) => void;
  onSelectSymbol: (symbol: string) => void;
}

function sanitizePositiveDecimal(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const dot = cleaned.indexOf('.');
  if (dot === -1) return cleaned;
  return cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replace(/\./g, '');
}

function formatUsdSigned(v: number): string {
  const sign = v >= 0 ? '+' : '-';
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

function formatDurationShort(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}j` : `${h}j ${m}m`;
}

function formatDateTimeShort(ms: number): string {
  const d = new Date(ms);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm} ${formatLocalClock(ms)}`;
}

function reasonBadge(reason: PaperCloseReason): { label: string; cls: string } {
  switch (reason) {
    case 'TP2_HIT':
      return {
        label: 'TP2 HIT',
        cls: 'border-emerald-400/35 bg-emerald-400/15 text-emerald-200',
      };
    case 'TP1_BE':
      return {
        label: 'TP1 + BE',
        cls: 'border-teal-400/35 bg-teal-400/15 text-teal-200',
      };
    case 'SL_HIT':
      return {
        label: 'SL HIT',
        cls: 'border-rose-400/35 bg-rose-400/15 text-rose-200',
      };
    case 'LIQUIDATED':
      return {
        label: 'LIQUIDATED',
        cls: 'border-red-500/45 bg-red-500/20 text-red-200',
      };
    case 'MANUAL_CLOSE':
      return {
        label: 'MANUAL',
        cls: 'border-sky-400/35 bg-sky-400/15 text-sky-200',
      };
    case 'EXPIRED':
      return {
        label: 'EXPIRED',
        cls: 'border-white/10 bg-white/[0.05] text-slate-400',
      };
    case 'CANCELLED':
      return {
        label: 'BATAL',
        cls: 'border-white/10 bg-white/[0.05] text-slate-400',
      };
  }
}

function EquityCurveSvg({
  points,
  initialBalance,
}: {
  points: BacktestEquityPoint[];
  initialBalance: number;
}) {
  if (points.length < 2) return null;

  const width = 760;
  const height = 160;
  const padX = 12;
  const padY = 14;

  // Downsample cleanly to <= 180 points for crisp SVG rendering
  const stride = Math.max(1, Math.floor(points.length / 180));
  const sampled: BacktestEquityPoint[] = [];
  for (let i = 0; i < points.length; i += stride) sampled.push(points[i]);
  if (sampled[sampled.length - 1] !== points[points.length - 1]) {
    sampled.push(points[points.length - 1]);
  }

  const values = sampled.map((p) => p.equity).concat([initialBalance]);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const spread = Math.max(rawMax - rawMin, initialBalance * 0.04, 1);
  const minV = rawMin - spread * 0.1;
  const maxV = rawMax + spread * 0.1;

  const xAt = (idx: number) =>
    padX + (idx / Math.max(1, sampled.length - 1)) * (width - padX * 2);
  const yAt = (val: number) =>
    padY + (1 - (val - minV) / (maxV - minV)) * (height - padY * 2);

  const lineCoords = sampled.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.equity).toFixed(1)}`);
  const linePath = `M ${lineCoords.join(' L ')}`;
  const areaPath = `${linePath} L ${xAt(sampled.length - 1).toFixed(1)},${(height - padY).toFixed(1)} L ${xAt(0).toFixed(1)},${(height - padY).toFixed(1)} Z`;

  const baseY = yAt(initialBalance);
  const lastEquity = sampled[sampled.length - 1].equity;
  const isUp = lastEquity >= initialBalance;
  const stroke = isUp ? '#34D399' : '#FB7185';
  const fillId = isUp ? 'btEqUp' : 'btEqDown';

  return (
    <div className="rounded-xl border border-white/[0.06] bg-[#10151E] p-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-medium text-slate-300">Kurva Equity Simulasi (Walk-Forward M15)</span>
        <div className="num flex items-center gap-3 text-[10px] text-slate-400">
          <span>Awal: ${initialBalance.toFixed(2)}</span>
          <span className={isUp ? 'font-semibold text-emerald-300' : 'font-semibold text-rose-300'}>
            Akhir: ${lastEquity.toFixed(2)} ({isUp ? '+' : ''}
            {(((lastEquity - initialBalance) / Math.max(1, initialBalance)) * 100).toFixed(2)}%)
          </span>
        </div>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-[140px] w-full sm:h-[160px]" preserveAspectRatio="none">
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <line
          x1={padX}
          y1={baseY}
          x2={width - padX}
          y2={baseY}
          stroke="#475569"
          strokeWidth="1"
          strokeDasharray="4 4"
        />
        <path d={areaPath} fill={`url(#${fillId})`} />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" />
      </svg>
      <div className="num mt-1 flex items-center justify-between text-[10px] text-slate-500">
        <span>{formatDateTimeShort(sampled[0].time)}</span>
        <span>
          Min ${rawMin.toFixed(2)} · Max ${rawMax.toFixed(2)}
        </span>
        <span>{formatDateTimeShort(sampled[sampled.length - 1].time)}</span>
      </div>
    </div>
  );
}

function TradeHistoryRows({
  records,
  onSelectSymbol,
  showAllToggle = true,
}: {
  records: PaperTradeRecord[];
  onSelectSymbol: (symbol: string) => void;
  showAllToggle?: boolean;
}) {
  const [onlyExecuted, setOnlyExecuted] = useState(true);

  const visible = useMemo(() => {
    if (!showAllToggle || !onlyExecuted) return records;
    return records.filter((r) => r.reason !== 'EXPIRED' && r.reason !== 'CANCELLED');
  }, [records, onlyExecuted, showAllToggle]);

  return (
    <div className="space-y-2.5">
      {showAllToggle && records.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-400">
            Menampilkan <strong className="num text-slate-200">{visible.length}</strong> dari{' '}
            <span className="num">{records.length}</span> catatan
          </span>
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#10151E] p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setOnlyExecuted(true)}
              className={`cursor-pointer rounded-md px-2 py-0.5 font-medium transition ${
                onlyExecuted ? 'bg-teal-400/18 text-teal-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Trade Tereksekusi
            </button>
            <button
              type="button"
              onClick={() => setOnlyExecuted(false)}
              className={`cursor-pointer rounded-md px-2 py-0.5 font-medium transition ${
                !onlyExecuted ? 'bg-teal-400/18 text-teal-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Semua (+Expired)
            </button>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#10151E]/60 px-4 py-8 text-center text-xs text-slate-500">
          Belum ada riwayat trade yang selesai.
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="space-y-2 md:hidden">
            {visible.map((r) => {
              const rb = reasonBadge(r.reason);
              const isWin = r.netPnlUsd > 0;
              return (
                <div
                  key={r.id}
                  className="rounded-xl border border-white/[0.06] bg-[#11161F] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectSymbol(r.symbol)}
                      className="flex cursor-pointer items-center gap-1.5 font-mono font-semibold text-slate-100 hover:text-teal-200"
                    >
                      <span>{r.baseAsset}USDT</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] ${
                          r.direction === 'LONG'
                            ? 'bg-emerald-400/15 text-emerald-300'
                            : 'bg-rose-400/15 text-rose-300'
                        }`}
                      >
                        {r.direction} {r.leverage}x
                      </span>
                    </button>
                    <span className={`num rounded border px-1.5 py-0.5 text-[10px] font-semibold ${rb.cls}`}>
                      {rb.label}
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-500">Entry → Exit</span>
                      <div className="num text-slate-200">
                        {formatPrice(r.entryPrice, r.pricePrecision)} →{' '}
                        {formatPrice(r.exitPrice, r.pricePrecision)}
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="text-slate-500">Net PnL</span>
                      <div
                        className={`num font-semibold ${
                          r.netPnlUsd === 0
                            ? 'text-slate-400'
                            : isWin
                              ? 'text-emerald-300'
                              : 'text-rose-300'
                        }`}
                      >
                        {formatUsdSigned(r.netPnlUsd)} ({r.rMultiple >= 0 ? '+' : ''}
                        {r.rMultiple.toFixed(2)}R)
                      </div>
                    </div>
                  </div>
                  <div className="num mt-1.5 flex items-center justify-between text-[10px] text-slate-500">
                    <span>
                      {formatDateTimeShort(r.closedAt)} · {formatDurationShort(r.closedAt - r.openedAt)}
                    </span>
                    <span>Fee ${r.feesPaid.toFixed(3)}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Binance-Style History Table */}
          <div className="hidden overflow-x-auto rounded-xl border border-white/[0.06] bg-[#10151E] md:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-white/[0.06] bg-[#141A24] text-[10px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-3 py-2">Waktu Tutup</th>
                  <th className="px-2.5 py-2">Simbol</th>
                  <th className="px-2.5 py-2">Arah &amp; Lev</th>
                  <th className="px-2.5 py-2">Entry → Exit</th>
                  <th className="px-2.5 py-2">Notional</th>
                  <th className="px-2.5 py-2">Status</th>
                  <th className="px-2.5 py-2 text-right">Net PnL (ROE)</th>
                  <th className="px-2.5 py-2 text-right">R-Mult</th>
                  <th className="px-3 py-2 text-right">Fee / Durasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.045]">
                {visible.map((r) => {
                  const rb = reasonBadge(r.reason);
                  const isWin = r.netPnlUsd > 0;
                  return (
                    <tr key={r.id} className="hover:bg-white/[0.02]">
                      <td className="num whitespace-nowrap px-3 py-2 text-[11px] text-slate-400">
                        {formatDateTimeShort(r.closedAt)}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(r.symbol)}
                          className="inline-flex cursor-pointer items-center gap-1.5 font-mono font-semibold text-slate-100 hover:text-teal-200"
                        >
                          <span>{r.baseAsset}</span>
                          <span
                            className={`num rounded border px-1 py-0 text-[9px] font-bold ${gradeBadgeClass(
                              r.grade,
                            )}`}
                          >
                            {r.grade}
                          </span>
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2">
                        <span
                          className={`num inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            r.direction === 'LONG'
                              ? 'bg-emerald-400/15 text-emerald-300'
                              : 'bg-rose-400/15 text-rose-300'
                          }`}
                        >
                          {r.direction === 'LONG' ? <ArrowUp size={10} weight="bold" /> : <ArrowDown size={10} weight="bold" />}
                          {r.direction} {r.leverage}x
                        </span>
                      </td>
                      <td className="num whitespace-nowrap px-2.5 py-2 text-[11px] text-slate-200">
                        {formatPrice(r.entryPrice, r.pricePrecision)} →{' '}
                        {formatPrice(r.exitPrice, r.pricePrecision)}
                      </td>
                      <td className="num whitespace-nowrap px-2.5 py-2 text-[11px] text-slate-300">
                        ${r.notionalUsd.toFixed(0)}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-2">
                        <span className={`num rounded border px-1.5 py-0.5 text-[10px] font-semibold ${rb.cls}`}>
                          {rb.label}
                        </span>
                      </td>
                      <td
                        className={`num whitespace-nowrap px-2.5 py-2 text-right font-semibold ${
                          r.netPnlUsd === 0
                            ? 'text-slate-400'
                            : isWin
                              ? 'text-emerald-300'
                              : 'text-rose-300'
                        }`}
                      >
                        {formatUsdSigned(r.netPnlUsd)}{' '}
                        <span className="text-[10px] font-normal opacity-80">
                          ({r.roePct >= 0 ? '+' : ''}
                          {r.roePct.toFixed(1)}%)
                        </span>
                      </td>
                      <td
                        className={`num whitespace-nowrap px-2.5 py-2 text-right text-[11px] font-medium ${
                          r.rMultiple > 0
                            ? 'text-emerald-300'
                            : r.rMultiple < 0
                              ? 'text-rose-300'
                              : 'text-slate-500'
                        }`}
                      >
                        {r.rMultiple >= 0 ? '+' : ''}
                        {r.rMultiple.toFixed(2)}R
                      </td>
                      <td className="num whitespace-nowrap px-3 py-2 text-right text-[10px] text-slate-400">
                        <div>
                          Fee ${r.feesPaid.toFixed(3)}
                          {r.fundingPnlUsd && Math.abs(r.fundingPnlUsd) >= 0.001
                            ? ` · Fund ${formatUsdSigned(r.fundingPnlUsd)}`
                            : ''}
                        </div>
                        <div className="text-[9px] text-slate-500">
                          {r.entryExecution ? `${r.entryExecution} · ` : ''}
                          {formatDurationShort(r.closedAt - r.openedAt)}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export function PaperTerminal({
  account,
  streamStatus,
  onUpdateConfig,
  onResetAccount,
  onCancelPending,
  onClosePosition,
  onSelectSymbol,
}: PaperTerminalProps) {
  const [tab, setTab] = useState<TerminalTab>('POSITIONS');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const [balDraft, setBalDraft] = useState(String(account.config.initialBalance));
  const [levDraft, setLevDraft] = useState(String(account.config.leverage));
  const [riskDraft, setRiskDraft] = useState(String(account.config.riskPerTradeUsd));
  const [maxPosDraft, setMaxPosDraft] = useState(String(account.config.maxPositions));

  // Historical Backtest state
  const [btDays, setBtDays] = useState<3 | 5 | 7>(5);
  const [btUniverse, setBtUniverse] = useState<8 | 12 | 16>(16);
  const [btMinGrade, setBtMinGrade] = useState<BacktestMinGrade>(
    () => account.config.autoMinGrade,
  );
  const [btRunning, setBtRunning] = useState(false);
  const [btProgress, setBtProgress] = useState<BacktestProgress | null>(null);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);
  const [btError, setBtError] = useState<string | null>(null);
  const btAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setBalDraft(String(account.config.initialBalance));
  }, [account.config.initialBalance]);
  useEffect(() => {
    setLevDraft(String(account.config.leverage));
  }, [account.config.leverage]);
  useEffect(() => {
    setRiskDraft(String(account.config.riskPerTradeUsd));
  }, [account.config.riskPerTradeUsd]);
  useEffect(() => {
    setMaxPosDraft(String(account.config.maxPositions));
  }, [account.config.maxPositions]);

  useEffect(() => {
    return () => {
      btAbortRef.current?.abort();
    };
  }, []);

  const metrics = useMemo(() => computeAccountMetrics(account), [account]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const handleRunBacktest = async () => {
    btAbortRef.current?.abort();
    const controller = new AbortController();
    btAbortRef.current = controller;

    setBtRunning(true);
    setBtError(null);
    setBtProgress({ phase: 'FETCH', pct: 2, detail: 'Menyiapkan engine walk-forward...' });

    const btConfig: BacktestConfig = {
      initialBalance: account.config.initialBalance,
      leverageMode: account.config.leverageMode,
      leverage: account.config.leverage,
      maxPositions: account.config.maxPositions,
      riskPerTradeUsd: account.config.riskPerTradeUsd,
      makerFeeRate: account.config.makerFeeRate,
      takerFeeRate: account.config.takerFeeRate,
      excludeBtc: account.config.excludeBtc,
      requireH4Alignment: account.config.requireH4Alignment,
      requireTrendEnergy: account.config.requireTrendEnergy,
      requireCoreSetup: account.config.requireCoreSetup,
      maxSameDirection: account.config.maxSameDirection,
      days: btDays,
      universeLimit: btUniverse,
      minGrade: btMinGrade,
      pendingTtlBars: Math.max(1, Math.round(account.config.pendingTtlMinutes / 15)),
    };

    try {
      const res = await runHistoricalBacktest(
        browserBinanceClient,
        btConfig,
        (p) => setBtProgress(p),
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setBtResult(res);
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setBtError(err instanceof Error ? err.message : 'Gagal menjalankan backtest historis.');
      }
    } finally {
      if (btAbortRef.current === controller) {
        setBtRunning(false);
        setBtProgress(null);
      }
    }
  };

  const handleStopBacktest = () => {
    btAbortRef.current?.abort();
    setBtRunning(false);
    setBtProgress(null);
  };

  const hasActivity =
    account.openPositions.length > 0 ||
    account.pendingOrders.length > 0 ||
    account.history.length > 0;

  const commitBalanceDraft = () => {
    const parsed = Number(balDraft);
    const clamped = Number.isFinite(parsed) && parsed >= 10 ? Math.min(1_000_000, parsed) : 150;
    setBalDraft(String(clamped));
    // Only auto-apply when account is clean; if trades exist, require explicit Reset so PnL is never corrupted
    if (!hasActivity && clamped !== account.config.initialBalance) {
      onResetAccount(clamped);
    }
  };

  const commitLevDraft = () => {
    const parsed = Math.round(Number(levDraft));
    const clamped = Number.isFinite(parsed) && parsed >= 1 ? Math.min(125, parsed) : 10;
    setLevDraft(String(clamped));
    onUpdateConfig({ leverageMode: 'MANUAL', leverage: clamped });
  };

  const commitRiskDraft = () => {
    const parsed = Number(riskDraft);
    const clamped = Number.isFinite(parsed) && parsed >= 0.5 ? Math.min(100_000, parsed) : 5;
    setRiskDraft(String(clamped));
    onUpdateConfig({ riskPerTradeUsd: clamped });
  };

  const commitMaxPosDraft = () => {
    const parsed = Math.round(Number(maxPosDraft));
    const clamped = Number.isFinite(parsed) && parsed >= 1 ? Math.min(30, parsed) : 10;
    setMaxPosDraft(String(clamped));
    onUpdateConfig({ maxPositions: clamped });
  };

  const resetTargetBalance =
    Number(balDraft) >= 10 && Number.isFinite(Number(balDraft))
      ? Math.min(1_000_000, Number(balDraft))
      : account.config.initialBalance;

  return (
    <section className="surface-card overflow-hidden rounded-xl">
      {/* Binance-Style Paper Desk Header */}
      <div className="border-b border-white/[0.06] bg-[#181F2B]/85 px-3.5 py-3 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2">
              <CurrencyDollar size={18} weight="bold" className="text-teal-300" />
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                Paper Trading &amp; Backtest Desk
              </h2>
            </div>

            <button
              type="button"
              onClick={() => onUpdateConfig({ autoTradeAAPlus: !account.config.autoTradeAAPlus })}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                account.config.autoTradeAAPlus
                  ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                  : 'border-white/10 bg-[#11161F] text-slate-400 hover:text-slate-200'
              }`}
              title="Otomatis memasang Pending Limit Order + TP1/TP2/SL saat muncul sinyal Grade A atau A+"
            >
              <Lightning size={12} weight="fill" />
              <span>
                Auto {account.config.autoMinGrade === 'A+' ? 'A+' : 'A/A+'}:{' '}
                {account.config.autoTradeAAPlus ? 'AKTIF' : 'OFF'}
              </span>
            </button>

            <span className="num rounded-md border border-white/[0.08] bg-[#11161F] px-2 py-0.5 text-[11px] text-slate-300">
              Slot {metrics.usedSlots}/{metrics.maxSlots} ·{' '}
              {account.config.leverageMode === 'AUTO'
                ? 'Auto Lev Iso'
                : `${account.config.leverage}x Iso`}
            </span>

            {streamStatus && (
              <span
                title={
                  streamStatus.state === 'LIVE'
                    ? `WebSocket Mark Price Binance aktif (1 detik) untuk ${streamStatus.symbolCount} pair — 0 kuota REST API, aman dari rate-limit`
                    : streamStatus.state === 'IDLE'
                      ? 'WebSocket 1 detik otomatis aktif saat ada Posisi Aktif atau Pending Order (0 koneksi saat kosong)'
                      : 'Menghubungkan ulang WebSocket Binance dengan jeda backoff aman...'
                }
                className={`num inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${
                  streamStatus.state === 'LIVE'
                    ? 'border-emerald-400/30 bg-emerald-400/[0.09] text-emerald-200'
                    : streamStatus.state === 'IDLE'
                      ? 'border-white/[0.07] bg-[#11161F] text-slate-500'
                      : 'border-amber-400/30 bg-amber-400/[0.09] text-amber-200'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    streamStatus.state === 'LIVE'
                      ? 'animate-pulse bg-emerald-400'
                      : streamStatus.state === 'IDLE'
                        ? 'bg-slate-600'
                        : 'animate-pulse bg-amber-400'
                  }`}
                />
                <span>
                  {streamStatus.state === 'LIVE'
                    ? `WS Live 1d (${streamStatus.symbolCount})`
                    : streamStatus.state === 'IDLE'
                      ? 'WS Standby'
                      : streamStatus.state === 'CONNECTING'
                        ? 'WS Menghubungkan...'
                        : 'WS Reconnect...'}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                settingsOpen
                  ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                  : 'border-white/[0.08] bg-[#11161F] text-slate-300 hover:border-white/20'
              }`}
            >
              <SlidersHorizontal size={13} />
              <span>Atur Modal &amp; Lev</span>
            </button>

            {!confirmReset ? (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.08] bg-[#11161F] px-2.5 py-1 text-[11px] text-slate-400 hover:border-rose-400/35 hover:text-rose-200"
              >
                <ArrowCounterClockwise size={12} />
                <span>Reset</span>
              </button>
            ) : (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onResetAccount(resetTargetBalance);
                    setConfirmReset(false);
                  }}
                  className="cursor-pointer rounded-lg border border-rose-400/45 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/30"
                >
                  Yakin Reset ${resetTargetBalance}?
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="cursor-pointer rounded-lg border border-white/10 bg-[#11161F] px-2 py-1 text-[11px] text-slate-400"
                >
                  Batal
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Account Balance & Risk Telemetry Strip */}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-lg border border-white/[0.06] bg-[#11161F] px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Equity Total</div>
            <div className="num mt-0.5 text-sm font-bold text-slate-100">
              ${metrics.equity.toFixed(2)}
            </div>
            <div
              className={`num text-[10px] font-medium ${
                metrics.totalNetPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {formatUsdSigned(metrics.totalNetPnl)} ({metrics.totalReturnPct >= 0 ? '+' : ''}
              {metrics.totalReturnPct.toFixed(2)}%)
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#11161F] px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Saldo Wallet</div>
            <div className="num mt-0.5 text-sm font-semibold text-slate-100">
              ${metrics.walletBalance.toFixed(2)}
            </div>
            <div className="num text-[10px] text-slate-500">
              Modal awal ${account.config.initialBalance.toFixed(0)}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#11161F] px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Unrealized PnL</div>
            <div
              className={`num mt-0.5 text-sm font-semibold ${
                metrics.unrealizedPnl > 0
                  ? 'text-emerald-300'
                  : metrics.unrealizedPnl < 0
                    ? 'text-rose-300'
                    : 'text-slate-300'
              }`}
            >
              {formatUsdSigned(metrics.unrealizedPnl)}
            </div>
            <div className="num text-[10px] text-slate-500">
              {account.openPositions.length} posisi terbuka
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#11161F] px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Margin Tersedia</div>
            <div className="num mt-0.5 text-sm font-semibold text-teal-200">
              ${metrics.availableBalance.toFixed(2)}
            </div>
            <div className="num text-[10px] text-slate-500">
              Terpakai ${(metrics.usedMargin + metrics.pendingMargin).toFixed(2)}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#11161F] px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Win Rate / PF</div>
            <div className="num mt-0.5 text-sm font-semibold text-slate-100">
              {metrics.closedTrades > 0 ? `${metrics.winRatePct.toFixed(1)}%` : '—'}
            </div>
            <div className="num text-[10px] text-slate-500">
              {metrics.winCount}W / {metrics.lossCount}L · PF{' '}
              {metrics.closedTrades > 0 ? metrics.profitFactor.toFixed(2) : '—'}
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#11161F] px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Max DD / Biaya</div>
            <div className="num mt-0.5 text-sm font-semibold text-amber-200">
              -{metrics.maxDrawdownPct.toFixed(2)}%
            </div>
            <div className="num text-[10px] text-slate-500">
              Fee ${metrics.totalFeesPaid.toFixed(2)}
              {Math.abs(metrics.totalFundingPnl) >= 0.005
                ? ` · Fund ${formatUsdSigned(metrics.totalFundingPnl)}`
                : ''}
              {metrics.liquidationsCount > 0 ? ` · ${metrics.liquidationsCount} Liq` : ''}
            </div>
          </div>
        </div>

        {/* Collapsible Parameter Controls (Modal, Free Leverage 1-125x, Risk $, Max Positions, Binance Fee Tier) */}
        {settingsOpen && (
          <div className="mt-3 space-y-2.5 rounded-xl border border-teal-400/20 bg-[#11161F] p-3 text-xs">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <div className="flex items-center justify-between text-[10px]">
                  <label htmlFor="paper-bal" className="font-medium text-slate-400">
                    Modal Awal (USDT)
                  </label>
                  {hasActivity && Number(balDraft) !== account.config.initialBalance && (
                    <button
                      type="button"
                      onClick={() => onResetAccount(Number(balDraft) >= 10 ? Number(balDraft) : 150)}
                      className="cursor-pointer font-semibold text-teal-300 hover:underline"
                    >
                      Terapkan (Reset)
                    </button>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <input
                    id="paper-bal"
                    type="text"
                    inputMode="decimal"
                    value={balDraft}
                    onChange={(e) => setBalDraft(sanitizePositiveDecimal(e.target.value))}
                    onBlur={commitBalanceDraft}
                    className="num w-full rounded-lg border border-white/10 bg-[#0D1118] px-2.5 py-1.5 text-xs text-slate-100 focus:border-teal-400/50 focus:outline-none"
                  />
                  {[150, 500, 1000].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => {
                        setBalDraft(String(v));
                        if (!hasActivity) onResetAccount(v);
                      }}
                      className={`num cursor-pointer rounded-md border px-1.5 py-1 text-[10px] ${
                        Number(balDraft) === v
                          ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                          : 'border-white/10 bg-[#161C27] text-slate-400'
                      }`}
                    >
                      ${v}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-[10px]">
                  <label htmlFor="paper-lev" className="font-medium text-slate-400">
                    Leverage (Auto / 1–125x)
                  </label>
                  {account.config.leverageMode === 'AUTO' ? (
                    <span className="text-emerald-300">Sesuai Size · Liq Aman</span>
                  ) : (
                    account.config.leverage >= 35 && (
                      <span className="text-amber-300">Rawan Liq &lt; SL</span>
                    )
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ leverageMode: 'AUTO' })}
                    title="Otomatis pilih leverage minimum yang pas dengan ukuran posisi & max slot, dengan harga likuidasi tetap aman di luar SL"
                    className={`cursor-pointer rounded-md border px-2 py-1 text-[10px] font-semibold transition ${
                      account.config.leverageMode === 'AUTO'
                        ? 'border-emerald-400/45 bg-emerald-400/18 text-emerald-200'
                        : 'border-white/10 bg-[#161C27] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Auto
                  </button>
                  <input
                    id="paper-lev"
                    type="text"
                    inputMode="numeric"
                    value={levDraft}
                    onChange={(e) => setLevDraft(e.target.value.replace(/[^0-9]/g, ''))}
                    onBlur={commitLevDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitLevDraft();
                        e.currentTarget.blur();
                      }
                    }}
                    className={`num w-12 shrink-0 rounded-lg border bg-[#0D1118] px-1.5 py-1 text-xs focus:border-teal-400/50 focus:outline-none ${
                      account.config.leverageMode === 'MANUAL'
                        ? 'border-teal-400/40 text-slate-100'
                        : 'border-white/10 text-slate-500'
                    }`}
                  />
                  {[10, 20, 50, 100].map((lv) => (
                    <button
                      key={lv}
                      type="button"
                      onClick={() => {
                        setLevDraft(String(lv));
                        onUpdateConfig({ leverageMode: 'MANUAL', leverage: lv });
                      }}
                      className={`num cursor-pointer rounded-md border px-1.5 py-1 text-[10px] ${
                        account.config.leverageMode === 'MANUAL' && account.config.leverage === lv
                          ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                          : 'border-white/10 bg-[#161C27] text-slate-400'
                      }`}
                    >
                      {lv}x
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="paper-risk" className="block text-[10px] font-medium text-slate-400">
                  Risiko SL per Trade (USDT)
                </label>
                <div className="mt-1 flex items-center gap-1">
                  <input
                    id="paper-risk"
                    type="text"
                    inputMode="decimal"
                    value={riskDraft}
                    onChange={(e) => setRiskDraft(sanitizePositiveDecimal(e.target.value))}
                    onBlur={commitRiskDraft}
                    className="num w-16 shrink-0 rounded-lg border border-white/10 bg-[#0D1118] px-2 py-1.5 text-xs text-slate-100 focus:border-teal-400/50 focus:outline-none"
                  />
                  {[3, 5, 10, 15].map((rk) => (
                    <button
                      key={rk}
                      type="button"
                      onClick={() => {
                        setRiskDraft(String(rk));
                        onUpdateConfig({ riskPerTradeUsd: rk });
                      }}
                      className={`num cursor-pointer rounded-md border px-1.5 py-1 text-[10px] ${
                        account.config.riskPerTradeUsd === rk
                          ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                          : 'border-white/10 bg-[#161C27] text-slate-400'
                      }`}
                    >
                      ${rk}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="paper-maxpos" className="block text-[10px] font-medium text-slate-400">
                    Max Posisi (1–30)
                  </label>
                  <input
                    id="paper-maxpos"
                    type="text"
                    inputMode="numeric"
                    value={maxPosDraft}
                    onChange={(e) => setMaxPosDraft(e.target.value.replace(/[^0-9]/g, ''))}
                    onBlur={commitMaxPosDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitMaxPosDraft();
                        e.currentTarget.blur();
                      }
                    }}
                    className="num mt-1 w-full rounded-lg border border-white/10 bg-[#0D1118] px-2.5 py-1.5 text-xs text-slate-100 focus:border-teal-400/50 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="paper-ttl" className="block text-[10px] font-medium text-slate-400">
                    TTL Pending
                  </label>
                  <select
                    id="paper-ttl"
                    value={account.config.pendingTtlMinutes}
                    onChange={(e) => onUpdateConfig({ pendingTtlMinutes: Number(e.target.value) })}
                    className="num mt-1 w-full cursor-pointer rounded-lg border border-white/10 bg-[#0D1118] px-2 py-1.5 text-xs text-slate-100"
                  >
                    <option value={30}>30m (2b)</option>
                    <option value={60}>60m (4b)</option>
                    <option value={120}>2j (8b)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Auto-Entry Quality Filters (Proven Multi-Window Anti-Chop Discipline) */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 text-[10px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">Filter Disiplin Auto-Entry:</span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateConfig({
                      autoMinGrade: account.config.autoMinGrade === 'A+' ? 'A' : 'A+',
                    })
                  }
                  className={`cursor-pointer rounded-md border px-2 py-0.5 font-medium transition ${
                    account.config.autoMinGrade === 'A+'
                      ? 'border-teal-400/45 bg-teal-400/18 text-teal-200'
                      : 'border-white/10 bg-[#161C27] text-slate-300'
                  }`}
                >
                  Live Auto: {account.config.autoMinGrade === 'A+' ? 'A+ Saja' : 'A+ & A'}
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ excludeBtc: !account.config.excludeBtc })}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 font-medium transition ${
                    account.config.excludeBtc
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/10 bg-[#161C27] text-slate-400'
                  }`}
                >
                  {account.config.excludeBtc ? '✓ ' : ''}Kecualikan BTC (Kompas)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateConfig({ requireH4Alignment: !account.config.requireH4Alignment })
                  }
                  className={`cursor-pointer rounded-md border px-2 py-0.5 font-medium transition ${
                    account.config.requireH4Alignment
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/10 bg-[#161C27] text-slate-400'
                  }`}
                >
                  {account.config.requireH4Alignment ? '✓ ' : ''}Wajib Searah H4
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateConfig({ requireTrendEnergy: !account.config.requireTrendEnergy })
                  }
                  className={`cursor-pointer rounded-md border px-2 py-0.5 font-medium transition ${
                    account.config.requireTrendEnergy
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/10 bg-[#161C27] text-slate-400'
                  }`}
                >
                  {account.config.requireTrendEnergy ? '✓ ' : ''}In-Play (ADX≥20 &amp; ATR≥0.7%)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateConfig({ requireCoreSetup: !account.config.requireCoreSetup })
                  }
                  className={`cursor-pointer rounded-md border px-2 py-0.5 font-medium transition ${
                    account.config.requireCoreSetup
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/10 bg-[#161C27] text-slate-400'
                  }`}
                >
                  {account.config.requireCoreSetup ? '✓ ' : ''}Pullback / Break Saja
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextCap =
                      account.config.maxSameDirection === 3
                        ? 2
                        : account.config.maxSameDirection === 2
                          ? 0
                          : 3;
                    onUpdateConfig({ maxSameDirection: nextCap });
                  }}
                  title="Batas posisi bersamaan dalam 1 arah (LONG atau SHORT) untuk mencegah risiko korelasi BTC"
                  className={`cursor-pointer rounded-md border px-2 py-0.5 font-medium transition ${
                    account.config.maxSameDirection > 0
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/10 bg-[#161C27] text-slate-400'
                  }`}
                >
                  {account.config.maxSameDirection > 0
                    ? `✓ Maks ${account.config.maxSameDirection} Searah`
                    : 'Searah: Bebas'}
                </button>
              </div>
              <span className="text-slate-500">Berlaku di Auto A/A+ &amp; Backtest</span>
            </div>

            {/* Real Binance Fee Tier & Realism Disclosure */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2 text-[10px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">Skema Fee Binance USD-M:</span>
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ makerFeeRate: 0.0002, takerFeeRate: 0.0005 })}
                  className={`num cursor-pointer rounded-md border px-2 py-0.5 font-medium ${
                    Math.abs(account.config.makerFeeRate - 0.0002) < 1e-6
                      ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                      : 'border-white/10 bg-[#161C27] text-slate-400'
                  }`}
                >
                  Regular VIP0 (0.02% / 0.05%)
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ makerFeeRate: 0.00018, takerFeeRate: 0.00045 })}
                  className={`num cursor-pointer rounded-md border px-2 py-0.5 font-medium ${
                    Math.abs(account.config.makerFeeRate - 0.00018) < 1e-6
                      ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                      : 'border-white/10 bg-[#161C27] text-slate-400'
                  }`}
                >
                  Diskon BNB -10% (0.018% / 0.045%)
                </button>
              </div>
              <span className="num text-slate-500">
                Slippage SL/Market ~2–4 bps · Funding 8j Real · Isolated MMR 0.5%
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Binance-Style Sub-Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-white/[0.06] bg-[#131923] px-3 pt-2 text-xs sm:px-4">
        {(
          [
            ['POSITIONS', `Posisi Aktif (${account.openPositions.length})`, Flame],
            ['PENDING', `Pending Order (${account.pendingOrders.length})`, Clock],
            ['HISTORY', `Riwayat Trade (${account.history.length})`, ClockCounterClockwise],
            ['BACKTEST', 'Backtest Historis (M15)', ChartLineUp],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
              tab === id
                ? 'border-teal-400 text-teal-200'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon size={14} weight={tab === id ? 'bold' : 'regular'} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div className="p-3 sm:p-4">
        {/* TAB 1: ACTIVE POSITIONS */}
        {tab === 'POSITIONS' && (
          <div>
            {account.openPositions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#10151E]/60 px-4 py-8 text-center">
                <p className="text-xs font-medium text-slate-300">Belum ada posisi aktif.</p>
                <p className="mx-auto mt-1 max-w-lg text-[11px] text-slate-500">
                  Saat <strong>Auto A/A+</strong> aktif, setiap sinyal Grade <strong>A / A+</strong>{' '}
                  otomatis memasang Pending Limit Order (maks {account.config.maxPositions} slot) lengkap
                  dengan TP1 (50% + geser SL ke BE), TP2, dan SL. Pengguna juga bisa menekan{' '}
                  <strong>Order Paper</strong> pada pair mana pun di panel analisa.
                </p>
              </div>
            ) : (
              <>
                {/* Mobile Cards */}
                <div className="space-y-2.5 md:hidden">
                  {account.openPositions.map((pos) => {
                    const upnl = computePositionUnrealizedPnl(pos);
                    const totalLivePnl =
                      upnl + pos.realizedPartialPnl + (pos.fundingPnlUsd ?? 0) - pos.entryFeePaid;
                    const roePct = pos.marginUsd > 0 ? (upnl / pos.marginUsd) * 100 : 0;
                    const remainingNotional = pos.remainingQty * pos.markPrice;
                    return (
                      <div
                        key={pos.id}
                        className="rounded-xl border border-white/[0.07] bg-[#11161F] p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(pos.symbol)}
                            className="flex cursor-pointer items-center gap-1.5 font-mono font-bold text-slate-100"
                          >
                            <span>{pos.baseAsset}USDT</span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                pos.direction === 'LONG'
                                  ? 'bg-emerald-400/15 text-emerald-300'
                                  : 'bg-rose-400/15 text-rose-300'
                              }`}
                            >
                              {pos.direction} {pos.leverage}x
                            </span>
                            {pos.tp1Hit && (
                              <span className="rounded bg-teal-400/15 px-1 py-0.5 text-[9px] text-teal-200">
                                TP1 ✓
                              </span>
                            )}
                          </button>
                          <div
                            className={`num text-right font-bold ${
                              upnl >= 0 ? 'text-emerald-300' : 'text-rose-300'
                            }`}
                          >
                            {formatUsdSigned(upnl)} ({roePct >= 0 ? '+' : ''}
                            {roePct.toFixed(1)}%)
                          </div>
                        </div>

                        <div className="mt-2.5 grid grid-cols-3 gap-2 text-[11px]">
                          <div>
                            <span className="text-[10px] text-slate-500">Entry / Mark</span>
                            <div className="num text-slate-200">
                              {formatPrice(pos.entryPrice, pos.pricePrecision)}
                            </div>
                            <div className="num text-slate-400">
                              {formatPrice(pos.markPrice, pos.pricePrecision)}
                            </div>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-500">Size / Margin</span>
                            <div className="num text-slate-200">${remainingNotional.toFixed(0)}</div>
                            <div className="num text-slate-400">${pos.marginUsd.toFixed(2)} Iso</div>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-slate-500">Liq / SL</span>
                            <div className="num text-amber-300">
                              {formatPrice(pos.liqPrice, pos.pricePrecision)}
                            </div>
                            <div className="num text-rose-300">
                              {formatPrice(pos.stopLoss, pos.pricePrecision)}
                              {pos.tp1Hit ? ' (BE)' : ''}
                            </div>
                          </div>
                        </div>

                        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-white/[0.05] pt-2 text-[10px]">
                          <span className="num text-slate-400">
                            TP1 {formatPrice(pos.tp1, pos.pricePrecision)} · TP2{' '}
                            {formatPrice(pos.tp2, pos.pricePrecision)} · Net {formatUsdSigned(totalLivePnl)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onClosePosition(pos.id)}
                            className="cursor-pointer rounded-md border border-rose-400/35 bg-rose-400/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200"
                          >
                            Tutup Market
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Binance Positions Table */}
                <div className="hidden overflow-x-auto rounded-xl border border-white/[0.06] bg-[#10151E] md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="border-b border-white/[0.06] bg-[#141A24] text-[10px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Simbol</th>
                        <th className="px-2.5 py-2">Ukuran</th>
                        <th className="px-2.5 py-2">Entry</th>
                        <th className="px-2.5 py-2">Mark Price</th>
                        <th className="px-2.5 py-2">Liq. Price</th>
                        <th className="px-2.5 py-2">Margin (Iso)</th>
                        <th className="px-2.5 py-2 text-right">PNL (ROE %)</th>
                        <th className="px-2.5 py-2">TP1 / TP2 / SL</th>
                        <th className="px-3 py-2 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.045]">
                      {account.openPositions.map((pos) => {
                        const upnl = computePositionUnrealizedPnl(pos);
                        const roePct = pos.marginUsd > 0 ? (upnl / pos.marginUsd) * 100 : 0;
                        const remainingNotional = pos.remainingQty * pos.markPrice;
                        return (
                          <tr key={pos.id} className="hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() => onSelectSymbol(pos.symbol)}
                                className="flex cursor-pointer items-center gap-1.5 font-mono font-semibold text-slate-100 hover:text-teal-200"
                              >
                                <span
                                  className={`h-5 w-1 rounded-full ${
                                    pos.direction === 'LONG' ? 'bg-emerald-400' : 'bg-rose-400'
                                  }`}
                                />
                                <span>{pos.baseAsset}USDT</span>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                                    pos.direction === 'LONG'
                                      ? 'bg-emerald-400/15 text-emerald-300'
                                      : 'bg-rose-400/15 text-rose-300'
                                  }`}
                                >
                                  {pos.direction} {pos.leverage}x
                                </span>
                                <span
                                  className={`num rounded border px-1 text-[9px] font-bold ${gradeBadgeClass(
                                    pos.grade,
                                  )}`}
                                >
                                  {pos.grade}
                                </span>
                              </button>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5">
                              <div className="font-medium text-slate-100">
                                ${remainingNotional.toFixed(1)}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {pos.remainingQty.toFixed(pos.remainingQty >= 10 ? 1 : 3)} {pos.baseAsset}
                              </div>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 text-slate-200">
                              {formatPrice(pos.entryPrice, pos.pricePrecision)}
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 font-medium text-slate-100">
                              {formatPrice(pos.markPrice, pos.pricePrecision)}
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5">
                              <span
                                className={
                                  pos.liqBeforeSl
                                    ? 'inline-flex items-center gap-1 font-semibold text-rose-300'
                                    : 'text-amber-300'
                                }
                                title={
                                  pos.liqBeforeSl
                                    ? 'Leverage terlalu tinggi: harga likuidasi lebih dekat daripada Stop Loss!'
                                    : 'Estimasi harga likuidasi Isolated Margin'
                                }
                              >
                                {pos.liqBeforeSl && <Warning size={12} weight="fill" />}
                                {formatPrice(pos.liqPrice, pos.pricePrecision)}
                              </span>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 text-slate-200">
                              ${pos.marginUsd.toFixed(2)}
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 text-right">
                              <div
                                className={`font-semibold ${
                                  upnl >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                }`}
                              >
                                {formatUsdSigned(upnl)} ({roePct >= 0 ? '+' : ''}
                                {roePct.toFixed(1)}%)
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {pos.entryExecution} · Fee -${pos.feesPaid.toFixed(2)}
                                {Math.abs(pos.fundingPnlUsd) >= 0.005
                                  ? ` · Fund ${formatUsdSigned(pos.fundingPnlUsd)}`
                                  : ''}
                              </div>
                              {pos.tp1Hit && (
                                <div className="text-[10px] text-teal-300">
                                  TP1 diamankan {formatUsdSigned(pos.realizedPartialPnl)}
                                </div>
                              )}
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 text-[11px]">
                              <div className="flex items-center gap-1.5 text-emerald-300">
                                <span>
                                  {formatPrice(pos.tp1, pos.pricePrecision)}
                                  {pos.tp1Hit ? ' ✓' : ''}
                                </span>
                                <span className="text-slate-600">/</span>
                                <span className="text-emerald-200">
                                  {formatPrice(pos.tp2, pos.pricePrecision)}
                                </span>
                              </div>
                              <div className="text-rose-300">
                                SL {formatPrice(pos.stopLoss, pos.pricePrecision)}
                                {pos.tp1Hit && (
                                  <span className="ml-1 rounded bg-teal-400/15 px-1 text-[9px] text-teal-200">
                                    BE
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => onClosePosition(pos.id)}
                                className="cursor-pointer rounded-md border border-rose-400/35 bg-rose-400/12 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-400/22"
                              >
                                Tutup Market
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 2: PENDING LIMIT ORDERS */}
        {tab === 'PENDING' && (
          <div>
            {account.pendingOrders.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#10151E]/60 px-4 py-8 text-center text-xs text-slate-500">
                Tidak ada Pending Limit Order saat ini. Order otomatis muncul saat scanner menemukan
                sinyal Grade <strong>A / A+</strong> (maks {account.config.maxPositions} slot total).
              </div>
            ) : (
              <>
                {/* Mobile Cards */}
                <div className="space-y-2.5 md:hidden">
                  {account.pendingOrders.map((ord) => {
                    const distPct =
                      ord.lastMarkPrice > 0
                        ? ((ord.limitPrice - ord.lastMarkPrice) / ord.lastMarkPrice) * 100
                        : 0;
                    const remMs = ord.expiresAt - nowTick;
                    const remLabel =
                      remMs <= 0 ? 'Segera' : remMs < 60_000 ? '<1m' : `${Math.ceil(remMs / 60_000)}m`;
                    return (
                      <div
                        key={ord.id}
                        className="rounded-xl border border-white/[0.07] bg-[#11161F] p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(ord.symbol)}
                            className="flex cursor-pointer items-center gap-1.5 font-mono font-bold text-slate-100"
                          >
                            <span>{ord.baseAsset}USDT</span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                ord.direction === 'LONG'
                                  ? 'bg-emerald-400/15 text-emerald-300'
                                  : 'bg-rose-400/15 text-rose-300'
                              }`}
                            >
                              LIMIT {ord.direction} {ord.leverage}x
                            </span>
                          </button>
                          <span className="num text-[10px] text-slate-400">TTL {remLabel}</span>
                        </div>
                        <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                          <div>
                            <span className="text-[10px] text-slate-500">Limit / Mark</span>
                            <div className="num text-teal-200">
                              {formatPrice(ord.limitPrice, ord.pricePrecision)} ({distPct >= 0 ? '+' : ''}
                              {distPct.toFixed(2)}%)
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] text-slate-500">Notional / Margin</span>
                            <div className="num text-slate-200">
                              ${ord.notionalUsd.toFixed(0)} · ${ord.marginUsd.toFixed(2)}
                            </div>
                          </div>
                        </div>
                        <div className="mt-2 flex items-center justify-between border-t border-white/[0.05] pt-2 text-[10px]">
                          <span className="num text-slate-400">
                            TP1 {formatPrice(ord.tp1, ord.pricePrecision)} · SL{' '}
                            {formatPrice(ord.stopLoss, ord.pricePrecision)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onCancelPending(ord.id)}
                            className="cursor-pointer rounded-md border border-white/15 bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-rose-400/40 hover:text-rose-200"
                          >
                            Batalkan
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Binance Open Orders Table */}
                <div className="hidden overflow-x-auto rounded-xl border border-white/[0.06] bg-[#10151E] md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="border-b border-white/[0.06] bg-[#141A24] text-[10px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Waktu</th>
                        <th className="px-2.5 py-2">Simbol</th>
                        <th className="px-2.5 py-2">Tipe / Arah</th>
                        <th className="px-2.5 py-2">Harga Limit</th>
                        <th className="px-2.5 py-2">Mark / Jarak</th>
                        <th className="px-2.5 py-2">Ukuran / Margin</th>
                        <th className="px-2.5 py-2">OCO TP1 / TP2 / SL</th>
                        <th className="px-2.5 py-2 text-right">Kadaluarsa</th>
                        <th className="px-3 py-2 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.045]">
                      {account.pendingOrders.map((ord) => {
                        const distPct =
                          ord.lastMarkPrice > 0
                            ? ((ord.limitPrice - ord.lastMarkPrice) / ord.lastMarkPrice) * 100
                            : 0;
                        const remMs = ord.expiresAt - nowTick;
                        const remLabel =
                          remMs <= 0 ? 'Segera' : remMs < 60_000 ? '<1m lagi' : `${Math.ceil(remMs / 60_000)}m lagi`;
                        return (
                          <tr key={ord.id} className="hover:bg-white/[0.02]">
                            <td className="num whitespace-nowrap px-3 py-2.5 text-[11px] text-slate-400">
                              {formatLocalClock(ord.createdAt)}
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-2.5">
                              <button
                                type="button"
                                onClick={() => onSelectSymbol(ord.symbol)}
                                className="inline-flex cursor-pointer items-center gap-1.5 font-mono font-semibold text-slate-100 hover:text-teal-200"
                              >
                                <span>{ord.baseAsset}USDT</span>
                                <span
                                  className={`num rounded border px-1 text-[9px] font-bold ${gradeBadgeClass(
                                    ord.grade,
                                  )}`}
                                >
                                  {ord.grade}
                                </span>
                              </button>
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-2.5">
                              <span
                                className={`num inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  ord.direction === 'LONG'
                                    ? 'bg-emerald-400/15 text-emerald-300'
                                    : 'bg-rose-400/15 text-rose-300'
                                }`}
                              >
                                LIMIT {ord.direction} {ord.leverage}x
                              </span>
                              <span className="ml-1.5 rounded bg-white/[0.05] px-1 py-0.5 text-[9px] text-slate-400">
                                {ord.source}
                              </span>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 font-semibold text-teal-200">
                              {formatPrice(ord.limitPrice, ord.pricePrecision)}
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 text-[11px] text-slate-300">
                              {formatPrice(ord.lastMarkPrice, ord.pricePrecision)}{' '}
                              <span className="text-slate-500">
                                ({distPct >= 0 ? '+' : ''}
                                {distPct.toFixed(2)}%)
                              </span>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5">
                              <div className="text-slate-200">${ord.notionalUsd.toFixed(0)}</div>
                              <div className="text-[10px] text-slate-500">
                                Margin ${ord.marginUsd.toFixed(2)}
                                {ord.liqBeforeSl && (
                                  <span className="ml-1 text-rose-300">· Liq&lt;SL</span>
                                )}
                              </div>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 text-[11px]">
                              <span className="text-emerald-300">
                                {formatPrice(ord.tp1, ord.pricePrecision)} /{' '}
                                {formatPrice(ord.tp2, ord.pricePrecision)}
                              </span>
                              <div className="text-rose-300">
                                SL {formatPrice(ord.stopLoss, ord.pricePrecision)}
                              </div>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2.5 text-right text-[11px] text-slate-400">
                              {remLabel}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => onCancelPending(ord.id)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-white/15 bg-white/[0.04] px-2.5 py-1 text-[11px] text-slate-300 hover:border-rose-400/40 hover:text-rose-200"
                              >
                                <Trash size={12} />
                                Batalkan
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: PAPER TRADE HISTORY */}
        {tab === 'HISTORY' && (
          <TradeHistoryRows records={account.history} onSelectSymbol={onSelectSymbol} />
        )}

        {/* TAB 4: HISTORICAL WALK-FORWARD BACKTEST */}
        {tab === 'BACKTEST' && (
          <div className="space-y-3.5">
            {/* Backtest Runner Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/[0.06] bg-[#11161F] p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0D1118] px-2 py-1">
                  <span className="text-[10px] text-slate-400">Periode</span>
                  <select
                    aria-label="Periode backtest"
                    value={btDays}
                    onChange={(e) => setBtDays(Number(e.target.value) as 3 | 5 | 7)}
                    disabled={btRunning}
                    className="num cursor-pointer bg-transparent font-medium text-slate-100 focus:outline-none"
                  >
                    <option value={3} className="bg-[#151B24]">3 Hari (~288 bar)</option>
                    <option value={5} className="bg-[#151B24]">5 Hari (~480 bar)</option>
                    <option value={7} className="bg-[#151B24]">7 Hari (~672 bar)</option>
                  </select>
                </div>

                <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0D1118] px-2 py-1">
                  <span className="text-[10px] text-slate-400">Pair</span>
                  <select
                    aria-label="Jumlah pair backtest"
                    value={btUniverse}
                    onChange={(e) => setBtUniverse(Number(e.target.value) as 8 | 12 | 16)}
                    disabled={btRunning}
                    className="num cursor-pointer bg-transparent font-medium text-slate-100 focus:outline-none"
                  >
                    <option value={8} className="bg-[#151B24]">Top 8 Likuid</option>
                    <option value={12} className="bg-[#151B24]">Top 12 Likuid</option>
                    <option value={16} className="bg-[#151B24]">Top 16 Likuid</option>
                  </select>
                </div>

                <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0D1118] px-2 py-1">
                  <span className="text-[10px] text-slate-400">Grade</span>
                  <select
                    aria-label="Minimal grade backtest"
                    value={btMinGrade}
                    onChange={(e) => setBtMinGrade(e.target.value as BacktestMinGrade)}
                    disabled={btRunning}
                    className="cursor-pointer bg-transparent font-medium text-slate-100 focus:outline-none"
                  >
                    <option value="A+" className="bg-[#151B24]">A+ Saja</option>
                    <option value="A" className="bg-[#151B24]">A+ &amp; A Saja</option>
                    <option value="B" className="bg-[#151B24]">A+, A &amp; B</option>
                  </select>
                </div>

                <span className="num text-[11px] text-slate-400">
                  Modal ${account.config.initialBalance} ·{' '}
                  {account.config.leverageMode === 'AUTO'
                    ? 'Auto Lev'
                    : `${account.config.leverage}x`}{' '}
                  · Risk ${account.config.riskPerTradeUsd} · Maks {account.config.maxPositions} Pos
                </span>
              </div>

              {!btRunning ? (
                <button
                  type="button"
                  onClick={() => void handleRunBacktest()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-teal-300/40 bg-teal-400/90 px-3.5 py-1.5 text-xs font-semibold text-[#081519] shadow-sm transition hover:bg-teal-300"
                >
                  <Play size={13} weight="fill" />
                  <span>Jalankan Backtest</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStopBacktest}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-400/20 px-3.5 py-1.5 text-xs font-semibold text-rose-100"
                >
                  <Stop size={13} weight="fill" />
                  <span>Hentikan</span>
                </button>
              )}
            </div>

            {/* Live Progress Bar */}
            {btRunning && btProgress && (
              <div className="rounded-xl border border-teal-400/25 bg-[#10151E] p-3 text-xs">
                <div className="flex items-center justify-between text-[11px] text-teal-200">
                  <span>{btProgress.detail}</span>
                  <span className="num font-semibold">{btProgress.pct}%</span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    style={{ width: `${btProgress.pct}%` }}
                    className="h-full rounded-full bg-gradient-to-r from-teal-400 to-sky-400 transition-all duration-200"
                  />
                </div>
              </div>
            )}

            {btError && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-400/30 bg-rose-400/10 px-3.5 py-2.5 text-xs text-rose-100">
                <XCircle size={16} weight="fill" className="shrink-0 text-rose-300" />
                <span>{btError}</span>
              </div>
            )}

            {!btResult && !btRunning && !btError && (
              <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#10151E]/60 px-4 py-8 text-center">
                <p className="text-xs font-medium text-slate-300">
                  Uji strategi NYNM secara historis bar-demi-bar (Walk-Forward M15)
                </p>
                <p className="mx-auto mt-1 max-w-xl text-[11px] text-slate-500">
                  Klik <strong>Jalankan Backtest</strong> untuk memutar ulang candle M15/H1/H4 asli
                  Binance Futures dengan modal <strong>${account.config.initialBalance}</strong>,{' '}
                  <strong>
                    {account.config.leverageMode === 'AUTO'
                      ? 'Auto Leverage (sesuai size)'
                      : `leverage ${account.config.leverage}x`}
                  </strong>
                  , maksimal <strong>{account.config.maxPositions} posisi</strong>, otomatis pasang
                  Pending Limit Order + TP1 (50% &amp; BE) + TP2 + SL tanpa <em>future leakage</em>.
                </p>
              </div>
            )}

            {btResult && (
              <div className="space-y-3">
                {/* Summary KPI Grid */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  <div className="rounded-lg border border-white/[0.06] bg-[#10151E] px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500">Equity Akhir</div>
                    <div className="num mt-0.5 text-sm font-bold text-slate-100">
                      ${btResult.metrics.equity.toFixed(2)}
                    </div>
                    <div
                      className={`num text-[10px] font-semibold ${
                        btResult.metrics.totalNetPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'
                      }`}
                    >
                      {formatUsdSigned(btResult.metrics.totalNetPnl)} (
                      {btResult.metrics.totalReturnPct >= 0 ? '+' : ''}
                      {btResult.metrics.totalReturnPct.toFixed(2)}%)
                    </div>
                  </div>

                  <div className="rounded-lg border border-white/[0.06] bg-[#10151E] px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500">Win Rate</div>
                    <div className="num mt-0.5 text-sm font-bold text-slate-100">
                      {btResult.metrics.closedTrades > 0
                        ? `${btResult.metrics.winRatePct.toFixed(1)}%`
                        : '—'}
                    </div>
                    <div className="num text-[10px] text-slate-400">
                      {btResult.metrics.winCount} Win / {btResult.metrics.lossCount} Loss
                    </div>
                  </div>

                  <div className="rounded-lg border border-white/[0.06] bg-[#10151E] px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500">Profit Factor</div>
                    <div
                      className={`num mt-0.5 text-sm font-bold ${
                        btResult.metrics.profitFactor >= 1.3
                          ? 'text-emerald-300'
                          : btResult.metrics.profitFactor >= 1
                            ? 'text-teal-200'
                            : 'text-rose-300'
                      }`}
                    >
                      {btResult.metrics.closedTrades > 0
                        ? btResult.metrics.profitFactor.toFixed(2)
                        : '—'}
                    </div>
                    <div className="num text-[10px] text-slate-400">
                      {btResult.metrics.closedTrades} trade selesai
                    </div>
                  </div>

                  <div className="rounded-lg border border-white/[0.06] bg-[#10151E] px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500">Max Drawdown</div>
                    <div className="num mt-0.5 text-sm font-bold text-amber-200">
                      -{btResult.metrics.maxDrawdownPct.toFixed(2)}%
                    </div>
                    <div className="num text-[10px] text-slate-400">
                      {btResult.metrics.liquidationsCount > 0
                        ? `${btResult.metrics.liquidationsCount} Likuidasi!`
                        : '0 Likuidasi'}
                    </div>
                  </div>

                  <div className="rounded-lg border border-white/[0.06] bg-[#10151E] px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500">Order / Fill</div>
                    <div className="num mt-0.5 text-sm font-bold text-slate-100">
                      {btResult.ordersPlaced} order
                    </div>
                    <div className="num text-[10px] text-slate-400">
                      {btResult.ordersExpired} expired · {btResult.signalsDetected} sinyal
                    </div>
                  </div>

                  <div className="rounded-lg border border-white/[0.06] bg-[#10151E] px-3 py-2">
                    <div className="text-[10px] uppercase text-slate-500">Fee &amp; Funding</div>
                    <div className="num mt-0.5 text-sm font-bold text-slate-200">
                      ${btResult.metrics.totalFeesPaid.toFixed(2)}
                    </div>
                    <div className="num text-[10px] text-slate-400">
                      Fund {formatUsdSigned(btResult.metrics.totalFundingPnl)} · {(btResult.durationMs / 1000).toFixed(1)}d
                    </div>
                  </div>
                </div>

                {/* Equity Curve */}
                <EquityCurveSvg
                  points={btResult.equityCurve}
                  initialBalance={btResult.config.initialBalance}
                />

                {/* Per-Pair Breakdown */}
                {btResult.pairBreakdown.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      Per Pair:
                    </span>
                    {btResult.pairBreakdown.map((pb) => (
                      <button
                        key={pb.symbol}
                        type="button"
                        onClick={() => onSelectSymbol(pb.symbol)}
                        className={`num cursor-pointer rounded-md border px-2 py-0.5 text-[10px] font-medium transition hover:brightness-110 ${
                          pb.netPnlUsd >= 0
                            ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                            : 'border-rose-400/30 bg-rose-400/10 text-rose-200'
                        }`}
                      >
                        {pb.baseAsset}: {formatUsdSigned(pb.netPnlUsd)} ({pb.wins}/{pb.trades})
                      </button>
                    ))}
                  </div>
                )}

                {/* Trade History */}
                <TradeHistoryRows records={btResult.trades} onSelectSymbol={onSelectSymbol} />

                {/* Honest Quant Methodology Notes */}
                <div className="rounded-xl border border-white/[0.06] bg-[#10151E] p-3 text-[11px] text-slate-400">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-300">
                    <CheckCircle size={13} className="text-teal-300" />
                    <span>Catatan Disiplin &amp; Keterbatasan Backtest</span>
                  </div>
                  <ul className="list-disc space-y-1 pl-4">
                    {btResult.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
