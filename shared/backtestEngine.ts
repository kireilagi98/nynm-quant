import type { Candle, Grade, PairAnalysis } from './types.js';
import type {
  BinanceClient,
  BookTickerItem,
  DepthSnapshot,
  FundingRatePoint,
  PremiumIndexItem,
  SymbolMeta,
  Ticker24h,
} from './binanceClient.js';
import { mapWithConcurrency } from './binanceClient.js';
import type {
  BacktestConfig,
  BacktestEquityPoint,
  BacktestPairSummary,
  BacktestResult,
  PaperAccountState,
  PaperOrder,
  PaperPosition,
  PaperTradeRecord,
} from './paperTypes.js';
import {
  computeAccountMetrics,
  createInitialPaperAccount,
  evaluatePendingOrderAgainstBar,
  evaluatePositionAgainstBar,
  passesAutoEntryFilter,
  passesDirectionalExposureCap,
  placeLimitOrder,
} from './paperEngine.js';
import { analyzePair, buildBtcBenchmark } from '../server/engine/analyzer.js';

export interface BacktestProgress {
  phase: 'FETCH' | 'SIMULATE';
  pct: number;
  detail: string;
}

interface SymbolHistory {
  meta: SymbolMeta;
  m15: Candle[];
  m15ByOpenTime: Map<number, number>;
  h1: Candle[];
  h4: Candle[];
  fundingHistory: FundingRatePoint[];
  spreadFrac: number;
  baseDepthRatio: { bids: [number, number][]; asks: [number, number][] };
}

function findLatestFundingRate(history: FundingRatePoint[], timeLimit: number): number {
  let lo = 0;
  let hi = history.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (history[mid].fundingTime <= timeLimit) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? history[best].fundingRate : 0.0001;
}

function findFundingEventInBar(
  history: FundingRatePoint[],
  openTime: number,
  closeTime: number,
): FundingRatePoint | undefined {
  for (let i = 0; i < history.length; i++) {
    const f = history[i];
    if (f.fundingTime > openTime && f.fundingTime <= closeTime) {
      return f;
    }
  }
  return undefined;
}

const WARMUP_M15_BARS = 120;
const COOLDOWN_MS = 30 * 60_000;

function makeStubCandle(lastClosed: Candle, intervalMs: number): Candle {
  return {
    openTime: lastClosed.openTime + intervalMs,
    open: lastClosed.close,
    high: lastClosed.close,
    low: lastClosed.close,
    close: lastClosed.close,
    volume: 0,
    closeTime: lastClosed.openTime + intervalMs * 2 - 1,
    quoteVolume: 0,
    trades: 0,
    takerBuyBaseVol: 0,
    takerBuyQuoteVol: 0,
  };
}

function sliceClosedCandlesUpTo(candles: Candle[], closeTimeLimit: number, maxLen: number): Candle[] {
  // Binary search for last index with closeTime <= closeTimeLimit
  let lo = 0;
  let hi = candles.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].closeTime <= closeTimeLimit) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return [];
  const start = Math.max(0, best - maxLen + 1);
  return candles.slice(start, best + 1);
}

function buildScaledDepth(
  refPrice: number,
  ratioDepth: { bids: [number, number][]; asks: [number, number][] },
): DepthSnapshot {
  return {
    bids: ratioDepth.bids.map(([rel, usdVal]) => {
      const p = refPrice * rel;
      return [p, p > 0 ? usdVal / p : 0];
    }),
    asks: ratioDepth.asks.map(([rel, usdVal]) => {
      const p = refPrice * rel;
      return [p, p > 0 ? usdVal / p : 0];
    }),
  };
}

function buildSyntheticSnapshots(
  hist: SymbolHistory,
  m15Window: Candle[],
  bar: Candle,
): {
  ticker: Ticker24h;
  premium: PremiumIndexItem;
  bookTicker: BookTickerItem;
  depth: DepthSnapshot;
} {
  const len = m15Window.length;
  const lookbackStart = Math.max(0, len - 96);
  let quoteVol24h = 0;
  let high24h = bar.high;
  let low24h = bar.low;
  for (let i = lookbackStart; i < len; i++) {
    const c = m15Window[i];
    quoteVol24h += c.quoteVolume;
    if (c.high > high24h) high24h = c.high;
    if (c.low < low24h) low24h = c.low;
  }
  // Scale to 24h if window < 96 bars
  const barsCount = Math.max(1, len - lookbackStart);
  if (barsCount < 96) quoteVol24h = (quoteVol24h / barsCount) * 96;

  const open24h = m15Window[lookbackStart]?.open || bar.open;
  const pct24h = open24h > 0 ? ((bar.close - open24h) / open24h) * 100 : 0;
  const halfSpread = bar.close * (hist.spreadFrac / 2);

  return {
    ticker: {
      symbol: hist.meta.symbol,
      lastPrice: bar.close,
      priceChangePercent: pct24h,
      quoteVolume: quoteVol24h,
      highPrice: high24h,
      lowPrice: low24h,
    },
    premium: {
      symbol: hist.meta.symbol,
      markPrice: bar.close,
      indexPrice: bar.close,
      lastFundingRate: findLatestFundingRate(hist.fundingHistory, bar.closeTime),
      nextFundingTime: bar.closeTime + 4 * 3_600_000,
    },
    bookTicker: {
      symbol: hist.meta.symbol,
      bidPrice: Math.max(0.0000001, bar.close - halfSpread),
      bidQty: 1000,
      askPrice: bar.close + halfSpread,
      askQty: 1000,
    },
    depth: buildScaledDepth(bar.close, hist.baseDepthRatio),
  };
}

function defaultRatioDepth(spreadFrac: number): {
  bids: [number, number][];
  asks: [number, number][];
} {
  const half = Math.max(0.0001, spreadFrac / 2);
  const bids: [number, number][] = [];
  const asks: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    const step = half + i * 0.00025;
    bids.push([1 - step, 22_000]);
    asks.push([1 + step, 22_000]);
  }
  return { bids, asks };
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function runHistoricalBacktest(
  client: BinanceClient,
  config: BacktestConfig,
  onProgress?: (p: BacktestProgress) => void,
  signal?: AbortSignal,
): Promise<BacktestResult> {
  const startedAt = Date.now();
  const m15Limit = Math.min(950, config.days * 96 + WARMUP_M15_BARS + 8);
  const h1Limit = Math.min(300, Math.ceil(m15Limit / 4) + 75);
  const h4Limit = Math.min(160, Math.ceil(m15Limit / 16) + 60);

  onProgress?.({ phase: 'FETCH', pct: 4, detail: 'Memuat daftar pair likuid Binance Futures...' });

  const [metaMap, tickersMap, bookMap] = await Promise.all([
    client.getPerpetualSymbolsMeta(signal),
    client.getAllTickers24h(signal),
    client.getAllBookTickers(signal),
  ]);

  const candidates = Array.from(metaMap.values())
    .map((meta) => {
      const t = tickersMap.get(meta.symbol);
      const b = bookMap.get(meta.symbol);
      if (!t || !b || t.quoteVolume < 20_000_000) return null;
      return { symbol: meta.symbol, quoteVolume: t.quoteVolume };
    })
    .filter((x): x is { symbol: string; quoteVolume: number } => x !== null)
    .sort((a, b) => b.quoteVolume - a.quoteVolume)
    .slice(0, config.universeLimit)
    .map((x) => x.symbol);

  if (!candidates.includes('BTCUSDT') && metaMap.has('BTCUSDT')) {
    candidates.unshift('BTCUSDT');
    if (candidates.length > config.universeLimit) candidates.pop();
  }

  let fetchedCount = 0;
  const historyMap = new Map<string, SymbolHistory>();

  await mapWithConcurrency(candidates, 5, async (symbol) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const meta = metaMap.get(symbol);
    const book = bookMap.get(symbol);
    if (!meta || !book) return;

    const [m15, h1, h4, depth, fundingHistory] = await Promise.all([
      client.getKlines(symbol, '15m', m15Limit, signal),
      client.getKlines(symbol, '1h', h1Limit, signal),
      client.getKlines(symbol, '4h', h4Limit, signal),
      client.getOrderbookDepth(symbol, 20, signal).catch(() => null),
      client.getFundingRateHistory(symbol, 30, signal).catch(() => []),
    ]);

    const mid = book.bidPrice > 0 && book.askPrice > 0 ? (book.bidPrice + book.askPrice) / 2 : 1;
    const rawSpread = mid > 0 ? Math.max(0.00005, (book.askPrice - book.bidPrice) / mid) : 0.0002;
    const spreadFrac = Math.min(0.0012, rawSpread);

    let baseDepthRatio = defaultRatioDepth(spreadFrac);
    if (depth && depth.bids.length > 0 && depth.asks.length > 0 && mid > 0) {
      baseDepthRatio = {
        bids: depth.bids.map(([p, q]) => [p / mid, p * q]),
        asks: depth.asks.map(([p, q]) => [p / mid, p * q]),
      };
    }

    const m15ByOpenTime = new Map<number, number>();
    for (let i = 0; i < m15.length; i++) {
      m15ByOpenTime.set(m15[i].openTime, i);
    }

    historyMap.set(symbol, {
      meta,
      m15,
      m15ByOpenTime,
      h1,
      h4,
      fundingHistory,
      spreadFrac,
      baseDepthRatio,
    });

    fetchedCount++;
    const pct = 8 + Math.round((fetchedCount / candidates.length) * 32);
    onProgress?.({
      phase: 'FETCH',
      pct,
      detail: `Mengunduh candle historis M15/H1/H4 (${fetchedCount}/${candidates.length} pair)...`,
    });
  });

  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const btcHist = historyMap.get('BTCUSDT');
  if (!btcHist || btcHist.m15.length < WARMUP_M15_BARS + 20) {
    throw new Error('Data candle historis BTCUSDT tidak mencukupi untuk backtest.');
  }

  // Strictly closed historical M15 bars (exclude the last forming live candle)
  const btcClosedCount = btcHist.m15.length - 1;
  const startIdx = WARMUP_M15_BARS;
  const endIdx = btcClosedCount - 1;
  const totalSimBars = Math.max(1, endIdx - startIdx + 1);

  const symbolsTested = Array.from(historyMap.keys());
  const eligibleGrades = new Set<Grade>(
    config.minGrade === 'A+'
      ? ['A+']
      : config.minGrade === 'A'
        ? ['A+', 'A']
        : ['A+', 'A', 'B'],
  );
  const ttlMs = Math.max(1, config.pendingTtlBars) * 15 * 60_000;

  let account: PaperAccountState = createInitialPaperAccount({
    initialBalance: config.initialBalance,
    leverageMode: config.leverageMode ?? 'AUTO',
    leverage: config.leverage,
    maxPositions: config.maxPositions,
    riskPerTradeUsd: config.riskPerTradeUsd,
    makerFeeRate: config.makerFeeRate ?? 0.0002,
    takerFeeRate: config.takerFeeRate ?? 0.0005,
    excludeBtc: config.excludeBtc ?? true,
    requireH4Alignment: config.requireH4Alignment ?? true,
    requireTrendEnergy: config.requireTrendEnergy ?? true,
    requireCoreSetup: config.requireCoreSetup ?? true,
    maxSameDirection: config.maxSameDirection ?? 3,
    autoTradeAAPlus: true,
    pendingTtlMinutes: config.pendingTtlBars * 15,
  });

  let signalsDetected = 0;
  let ordersPlaced = 0;
  let ordersExpired = 0;
  const allTrades: PaperTradeRecord[] = [];
  const equityCurve: BacktestEquityPoint[] = [];

  const gradeRank: Record<Grade, number> = {
    'A+': 5,
    A: 4,
    B: 3,
    C: 2,
    AVOID: 1,
  };

  for (let idx = startIdx; idx <= endIdx; idx++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const btcBar = btcHist.m15[idx];
    const barOpenTime = btcBar.openTime;
    const barCloseTime = btcBar.closeTime;

    // 1. Evaluate existing Open Positions & Pending Limit Orders against bar idx (zero lookahead!)
    let wallet = account.walletBalance;
    const nextOpen: PaperPosition[] = [];
    const nextPending: PaperOrder[] = [];
    const nextCooldown = { ...account.symbolCooldownUntil };

    for (const pos of account.openPositions) {
      const symHist = historyMap.get(pos.symbol);
      const symIdx = symHist?.m15ByOpenTime.get(barOpenTime);
      if (!symHist || symIdx === undefined) {
        nextOpen.push(pos);
        continue;
      }
      const bar = symHist.m15[symIdx];
      const fundingEvt = findFundingEventInBar(symHist.fundingHistory, bar.openTime, bar.closeTime);
      const res = evaluatePositionAgainstBar(
        wallet,
        pos,
        {
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          time: bar.closeTime,
          fundingRate: fundingEvt?.fundingRate,
          fundingEventTime: fundingEvt?.fundingTime,
        },
        account.config,
        true,
      );
      wallet = res.walletBalance;
      if (res.closedRecord) {
        allTrades.push(res.closedRecord);
        nextCooldown[pos.symbol] = bar.closeTime + COOLDOWN_MS;
      } else if (res.position) {
        nextOpen.push(res.position);
      }
    }

    for (const ord of account.pendingOrders) {
      const symHist = historyMap.get(ord.symbol);
      const symIdx = symHist?.m15ByOpenTime.get(barOpenTime);
      if (!symHist || symIdx === undefined) {
        nextPending.push(ord);
        continue;
      }
      const bar = symHist.m15[symIdx];
      const res = evaluatePendingOrderAgainstBar(
        wallet,
        ord,
        { open: bar.open, high: bar.high, low: bar.low, close: bar.close, time: bar.closeTime },
        account.config,
      );
      wallet = res.walletBalance;
      if (res.closedRecord) {
        allTrades.push(res.closedRecord);
        if (res.closedRecord.reason === 'EXPIRED') {
          ordersExpired++;
        } else {
          nextCooldown[ord.symbol] = bar.closeTime + COOLDOWN_MS;
        }
      } else if (res.openedPosition) {
        nextOpen.push(res.openedPosition);
      } else if (res.pendingOrder) {
        nextPending.push(res.pendingOrder);
      }
    }

    account = {
      ...account,
      walletBalance: wallet,
      openPositions: nextOpen,
      pendingOrders: nextPending,
      symbolCooldownUntil: nextCooldown,
      lastTickAt: barCloseTime,
    };

    // 2. Scan for new A/A+ setups ONLY if slots available (and strictly using candles closed <= barCloseTime)
    const slotsUsed = account.openPositions.length + account.pendingOrders.length;
    if (slotsUsed < account.config.maxPositions && idx < endIdx) {
      const btcM15Win = btcHist.m15.slice(Math.max(0, idx - WARMUP_M15_BARS + 1), idx + 1);
      const btcH1Win = sliceClosedCandlesUpTo(btcHist.h1, barCloseTime, 90);
      const btcH4Win = sliceClosedCandlesUpTo(btcHist.h4, barCloseTime, 60);

      if (btcM15Win.length >= 60 && btcH1Win.length >= 25 && btcH4Win.length >= 15) {
        const btcSnap = buildSyntheticSnapshots(btcHist, btcM15Win, btcBar);
        const btcM15WithStub = [...btcM15Win, makeStubCandle(btcBar, 900_000)];
        const btcH1WithStub = [...btcH1Win, makeStubCandle(btcH1Win[btcH1Win.length - 1], 3_600_000)];
        const btcH4WithStub = [...btcH4Win, makeStubCandle(btcH4Win[btcH4Win.length - 1], 14_400_000)];

        const btcBenchmark = buildBtcBenchmark(
          btcM15WithStub,
          btcH1WithStub,
          btcH4WithStub,
          btcSnap.ticker,
          btcSnap.premium,
        );

        const barSetups: PairAnalysis[] = [];

        for (const sym of symbolsTested) {
          if (
            account.openPositions.some((p) => p.symbol === sym) ||
            account.pendingOrders.some((o) => o.symbol === sym) ||
            (account.symbolCooldownUntil[sym] ?? 0) > barCloseTime
          ) {
            continue;
          }

          const symHist = historyMap.get(sym);
          if (!symHist) continue;
          const symIdx = symHist.m15ByOpenTime.get(barOpenTime);
          if (symIdx === undefined || symIdx < 65) continue;

          const symM15Win = symHist.m15.slice(Math.max(0, symIdx - WARMUP_M15_BARS + 1), symIdx + 1);
          const symH1Win = sliceClosedCandlesUpTo(symHist.h1, barCloseTime, 90);
          const symH4Win = sliceClosedCandlesUpTo(symHist.h4, barCloseTime, 60);
          if (symM15Win.length < 60 || symH1Win.length < 25 || symH4Win.length < 15) continue;

          const symBar = symHist.m15[symIdx];
          const snap = buildSyntheticSnapshots(symHist, symM15Win, symBar);

          const analysis = analyzePair(
            {
              meta: symHist.meta,
              ticker: snap.ticker,
              premium: snap.premium,
              bookTicker: snap.bookTicker,
              m15: [...symM15Win, makeStubCandle(symBar, 900_000)],
              h1: [...symH1Win, makeStubCandle(symH1Win[symH1Win.length - 1], 3_600_000)],
              h4: [...symH4Win, makeStubCandle(symH4Win[symH4Win.length - 1], 14_400_000)],
              depth: snap.depth,
              oiHist: [],
              takerRatio: [],
            },
            btcBenchmark,
          );

          if (
            eligibleGrades.has(analysis.grade) &&
            passesAutoEntryFilter(analysis, account.config)
          ) {
            signalsDetected++;
            barSetups.push(analysis);
          }
        }

        // Rank exact same way as live scanner
        barSetups.sort((a, b) => {
          if (gradeRank[b.grade] !== gradeRank[a.grade]) return gradeRank[b.grade] - gradeRank[a.grade];
          if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
          return b.tradePlan.netRR1 - a.tradePlan.netRR1;
        });

        for (const setup of barSetups) {
          if (account.openPositions.length + account.pendingOrders.length >= account.config.maxPositions) {
            break;
          }
          if (
            setup.tradePlan.direction !== 'NEUTRAL' &&
            !passesDirectionalExposureCap(account, setup.tradePlan.direction)
          ) {
            continue;
          }
          const placed = placeLimitOrder(account, setup, 'AUTO', barCloseTime, ttlMs);
          if (placed.order) {
            account = placed.account;
            ordersPlaced++;
          }
        }
      }
    }

    // 3. Track bar-by-bar equity & drawdown
    const m = computeAccountMetrics(account);
    const peakEquity = Math.max(account.peakEquity, m.equity);
    const ddPct = peakEquity > 0 ? ((peakEquity - m.equity) / peakEquity) * 100 : 0;
    account = {
      ...account,
      peakEquity,
      maxDrawdownPct: Math.max(account.maxDrawdownPct, ddPct),
    };

    equityCurve.push({
      time: barCloseTime,
      equity: m.equity,
      drawdownPct: ddPct,
      openCount: account.openPositions.length,
    });

    const stepNum = idx - startIdx + 1;
    if (stepNum % 14 === 0 || idx === endIdx) {
      const pct = 40 + Math.round((stepNum / totalSimBars) * 58);
      onProgress?.({
        phase: 'SIMULATE',
        pct,
        detail: `Simulasi walk-forward bar ${stepNum}/${totalSimBars} (${allTrades.filter((t) => t.reason !== 'EXPIRED').length} trade)...`,
      });
      await yieldFrame();
    }
  }

  // Final account metrics with full trade list attached
  const finalState: PaperAccountState = {
    ...account,
    history: [...allTrades].reverse(),
  };
  const metrics = computeAccountMetrics(finalState);

  // Per-pair summary breakdown (executed trades only)
  const byPair = new Map<string, BacktestPairSummary>();
  for (const t of allTrades) {
    if (t.reason === 'EXPIRED' || t.reason === 'CANCELLED') continue;
    const prev = byPair.get(t.symbol) ?? {
      symbol: t.symbol,
      baseAsset: t.baseAsset,
      trades: 0,
      wins: 0,
      netPnlUsd: 0,
    };
    prev.trades += 1;
    if (t.netPnlUsd > 0) prev.wins += 1;
    prev.netPnlUsd += t.netPnlUsd;
    byPair.set(t.symbol, prev);
  }
  const pairBreakdown = Array.from(byPair.values()).sort((a, b) => b.netPnlUsd - a.netPnlUsd);

  const activeFilterTags: string[] = [];
  if (account.config.excludeBtc) activeFilterTags.push('Altcoin-Only (BTC sebagai kompas)');
  if (account.config.requireH4Alignment) activeFilterTags.push('Full MTF H4=H1=M15');
  if (account.config.requireTrendEnergy) activeFilterTags.push('In-Play ADX≥20 & ATR≥0.70%');
  if (account.config.requireCoreSetup) activeFilterTags.push('Pullback / Break & Retest Saja');
  if (account.config.maxSameDirection > 0) {
    activeFilterTags.push(`Maks ${account.config.maxSameDirection} Searah (Anti-Korelasi)`);
  }

  const notes: string[] = [
    `Filter Disiplin Auto-Entry aktif: ${activeFilterTags.length > 0 ? activeFilterTags.join(' · ') : 'Semua sinyal grade lolos tanpa filter tambahan'}.`,
    'Walk-forward ketat tanpa future leakage: setiap keputusan hanya memakai candle M15/H1/H4 & funding rate yang sudah tertutup pada timestamp tersebut.',
    `Biaya eksekusi realistis ala Binance USD-M: Maker ${(account.config.makerFeeRate * 100).toFixed(3)}% (resting Limit & TP1/TP2), Taker ${(account.config.takerFeeRate * 100).toFixed(3)}% + slippage pasar (Stop-Market SL/BE & marketable limit), serta Funding Rate historis asli per 8 jam.`,
    'Urutan eksekusi konservatif per candle: Funding 8j → Likuidasi → Stop Loss/BE → TP1 (50% + geser SL ke BE penutup fee/slippage) → TP2 (50% runner).',
    'Keterbatasan data historis publik Binance: struktur harga, EMA/VWAP/ATR/ADX/ER, Wick Noise, RVOL, Real Taker CVD, dan Funding Rate 100% historis asli; orderbook depth memakai baseline spread saat ini dan OI historis memakai baseline netral.',
  ];
  if (account.openPositions.length > 0) {
    notes.push(
      `Masih ada ${account.openPositions.length} posisi terbuka pada candle penutupan terakhir (unrealized PnL sudah terhitung ke Equity akhir).`,
    );
  }

  return {
    config,
    startedAt,
    completedAt: Date.now(),
    durationMs: Date.now() - startedAt,
    fromTime: btcHist.m15[startIdx].openTime,
    toTime: btcHist.m15[endIdx].closeTime,
    barsSimulated: totalSimBars,
    symbolsTested,
    signalsDetected,
    ordersPlaced,
    ordersExpired,
    metrics,
    equityCurve,
    trades: [...allTrades].reverse(),
    pairBreakdown,
    notes,
  };
}
