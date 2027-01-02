import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowsClockwise,
  ChartLineUp,
  DeviceMobile,
  ListBullets,
  WarningCircle,
  WifiSlash,
  X,
} from '@phosphor-icons/react';
import type { LockedTradePlan, PairAnalysis, ScanResponse } from '../shared/types';
import type { PaperAccountState, PaperConfig } from '../shared/paperTypes';
import {
  cancelPendingOrder,
  closePositionMarket,
  createInitialPaperAccount,
  getAutoEntryStatus,
  placeLimitOrder,
  processLiveScanTick,
  processRealtimePriceTicks,
  sanitizePaperConfig,
  type RealtimePriceTick,
} from '../shared/paperEngine';
import {
  useBinanceDynamicStream,
  type DynamicMarketTick,
  type LiveKlineTick,
} from './hooks/useBinanceDynamicStream';
import { usePwa } from './hooks/usePwa';
import { fetchFallbackQuotes, fetchMarketScan } from './services/dataClient';
import { TopBar } from './components/TopBar';
import { RegimeStrip } from './components/RegimeStrip';
import { LockedPlansBar } from './components/LockedPlansBar';
import { ScannerTable } from './components/ScannerTable';
import { AnalystDrawer } from './components/AnalystDrawer';
import { PaperTerminal } from './components/PaperTerminal';

function readStoredLockedPlans(): Record<string, LockedTradePlan> {
  try {
    const raw = localStorage.getItem('nynm_locked_plans_v1');
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, LockedTradePlan>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readStoredNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function readStoredRiskMode(): 'USD' | 'PCT' {
  try {
    const raw = localStorage.getItem('nynm_risk_mode');
    return raw === 'PCT' ? 'PCT' : 'USD';
  } catch {
    return 'USD';
  }
}

function readStoredPaperAccount(): PaperAccountState {
  try {
    const raw = localStorage.getItem('nynm_paper_account_v1');
    if (!raw) return createInitialPaperAccount();
    const parsed = JSON.parse(raw) as Partial<PaperAccountState>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.walletBalance !== 'number') {
      return createInitialPaperAccount();
    }
    const rawConfig = parsed.config ?? {};
    const alreadyMigratedV2 = localStorage.getItem('nynm_paper_cfg_v2') === '1';
    const migratedPatch = !alreadyMigratedV2
      ? { maxPositions: 10, leverageMode: 'AUTO' as const }
      : {};
    if (!alreadyMigratedV2) {
      localStorage.setItem('nynm_paper_cfg_v2', '1');
    }
    const config = sanitizePaperConfig({ ...rawConfig, ...migratedPatch });
    return {
      config,
      walletBalance: Number.isFinite(parsed.walletBalance) ? parsed.walletBalance : config.initialBalance,
      peakEquity: Number.isFinite(parsed.peakEquity) ? parsed.peakEquity! : config.initialBalance,
      maxDrawdownPct: Number.isFinite(parsed.maxDrawdownPct) ? parsed.maxDrawdownPct! : 0,
      pendingOrders: Array.isArray(parsed.pendingOrders)
        ? parsed.pendingOrders.map((o) => ({
            ...o,
            spreadBps: Number.isFinite(o.spreadBps) ? o.spreadBps : 2.0,
          }))
        : [],
      openPositions: Array.isArray(parsed.openPositions)
        ? parsed.openPositions.map((p) => ({
            ...p,
            entryExecution: p.entryExecution ?? 'MAKER',
            spreadBps: Number.isFinite(p.spreadBps) ? p.spreadBps : 2.0,
            fundingPnlUsd: Number.isFinite(p.fundingPnlUsd) ? p.fundingPnlUsd : 0,
            lastFundingSettledAt: Number.isFinite(p.lastFundingSettledAt)
              ? p.lastFundingSettledAt
              : p.openedAt,
          }))
        : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      symbolCooldownUntil:
        parsed.symbolCooldownUntil && typeof parsed.symbolCooldownUntil === 'object'
          ? parsed.symbolCooldownUntil
          : {},
      lastTickAt: typeof parsed.lastTickAt === 'number' ? parsed.lastTickAt : null,
    };
  } catch {
    return createInitialPaperAccount();
  }
}

export function App() {
  const [scanData, setScanData] = useState<ScanResponse | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [visibleSymbols, setVisibleSymbols] = useState<string[]>([]);
  const [mobileView, setMobileView] = useState<'SCANNER' | 'ANALYST'>('SCANNER');
  const [isScanning, setIsScanning] = useState(false);
  const [isSyncingBg, setIsSyncingBg] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const pwa = usePwa();

  const [universeLimit, setUniverseLimit] = useState<number>(16);
  const [minVolumeM, setMinVolumeM] = useState<number>(25);
  // -1 = Full Dynamic Live WebSocket (auto re-evaluates cleanly on every M15 candle close!)
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(-1);
  const [nextRefreshIn, setNextRefreshIn] = useState<number | null>(null);

  // Live 1s WebSocket overlays (kept separate from scanData so charts & table rows never flicker/jump!)
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [liveKlines, setLiveKlines] = useState<Record<string, LiveKlineTick>>({});
  const [liveFunding, setLiveFunding] = useState<Record<string, number>>({});

  const scanSeqRef = useRef(0);
  const scanAbortRef = useRef<AbortController | null>(null);
  const autoRefreshRef = useRef(autoRefreshSec);
  autoRefreshRef.current = autoRefreshSec;
  const isScanningRef = useRef(false);
  const nextRefreshAtRef = useRef<number | null>(null);
  const lastScannedM15BucketRef = useRef<number>(0);
  const lastScanSuccessAtRef = useRef<number>(0);
  const lastSilentAttemptAtRef = useRef<number>(0);
  const [chartSyncKey, setChartSyncKey] = useState<number>(0);

  const [riskMode, setRiskMode] = useState<'USD' | 'PCT'>(() => readStoredRiskMode());
  const [riskFixedUsd, setRiskFixedUsd] = useState<number>(() =>
    readStoredNumber('nynm_risk_usd', 10),
  );
  const [equityUsdt, setEquityUsdt] = useState<number>(() =>
    readStoredNumber('nynm_equity_usdt', 1000),
  );
  const [riskPct, setRiskPct] = useState<number>(() => readStoredNumber('nynm_risk_pct', 1));
  const [leverage, setLeverage] = useState<number>(() => readStoredNumber('nynm_leverage', 5));
  const [lockedPlans, setLockedPlans] = useState<Record<string, LockedTradePlan>>(() =>
    readStoredLockedPlans(),
  );
  const [paperAccount, setPaperAccount] = useState<PaperAccountState>(() =>
    readStoredPaperAccount(),
  );
  const paperAccountRef = useRef(paperAccount);
  paperAccountRef.current = paperAccount;

  const lastPaperSavedAtRef = useRef(0);
  const lastPaperStructuralSigRef = useRef('');

  useEffect(() => {
    const structuralSig = [
      paperAccount.walletBalance.toFixed(4),
      paperAccount.openPositions.length,
      paperAccount.pendingOrders.length,
      paperAccount.history.length,
      JSON.stringify(paperAccount.config),
    ].join('|');
    const now = Date.now();
    const isStructuralChange = structuralSig !== lastPaperStructuralSigRef.current;
    if (!isStructuralChange && now - lastPaperSavedAtRef.current < 5_000) {
      return;
    }
    try {
      localStorage.setItem('nynm_paper_account_v1', JSON.stringify(paperAccount));
      lastPaperSavedAtRef.current = now;
      lastPaperStructuralSigRef.current = structuralSig;
    } catch {
      // ignore storage errors
    }
  }, [paperAccount]);

  useEffect(() => {
    const flushOnUnload = () => {
      try {
        localStorage.setItem('nynm_paper_account_v1', JSON.stringify(paperAccountRef.current));
      } catch {
        // ignore storage errors
      }
    };
    window.addEventListener('beforeunload', flushOnUnload);
    return () => window.removeEventListener('beforeunload', flushOnUnload);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('nynm_locked_plans_v1', JSON.stringify(lockedPlans));
    } catch {
      // ignore storage errors
    }
  }, [lockedPlans]);

  useEffect(() => {
    try {
      localStorage.setItem('nynm_risk_mode', riskMode);
      localStorage.setItem('nynm_risk_usd', String(riskFixedUsd));
      localStorage.setItem('nynm_equity_usdt', String(equityUsdt));
      localStorage.setItem('nynm_risk_pct', String(riskPct));
      localStorage.setItem('nynm_leverage', String(leverage));
    } catch {
      // ignore storage errors
    }
  }, [riskMode, riskFixedUsd, equityUsdt, riskPct, leverage]);

  const runScan = useCallback(
    async (force = false, silent = false) => {
      const seq = ++scanSeqRef.current;
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;

      isScanningRef.current = true;
      if (silent) {
        lastSilentAttemptAtRef.current = Date.now();
        setIsSyncingBg(true);
      } else {
        setIsScanning(true);
        setError(null);
      }
      const scanStartedAt = Date.now();
      try {
        const json = await fetchMarketScan(
          { limit: universeLimit, minVolumeM, forceRefresh: force },
          controller.signal,
        );
        if (seq !== scanSeqRef.current) return;
        const completedAt = Date.now();
        const completedBucket = Math.floor(completedAt / 900_000);
        const bucketChanged = completedBucket !== lastScannedM15BucketRef.current;
        lastScannedM15BucketRef.current = completedBucket;
        lastScanSuccessAtRef.current = completedAt;
        if (!silent || bucketChanged) {
          setChartSyncKey(completedAt);
        }
        setScanData(json);
        // Prevent zombie positions: fetch live quotes for any active/pending symbol that fell outside Top-N scan
        const scannedSet = new Set(json.pairs.map((p) => p.symbol));
        const activeAccount = paperAccountRef.current;
        const missingPaperSymbols = Array.from(
          new Set([
            ...activeAccount.openPositions.map((p) => p.symbol),
            ...activeAccount.pendingOrders.map((o) => o.symbol),
          ]),
        ).filter((sym) => !scannedSet.has(sym));

        const fallbackQuotes =
          missingPaperSymbols.length > 0
            ? await fetchFallbackQuotes(missingPaperSymbols, controller.signal)
            : undefined;
        if (seq !== scanSeqRef.current) return;

        // Guard against stale/cached HTTP responses overwriting fresher 1-second WebSocket ticks
        const scanSnapshotAt = Math.min(scanStartedAt, json.scannedAt || scanStartedAt);
        const paperTick = processLiveScanTick(
          paperAccountRef.current,
          json.pairs,
          Date.now(),
          undefined,
          fallbackQuotes,
          scanSnapshotAt,
        );
        paperAccountRef.current = paperTick.account;
        setPaperAccount(paperTick.account);
        if (paperTick.events.length > 0) {
          const msg =
            paperTick.events.length === 1
              ? `[Paper] ${paperTick.events[0]}`
              : `[Paper] ${paperTick.events[0]} (+${paperTick.events.length - 1} aksi lainnya)`;
          setToast(msg);
          window.setTimeout(() => {
            setToast((curr) => (curr === msg ? null : curr));
          }, 3400);
        }
        // Update triggeredAt on locked plans whenever live price enters or crosses their limit entry zone
        setLockedPlans((prev) => {
          const symbols = Object.keys(prev);
          if (symbols.length === 0) return prev;
          let changed = false;
          const next = { ...prev };
          for (const sym of symbols) {
            const lp = prev[sym];
            if (lp.triggeredAt) continue;
            const livePair = json.pairs.find((p) => p.symbol === sym);
            if (!livePair) continue;
            const hitEntry =
              lp.direction === 'LONG'
                ? livePair.markPrice <= lp.entryZoneHigh
                : livePair.markPrice >= lp.entryZoneLow;
            if (hitEntry) {
              next[sym] = { ...lp, triggeredAt: Date.now() };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setSelectedSymbol((prev) => {
          if (prev && json.pairs.some((p) => p.symbol === prev)) return prev;
          return json.pairs[0]?.symbol ?? null;
        });
        if (autoRefreshRef.current > 0) {
          nextRefreshAtRef.current = Date.now() + autoRefreshRef.current * 1000;
          setNextRefreshIn(autoRefreshRef.current);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || seq !== scanSeqRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Terjadi kesalahan saat scanning Binance.');
        }
      } finally {
        if (seq === scanSeqRef.current) {
          isScanningRef.current = false;
          setIsScanning(false);
          setIsSyncingBg(false);
        }
      }
    },
    [universeLimit, minVolumeM],
  );

  useEffect(() => {
    void runScan(false);
    return () => {
      scanAbortRef.current?.abort();
    };
  }, [runScan]);

  // Wall-clock scheduler:
  // - Mode `-1` (Full Dynamic Live WS):
  //   1) Displays live countdown to next M15 close (`:00/:15/:30/:45`)
  //   2) Immediately runs silent background sync ~4-6s after every M15 candle close (retries in 30s if transient error)
  //   3) Also runs a quiet background sync every 3 minutes (180s, ~2% of Binance REST quota!) so delayed OI/Taker
  //      publications and coins newly breaking into Top-16 volume (e.g. 1000PEPEUSDT) auto-place orders without manual Sync!
  // - Mode `> 0` (polling fallback): wall-clock interval immune to background-tab throttling.
  const checkDueAutoRefresh = useCallback(() => {
    const mode = autoRefreshRef.current;
    const now = Date.now();
    if (mode === -1) {
      const currBucket = Math.floor(now / 900_000);
      const nextBoundaryMs = (currBucket + 1) * 900_000;
      const remSec = Math.max(0, Math.ceil((nextBoundaryMs - now) / 1000));
      setNextRefreshIn(remSec);

      if (isScanningRef.current) return;
      const retryCooldownOk = now - lastSilentAttemptAtRef.current >= 30_000;
      const needsM15CloseSync =
        lastScannedM15BucketRef.current > 0 &&
        currBucket > lastScannedM15BucketRef.current &&
        now - currBucket * 900_000 >= 5_000;
      const needsPeriodicBgSync =
        lastScanSuccessAtRef.current > 0 &&
        now - lastScanSuccessAtRef.current >= 180_000;

      if (retryCooldownOk && (needsM15CloseSync || needsPeriodicBgSync)) {
        void runScan(true, true);
      }
      return;
    }

    if (mode <= 0) return;
    const dueAt = nextRefreshAtRef.current;
    if (dueAt === null) {
      nextRefreshAtRef.current = now + mode * 1000;
      setNextRefreshIn(mode);
      return;
    }
    const remainingSec = Math.max(0, Math.ceil((dueAt - now) / 1000));
    setNextRefreshIn(remainingSec);
    if (remainingSec === 0 && !isScanningRef.current) {
      nextRefreshAtRef.current = now + mode * 1000;
      setNextRefreshIn(mode);
      void runScan(true, false);
    }
  }, [runScan]);

  useEffect(() => {
    if (autoRefreshSec === 0) {
      nextRefreshAtRef.current = null;
      setNextRefreshIn(null);
      return;
    }
    if (autoRefreshSec > 0) {
      nextRefreshAtRef.current = Date.now() + autoRefreshSec * 1000;
      setNextRefreshIn(autoRefreshSec);
    } else {
      nextRefreshAtRef.current = null;
      checkDueAutoRefresh();
    }
    const id = window.setInterval(checkDueAutoRefresh, 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkDueAutoRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [autoRefreshSec, checkDueAutoRefresh]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const list =
        visibleSymbols.length > 0 ? visibleSymbols : scanData?.pairs.map((p) => p.symbol) ?? [];
      if (list.length === 0) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const idx = list.indexOf(selectedSymbol ?? '');
        const safeIdx = idx === -1 ? 0 : idx;
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(list.length - 1, safeIdx + 1)
            : Math.max(0, safeIdx - 1);
        setSelectedSymbol(list[nextIdx]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visibleSymbols, scanData, selectedSymbol]);

  const selectedPair =
    scanData?.pairs.find((p) => p.symbol === selectedSymbol) ?? scanData?.pairs[0] ?? null;

  const pairsBySymbol = useMemo(() => {
    const map = new Map<string, PairAnalysis>();
    for (const p of scanData?.pairs ?? []) map.set(p.symbol, p);
    return map;
  }, [scanData]);

  const lockedPlansList = useMemo(
    () => Object.values(lockedPlans).sort((a, b) => b.lockedAt - a.lockedAt),
    [lockedPlans],
  );

  const lockedSymbolsSet = useMemo(() => new Set(Object.keys(lockedPlans)), [lockedPlans]);

  const handleLockPlan = (plan: LockedTradePlan) => {
    setLockedPlans((prev) => ({ ...prev, [plan.symbol]: plan }));
  };

  const handleUnlockPlan = (symbol: string) => {
    setLockedPlans((prev) => {
      if (!(symbol in prev)) return prev;
      const next = { ...prev };
      delete next[symbol];
      return next;
    });
  };

  // Dynamic browser tab title paired with custom favicon.svg
  useEffect(() => {
    if (selectedPair) {
      document.title = `NYNM · ${selectedPair.baseAsset} (${selectedPair.grade}) | M15 Scanner`;
    } else {
      document.title = 'NYNM Quant — Binance Futures M15 Scanner';
    }
  }, [selectedPair?.baseAsset, selectedPair?.grade]);

  const handleSelectSymbol = (symbol: string) => {
    setSelectedSymbol(symbol);
    // On mobile/tablet (< xl), tapping a pair opens the Analyst view cleanly
    if (window.innerWidth < 1280) {
      setMobileView('ANALYST');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  // Primitive sorted union of ALL desk symbols (scanner Top-N + BTC + Paper open/pending + Locked plans)
  // Using a primitive string key guarantees ZERO unnecessary WebSocket reconnects on 1s price ticks!
  const watchedStreamSymbolsKey = useMemo(() => {
    const syms = new Set<string>();
    if (scanData?.pairs.length) {
      syms.add('BTCUSDT');
      for (const p of scanData.pairs) syms.add(p.symbol);
    }
    for (const p of paperAccount.openPositions) syms.add(p.symbol);
    for (const o of paperAccount.pendingOrders) syms.add(o.symbol);
    for (const sym of Object.keys(lockedPlans)) syms.add(sym);
    return Array.from(syms).sort().join(',');
  }, [scanData?.pairs, paperAccount.openPositions, paperAccount.pendingOrders, lockedPlans]);

  const paperWatchedSymbolCount = useMemo(() => {
    const syms = new Set<string>();
    for (const p of paperAccount.openPositions) syms.add(p.symbol);
    for (const o of paperAccount.pendingOrders) syms.add(o.symbol);
    return syms.size;
  }, [paperAccount.openPositions, paperAccount.pendingOrders]);

  const handleDynamicStreamBatch = useCallback(
    (updates: ReadonlyMap<string, DynamicMarketTick>) => {
      const now = Date.now();
      const pricePatch: Record<string, number> = {};
      const klinePatch: Record<string, LiveKlineTick> = {};
      const fundingPatch: Record<string, number> = {};
      const paperTicks = new Map<string, RealtimePriceTick>();

      let hasPrice = false;
      let hasKline = false;
      let hasFunding = false;

      for (const [sym, tick] of updates.entries()) {
        if (tick.markPrice !== undefined && tick.markPrice > 0) {
          pricePatch[sym] = tick.markPrice;
          hasPrice = true;
          paperTicks.set(sym, {
            symbol: sym,
            markPrice: tick.markPrice,
            high: tick.high,
            low: tick.low,
            fundingRate: tick.fundingRate,
          });
        } else if (tick.kline && tick.kline.close > 0) {
          pricePatch[sym] = tick.kline.close;
          hasPrice = true;
        }
        if (tick.kline) {
          klinePatch[sym] = tick.kline;
          hasKline = true;
        }
        if (tick.fundingRate !== undefined) {
          fundingPatch[sym] = tick.fundingRate;
          hasFunding = true;
        }
      }

      if (hasPrice) {
        setLivePrices((prev) => ({ ...prev, ...pricePatch }));
      }
      if (hasKline) {
        setLiveKlines((prev) => ({ ...prev, ...klinePatch }));
      }
      if (hasFunding) {
        setLiveFunding((prev) => ({ ...prev, ...fundingPatch }));
      }

      // Live real-time 1s Paper Trading execution (fills, TP1+BE, TP2, SL, Liq, 8h funding)
      if (paperTicks.size > 0) {
        const res = processRealtimePriceTicks(paperAccountRef.current, paperTicks, now);
        if (res.changed) {
          paperAccountRef.current = res.account;
          setPaperAccount(res.account);
          if (res.events.length > 0) {
            const msg =
              res.events.length === 1
                ? `[Paper Live] ${res.events[0]}`
                : `[Paper Live] ${res.events[0]} (+${res.events.length - 1} aksi lainnya)`;
            showToast(msg);
          }
        }
      }

      // Live trigger update for any user Locked Plans
      if (hasPrice) {
        setLockedPlans((prev) => {
          const keys = Object.keys(prev);
          if (keys.length === 0) return prev;
          let changed = false;
          const next = { ...prev };
          for (const sym of keys) {
            const lp = prev[sym];
            if (lp.triggeredAt) continue;
            const px = pricePatch[sym];
            if (!px) continue;
            const hitEntry =
              lp.direction === 'LONG' ? px <= lp.entryZoneHigh : px >= lp.entryZoneLow;
            if (hitEntry) {
              next[sym] = { ...lp, triggeredAt: now };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }

      // Piggyback unthrottled WS tick so overdue schedules fire on time even in background tabs
      if (autoRefreshRef.current !== 0 && !isScanningRef.current) {
        checkDueAutoRefresh();
      }
    },
    [showToast, checkDueAutoRefresh],
  );

  const handleM15CandleClose = useCallback(
    (_closedOpenTime: number) => {
      if (autoRefreshRef.current !== -1) return;
      if (isScanningRef.current) return;
      // Do NOT stamp lastScannedM15BucketRef before runScan succeeds so transient failures retry cleanly
      void runScan(true, true);
    },
    [runScan],
  );

  const dynamicStreamStatus = useBinanceDynamicStream(
    watchedStreamSymbolsKey,
    handleDynamicStreamBatch,
    handleM15CandleClose,
  );

  const paperStreamStatus = useMemo(
    () => ({
      state: paperWatchedSymbolCount > 0 ? dynamicStreamStatus.state : ('IDLE' as const),
      symbolCount: paperWatchedSymbolCount,
      lastTickAt: dynamicStreamStatus.lastTickAt,
    }),
    [paperWatchedSymbolCount, dynamicStreamStatus.state, dynamicStreamStatus.lastTickAt],
  );

  // Lightweight local TTL expiry sweep (0 network calls) so pending orders expire promptly even if offline
  useEffect(() => {
    if (paperAccount.pendingOrders.length === 0) return;
    const emptyTicks = new Map<string, RealtimePriceTick>();
    const id = window.setInterval(() => {
      const res = processRealtimePriceTicks(paperAccountRef.current, emptyTicks, Date.now());
      if (!res.changed) return;
      paperAccountRef.current = res.account;
      setPaperAccount(res.account);
      if (res.events.length > 0) {
        showToast(`[Paper] ${res.events[0]}`);
      }
    }, 15_000);
    return () => window.clearInterval(id);
  }, [paperAccount.pendingOrders.length, showToast]);

  const handleUpdatePaperConfig = (patch: Partial<PaperConfig>) => {
    const next: PaperAccountState = {
      ...paperAccountRef.current,
      config: sanitizePaperConfig({ ...paperAccountRef.current.config, ...patch }),
    };
    paperAccountRef.current = next;
    setPaperAccount(next);
  };

  const handleResetPaperAccount = (initialBalance: number) => {
    const next = createInitialPaperAccount({ ...paperAccountRef.current.config, initialBalance });
    paperAccountRef.current = next;
    setPaperAccount(next);
    showToast(`Akun Paper Trading direset ke modal $${initialBalance}.`);
  };

  const handleCancelPaperPending = (orderId: string) => {
    const next = cancelPendingOrder(paperAccountRef.current, orderId, Date.now(), 'CANCELLED');
    paperAccountRef.current = next;
    setPaperAccount(next);
    showToast('Pending Limit Order dibatalkan.');
  };

  const handleClosePaperPosition = (positionId: string) => {
    const next = closePositionMarket(paperAccountRef.current, positionId, Date.now());
    paperAccountRef.current = next;
    setPaperAccount(next);
    showToast('Posisi Paper Trading ditutup pada harga mark saat ini.');
  };

  const handleManualPaperOrder = (pair: PairAnalysis) => {
    const res = placeLimitOrder(paperAccountRef.current, pair, 'MANUAL', Date.now());
    if (res.order) {
      paperAccountRef.current = res.account;
      setPaperAccount(res.account);
      showToast(
        `[Paper] Limit ${res.order.direction} ${pair.baseAsset} (${res.order.leverage}x) dipasang @${res.order.limitPrice}`,
      );
    } else if (res.error) {
      showToast(`[Paper] ${res.error}`);
    }
  };

  const selectedHasPaper = Boolean(
    selectedPair &&
      (paperAccount.openPositions.some((p) => p.symbol === selectedPair.symbol) ||
        paperAccount.pendingOrders.some((o) => o.symbol === selectedPair.symbol)),
  );

  const selectedAutoEntryStatus = useMemo(
    () => (selectedPair ? getAutoEntryStatus(selectedPair, paperAccount, Date.now(), true) : null),
    [selectedPair, paperAccount],
  );

  const handleInstallClick = async () => {
    if (pwa.canInstallNative) {
      const outcome = await pwa.promptInstall();
      if (outcome === 'accepted') {
        showToast('NYNM Quant berhasil dipasang sebagai aplikasi!');
      }
      return;
    }
    setInstallGuideOpen(true);
  };

  const showInstallButton =
    !pwa.isStandalone && (pwa.canInstallNative || pwa.isIos || pwa.isInsecureLan);

  return (
    <div className="min-h-[100dvh] bg-[#0F131A] text-[#E6EDF6]">
      <TopBar
        btcContext={scanData?.btcContext ?? null}
        liveBtcPrice={livePrices.BTCUSDT}
        streamStatus={dynamicStreamStatus}
        universeLimit={universeLimit}
        minVolumeM={minVolumeM}
        autoRefreshSec={autoRefreshSec}
        nextRefreshIn={nextRefreshIn}
        isScanning={isScanning}
        isSyncingBg={isSyncingBg}
        showInstallButton={showInstallButton}
        onChangeUniverseLimit={setUniverseLimit}
        onChangeMinVolumeM={setMinVolumeM}
        onChangeAutoRefresh={setAutoRefreshSec}
        onScanNow={() => void runScan(true, false)}
        onInstallClick={() => void handleInstallClick()}
      />

      <main className="mx-auto max-w-[1680px] space-y-3 px-3 py-3 sm:space-y-3.5 sm:px-4 sm:py-3.5">
        {pwa.isOffline && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-2.5 text-xs text-amber-100">
            <div className="flex items-center gap-2">
              <WifiSlash size={16} weight="bold" className="shrink-0 text-amber-300" />
              <span>
                Mode Offline — data live Binance dijeda. Plan Terkunci &amp; kalkulator posisi tetap
                tersedia secara lokal.
              </span>
            </div>
          </div>
        )}
        {error && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-400/30 bg-rose-400/10 px-4 py-3 text-xs text-rose-100">
            <div className="flex items-center gap-2">
              <WarningCircle size={18} weight="fill" className="shrink-0 text-rose-300" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void runScan(true)}
              className="cursor-pointer rounded-lg border border-rose-300/30 bg-rose-400/15 px-3 py-1.5 font-semibold text-rose-100 hover:bg-rose-400/25"
            >
              Coba Scan Ulang
            </button>
          </div>
        )}

        <RegimeStrip data={scanData} isScanning={isScanning} />

        <LockedPlansBar
          plans={lockedPlansList}
          pairsBySymbol={pairsBySymbol}
          livePrices={livePrices}
          selectedSymbol={selectedPair?.symbol ?? null}
          onSelectSymbol={handleSelectSymbol}
          onUnlock={handleUnlockPlan}
        />

        {/* Mobile & Tablet (< xl) View Switcher so users never scroll past 30 pairs to inspect charts */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.07] bg-[#151B24] p-1 xl:hidden">
          <button
            type="button"
            onClick={() => setMobileView('SCANNER')}
            className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mobileView === 'SCANNER'
                ? 'bg-teal-400/16 text-teal-200 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ListBullets size={15} weight="bold" />
            <span>Scanner ({scanData?.pairs.length ?? 0})</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileView('ANALYST')}
            className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mobileView === 'ANALYST'
                ? 'bg-teal-400/16 text-teal-200 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ChartLineUp size={15} weight="bold" />
            <span className="truncate">
              {selectedPair ? `Analisa · ${selectedPair.baseAsset}` : 'Analisa Pair'}
            </span>
          </button>
        </div>

        {/* Main Dual-Pane Workbench: Mobile switches cleanly; Desktop xl+ shows sticky side-by-side */}
        <div className="grid grid-cols-1 items-start gap-3.5 xl:grid-cols-12">
          <div
            className={`${
              mobileView === 'SCANNER' ? 'block' : 'hidden'
            } xl:sticky xl:top-[68px] xl:col-span-7 xl:block xl:h-[calc(100dvh-84px)]`}
          >
            <ScannerTable
              pairs={scanData?.pairs ?? []}
              selectedSymbol={selectedPair?.symbol ?? null}
              lockedSymbols={lockedSymbolsSet}
              paperAccount={paperAccount}
              livePrices={livePrices}
              isLoading={isScanning}
              onSelectSymbol={handleSelectSymbol}
              onVisibleSymbolsChange={setVisibleSymbols}
            />
          </div>

          <div
            className={`${
              mobileView === 'ANALYST' ? 'block' : 'hidden'
            } xl:sticky xl:top-[68px] xl:col-span-5 xl:block xl:h-[calc(100dvh-84px)]`}
          >
            <AnalystDrawer
              pair={selectedPair}
              lockedPlan={selectedPair ? lockedPlans[selectedPair.symbol] ?? null : null}
              riskMode={riskMode}
              riskFixedUsd={riskFixedUsd}
              equityUsdt={equityUsdt}
              riskPct={riskPct}
              leverage={leverage}
              onChangeRiskMode={setRiskMode}
              onChangeRiskFixedUsd={setRiskFixedUsd}
              onChangeEquity={setEquityUsdt}
              onChangeRiskPct={setRiskPct}
              onChangeLeverage={setLeverage}
              onLockPlan={handleLockPlan}
              onUnlockPlan={handleUnlockPlan}
              onPlacePaperOrder={handleManualPaperOrder}
              hasPaperPositionOrOrder={selectedHasPaper}
              autoEntryStatus={selectedAutoEntryStatus}
              livePrice={selectedPair ? livePrices[selectedPair.symbol] : undefined}
              liveFundingRate={selectedPair ? liveFunding[selectedPair.symbol] : undefined}
              liveKline={selectedPair ? liveKlines[selectedPair.symbol] : undefined}
              chartSyncKey={chartSyncKey}
              onCopySuccess={showToast}
              onBackToScanner={() => setMobileView('SCANNER')}
            />
          </div>
        </div>

        {/* Binance Futures-Style Bottom Paper Trading & Backtest Desk */}
        <PaperTerminal
          account={paperAccount}
          streamStatus={paperStreamStatus}
          onUpdateConfig={handleUpdatePaperConfig}
          onResetAccount={handleResetPaperAccount}
          onCancelPending={handleCancelPaperPending}
          onClosePosition={handleClosePaperPosition}
          onSelectSymbol={handleSelectSymbol}
        />

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 pb-6 text-[11px] text-slate-500">
          <span>
            Live data: Binance USD-M Futures Public API (Closed-candle M15/H1/H4 + Orderbook + OI + Taker Flow).
          </span>
          <span>
            Analitik &amp; disiplin risiko — tanpa eksekusi otomatis. Desktop: gunakan ↑/↓ untuk navigasi pair.
          </span>
        </footer>
      </main>

      {pwa.updateAvailable && (
        <div className="fixed bottom-4 left-4 z-50 flex items-center gap-3 rounded-xl border border-teal-400/35 bg-[#161F2D] px-4 py-2.5 text-xs text-slate-100 shadow-2xl">
          <span>Versi baru NYNM Quant tersedia.</span>
          <button
            type="button"
            onClick={pwa.applyUpdate}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-teal-400 px-2.5 py-1 font-semibold text-[#081519] hover:bg-teal-300"
          >
            <ArrowsClockwise size={13} weight="bold" />
            Perbarui
          </button>
        </div>
      )}

      {installGuideOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Panduan Install Aplikasi NYNM Quant"
          onClick={() => setInstallGuideOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="surface-card w-full max-w-md rounded-2xl p-5 text-xs text-slate-200 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <img
                  src="/icons/icon-192.png"
                  alt="NYNM Quant"
                  className="h-9 w-9 rounded-xl shadow"
                />
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">Install NYNM Quant (PWA)</h3>
                  <p className="text-[11px] text-slate-400">
                    Buka layar penuh seperti aplikasi native
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInstallGuideOpen(false)}
                aria-label="Tutup panduan install"
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
              >
                <X size={16} />
              </button>
            </div>

            {pwa.isIos ? (
              <ol className="mt-4 space-y-2 rounded-xl border border-white/[0.06] bg-[#11161F] p-3.5 text-slate-300">
                <li>1. Buka halaman ini di <strong>Safari</strong>.</li>
                <li>
                  2. Ketuk tombol <strong>Bagikan (Share)</strong> di bilah bawah Safari.
                </li>
                <li>
                  3. Pilih <strong>Tambah ke Layar Utama (Add to Home Screen)</strong> lalu ketuk{' '}
                  <strong>Tambah</strong>.
                </li>
              </ol>
            ) : (
              <div className="mt-4 space-y-2.5 rounded-xl border border-white/[0.06] bg-[#11161F] p-3.5 text-slate-300">
                <div className="flex items-center gap-1.5 font-semibold text-teal-200">
                  <DeviceMobile size={15} />
                  <span>Akses LAN Wi-Fi ({window.location.host})</span>
                </div>
                <p className="leading-relaxed text-slate-300">
                  Pada alamat IP lokal tanpa HTTPS, Chrome Android tetap mendukung pintasan layar
                  utama lewat menu titik tiga <strong>⋮ → Tambahkan ke layar utama</strong>.
                </p>
                <p className="leading-relaxed text-slate-400">
                  Untuk mode PWA penuh (Service Worker + offline cache) di HP, gunakan HTTPS (seperti
                  Tailscale / Cloudflare Tunnel) atau buka di PC lewat{' '}
                  <code className="text-teal-300">http://127.0.0.1:4150</code>.
                </p>
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setInstallGuideOpen(false)}
                className="cursor-pointer rounded-lg border border-teal-400/35 bg-teal-400/15 px-3.5 py-1.5 font-semibold text-teal-200 hover:bg-teal-400/25"
              >
                Mengerti
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed right-4 bottom-4 z-50 rounded-xl border border-teal-400/35 bg-[#18212E] px-4 py-2.5 text-xs font-medium text-teal-200 shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
