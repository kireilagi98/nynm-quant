import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowSquareOut,
  Calculator,
  CheckCircle,
  CheckSquare,
  Clock,
  Copy,
  Lightning,
  LockSimple,
  LockSimpleOpen,
  ShieldWarning,
  Square,
  Target,
  Warning,
} from '@phosphor-icons/react';
import type { LockedTradePlan, PairAnalysis } from '../../shared/types';
import type { AutoEntryStatus } from '../../shared/paperEngine';
import type { LiveKlineTick } from '../hooks/useBinanceDynamicStream';
import {
  directionBadgeClass,
  formatCompactUsd,
  formatFundingCountdown,
  formatLocalClock,
  formatPct,
  formatPrice,
  freshnessBadgeClass,
  gatePillClass,
  gradeBadgeClass,
  readinessBadgeClass,
} from '../utils/format';
import { evaluateLockedPlanStatus } from './LockedPlansBar';
import { PairChart } from './PairChart';

interface AnalystDrawerProps {
  pair: PairAnalysis | null;
  lockedPlan: LockedTradePlan | null;
  riskMode: 'USD' | 'PCT';
  riskFixedUsd: number;
  equityUsdt: number;
  riskPct: number;
  leverage: number;
  onChangeRiskMode: (m: 'USD' | 'PCT') => void;
  onChangeRiskFixedUsd: (v: number) => void;
  onChangeEquity: (v: number) => void;
  onChangeRiskPct: (v: number) => void;
  onChangeLeverage: (v: number) => void;
  onLockPlan: (plan: LockedTradePlan) => void;
  onUnlockPlan: (symbol: string) => void;
  onPlacePaperOrder?: (pair: PairAnalysis) => void;
  hasPaperPositionOrOrder?: boolean;
  autoEntryStatus?: AutoEntryStatus | null;
  livePrice?: number;
  liveFundingRate?: number;
  liveKline?: LiveKlineTick;
  chartSyncKey?: number;
  onCopySuccess: (msg: string) => void;
  onBackToScanner?: () => void;
}

type DrawerTab = 'PLAN' | 'PILLARS' | 'FLOW';

function sanitizeDecimal(value: string): string {
  const cleaned = value.replace(/[^0-9.]/g, '');
  const firstDot = cleaned.indexOf('.');
  if (firstDot === -1) return cleaned;
  return cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
}

export function AnalystDrawer({
  pair,
  lockedPlan,
  riskMode,
  riskFixedUsd,
  equityUsdt,
  riskPct,
  leverage,
  onChangeRiskMode,
  onChangeRiskFixedUsd,
  onChangeEquity,
  onChangeRiskPct,
  onChangeLeverage,
  onLockPlan,
  onUnlockPlan,
  onPlacePaperOrder,
  hasPaperPositionOrOrder,
  autoEntryStatus,
  livePrice,
  liveFundingRate,
  liveKline,
  chartSyncKey,
  onCopySuccess,
  onBackToScanner,
}: AnalystDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('PLAN');
  const [planViewMode, setPlanViewMode] = useState<'LOCKED' | 'LIVE'>('LOCKED');
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});
  const [riskUsdDraft, setRiskUsdDraft] = useState(String(riskFixedUsd));
  const [equityDraft, setEquityDraft] = useState(String(equityUsdt));
  const [riskDraft, setRiskDraft] = useState(String(riskPct));
  const [leverageDraft, setLeverageDraft] = useState(String(leverage));
  const [, setClockTick] = useState(0);

  useEffect(() => {
    setPlanViewMode(lockedPlan ? 'LOCKED' : 'LIVE');
  }, [pair?.symbol, Boolean(lockedPlan)]);

  useEffect(() => {
    setRiskUsdDraft(String(riskFixedUsd));
  }, [riskFixedUsd]);
  useEffect(() => {
    setEquityDraft(String(equityUsdt));
  }, [equityUsdt]);
  useEffect(() => {
    setRiskDraft(String(riskPct));
  }, [riskPct]);
  useEffect(() => {
    setLeverageDraft(String(leverage));
  }, [leverage]);

  useEffect(() => {
    const id = window.setInterval(() => setClockTick((t) => t + 1), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!pair) return;
    const initial: Record<string, boolean> = {};
    for (const item of pair.tradePlan.checklist) {
      initial[item.id] = item.passedAuto;
    }
    setCheckedIds(initial);
  }, [pair?.symbol, pair?.analyzedAt]);

  if (!pair) {
    return (
      <div className="surface-card flex h-[480px] flex-col items-center justify-center rounded-xl p-6 text-center xl:h-full">
        <Target size={32} className="text-slate-600" />
        <p className="mt-3 text-sm font-medium text-slate-300">
          Pilih salah satu pair di scanner
        </p>
        <p className="mt-1 max-w-xs text-xs text-slate-500">
          Analisa kuantitatif lengkap (6 pilar, 6 quality gates, chart M15 + CVD, dan kalkulator risiko) akan tampil di sini.
        </p>
      </div>
    );
  }

  const tp = pair.tradePlan;
  const prov = tp.provenance;
  const activeMarkPrice = livePrice ?? pair.markPrice;
  const activeFundingRate = liveFundingRate ?? pair.fundingRate;
  const isActionable = tp.direction !== 'NEUTRAL' && tp.archetype !== 'NO_SETUP';
  const showingLocked = Boolean(lockedPlan && planViewMode === 'LOCKED');
  const lockedStatus = lockedPlan ? evaluateLockedPlanStatus(lockedPlan, activeMarkPrice) : null;

  const displayEntryIdeal = showingLocked && lockedPlan ? lockedPlan.entryIdeal : tp.entryIdeal;
  const displayEntryLow = showingLocked && lockedPlan ? lockedPlan.entryZoneLow : tp.entryZoneLow;
  const displayEntryHigh = showingLocked && lockedPlan ? lockedPlan.entryZoneHigh : tp.entryZoneHigh;
  const displayStopLoss = showingLocked && lockedPlan ? lockedPlan.stopLoss : tp.stopLoss;
  const displayStopPct = showingLocked && lockedPlan ? lockedPlan.stopDistancePct : tp.stopDistancePct;
  const displayTp1 = showingLocked && lockedPlan ? lockedPlan.tp1 : tp.tp1;
  const displayTp2 = showingLocked && lockedPlan ? lockedPlan.tp2 : tp.tp2;
  const displayNetRR1 = showingLocked && lockedPlan ? lockedPlan.netRR1 : tp.netRR1;
  const displayNetRR2 = showingLocked && lockedPlan ? lockedPlan.netRR2 : tp.netRR2;
  const displayActionable = showingLocked ? true : isActionable;

  const riskUsd =
    riskMode === 'USD'
      ? Math.max(0, riskFixedUsd)
      : Math.max(0, equityUsdt * (riskPct / 100));
  const activeRiskUsd = displayActionable ? riskUsd : 0;
  const stopFrac = Math.max(displayStopPct / 100, 0.0005);
  const notionalUsd = displayActionable ? riskUsd / stopFrac : 0;
  const qtyCoins = displayEntryIdeal > 0 ? notionalUsd / displayEntryIdeal : 0;
  const marginRequired = leverage > 0 ? notionalUsd / leverage : notionalUsd;
  const estRoundTripFeeUsd = notionalUsd * ((7 + pair.spreadBps) / 10_000);
  const netProfitTp1 = displayActionable ? Math.max(0, riskUsd * displayNetRR1) : 0;
  const netProfitTp2 = displayActionable ? Math.max(0, riskUsd * displayNetRR2) : 0;
  const maxSafeLeverage = Math.min(25, Math.max(1, Math.floor(70 / Math.max(displayStopPct, 0.5))));
  const leverageUnsafe = displayActionable && leverage > maxSafeLeverage;

  const totalChecks = tp.checklist.length;
  const doneChecks = tp.checklist.filter((c) => checkedIds[c.id]).length;

  const handleToggleLock = () => {
    if (lockedPlan) {
      onUnlockPlan(pair.symbol);
      onCopySuccess(`Kunci plan ${pair.symbol} dilepas.`);
      return;
    }
    if (!isActionable || (tp.direction !== 'LONG' && tp.direction !== 'SHORT')) {
      onCopySuccess(`Tidak bisa mengunci ${pair.symbol} karena status masih WAIT.`);
      return;
    }
    onLockPlan({
      symbol: pair.symbol,
      baseAsset: pair.baseAsset,
      pricePrecision: pair.pricePrecision,
      qtyPrecision: pair.qtyPrecision,
      direction: tp.direction,
      grade: pair.grade,
      archetypeLabel: tp.archetypeLabel,
      lockedAt: Date.now(),
      basisCandleCloseTime: prov.basisCandleCloseTime,
      entryZoneLow: tp.entryZoneLow,
      entryZoneHigh: tp.entryZoneHigh,
      entryIdeal: tp.entryIdeal,
      stopLoss: tp.stopLoss,
      stopDistancePct: tp.stopDistancePct,
      tp1: tp.tp1,
      tp2: tp.tp2,
      netRR1: tp.netRR1,
      netRR2: tp.netRR2,
      riskUsd,
      qtyCoins,
      notionalUsd,
      leverage,
      triggeredAt:
        activeMarkPrice >= tp.entryZoneLow && activeMarkPrice <= tp.entryZoneHigh ? Date.now() : null,
    });
    setPlanViewMode('LOCKED');
    onCopySuccess(`Plan ${pair.symbol} dikunci — angka tidak akan berubah saat auto-scan.`);
  };

  const handleCopyPlan = async () => {
    const text = displayActionable
      ? [
          `[NYNM M15 ${showingLocked ? 'LOCKED PLAN' : 'QUANT PLAN'}] ${pair.symbol} | Grade ${showingLocked && lockedPlan ? lockedPlan.grade : pair.grade} (${pair.finalScore}/100)`,
          `Arah: ${showingLocked && lockedPlan ? lockedPlan.direction : tp.direction} | Setup: ${showingLocked && lockedPlan ? lockedPlan.archetypeLabel : tp.archetypeLabel}`,
          `Acuan Candle: Close M15 ${formatLocalClock(showingLocked && lockedPlan ? lockedPlan.basisCandleCloseTime : prov.basisCandleCloseTime)} | ${prov.freshnessLabel}`,
          `Limit Entry: ${formatPrice(displayEntryLow, pair.pricePrecision)} - ${formatPrice(displayEntryHigh, pair.pricePrecision)} (Ideal ${formatPrice(displayEntryIdeal, pair.pricePrecision)})`,
          `Stop Loss: ${formatPrice(displayStopLoss, pair.pricePrecision)} (${displayStopPct.toFixed(2)}%)`,
          `TP1: ${formatPrice(displayTp1, pair.pricePrecision)} (Net 1:${displayNetRR1.toFixed(2)})`,
          `TP2: ${formatPrice(displayTp2, pair.pricePrecision)} (Net 1:${displayNetRR2.toFixed(2)})`,
          `Position Size (${riskMode === 'USD' ? `Max SL $${riskUsd.toFixed(1)}` : `Risk ${riskPct}% = $${riskUsd.toFixed(1)}`}): ${qtyCoins.toFixed(pair.qtyPrecision)} ${pair.baseAsset} ($${notionalUsd.toFixed(0)} notional)`,
          `Invalidasi: ${tp.invalidationReason}`,
        ].join('\n')
      : [
          `[NYNM M15 QUANT PLAN] ${pair.symbol} | Grade ${pair.grade} (${pair.finalScore}/100)`,
          `Status: WAIT / BELUM ADA SETUP VALID`,
          `Catatan: ${tp.executionNote}`,
        ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
      onCopySuccess(`Rencana trade ${pair.symbol} disalin ke clipboard.`);
    } catch {
      onCopySuccess('Gagal menyalin otomatis — silakan salin manual dari panel.');
    }
  };

  return (
    <aside className="surface-card flex flex-col overflow-hidden rounded-xl xl:h-full">
      {/* Pinned Soft Pair Header */}
      <div className="shrink-0 border-b border-white/[0.06] bg-[#181F2B]/85 px-3.5 py-3">
        {onBackToScanner && (
          <button
            type="button"
            onClick={onBackToScanner}
            className="mb-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#11161F] px-2.5 py-1 text-xs font-medium text-teal-200 transition hover:border-teal-400/35 xl:hidden"
          >
            <ArrowLeft size={14} weight="bold" />
            <span>Kembali ke Daftar Pair</span>
          </button>
        )}

        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-base font-bold tracking-tight text-slate-100 sm:text-lg">
                {pair.symbol}
              </h2>
              <span
                className={`num rounded-md border px-2 py-0.5 text-xs font-bold ${gradeBadgeClass(
                  pair.grade,
                )}`}
              >
                {pair.grade} · {pair.finalScore}
              </span>
              <span
                className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${directionBadgeClass(
                  pair.direction,
                )}`}
              >
                {pair.direction === 'NEUTRAL' ? 'WAIT' : pair.direction}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400">
              <span className="num font-semibold text-slate-100">
                ${formatPrice(activeMarkPrice, pair.pricePrecision)}
              </span>
              <span
                className={`num ${
                  pair.priceChange24hPct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                24j {formatPct(pair.priceChange24hPct, 2)}
              </span>
              <span className="num text-[11px]">
                Fund {(activeFundingRate * 100).toFixed(4)}% ({formatFundingCountdown(pair.nextFundingTime)})
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onPlacePaperOrder && (
              <button
                type="button"
                onClick={() => onPlacePaperOrder(pair)}
                disabled={!isActionable || hasPaperPositionOrOrder}
                title={
                  hasPaperPositionOrOrder
                    ? 'Pair ini sudah memiliki posisi/pending order aktif di Paper Trading'
                    : 'Pasang Pending Limit Order + TP1/TP2/SL ke akun Paper Trading'
                }
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-400/14 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-400/22 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Lightning size={13} weight="fill" />
                <span>{hasPaperPositionOrOrder ? 'Di Paper' : 'Order Paper'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleLock}
              disabled={!lockedPlan && !isActionable}
              title={
                lockedPlan
                  ? 'Lepas kunci plan agar mengikuti scan terbaru'
                  : 'Kunci angka Entry/SL/TP1/TP2 supaya tidak berubah saat auto-scan'
              }
              className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                lockedPlan
                  ? 'border-amber-400/35 bg-amber-400/14 text-amber-200 hover:bg-amber-400/20'
                  : 'border-teal-400/35 bg-teal-400/14 text-teal-200 hover:bg-teal-400/22'
              }`}
            >
              {lockedPlan ? <LockSimpleOpen size={13} weight="bold" /> : <LockSimple size={13} weight="bold" />}
              <span>{lockedPlan ? 'Lepas' : 'Kunci Plan'}</span>
            </button>
            <button
              type="button"
              onClick={handleCopyPlan}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-white/[0.08] bg-[#121720] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-teal-400/35 hover:text-teal-200"
            >
              <Copy size={13} />
              <span>Salin</span>
            </button>
            <a
              href={`https://www.binance.com/en/futures/${pair.symbol}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#121720] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-teal-400/35 hover:text-teal-200"
            >
              <span>Binance</span>
              <ArrowSquareOut size={13} />
            </a>
          </div>
        </div>
      </div>

      {/* Independently Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 sm:p-3.5">
        <PairChart
          pair={pair}
          activeLockedPlan={showingLocked ? lockedPlan : null}
          liveKline={liveKline}
          syncKey={chartSyncKey}
        />

        {/* Soft Segmented Tabs */}
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.06] bg-[#10151E] p-1 text-xs">
          {(
            [
              ['PLAN', 'Trade Plan'],
              ['PILLARS', '6 Pilar & Gate'],
              ['FLOW', 'Order Flow'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg py-2 text-[11px] font-semibold transition sm:py-1.5 ${
                tab === id
                  ? 'bg-[#1D2636] text-teal-200 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* TAB 1: MECHANICAL TRADE PLAN + POSITION SIZING + CHECKLIST */}
        {tab === 'PLAN' && (
          <div className="space-y-3">
            {/* Live Auto-Entry Paper Trading Checklist Card (instant green ✓ vs amber/rose ✗ breakdown) */}
            {autoEntryStatus && (
              <div
                className={`space-y-2 rounded-xl border px-3 py-2.5 text-[11px] ${
                  autoEntryStatus.kind === 'OPEN'
                    ? 'border-emerald-400/30 bg-emerald-400/[0.07]'
                    : autoEntryStatus.kind === 'PENDING'
                      ? 'border-sky-400/30 bg-sky-400/[0.07]'
                      : autoEntryStatus.kind === 'ELIGIBLE'
                        ? 'border-teal-400/35 bg-teal-400/[0.08]'
                        : autoEntryStatus.kind === 'WAIT'
                          ? 'border-amber-400/30 bg-amber-400/[0.07]'
                          : 'border-amber-400/20 bg-[#121720]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Syarat Auto-Entry
                    </span>
                    <span className="num text-[10px] text-slate-400">
                      ({autoEntryStatus.passedCount}/{autoEntryStatus.totalChecks})
                    </span>
                  </div>
                  <span
                    className={`num inline-flex items-center rounded border px-1.5 py-0 text-[10px] font-semibold ${
                      autoEntryStatus.kind === 'OPEN'
                        ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                        : autoEntryStatus.kind === 'PENDING'
                          ? 'border-sky-400/40 bg-sky-400/15 text-sky-200'
                          : autoEntryStatus.kind === 'ELIGIBLE'
                            ? 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                            : 'border-amber-400/35 bg-amber-400/12 text-amber-200'
                    }`}
                  >
                    {autoEntryStatus.kind === 'SKIP'
                      ? `⊘ ${autoEntryStatus.label}`
                      : autoEntryStatus.label}
                  </span>
                </div>

                {autoEntryStatus.checks.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {autoEntryStatus.checks.map((chk) => (
                      <span
                        key={chk.id}
                        className={`num inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                          chk.passed
                            ? 'border-emerald-400/25 bg-emerald-400/[0.08] text-emerald-200'
                            : 'border-amber-400/35 bg-amber-400/[0.12] text-amber-200'
                        }`}
                      >
                        <span>{chk.passed ? '✓' : '✗'}</span>
                        <span>{chk.label}</span>
                      </span>
                    ))}
                  </div>
                )}

                <p className="text-[11px] leading-snug text-slate-400">{autoEntryStatus.detail}</p>
              </div>
            )}

            {/* Active Locked Plan Banner (frozen Entry/SL/TP tracker) */}
            {lockedPlan && lockedStatus && (
              <div className="rounded-xl border border-teal-400/30 bg-teal-400/[0.08] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <LockSimple size={14} weight="fill" className="text-teal-300" />
                    <span className="text-xs font-semibold text-teal-100">
                      Plan Terkunci ({formatLocalClock(lockedPlan.lockedAt)})
                    </span>
                    <span
                      className={`num rounded border px-1.5 py-0.5 text-[10px] font-bold ${lockedStatus.pillClass}`}
                    >
                      {lockedStatus.label}
                    </span>
                  </div>

                  <div className="inline-flex rounded-lg border border-white/10 bg-[#0D1118] p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setPlanViewMode('LOCKED')}
                      className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold transition ${
                        planViewMode === 'LOCKED'
                          ? 'bg-teal-400/20 text-teal-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Plan Terkunci
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlanViewMode('LIVE')}
                      className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold transition ${
                        planViewMode === 'LIVE'
                          ? 'bg-teal-400/20 text-teal-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Scan Live
                    </button>
                  </div>
                </div>
                <p className="num mt-1.5 text-[11px] text-slate-200">
                  {lockedStatus.detail} · Dikunci dari close M15{' '}
                  {formatLocalClock(lockedPlan.basisCandleCloseTime)} (Max SL $
                  {lockedPlan.riskUsd.toFixed(1)}, {lockedPlan.qtyCoins.toFixed(Math.min(3, lockedPlan.qtyPrecision))}{' '}
                  {lockedPlan.baseAsset})
                </p>
              </div>
            )}

            {/* Signal Provenance, Freshness & Entry Readiness Strip */}
            <div className="surface-well rounded-xl p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`num rounded-md border px-2 py-0.5 text-[10px] font-bold ${freshnessBadgeClass(
                      prov.freshness,
                    )}`}
                  >
                    {prov.freshnessLabel}
                  </span>
                  <span
                    className={`num rounded-md border px-2 py-0.5 text-[10px] font-semibold ${readinessBadgeClass(
                      prov.entryReadiness,
                    )}`}
                  >
                    {prov.entryReadinessLabel}
                  </span>
                </div>
                <span className="num text-[11px] text-slate-400">
                  BEP: {displayActionable ? `${tp.breakEvenWinRatePct.toFixed(1)}%` : '—'}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.05] pt-2 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <Clock size={12} className="text-teal-300" />
                  <span>
                    Acuan: <strong className="num text-slate-200">Close M15 {formatLocalClock(prov.basisCandleCloseTime)}</strong>{' '}
                    (s/d <span className="num">{formatLocalClock(prov.validUntilTime)}</span>)
                  </span>
                </span>
                {prov.triggerCandleTime && prov.barsSinceTrigger && (
                  <span>
                    Pemicu: <strong className="text-slate-200">{prov.triggerLabel}</strong> @{' '}
                    <span className="num text-slate-200">{formatLocalClock(prov.triggerCandleTime)}</span>{' '}
                    (<span className="num">{prov.barsSinceTrigger} candle</span> lalu)
                  </span>
                )}
              </div>

              <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                {pair.narrative.summary}
              </p>
            </div>

            {/* Entry / SL / TP1 / TP2 Matrix */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-xl border border-teal-400/25 bg-teal-400/[0.07] p-2.5">
                <div className="text-[10px] font-medium uppercase tracking-wider text-teal-200">
                  {showingLocked ? 'Lock Entry' : 'Limit Entry'}
                </div>
                <div className="num mt-1 text-xs font-bold text-slate-100">
                  {displayActionable ? formatPrice(displayEntryIdeal, pair.pricePrecision) : '—'}
                </div>
                <div className="num mt-0.5 text-[10px] text-slate-400">
                  {displayActionable
                    ? `${formatPrice(displayEntryLow, pair.pricePrecision)} – ${formatPrice(displayEntryHigh, pair.pricePrecision)}`
                    : 'Tunggu Setup'}
                </div>
              </div>

              <div className="rounded-xl border border-rose-400/25 bg-rose-400/[0.07] p-2.5">
                <div className="text-[10px] font-medium uppercase tracking-wider text-rose-200">
                  {showingLocked ? 'Lock SL (1R)' : 'Stop Loss (1R)'}
                </div>
                <div className="num mt-1 text-xs font-bold text-rose-100">
                  {displayActionable ? formatPrice(displayStopLoss, pair.pricePrecision) : '—'}
                </div>
                <div className="num mt-0.5 text-[10px] text-rose-200/80">
                  {displayActionable ? `Jarak ${displayStopPct.toFixed(2)}%` : 'Belum Aktif'}
                </div>
              </div>

              <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.07] p-2.5">
                <div className="text-[10px] font-medium uppercase tracking-wider text-emerald-200">
                  {showingLocked ? 'Lock TP1' : 'TP1 (Utama)'}
                </div>
                <div className="num mt-1 text-xs font-bold text-emerald-100">
                  {displayActionable ? formatPrice(displayTp1, pair.pricePrecision) : '—'}
                </div>
                <div className="num mt-0.5 text-[10px] text-emerald-200/80">
                  {displayActionable ? `Net 1:${displayNetRR1.toFixed(2)}` : 'Wait'}
                </div>
              </div>

              <div className="rounded-xl border border-emerald-400/18 bg-emerald-400/[0.04] p-2.5">
                <div className="text-[10px] font-medium uppercase tracking-wider text-emerald-200/90">
                  {showingLocked ? 'Lock TP2' : 'TP2 (Runner)'}
                </div>
                <div className="num mt-1 text-xs font-bold text-emerald-100">
                  {displayActionable ? formatPrice(displayTp2, pair.pricePrecision) : '—'}
                </div>
                <div className="num mt-0.5 text-[10px] text-slate-400">
                  {displayActionable ? `Net 1:${displayNetRR2.toFixed(2)}` : 'Wait'}
                </div>
              </div>
            </div>

            <div className="surface-well space-y-1.5 rounded-xl p-3 text-[11px] leading-relaxed">
              <p className="text-slate-200">
                <strong className="text-teal-200">Eksekusi:</strong> {tp.executionNote}
              </p>
              <p className="text-slate-400">
                <strong className="text-rose-300">Invalidasi:</strong> {tp.invalidationReason}
              </p>
            </div>

            {/* Position Sizing Calculator */}
            <div className="surface-well rounded-xl p-3">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Calculator size={15} className="text-teal-300" weight="bold" />
                  <span>Kalkulator Position Size</span>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-lg border border-white/[0.07] bg-[#0D1118] p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => onChangeRiskMode('USD')}
                      className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold transition ${
                        riskMode === 'USD'
                          ? 'bg-teal-400/20 text-teal-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      SL ($)
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeRiskMode('PCT')}
                      className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold transition ${
                        riskMode === 'PCT'
                          ? 'bg-teal-400/20 text-teal-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      % Modal
                    </button>
                  </div>
                  <span className="num text-[10px] text-slate-400">
                    Drag {tp.feeDragPctOfRisk.toFixed(1)}%
                  </span>
                </div>
              </div>

              {riskMode === 'USD' ? (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-2">
                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="calc-risk-usd" className="block text-[10px] text-slate-400">
                        Max SL / Risiko (USDT)
                      </label>
                      <div className="flex gap-1">
                        {[5, 10, 25, 50].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => onChangeRiskFixedUsd(preset)}
                            className={`num cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                              riskFixedUsd === preset
                                ? 'bg-teal-400/20 text-teal-200'
                                : 'bg-white/[0.05] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            ${preset}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="calc-risk-usd"
                      type="text"
                      inputMode="decimal"
                      value={riskUsdDraft}
                      onChange={(e) => {
                        const raw = sanitizeDecimal(e.target.value);
                        setRiskUsdDraft(raw);
                        const n = Number(raw);
                        if (Number.isFinite(n) && n >= 1) onChangeRiskFixedUsd(n);
                      }}
                      onBlur={() => {
                        const n = Number(riskUsdDraft);
                        const clamped = Number.isFinite(n) && n >= 1 ? n : riskFixedUsd;
                        onChangeRiskFixedUsd(clamped);
                        setRiskUsdDraft(String(clamped));
                      }}
                      className="num mt-1 w-full rounded-lg border border-white/[0.09] bg-[#0D1118] px-2.5 py-2 text-xs text-slate-100 focus:border-teal-400/60 focus:outline-none sm:py-1.5"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="calc-lev" className="block text-[10px] text-slate-400">
                        Leverage (Aman ≤{maxSafeLeverage}x)
                      </label>
                      <div className="flex gap-1">
                        {[3, 5, 10].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => onChangeLeverage(preset)}
                            className={`num cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                              leverage === preset
                                ? 'bg-teal-400/20 text-teal-200'
                                : 'bg-white/[0.05] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {preset}x
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="calc-lev"
                      type="text"
                      inputMode="numeric"
                      value={leverageDraft}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^0-9]/g, '');
                        setLeverageDraft(raw);
                        const n = Number(raw);
                        if (Number.isFinite(n) && n >= 1 && n <= 50) onChangeLeverage(n);
                      }}
                      onBlur={() => {
                        const n = Number(leverageDraft);
                        const clamped = Number.isFinite(n) ? Math.max(1, Math.min(50, n)) : leverage;
                        onChangeLeverage(clamped);
                        setLeverageDraft(String(clamped));
                      }}
                      className="num mt-1 w-full rounded-lg border border-white/[0.09] bg-[#0D1118] px-2.5 py-2 text-xs text-slate-100 focus:border-teal-400/60 focus:outline-none sm:py-1.5"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-2">
                  <div>
                    <label htmlFor="calc-equity" className="block text-[10px] text-slate-400">
                      Modal Futures (USDT)
                    </label>
                    <input
                      id="calc-equity"
                      type="text"
                      inputMode="decimal"
                      value={equityDraft}
                      onChange={(e) => {
                        const raw = sanitizeDecimal(e.target.value);
                        setEquityDraft(raw);
                        const n = Number(raw);
                        if (Number.isFinite(n) && n >= 10) onChangeEquity(n);
                      }}
                      onBlur={() => {
                        const n = Number(equityDraft);
                        const clamped = Number.isFinite(n) && n >= 10 ? n : equityUsdt;
                        onChangeEquity(clamped);
                        setEquityDraft(String(clamped));
                      }}
                      className="num mt-1 w-full rounded-lg border border-white/[0.09] bg-[#0D1118] px-2.5 py-2 text-xs text-slate-100 focus:border-teal-400/60 focus:outline-none sm:py-1.5"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="calc-risk" className="block text-[10px] text-slate-400">
                        Risiko (%)
                      </label>
                      <div className="flex gap-1">
                        {[0.5, 1, 2].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => onChangeRiskPct(preset)}
                            className={`num cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                              riskPct === preset
                                ? 'bg-teal-400/20 text-teal-200'
                                : 'bg-white/[0.05] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {preset}%
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="calc-risk"
                      type="text"
                      inputMode="decimal"
                      value={riskDraft}
                      onChange={(e) => {
                        const raw = sanitizeDecimal(e.target.value);
                        setRiskDraft(raw);
                        const n = Number(raw);
                        if (Number.isFinite(n) && n >= 0.1 && n <= 5) onChangeRiskPct(n);
                      }}
                      onBlur={() => {
                        const n = Number(riskDraft);
                        const clamped = Number.isFinite(n) ? Math.max(0.1, Math.min(5, n)) : riskPct;
                        onChangeRiskPct(clamped);
                        setRiskDraft(String(clamped));
                      }}
                      className="num mt-1 w-full rounded-lg border border-white/[0.09] bg-[#0D1118] px-2.5 py-2 text-xs text-slate-100 focus:border-teal-400/60 focus:outline-none sm:py-1.5"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label htmlFor="calc-lev" className="block text-[10px] text-slate-400">
                        Lev (≤{maxSafeLeverage}x)
                      </label>
                      <div className="flex gap-1">
                        {[3, 5, 10].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => onChangeLeverage(preset)}
                            className={`num cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${
                              leverage === preset
                                ? 'bg-teal-400/20 text-teal-200'
                                : 'bg-white/[0.05] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {preset}x
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="calc-lev"
                      type="text"
                      inputMode="numeric"
                      value={leverageDraft}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^0-9]/g, '');
                        setLeverageDraft(raw);
                        const n = Number(raw);
                        if (Number.isFinite(n) && n >= 1 && n <= 50) onChangeLeverage(n);
                      }}
                      onBlur={() => {
                        const n = Number(leverageDraft);
                        const clamped = Number.isFinite(n) ? Math.max(1, Math.min(50, n)) : leverage;
                        onChangeLeverage(clamped);
                        setLeverageDraft(String(clamped));
                      }}
                      className="num mt-1 w-full rounded-lg border border-white/[0.09] bg-[#0D1118] px-2.5 py-2 text-xs text-slate-100 focus:border-teal-400/60 focus:outline-none sm:py-1.5"
                    />
                  </div>
                </div>
              )}

              {!displayActionable && (
                <p className="mt-2.5 rounded-lg border border-white/[0.07] bg-[#0E131B] px-2.5 py-2 text-[11px] text-slate-400">
                  Ukuran posisi dinonaktifkan sementara karena pair ini berstatus{' '}
                  <strong className="text-slate-200">WAIT / NO SETUP</strong>.
                </p>
              )}

              {leverageUnsafe && (
                <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-rose-400/35 bg-rose-400/10 px-2.5 py-2 text-[11px] text-rose-200">
                  <Warning size={14} weight="fill" className="shrink-0 text-rose-300" />
                  <span>
                    Leverage {leverage}x terlalu dekat dengan likuidasi untuk SL {displayStopPct.toFixed(2)}%. Turunkan ke ≤ {maxSafeLeverage}x.
                  </span>
                </div>
              )}

              <div className="mt-3 grid grid-cols-1 gap-2 border-t border-white/[0.06] pt-2.5 text-[11px] sm:grid-cols-3">
                <div className="flex items-center justify-between sm:block">
                  <span className="text-slate-400">Notional / Qty</span>
                  <div className="num font-semibold text-slate-100">
                    ${notionalUsd.toFixed(0)} · {qtyCoins.toFixed(Math.min(3, pair.qtyPrecision))}{' '}
                    {pair.baseAsset}
                  </div>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <span className="text-slate-400">Margin / Est. Fee</span>
                  <div className="num font-semibold text-slate-200">
                    ${marginRequired.toFixed(1)} · ~${estRoundTripFeeUsd.toFixed(2)}
                  </div>
                </div>
                <div className="flex items-center justify-between sm:block">
                  <span className="text-slate-400">Rugi / TP1 / TP2</span>
                  <div className="num font-semibold">
                    <span className="text-rose-300">-${activeRiskUsd.toFixed(1)}</span>{' '}
                    <span className="text-slate-600">/</span>{' '}
                    <span className="text-emerald-300">+${netProfitTp1.toFixed(1)}</span>{' '}
                    <span className="text-slate-600">/</span>{' '}
                    <span className="text-emerald-200">+${netProfitTp2.toFixed(1)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Pre-Entry Anti-Emotion Checklist */}
            <div className="surface-well rounded-xl p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Checklist Disiplin Pra-Entry
                </span>
                <span
                  className={`num rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                    doneChecks === totalChecks
                      ? 'bg-emerald-400/18 text-emerald-200'
                      : 'bg-white/[0.06] text-slate-400'
                  }`}
                >
                  {doneChecks}/{totalChecks} Siap
                </span>
              </div>
              <div className="space-y-1">
                {tp.checklist.map((item) => {
                  const checked = Boolean(checkedIds[item.id]);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        setCheckedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                      }
                      className="flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition hover:bg-white/[0.04]"
                    >
                      {checked ? (
                        <CheckSquare size={16} weight="fill" className="mt-0.5 shrink-0 text-emerald-300" />
                      ) : (
                        <Square size={16} className="mt-0.5 shrink-0 text-slate-500" />
                      )}
                      <span className={checked ? 'text-slate-200' : 'text-slate-400'}>
                        {item.text}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: 6 QUANT PILLARS + 6 HARD QUALITY GATES */}
        {tab === 'PILLARS' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-emerald-400/20 bg-emerald-400/[0.05] p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-200">
                  <CheckCircle size={14} weight="bold" />
                  <span>Kekuatan Kuantitatif</span>
                </div>
                <ul className="mt-1.5 space-y-1 text-[11px] leading-snug text-slate-300">
                  {pair.narrative.strengths.map((s, i) => (
                    <li key={i}>• {s}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
                  <ShieldWarning size={14} weight="bold" />
                  <span>Risiko &amp; Peringatan Desk</span>
                </div>
                <ul className="mt-1.5 space-y-1 text-[11px] leading-snug text-slate-300">
                  {pair.narrative.risks.map((r, i) => (
                    <li key={i}>• {r}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                6 Hard Institutional Quality Gates
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {pair.gates.map((g) => (
                  <div key={g.id} className="surface-well rounded-xl p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-200">{g.label}</span>
                      <span
                        className={`num rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${gatePillClass(
                          g.status,
                        )}`}
                      >
                        {g.status}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px]">
                      <span className="num text-slate-200">{g.valueText}</span>
                      <span className="num text-slate-500">Syarat: {g.thresholdText}</span>
                    </div>
                    <p className="mt-1 text-[10px] leading-snug text-slate-400">{g.reason}</p>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Breakdown 6 Pilar (Mentah {pair.rawScore} → Final {pair.finalScore})
              </h3>
              <div className="space-y-2">
                {pair.pillars.map((p) => (
                  <div key={p.id} className="surface-well rounded-xl p-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-200">
                        {p.label}{' '}
                        <span className="num text-[10px] font-normal text-slate-500">
                          ({p.weight}%)
                        </span>
                      </span>
                      <span className="num font-bold text-teal-200">{p.score}/100</span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        style={{ width: `${p.score}%` }}
                        className={`h-full rounded-full ${
                          p.score >= 75
                            ? 'bg-emerald-400/90'
                            : p.score >= 58
                              ? 'bg-teal-400/90'
                              : p.score >= 45
                                ? 'bg-amber-300/90'
                                : 'bg-rose-400/90'
                        }`}
                      />
                    </div>
                    <div className="mt-2 grid grid-cols-1 gap-x-3 gap-y-1 text-[10px] sm:grid-cols-2">
                      {p.metrics.map((m, idx) => (
                        <div key={idx} className="flex items-center justify-between">
                          <span className="text-slate-500">{m.label}</span>
                          <span
                            className={`num font-medium ${
                              m.tone === 'pos'
                                ? 'text-emerald-300'
                                : m.tone === 'neg'
                                  ? 'text-rose-300'
                                  : m.tone === 'warn'
                                    ? 'text-amber-200'
                                    : 'text-slate-200'
                            }`}
                          >
                            {m.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: ORDER FLOW, DERIVATIVES & ORDERBOOK MICROSTRUCTURE */}
        {tab === 'FLOW' && (
          <div className="space-y-3">
            <div className="surface-well rounded-xl p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-200">
                  Likuiditas Orderbook (±0.25%)
                </span>
                <span className="num text-[11px] text-teal-200">
                  OBI {pair.orderbookImbalance >= 0 ? '+' : ''}
                  {(pair.orderbookImbalance * 100).toFixed(1)}%
                </span>
              </div>
              {(() => {
                const total = Math.max(1, pair.bidDepthUsd + pair.askDepthUsd);
                const bidPct = Math.round((pair.bidDepthUsd / total) * 100);
                const askPct = 100 - bidPct;
                return (
                  <>
                    <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div style={{ width: `${bidPct}%` }} className="bg-emerald-400/85" />
                      <div style={{ width: `${askPct}%` }} className="bg-rose-400/85" />
                    </div>
                    <div className="mt-1.5 flex justify-between text-[11px]">
                      <span className="num text-emerald-300">
                        Bid {formatCompactUsd(pair.bidDepthUsd)} ({bidPct}%)
                      </span>
                      <span className="num text-rose-300">
                        Ask {formatCompactUsd(pair.askDepthUsd)} ({askPct}%)
                      </span>
                    </div>
                  </>
                );
              })()}
              <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-2 text-[11px]">
                <div>
                  <span className="text-slate-500">Spread</span>
                  <div className="num font-semibold text-slate-100">
                    {pair.spreadBps.toFixed(2)} bps
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Slip $10k</span>
                  <div className="num font-semibold text-slate-100">
                    {pair.slippage10kBps.toFixed(2)} bps
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Vol 24j</span>
                  <div className="num font-semibold text-slate-100">
                    {formatCompactUsd(pair.quoteVolume24h)}
                  </div>
                </div>
              </div>
            </div>

            <div className="surface-well rounded-xl p-3">
              <h3 className="text-xs font-semibold text-slate-200">
                Telemetri Derivatif &amp; Real Taker Flow (M15)
              </h3>
              <p className="mt-1 text-[11px] text-teal-200">{pair.oiRegimeLabel}</p>
              <div className="mt-2.5 grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
                <div className="rounded-lg border border-white/[0.05] bg-[#161D29] p-2.5">
                  <span className="text-slate-400">Open Interest Δ (1h / 4h)</span>
                  <div className="num mt-0.5 font-semibold text-slate-100">
                    {formatPct(pair.oiChange1hPct, 2)} / {formatPct(pair.oiChange4hPct, 2)}
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.05] bg-[#161D29] p-2.5">
                  <span className="text-slate-400">CVD Slope &amp; Divergensi</span>
                  <div className="num mt-0.5 font-semibold text-slate-100">
                    {pair.cvdSlopeNormalized >= 0 ? '+' : ''}
                    {pair.cvdSlopeNormalized.toFixed(2)}σ · {pair.cvdDivergence}
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.05] bg-[#161D29] p-2.5">
                  <span className="text-slate-400">Taker Buy/Sell Ratio</span>
                  <div className="num mt-0.5 font-semibold text-slate-100">
                    {pair.takerBuySellRatio.toFixed(3)}x (RVOL {pair.rvolM15.toFixed(2)}x)
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.05] bg-[#161D29] p-2.5">
                  <span className="text-slate-400">Funding (8h) / Annual</span>
                  <div className="num mt-0.5 font-semibold text-slate-100">
                    {(pair.fundingRate * 100).toFixed(4)}% /{' '}
                    {(pair.fundingRate * 3 * 365 * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.05] bg-[#161D29] p-2.5">
                  <span className="text-slate-400">Mark–Index Basis</span>
                  <div className="num mt-0.5 font-semibold text-slate-100">
                    {pair.markIndexBasisBps >= 0 ? '+' : ''}
                    {pair.markIndexBasisBps.toFixed(2)} bps
                  </div>
                </div>
                <div className="rounded-lg border border-white/[0.05] bg-[#161D29] p-2.5">
                  <span className="text-slate-400">Stop-Hunt Wick Ratio</span>
                  <div className="num mt-0.5 font-semibold text-slate-100">
                    {(pair.wickNoiseRatio * 100).toFixed(1)}% (BB P{Math.round(pair.bbWidthPctRank)})
                  </div>
                </div>
              </div>
            </div>

            <div className="surface-well rounded-xl p-3">
              <h3 className="text-xs font-semibold text-slate-200">
                Alpha &amp; Sensitivitas Terhadap BTCUSDT
              </h3>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                <div>
                  <span className="text-slate-400">RS 1 Jam</span>
                  <div
                    className={`num font-semibold ${
                      pair.rsVsBtc1h >= 0 ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {formatPct(pair.rsVsBtc1h, 2)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400">RS 4 Jam</span>
                  <div
                    className={`num font-semibold ${
                      pair.rsVsBtc4h >= 0 ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {formatPct(pair.rsVsBtc4h, 2)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400">Korelasi</span>
                  <div className="num font-semibold text-slate-100">
                    {pair.btcCorrelation.toFixed(2)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400">Beta BTC</span>
                  <div className="num font-semibold text-slate-100">
                    {pair.betaToBtc.toFixed(2)}x
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
