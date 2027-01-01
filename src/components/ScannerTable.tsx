import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CaretRight,
  FunnelSimple,
  LockSimple,
  MagnifyingGlass,
  SortAscending,
} from '@phosphor-icons/react';
import type { Direction, Grade, PairAnalysis } from '../../shared/types';
import type { PaperAccountState } from '../../shared/paperTypes';
import { getAutoEntryStatus, type AutoEntryStatus } from '../../shared/paperEngine';
import {
  directionBadgeClass,
  formatCompactUsd,
  formatPct,
  formatPrice,
  freshnessBadgeClass,
  gateColorClass,
  gradeBadgeClass,
} from '../utils/format';

type GradeFilter = 'ALL' | 'AUTO' | 'PRIME' | 'ACTIONABLE';
type DirFilter = 'ALL' | 'LONG' | 'SHORT';
type SortKey = 'SCORE' | 'NET_RR' | 'RVOL' | 'OI_1H' | 'SPREAD' | 'ATR';

const GRADE_RANK: Record<Grade, number> = {
  'A+': 5,
  A: 4,
  B: 3,
  C: 2,
  AVOID: 1,
};

interface ScannerTableProps {
  pairs: PairAnalysis[];
  selectedSymbol: string | null;
  lockedSymbols: Set<string>;
  paperAccount?: PaperAccountState;
  livePrices?: Record<string, number>;
  isLoading: boolean;
  onSelectSymbol: (symbol: string) => void;
  onVisibleSymbolsChange?: (symbols: string[]) => void;
}

function autoEntryBadgeClass(kind: AutoEntryStatus['kind']): string {
  switch (kind) {
    case 'OPEN':
      return 'border-emerald-400/45 bg-emerald-400/18 text-emerald-200';
    case 'PENDING':
      return 'border-sky-400/45 bg-sky-400/18 text-sky-200';
    case 'ELIGIBLE':
      return 'border-emerald-300/55 bg-emerald-400/22 text-emerald-100';
    case 'WAIT':
      return 'border-amber-400/35 bg-amber-400/12 text-amber-200';
    case 'SKIP':
      return 'border-amber-400/30 bg-amber-400/[0.10] text-amber-200';
  }
}

function entryCheckDotClass(chk: AutoEntryStatus['checks'][number]): string {
  if (chk.passed) return 'bg-emerald-400';
  if (
    chk.id === 'COOLDOWN' ||
    chk.id === 'DIR_CAP' ||
    chk.id === 'SLOT' ||
    chk.id === 'MARGIN'
  ) {
    return 'bg-amber-400';
  }
  return 'bg-rose-400';
}

function desktopRowBgClass(kind: AutoEntryStatus['kind'] | undefined, isSelected: boolean): string {
  if (kind === 'ELIGIBLE') {
    return isSelected
      ? 'border-l-[3px] border-l-emerald-300 bg-gradient-to-r from-emerald-500/[0.22] via-teal-500/[0.14] to-emerald-500/[0.06] ring-1 ring-inset ring-emerald-300/45'
      : 'border-l-[3px] border-l-emerald-400 bg-gradient-to-r from-emerald-500/[0.16] via-teal-500/[0.09] to-emerald-500/[0.03] hover:from-emerald-500/[0.22] hover:via-teal-500/[0.13]';
  }
  if (kind === 'OPEN') {
    return isSelected
      ? 'border-l-[3px] border-l-emerald-300 bg-gradient-to-r from-emerald-500/[0.20] via-emerald-500/[0.11] to-teal-500/[0.05] ring-1 ring-inset ring-emerald-300/45'
      : 'border-l-[3px] border-l-emerald-400 bg-gradient-to-r from-emerald-500/[0.13] via-emerald-500/[0.06] to-transparent hover:from-emerald-500/[0.18]';
  }
  if (kind === 'PENDING') {
    return isSelected
      ? 'border-l-[3px] border-l-sky-300 bg-gradient-to-r from-sky-500/[0.20] via-sky-500/[0.11] to-transparent ring-1 ring-inset ring-sky-300/45'
      : 'border-l-[3px] border-l-sky-400 bg-gradient-to-r from-sky-500/[0.13] via-sky-500/[0.06] to-transparent hover:from-sky-500/[0.18]';
  }
  return isSelected
    ? 'bg-teal-400/[0.09] ring-1 ring-inset ring-teal-300/30'
    : 'hover:bg-white/[0.025]';
}

function mobileCardBgClass(kind: AutoEntryStatus['kind'] | undefined, isSelected: boolean): string {
  if (kind === 'ELIGIBLE') {
    return isSelected
      ? 'border-emerald-300/60 bg-gradient-to-r from-emerald-500/[0.22] via-teal-500/[0.12] to-[#121720] ring-1 ring-emerald-300/35'
      : 'border-emerald-400/45 bg-gradient-to-r from-emerald-500/[0.15] via-teal-500/[0.08] to-[#121720]';
  }
  if (kind === 'OPEN') {
    return isSelected
      ? 'border-emerald-300/55 bg-gradient-to-r from-emerald-500/[0.19] to-[#121720]'
      : 'border-emerald-400/40 bg-gradient-to-r from-emerald-500/[0.12] to-[#121720]';
  }
  if (kind === 'PENDING') {
    return isSelected
      ? 'border-sky-300/55 bg-gradient-to-r from-sky-500/[0.19] to-[#121720]'
      : 'border-sky-400/40 bg-gradient-to-r from-sky-500/[0.12] to-[#121720]';
  }
  return isSelected
    ? 'border-teal-400/40 bg-teal-400/[0.08]'
    : 'border-white/[0.06] bg-[#121720] hover:border-white/[0.12]';
}

function shortArchetype(a: PairAnalysis['tradePlan']['archetype']): string {
  switch (a) {
    case 'HTF_BREAK_RETEST':
      return 'Break & Retest';
    case 'VWAP_PULLBACK':
      return 'VWAP Pullback';
    case 'LIQUIDITY_SWEEP':
      return 'Liq Sweep';
    case 'SQUEEZE_EXPANSION':
      return 'BB Squeeze';
    case 'MEAN_REVERSION':
      return 'Mean Rev';
    case 'NO_SETUP':
      return 'No Setup';
  }
}

function shortOI(r: PairAnalysis['oiRegime']): { label: string; cls: string } {
  switch (r) {
    case 'NEW_LONGS':
      return { label: 'New Longs', cls: 'text-emerald-300' };
    case 'NEW_SHORTS':
      return { label: 'New Shorts', cls: 'text-rose-300' };
    case 'SHORT_COVERING':
      return { label: 'Short Cov', cls: 'text-amber-300' };
    case 'LONG_LIQUIDATION':
      return { label: 'Long Liq', cls: 'text-amber-300' };
    case 'NEUTRAL':
      return { label: 'OI Netral', cls: 'text-slate-400' };
  }
}

function MtfChip({ tf, dir }: { tf: string; dir: Direction }) {
  const cls =
    dir === 'LONG'
      ? 'bg-emerald-400/14 text-emerald-200 border-emerald-400/30'
      : dir === 'SHORT'
        ? 'bg-rose-400/14 text-rose-200 border-rose-400/30'
        : 'bg-white/[0.04] text-slate-400 border-white/10';
  return (
    <span className={`num rounded-md border px-1 py-0.5 text-[10px] font-medium ${cls}`}>
      {tf}
    </span>
  );
}

export function ScannerTable({
  pairs,
  selectedSymbol,
  lockedSymbols,
  paperAccount,
  livePrices,
  isLoading,
  onSelectSymbol,
  onVisibleSymbolsChange,
}: ScannerTableProps) {
  const [gradeFilter, setGradeFilter] = useState<GradeFilter>(() => {
    if (typeof window === 'undefined') return 'ALL';
    const g = new URLSearchParams(window.location.search).get('grade')?.toUpperCase();
    if (g === 'AUTO') return 'AUTO';
    if (g === 'PRIME') return 'PRIME';
    if (g === 'ACTIONABLE') return 'ACTIONABLE';
    return 'ALL';
  });
  const [dirFilter, setDirFilter] = useState<DirFilter>('ALL');
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('SCORE');
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});

  const autoStatusMap = useMemo(() => {
    const map = new Map<string, AutoEntryStatus | null>();
    if (!paperAccount) return map;
    const now = Date.now();
    for (const p of pairs) {
      map.set(p.symbol, getAutoEntryStatus(p, paperAccount, now, true));
    }
    return map;
  }, [pairs, paperAccount]);

  const autoReadyCount = useMemo(() => {
    let count = 0;
    for (const st of autoStatusMap.values()) {
      if (st && (st.kind === 'OPEN' || st.kind === 'PENDING' || st.kind === 'ELIGIBLE')) {
        count += 1;
      }
    }
    return count;
  }, [autoStatusMap]);

  const filtered = useMemo(() => {
    const q = search.trim().toUpperCase();
    const list = pairs.filter((p) => {
      if (q && !p.symbol.includes(q) && !p.baseAsset.includes(q)) return false;
      if (gradeFilter === 'AUTO') {
        const st = autoStatusMap.get(p.symbol);
        if (!st || (st.kind !== 'OPEN' && st.kind !== 'PENDING' && st.kind !== 'ELIGIBLE')) {
          return false;
        }
      }
      if (gradeFilter === 'PRIME' && !p.isPrime) return false;
      if (gradeFilter === 'ACTIONABLE' && !(p.grade === 'A+' || p.grade === 'A' || p.grade === 'B')) {
        return false;
      }
      if (dirFilter !== 'ALL' && p.direction !== dirFilter) return false;
      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      switch (sortKey) {
        case 'NET_RR':
          return b.tradePlan.netRR1 - a.tradePlan.netRR1;
        case 'RVOL':
          return b.rvolM15 - a.rvolM15;
        case 'OI_1H':
          return Math.abs(b.oiChange1hPct) - Math.abs(a.oiChange1hPct);
        case 'SPREAD':
          return a.spreadBps - b.spreadBps;
        case 'ATR':
          return b.m15AtrPct - a.m15AtrPct;
        case 'SCORE':
        default:
          if (GRADE_RANK[b.grade] !== GRADE_RANK[a.grade]) {
            return GRADE_RANK[b.grade] - GRADE_RANK[a.grade];
          }
          if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
          if (b.tradePlan.netRR1 !== a.tradePlan.netRR1) {
            return b.tradePlan.netRR1 - a.tradePlan.netRR1;
          }
          return b.quoteVolume24h - a.quoteVolume24h;
      }
    });
    return sorted;
  }, [pairs, gradeFilter, dirFilter, search, sortKey, autoStatusMap]);

  useEffect(() => {
    onVisibleSymbolsChange?.(filtered.map((p) => p.symbol));
  }, [filtered, onVisibleSymbolsChange]);

  useEffect(() => {
    if (!selectedSymbol) return;
    const container = tableScrollRef.current;
    const row = rowRefs.current[selectedSymbol];
    if (!container || !row || container.clientHeight === 0) return;

    // Scroll strictly inside the table viewport without shifting the outer page scroll
    const headerOffset = 36;
    const rowTop = row.offsetTop;
    const rowBottom = rowTop + row.offsetHeight;
    const viewTop = container.scrollTop + headerOffset;
    const viewBottom = container.scrollTop + container.clientHeight;

    if (rowTop < viewTop) {
      container.scrollTo({ top: Math.max(0, rowTop - headerOffset), behavior: 'smooth' });
    } else if (rowBottom > viewBottom) {
      container.scrollTo({ top: rowBottom - container.clientHeight, behavior: 'smooth' });
    }
  }, [selectedSymbol]);

  const resetFilters = () => {
    setGradeFilter('ALL');
    setDirFilter('ALL');
    setSearch('');
    setSortKey('SCORE');
  };

  return (
    <div className="surface-card flex flex-col overflow-hidden rounded-xl xl:h-full">
      {/* Soft Filter Toolbar */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-white/[0.06] bg-[#181F2B]/80 px-3 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        {/* Scrollable Filter Chips on Phone */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
          <FunnelSimple size={14} className="mr-0.5 shrink-0 text-slate-400" />
          {(
            [
              ['ALL', `Semua (${pairs.length})`],
              ...(paperAccount ? ([['AUTO', `Siap Auto (${autoReadyCount})`]] as const) : []),
              ['PRIME', `Prime (${pairs.filter((p) => p.isPrime).length})`],
              [
                'ACTIONABLE',
                `B+ (${pairs.filter((p) => p.grade === 'A+' || p.grade === 'A' || p.grade === 'B').length})`,
              ],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setGradeFilter(id)}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                gradeFilter === id
                  ? id === 'AUTO'
                    ? 'border-emerald-400/45 bg-emerald-400/16 text-emerald-200'
                    : 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                  : id === 'AUTO' && autoReadyCount > 0
                    ? 'border-emerald-400/25 bg-emerald-400/[0.06] text-emerald-300 hover:border-emerald-400/40'
                    : 'border-white/[0.07] bg-[#121720] text-slate-400 hover:border-white/15 hover:text-slate-200'
              }`}
            >
              {id === 'AUTO' && (
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    autoReadyCount > 0 ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
              )}
              {label}
            </button>
          ))}

          <span className="mx-0.5 h-4 w-px shrink-0 bg-white/10" />

          {(['ALL', 'LONG', 'SHORT'] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDirFilter(d)}
              className={`shrink-0 cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                dirFilter === d
                  ? d === 'LONG'
                    ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                    : d === 'SHORT'
                      ? 'border-rose-400/40 bg-rose-400/15 text-rose-200'
                      : 'border-teal-400/40 bg-teal-400/15 text-teal-200'
                  : 'border-white/[0.07] bg-[#121720] text-slate-400 hover:border-white/15 hover:text-slate-200'
              }`}
            >
              {d === 'ALL' ? 'Semua Arah' : d}
            </button>
          ))}
        </div>

        {/* Search & Sort */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:flex-initial">
            <MagnifyingGlass
              size={13}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-500"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari pair (SOL, ETH...)"
              aria-label="Cari simbol pair"
              className="w-full rounded-lg border border-white/[0.08] bg-[#11161F] py-1.5 pr-2.5 pl-7 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-400/50 focus:outline-none sm:w-40 sm:py-1"
            />
          </div>

          <div className="flex shrink-0 items-center gap-1 rounded-lg border border-white/[0.08] bg-[#11161F] px-2 py-1.5 text-[11px] sm:py-1">
            <SortAscending size={13} className="text-slate-400" />
            <select
              aria-label="Urutkan hasil scan"
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="cursor-pointer bg-transparent font-medium text-slate-200 focus:outline-none"
            >
              <option value="SCORE" className="bg-[#151B24]">Skor Quant</option>
              <option value="NET_RR" className="bg-[#151B24]">Net R:R</option>
              <option value="RVOL" className="bg-[#151B24]">RVOL M15</option>
              <option value="OI_1H" className="bg-[#151B24]">Delta OI 1h</option>
              <option value="SPREAD" className="bg-[#151B24]">Spread Ketat</option>
              <option value="ATR" className="bg-[#151B24]">ATR% M15</option>
            </select>
          </div>
        </div>
      </div>

      {/* MOBILE CARD VIEW (< md): Zero horizontal scrolling, touch-optimized */}
      <div className="space-y-2 p-2.5 md:hidden">
        {isLoading && pairs.length === 0 ? (
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="surface-well h-[112px] animate-pulse rounded-xl" />
          ))
        ) : filtered.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm font-medium text-slate-300">
              {gradeFilter === 'AUTO'
                ? 'Belum ada pair yang lolos semua syarat Auto-Entry saat ini.'
                : 'Tidak ada pair yang cocok dengan filter.'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {gradeFilter === 'AUTO'
                ? 'Buka tab Semua / Prime untuk melihat angka kuning (misal ATR < 0.7% atau ADX < 20) yang masih tertahan.'
                : 'Disiplin quant ketat: tidak setiap jam ada setup Grade A+/A.'}
            </p>
            <button
              type="button"
              onClick={resetFilters}
              className="mt-3 cursor-pointer rounded-lg border border-teal-400/35 bg-teal-400/15 px-3.5 py-1.5 text-xs font-medium text-teal-200"
            >
              Reset Filter
            </button>
          </div>
        ) : (
          filtered.map((pair, idx) => {
            const isSelected = pair.symbol === selectedSymbol;
            const oiInfo = shortOI(pair.oiRegime);
            const failCount = pair.gates.filter((g) => g.status === 'FAIL').length;
            const autoStatus = autoStatusMap.get(pair.symbol) ?? null;
            const isPrimePair = pair.grade === 'A+' || pair.grade === 'A';

            return (
              <button
                key={pair.symbol}
                type="button"
                onClick={() => onSelectSymbol(pair.symbol)}
                className={`w-full cursor-pointer rounded-xl border p-3 text-left transition active:scale-[0.99] ${mobileCardBgClass(
                  autoStatus?.kind,
                  isSelected,
                )}`}
              >
                {/* Card Row 1: Symbol + Grade + Direction */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="num text-[11px] text-slate-500">#{idx + 1}</span>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-sm font-bold text-slate-100">
                          {pair.baseAsset}
                        </span>
                        <span className="text-[10px] text-slate-500">USDT</span>
                        {lockedSymbols.has(pair.symbol) && (
                          <span title="Plan terkunci">
                            <LockSimple size={11} weight="fill" className="text-teal-300" />
                          </span>
                        )}
                        <span className="num text-[10px] text-slate-500">
                          · {formatCompactUsd(pair.quoteVolume24h)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs">
                        <span className="num font-medium text-slate-200">
                          ${formatPrice(livePrices?.[pair.symbol] ?? pair.markPrice, pair.pricePrecision)}
                        </span>
                        <span
                          className={`num text-[11px] ${
                            pair.priceChange24hPct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {formatPct(pair.priceChange24hPct, 2)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span
                      className={`num inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-bold ${gradeBadgeClass(
                        pair.grade,
                      )}`}
                    >
                      {pair.grade} · {pair.finalScore}
                      {pair.cappedByGate && <LockSimple size={10} weight="bold" />}
                    </span>
                    <span
                      className={`inline-flex items-center gap-0.5 rounded-lg border px-2 py-0.5 font-mono text-[10px] font-semibold ${directionBadgeClass(
                        pair.direction,
                      )}`}
                    >
                      {pair.direction === 'LONG' && <ArrowUp size={10} weight="bold" />}
                      {pair.direction === 'SHORT' && <ArrowDown size={10} weight="bold" />}
                      {pair.direction === 'NEUTRAL' ? 'WAIT' : pair.direction}
                    </span>
                  </div>
                </div>

                {/* Card Row 2: Setup + Freshness + MTF + Net R:R */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-200">
                      {shortArchetype(pair.tradePlan.archetype)}
                    </span>
                    {pair.tradePlan.provenance.freshness !== 'NONE' && (
                      <span
                        className={`num rounded border px-1 py-0.5 text-[9px] font-semibold ${freshnessBadgeClass(
                          pair.tradePlan.provenance.freshness,
                        )}`}
                      >
                        {pair.tradePlan.provenance.freshness === 'CONTINUATION'
                          ? 'CONT'
                          : pair.tradePlan.provenance.freshness}
                        {pair.tradePlan.provenance.barsSinceTrigger
                          ? ` · ${pair.tradePlan.provenance.barsSinceTrigger}b`
                          : ''}
                      </span>
                    )}
                    <div className="flex items-center gap-1">
                      <MtfChip tf="H4" dir={pair.h4Bias} />
                      <MtfChip tf="H1" dir={pair.h1Bias} />
                      <MtfChip tf="15m" dir={pair.m15Bias} />
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 text-xs">
                    {pair.tradePlan.netRR1 > 0 ? (
                      <span className="num font-semibold text-emerald-300">
                        Net 1:{pair.tradePlan.netRR1.toFixed(2)}
                      </span>
                    ) : (
                      <span className="num text-[11px] text-slate-500">Wait</span>
                    )}
                    <CaretRight size={14} className="text-slate-500" />
                  </div>
                </div>

                {/* Card Row 3: Flow, ATR/Spread, and 6 Quality Gates */}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-slate-400">
                    <span className="num">
                      CVD {pair.cvdSlopeNormalized >= 0 ? '+' : ''}
                      {pair.cvdSlopeNormalized.toFixed(1)}σ
                    </span>
                    <span className={oiInfo.cls}>{oiInfo.label}</span>
                    <span
                      className={`num ${
                        isPrimePair && autoStatus?.failedMetrics.atr
                          ? 'font-semibold text-amber-300'
                          : isPrimePair && pair.m15AtrPct >= 0.7
                            ? 'text-emerald-300'
                            : ''
                      }`}
                    >
                      ATR {pair.m15AtrPct.toFixed(2)}%
                    </span>
                    <span
                      className={`num ${
                        isPrimePair && autoStatus?.failedMetrics.adx
                          ? 'font-semibold text-amber-300'
                          : isPrimePair && pair.adxM15 >= 20
                            ? 'text-emerald-300'
                            : ''
                      }`}
                    >
                      ADX {pair.adxM15.toFixed(0)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <div className="inline-flex items-center gap-1" title="6 Quality Gates">
                      <span className="text-[9px] font-semibold text-slate-500">G</span>
                      <div className="inline-flex items-center gap-0.5">
                        {pair.gates.map((g) => (
                          <span
                            key={g.id}
                            className={`h-2 w-2 rounded-[2px] ${gateColorClass(g.status)}`}
                          />
                        ))}
                      </div>
                    </div>
                    {autoStatus && autoStatus.checks.length > 0 && (
                      <div
                        className="inline-flex items-center gap-1"
                        title={`Syarat Auto-Entry (${autoStatus.passedCount}/${autoStatus.totalChecks})`}
                      >
                        <span className="text-[9px] font-semibold text-slate-400">E</span>
                        <div className="inline-flex items-center gap-0.5">
                          {autoStatus.checks.map((chk) => (
                            <span
                              key={chk.id}
                              className={`h-2 w-2 rounded-[2px] ${entryCheckDotClass(chk)}`}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {autoStatus &&
                    (autoStatus.kind !== 'SKIP' || isPrimePair) ? (
                      <span
                        title={autoStatus.detail}
                        className={`num inline-flex items-center rounded border px-1.5 py-0 text-[9px] font-semibold leading-[15px] ${autoEntryBadgeClass(
                          autoStatus.kind,
                        )}`}
                      >
                        {autoStatus.kind === 'ELIGIBLE'
                          ? 'SIAP ENTRY'
                          : autoStatus.kind === 'SKIP'
                            ? `⊘ ${autoStatus.label}`
                            : autoStatus.label}
                      </span>
                    ) : (
                      <span className="num text-[10px] text-slate-500">
                        {autoStatus
                          ? `${autoStatus.passedCount}/${autoStatus.totalChecks}`
                          : failCount === 0
                            ? `${pair.gates.filter((g) => g.status === 'PASS').length}/6`
                            : `${failCount}F`}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* DESKTOP / TABLET TABLE VIEW (md+) */}
      <div
        ref={tableScrollRef}
        className="hidden min-h-0 flex-1 overflow-auto md:block md:max-h-[72vh] xl:max-h-none"
      >
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead className="sticky top-0 z-10 border-b border-white/[0.06] bg-[#131923] text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <tr>
              <th className="py-2.5 pr-1 pl-2">Pair / Vol</th>
              <th className="px-1 py-2.5">Grade</th>
              <th className="px-1 py-2.5">Arah &amp; Setup</th>
              <th className="px-1 py-2.5">MTF &amp; ER</th>
              <th className="px-1 py-2.5">Flow &amp; OI</th>
              <th className="px-1 py-2.5">ATR / Spr</th>
              <th className="px-1 py-2.5">Net R:R</th>
              <th
                className="py-2.5 pr-2 pl-1 text-right text-[9.5px] tracking-normal whitespace-nowrap"
                title="G = 6 Quality Gates · E = Syarat Auto-Entry (hijau = terpenuhi, merah = belum)"
              >
                Gate / Entry
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-white/[0.045] text-xs">
            {isLoading && pairs.length === 0 ? (
              Array.from({ length: 10 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td colSpan={8} className="px-3.5 py-3">
                    <div className="h-7 rounded-lg bg-white/[0.04]" />
                  </td>
                </tr>
              ))
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center">
                  <p className="text-sm font-medium text-slate-300">
                    {gradeFilter === 'AUTO'
                      ? 'Belum ada pair yang lolos semua syarat Auto-Entry saat ini.'
                      : 'Tidak ada pair yang cocok dengan filter saat ini.'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {gradeFilter === 'AUTO'
                      ? 'Buka tab Semua atau Prime untuk melihat syarat warna amber (misal ATR < 0.7% atau ADX < 20) yang masih tertahan.'
                      : 'Disiplin quant ketat: tidak setiap jam pasar memiliki setup Grade A+/A.'}
                  </p>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="mt-3 cursor-pointer rounded-lg border border-teal-400/35 bg-teal-400/15 px-3 py-1.5 text-xs font-medium text-teal-200 hover:bg-teal-400/25"
                  >
                    Reset Filter
                  </button>
                </td>
              </tr>
            ) : (
              filtered.map((pair, idx) => {
                const isSelected = pair.symbol === selectedSymbol;
                const oiInfo = shortOI(pair.oiRegime);
                const failCount = pair.gates.filter((g) => g.status === 'FAIL').length;
                const autoStatus = autoStatusMap.get(pair.symbol) ?? null;
                const isPrimePair = pair.grade === 'A+' || pair.grade === 'A';

                return (
                  <tr
                    key={pair.symbol}
                    ref={(el) => {
                      rowRefs.current[pair.symbol] = el;
                    }}
                    onClick={() => onSelectSymbol(pair.symbol)}
                    className={`cursor-pointer transition-colors ${desktopRowBgClass(
                      autoStatus?.kind,
                      isSelected,
                    )}`}
                  >
                    {/* Pair & Price */}
                    <td className="py-2.5 pr-1 pl-2">
                      <div className="flex items-center gap-1">
                        <span className="num w-3.5 text-[10px] text-slate-500">{idx + 1}</span>
                        <div>
                          <div className="flex items-center gap-1">
                            <span className="font-mono text-xs font-semibold text-slate-100">
                              {pair.baseAsset}
                            </span>
                            <span className="hidden text-[9px] text-slate-500 2xl:inline">USDT</span>
                            {lockedSymbols.has(pair.symbol) && (
                              <span title="Plan posisi terkunci">
                                <LockSimple size={11} weight="fill" className="text-teal-300" />
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1 text-[10px]">
                            <span className="num text-slate-300">
                              {formatPrice(livePrices?.[pair.symbol] ?? pair.markPrice, pair.pricePrecision)}
                            </span>
                            <span
                              className={`num text-[10px] ${
                                pair.priceChange24hPct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                              }`}
                            >
                              {formatPct(pair.priceChange24hPct, 1)}
                            </span>
                          </div>
                          <div className="num text-[10px] text-slate-500">
                            {formatCompactUsd(pair.quoteVolume24h)}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Grade & Score */}
                    <td className="px-1 py-2.5">
                      <div className="flex items-center gap-1">
                        <span
                          className={`num inline-flex h-6 w-7 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold ${gradeBadgeClass(
                            pair.grade,
                          )}`}
                        >
                          {pair.grade}
                        </span>
                        <div className="w-9">
                          <div className="flex items-center justify-between">
                            <span className="num text-xs font-semibold text-slate-100">
                              {pair.finalScore}
                            </span>
                            {pair.cappedByGate && (
                              <span title={`Skor mentah ${pair.rawScore} dibatasi oleh Quality Gate`}>
                                <LockSimple size={11} className="text-amber-300" weight="bold" />
                              </span>
                            )}
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                            <div
                              style={{ width: `${pair.finalScore}%` }}
                              className={`h-full rounded-full ${
                                pair.finalScore >= 75
                                  ? 'bg-emerald-400/90'
                                  : pair.finalScore >= 62
                                    ? 'bg-teal-400/90'
                                    : pair.finalScore >= 50
                                      ? 'bg-amber-300/90'
                                      : 'bg-rose-400/90'
                              }`}
                            />
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Direction & Setup */}
                    <td className="px-1 py-2">
                      <div className="flex flex-col items-start gap-0.5">
                        <span
                          className={`inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${directionBadgeClass(
                            pair.direction,
                          )}`}
                        >
                          {pair.direction === 'LONG' && <ArrowUp size={10} weight="bold" />}
                          {pair.direction === 'SHORT' && <ArrowDown size={10} weight="bold" />}
                          {pair.direction === 'NEUTRAL' ? 'WAIT' : pair.direction}
                        </span>
                        <span
                          title={
                            isPrimePair && autoStatus?.failedMetrics.setup
                              ? 'Setup ini dilewati filter Auto-Entry (hanya VWAP Pullback & Break & Retest)'
                              : undefined
                          }
                          className={`text-[10px] whitespace-nowrap ${
                            isPrimePair && autoStatus?.failedMetrics.setup
                              ? 'font-medium text-amber-300'
                              : 'text-slate-300'
                          }`}
                        >
                          {shortArchetype(pair.tradePlan.archetype)}
                        </span>
                        {pair.tradePlan.provenance.freshness !== 'NONE' && (
                          <span
                            title={`${pair.tradePlan.provenance.freshnessLabel} · ${pair.tradePlan.provenance.triggerLabel}`}
                            className={`num rounded border px-1 py-0 text-[9px] font-semibold ${freshnessBadgeClass(
                              pair.tradePlan.provenance.freshness,
                            )}`}
                          >
                            {pair.tradePlan.provenance.freshness === 'CONTINUATION'
                              ? 'CONT'
                              : pair.tradePlan.provenance.freshness}
                            {pair.tradePlan.provenance.barsSinceTrigger
                              ? ` · ${pair.tradePlan.provenance.barsSinceTrigger}b`
                              : ''}
                          </span>
                        )}
                      </div>
                    </td>

                    {/* MTF Alignment + ER */}
                    <td className="px-1 py-2.5">
                      <div className="flex items-center gap-0.5">
                        <MtfChip tf="H4" dir={pair.h4Bias} />
                        <MtfChip tf="H1" dir={pair.h1Bias} />
                        <MtfChip tf="15m" dir={pair.m15Bias} />
                      </div>
                      <div className="mt-1 flex items-center gap-1 text-[10px] text-slate-400">
                        <span className="num whitespace-nowrap">ER {pair.kaufmanER.toFixed(2)}</span>
                        <span
                          title={
                            isPrimePair && autoStatus?.failedMetrics.adx
                              ? `ADX M15 ${pair.adxM15.toFixed(1)} di bawah syarat Auto-Entry (≥ 20)`
                              : isPrimePair
                                ? `ADX M15 ${pair.adxM15.toFixed(1)} memenuhi syarat Auto-Entry (≥ 20)`
                                : undefined
                          }
                          className={`num whitespace-nowrap ${
                            isPrimePair && autoStatus?.failedMetrics.adx
                              ? 'font-semibold text-amber-300'
                              : isPrimePair && pair.adxM15 >= 20
                                ? 'text-emerald-300/90'
                                : ''
                          }`}
                        >
                          ADX {pair.adxM15.toFixed(0)}
                        </span>
                      </div>
                    </td>

                    {/* Order Flow & OI */}
                    <td className="px-1 py-2.5">
                      <div className="flex items-center gap-1">
                        <span
                          className={`num text-[11px] font-medium whitespace-nowrap ${
                            pair.cvdSlopeNormalized > 0.25
                              ? 'text-emerald-300'
                              : pair.cvdSlopeNormalized < -0.25
                                ? 'text-rose-300'
                                : 'text-slate-400'
                          }`}
                        >
                          CVD {pair.cvdSlopeNormalized >= 0 ? '+' : ''}
                          {pair.cvdSlopeNormalized.toFixed(1)}σ
                        </span>
                        {pair.cvdDivergence === 'BULLISH_ABSORPTION' && (
                          <span className="rounded bg-emerald-400/15 px-1 text-[9px] font-semibold text-emerald-200">
                            ABSORB
                          </span>
                        )}
                        {pair.cvdDivergence === 'BEARISH_DISTRIBUTION' && (
                          <span className="rounded bg-rose-400/15 px-1 text-[9px] font-semibold text-rose-200">
                            DIST
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 text-[10px] whitespace-nowrap">
                        <span className={oiInfo.cls}>{oiInfo.label}</span>
                        <span className="num text-slate-500">
                          {formatPct(pair.oiChange1hPct, 1)}
                        </span>
                      </div>
                    </td>

                    {/* Volatility & Spread */}
                    <td className="px-1 py-2.5 whitespace-nowrap">
                      <div
                        title={
                          isPrimePair && autoStatus?.failedMetrics.atr
                            ? `ATR M15 ${pair.m15AtrPct.toFixed(2)}% di bawah syarat Auto-Entry (≥ 0.70%)`
                            : isPrimePair
                              ? `ATR M15 ${pair.m15AtrPct.toFixed(2)}% memenuhi syarat Auto-Entry (≥ 0.70%)`
                              : undefined
                        }
                        className={`num text-[11px] ${
                          isPrimePair && autoStatus?.failedMetrics.atr
                            ? 'font-semibold text-amber-300'
                            : isPrimePair && pair.m15AtrPct >= 0.7
                              ? 'font-medium text-emerald-300'
                              : 'text-slate-200'
                        }`}
                      >
                        ATR {pair.m15AtrPct.toFixed(2)}%
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-400">
                        <span
                          title={`Bid-Ask Spread ${pair.spreadBps.toFixed(2)} bps`}
                          className={`num whitespace-nowrap ${
                            pair.spreadBps <= 3
                              ? 'text-emerald-300'
                              : pair.spreadBps > 6
                                ? 'text-rose-300'
                                : 'text-slate-400'
                          }`}
                        >
                          {pair.spreadBps.toFixed(1)}b
                        </span>
                        <span title={`Relative Volume M15 ${pair.rvolM15.toFixed(2)}x`} className="num whitespace-nowrap">
                          RV {pair.rvolM15.toFixed(1)}x
                        </span>
                      </div>
                    </td>

                    {/* Net R:R */}
                    <td className="px-1 py-2.5 whitespace-nowrap">
                      {pair.tradePlan.netRR1 > 0 ? (
                        <div>
                          <div
                            className={`num text-xs font-semibold ${
                              pair.tradePlan.netRR1 >= 1.7
                                ? 'text-emerald-300'
                                : pair.tradePlan.netRR1 >= 1.45
                                  ? 'text-teal-200'
                                  : 'text-amber-300'
                            }`}
                          >
                            1:{pair.tradePlan.netRR1.toFixed(2)}
                          </div>
                          <div className="num text-[10px] text-slate-500">
                            Drag {pair.tradePlan.feeDragPctOfRisk.toFixed(0)}%
                          </div>
                        </div>
                      ) : (
                        <span className="num text-[11px] text-slate-600">—</span>
                      )}
                    </td>

                    {/* 6 Quality Gates (G) + Syarat Auto-Entry LEDs (E) */}
                    <td className="py-2 pr-2 pl-1 text-right whitespace-nowrap">
                      <div
                        className="flex items-center justify-end gap-[3px]"
                        title={`6 Quality Gates: ${
                          failCount === 0
                            ? `${pair.gates.filter((g) => g.status === 'PASS').length}/6 PASS`
                            : `${failCount} FAIL`
                        }`}
                      >
                        <span className="num text-[8.5px] font-semibold text-slate-500">G</span>
                        <div className="inline-flex items-center gap-[2px]">
                          {pair.gates.map((g) => (
                            <span
                              key={g.id}
                              title={`Gate · ${g.label}: ${g.status} (${g.valueText}) — ${g.reason}`}
                              className={`h-2 w-2 rounded-[2px] ${gateColorClass(g.status)}`}
                            />
                          ))}
                        </div>
                      </div>
                      {autoStatus && autoStatus.checks.length > 0 && (
                        <div
                          className="mt-1 flex items-center justify-end gap-[3px]"
                          title={`Syarat Auto-Entry: ${autoStatus.passedCount}/${autoStatus.totalChecks} terpenuhi`}
                        >
                          <span className="num text-[8.5px] font-semibold text-slate-400">E</span>
                          <div className="inline-flex items-center gap-[2px]">
                            {autoStatus.checks.map((chk) => (
                              <span
                                key={chk.id}
                                title={`Syarat Entry · ${chk.passed ? '✓ Terpenuhi' : '✗ Belum'}: ${chk.label}`}
                                className={`h-2 w-2 rounded-[2px] ${entryCheckDotClass(chk)}`}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="mt-1 flex justify-end">
                        {autoStatus && (autoStatus.kind !== 'SKIP' || isPrimePair) ? (
                          <span
                            title={autoStatus.detail}
                            className={`num inline-flex items-center rounded border px-1 py-0 text-[9px] font-semibold leading-[14px] ${autoEntryBadgeClass(
                              autoStatus.kind,
                            )}`}
                          >
                            {autoStatus.kind === 'ELIGIBLE'
                              ? 'SIAP ENTRY'
                              : autoStatus.kind === 'SKIP'
                                ? `⊘ ${autoStatus.label}`
                                : autoStatus.label}
                          </span>
                        ) : (
                          <span className="num text-[9.5px] text-slate-500">
                            {autoStatus
                              ? `${autoStatus.passedCount}/${autoStatus.totalChecks} Entry`
                              : failCount === 0
                                ? `${pair.gates.filter((g) => g.status === 'PASS').length}/6 PASS`
                                : `${failCount} FAIL`}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
