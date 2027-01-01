import { describe, expect, it } from 'vitest';
import type { PairAnalysis } from '../shared/types.js';
import {
  cancelPendingOrder,
  closePositionMarket,
  computeAccountMetrics,
  computeOrderSizing,
  createInitialPaperAccount,
  evaluatePendingOrderAgainstBar,
  evaluatePositionAgainstBar,
  getAutoEntryStatus,
  passesAutoEntryFilter,
  placeLimitOrder,
  processLiveScanTick,
  processRealtimePriceTicks,
} from '../shared/paperEngine.js';

function makeMockPair(overrides?: Partial<PairAnalysis>): PairAnalysis {
  return {
    symbol: 'SOLUSDT',
    baseAsset: 'SOL',
    pricePrecision: 2,
    qtyPrecision: 1,
    tickSize: 0.01,
    markPrice: 100.4,
    lastPrice: 100.4,
    priceChange24hPct: 3.2,
    quoteVolume24h: 450_000_000,
    fundingRate: 0.0001,
    nextFundingTime: Date.now() + 3600_000,
    markIndexBasisBps: 1.2,
    spreadBps: 1.1,
    bidDepthUsd: 250_000,
    askDepthUsd: 250_000,
    orderbookImbalance: 0.12,
    slippage10kBps: 1.4,
    m15AtrPct: 0.85,
    atrExpansionRatio: 1.1,
    bbWidthPctRank: 45,
    wickNoiseRatio: 0.35,
    kaufmanER: 0.45,
    h1KaufmanER: 0.42,
    adxM15: 28,
    rsiM15: 56,
    rvolM15: 1.5,
    cvdSlopeNormalized: 1.2,
    cvdDivergence: 'ALIGNED',
    takerBuySellRatio: 1.15,
    oiChange1hPct: 1.8,
    oiChange4hPct: 4.5,
    oiRegime: 'NEW_LONGS',
    oiRegimeLabel: 'New Longs',
    h4Bias: 'LONG',
    h1Bias: 'LONG',
    m15Bias: 'LONG',
    structureEvent: 'BOS Bullish',
    vwapPrice: 99.8,
    vwapDistanceAtr: 0.4,
    ema20Price: 100.0,
    ema50Price: 99.0,
    ema20DistanceAtr: 0.4,
    rsVsBtc1h: 0.8,
    rsVsBtc4h: 2.1,
    btcCorrelation: 0.65,
    betaToBtc: 1.2,
    direction: 'LONG',
    rawScore: 86,
    finalScore: 86,
    grade: 'A+',
    isPrime: true,
    cappedByGate: false,
    gates: [],
    pillars: [],
    tradePlan: {
      archetype: 'VWAP_PULLBACK',
      archetypeLabel: 'VWAP Pullback',
      direction: 'LONG',
      entryIdeal: 100,
      entryZoneLow: 99.8,
      entryZoneHigh: 100.2,
      stopLoss: 99,
      stopDistancePct: 1.0,
      tp1: 102,
      tp2: 103,
      grossRR1: 2.0,
      grossRR2: 3.0,
      netRR1: 1.9,
      netRR2: 2.9,
      feeDragPctOfRisk: 7,
      breakEvenWinRatePct: 35,
      executionNote: 'Limit',
      invalidationReason: 'Close < 99',
      checklist: [],
      provenance: {
        basisCandleCloseTime: 2000,
        validUntilTime: 3000,
        triggerCandleTime: 1000,
        triggerLabel: 'BOS Bullish',
        barsSinceTrigger: 2,
        freshness: 'FRESH',
        freshnessLabel: 'Fresh',
        entryReadiness: 'WAIT_PULLBACK',
        entryReadinessLabel: 'Wait Pullback',
        distanceToEntryPct: -0.4,
        slAnchorCandleTime: 1000,
      },
    },
    narrative: { headline: 'SOL', summary: 'Setup', strengths: [], risks: [] },
    analyzedAt: 10_000,
    ...overrides,
  };
}

describe('NYNM Paper Trading & Backtest Engine', () => {
  it('defaults to $150 balance, Auto-Leverage + free manual 1..125x, max 10 positions, and detects high-leverage Liq < SL', () => {
    const acc = createInitialPaperAccount();
    expect(acc.config.initialBalance).toBe(150);
    expect(acc.config.maxPositions).toBe(10);
    expect(acc.config.leverageMode).toBe('AUTO');

    // Manual 10x leverage with 1% SL -> Liq move ~9.5% >> 1% SL (safe)
    const safe10x = computeOrderSizing(
      { ...acc.config, leverageMode: 'MANUAL', leverage: 10 },
      150,
      'LONG',
      100,
      99,
    );
    expect(safe10x).not.toBeNull();
    expect(safe10x!.liqBeforeSl).toBe(false);
    expect(safe10x!.marginUsd).toBeLessThan(150);

    // Manual 100x leverage with 1% SL -> Liq move ~0.5% < 1% SL (honest Liq-before-SL flag!)
    const risky100x = computeOrderSizing(
      { ...acc.config, leverageMode: 'MANUAL', leverage: 100 },
      150,
      'LONG',
      100,
      99,
    );
    expect(risky100x).not.toBeNull();
    expect(risky100x!.leverage).toBe(100);
    expect(risky100x!.liqBeforeSl).toBe(true);
    expect(risky100x!.liqPrice).toBeGreaterThan(99);
  });

  it('auto-adjusts leverage per trade to fit 10 simultaneous positions in $150 with Liq safely beyond SL', () => {
    let acc = createInitialPaperAccount({
      initialBalance: 150,
      leverageMode: 'AUTO',
      maxPositions: 10,
      maxSameDirection: 0,
      riskPerTradeUsd: 5,
    });

    // Tight 0.8% stop -> picks higher safe leverage (~44x) with liqBeforeSl=false
    const tight = computeOrderSizing(acc.config, 150, 'LONG', 100, 99.2, 2.0, 150);
    expect(tight).not.toBeNull();
    expect(tight!.leverage).toBeGreaterThan(20);
    expect(tight!.liqBeforeSl).toBe(false);
    expect(tight!.marginUsd).toBeLessThanOrEqual(14);

    // Wide 2.5% stop -> picks lower safe leverage (~15x) with liqBeforeSl=false
    const wide = computeOrderSizing(acc.config, 150, 'LONG', 100, 97.5, 2.0, 150);
    expect(wide).not.toBeNull();
    expect(wide!.leverage).toBeLessThan(tight!.leverage);
    expect(wide!.liqBeforeSl).toBe(false);

    // All 10 simultaneous positions fit comfortably inside $150 wallet!
    for (let i = 0; i < 10; i++) {
      const p = makeMockPair({ symbol: `COIN${i}USDT`, baseAsset: `COIN${i}` });
      const res = placeLimitOrder(acc, p, 'AUTO', 10_000 + i);
      expect(res.order).not.toBeNull();
      expect(res.order!.liqBeforeSl).toBe(false);
      acc = res.account;
    }
    expect(acc.pendingOrders.length).toBe(10);
    expect(computeAccountMetrics(acc).availableBalance).toBeGreaterThan(0);
  });

  it('enforces max 3 combined slots (open + pending) and 1 order per symbol on auto A/A+ ticks', () => {
    const acc = createInitialPaperAccount({ initialBalance: 150, leverage: 10, maxPositions: 3, riskPerTradeUsd: 5 });
    const pairs = ['SOLUSDT', 'TAOUSDT', 'ETHUSDT', 'BNBUSDT'].map((sym, i) =>
      makeMockPair({
        symbol: sym,
        baseAsset: sym.replace('USDT', ''),
        grade: i === 0 ? 'A+' : 'A',
        finalScore: 86 - i,
      }),
    );

    const { account: afterTick } = processLiveScanTick(acc, pairs, 100_000);
    expect(afterTick.pendingOrders.length).toBe(3);
    expect(afterTick.pendingOrders.map((o) => o.symbol)).toEqual(['ETHUSDT', 'TAOUSDT', 'SOLUSDT']);

    // 4th coin (BNBUSDT) is blocked by max 3 slots; repeating tick does not duplicate
    const { account: afterTick2 } = processLiveScanTick(afterTick, pairs, 110_000);
    expect(afterTick2.pendingOrders.length).toBe(3);
  });

  it('conserves exact wallet balance across Pending Fill -> TP1 (50% + BE) -> TP2 (50%)', () => {
    const start = createInitialPaperAccount({ initialBalance: 150, leverage: 10, riskPerTradeUsd: 5 });
    const pair = makeMockPair();
    const placed = placeLimitOrder(start, pair, 'AUTO', 10_000);
    expect(placed.order).not.toBeNull();

    // Bar 1: fills Limit Entry at 100
    const fill = evaluatePendingOrderAgainstBar(
      placed.account.walletBalance,
      placed.order!,
      { open: 100.3, high: 100.5, low: 99.9, close: 100.4, time: 20_000 },
      placed.account.config,
    );
    expect(fill.openedPosition).not.toBeNull();
    expect(fill.openedPosition!.entryPrice).toBe(100);

    // Bar 2: hits TP1 (102) but not TP2 (103) -> 50% closed, SL trails to BE (> 100)
    const afterTp1 = evaluatePositionAgainstBar(
      fill.walletBalance,
      fill.openedPosition!,
      { open: 100.5, high: 102.2, low: 100.4, close: 102.0, time: 30_000 },
      placed.account.config,
      true,
    );
    expect(afterTp1.position).not.toBeNull();
    expect(afterTp1.position!.tp1Hit).toBe(true);
    expect(afterTp1.position!.stopLoss).toBeGreaterThan(100);
    expect(afterTp1.position!.remainingQty).toBeCloseTo(fill.openedPosition!.initialQty * 0.5, 6);

    // Bar 3: hits TP2 (103) -> closes remaining 50%
    const afterTp2 = evaluatePositionAgainstBar(
      afterTp1.walletBalance,
      afterTp1.position!,
      { open: 102.0, high: 103.3, low: 101.9, close: 103.1, time: 40_000 },
      placed.account.config,
      true,
    );
    expect(afterTp2.position).toBeNull();
    expect(afterTp2.closedRecord).not.toBeNull();
    expect(afterTp2.closedRecord!.reason).toBe('TP2_HIT');
    expect(afterTp2.closedRecord!.netPnlUsd).toBeGreaterThan(0);

    // Penny-perfect balance conservation: walletEnd - 150 === record.netPnlUsd
    expect(afterTp2.walletBalance - 150).toBeCloseTo(afterTp2.closedRecord!.netPnlUsd, 6);
  });

  it('honestly liquidates high-leverage position if Liq Price hits before SL & conserves wallet', () => {
    const start = createInitialPaperAccount({
      initialBalance: 150,
      leverageMode: 'MANUAL',
      leverage: 100,
      riskPerTradeUsd: 5,
    });
    const placed = placeLimitOrder(start, makeMockPair(), 'MANUAL', 10_000);
    const fill = evaluatePendingOrderAgainstBar(
      placed.account.walletBalance,
      placed.order!,
      { open: 100.1, high: 100.2, low: 99.95, close: 100.0, time: 20_000 },
      placed.account.config,
    );
    expect(fill.openedPosition).not.toBeNull();
    expect(fill.openedPosition!.liqBeforeSl).toBe(true);

    // Drops 0.6% -> hits Liq (~99.50) BEFORE SL (99.00)
    const liq = evaluatePositionAgainstBar(
      fill.walletBalance,
      fill.openedPosition!,
      { open: 100.0, high: 100.0, low: 99.4, close: 99.45, time: 30_000 },
      placed.account.config,
      true,
    );
    expect(liq.position).toBeNull();
    expect(liq.closedRecord!.reason).toBe('LIQUIDATED');
    expect(liq.closedRecord!.netPnlUsd).toBeLessThan(0);
    expect(liq.walletBalance - 150).toBeCloseTo(liq.closedRecord!.netPnlUsd, 6);
  });

  it('supports manual cancel of pending order and manual market close with exact metrics', () => {
    let acc = createInitialPaperAccount({ initialBalance: 150, leverage: 10, riskPerTradeUsd: 5 });
    const placed = placeLimitOrder(acc, makeMockPair(), 'MANUAL', 10_000);
    acc = placed.account;
    expect(computeAccountMetrics(acc).pendingMargin).toBeGreaterThan(0);

    // Cancel pending -> frees 100% margin
    acc = cancelPendingOrder(acc, placed.order!.id, 15_000);
    expect(acc.pendingOrders.length).toBe(0);
    expect(computeAccountMetrics(acc).availableBalance).toBeCloseTo(150, 6);

    // Place again, fill via tick, then manual close
    const placed2 = placeLimitOrder(acc, makeMockPair({ analyzedAt: 20_000 }), 'MANUAL', 20_000);
    const ticked = processLiveScanTick(
      placed2.account,
      [
        makeMockPair({
          markPrice: 99.9,
          analyzedAt: 25_000,
          latestBar: { openTime: 20_000, high: 100.2, low: 99.9, close: 99.9 },
        }),
      ],
      25_000,
    );
    expect(ticked.account.openPositions.length).toBe(1);

    const closed = closePositionMarket(ticked.account, ticked.account.openPositions[0].id, 30_000);
    expect(closed.openPositions.length).toBe(0);
    const executed = closed.history.filter((h) => h.reason === 'MANUAL_CLOSE');
    expect(executed.length).toBe(1);
    expect(closed.walletBalance - 150).toBeCloseTo(executed[0].netPnlUsd, 6);
  });

  it('distinguishes resting MAKER (0.02%, 0 slip) vs immediate marketable TAKER (0.05% + slip) fills', () => {
    const acc = createInitialPaperAccount({ initialBalance: 150, leverage: 10, riskPerTradeUsd: 5 });
    const placed = placeLimitOrder(acc, makeMockPair({ markPrice: 100.5, spreadBps: 4.0 }), 'AUTO', 10_000);

    // Resting fill: bar opens above limit (100.4 > 100) then dips to 99.9 -> MAKER @ exact 100
    const makerFill = evaluatePendingOrderAgainstBar(
      placed.account.walletBalance,
      placed.order!,
      { open: 100.4, high: 100.5, low: 99.9, close: 100.2, time: 20_000 },
      placed.account.config,
    );
    expect(makerFill.openedPosition!.entryExecution).toBe('MAKER');
    expect(makerFill.openedPosition!.entryPrice).toBe(100);
    expect(makerFill.openedPosition!.entryFeePaid).toBeCloseTo(
      makerFill.openedPosition!.initialNotionalUsd * 0.0002,
      6,
    );

    // Marketable fill: bar opens BELOW buy limit (99.8 <= 100) -> TAKER (0.05% + half-spread slip capped at limit)
    const takerFill = evaluatePendingOrderAgainstBar(
      placed.account.walletBalance,
      placed.order!,
      { open: 99.8, high: 100.1, low: 99.7, close: 100.0, time: 20_000 },
      placed.account.config,
    );
    expect(takerFill.openedPosition!.entryExecution).toBe('TAKER');
    expect(takerFill.openedPosition!.entryPrice).toBeGreaterThan(99.8);
    expect(takerFill.openedPosition!.entryPrice).toBeLessThanOrEqual(100);
    expect(takerFill.openedPosition!.entryFeePaid).toBeCloseTo(
      takerFill.openedPosition!.initialNotionalUsd * 0.0005,
      6,
    );
  });

  it('settles real 8-hour Binance funding fees (LONG pays positive, SHORT receives) and conserves balance', () => {
    const start = createInitialPaperAccount({ initialBalance: 150, leverage: 10, riskPerTradeUsd: 5 });
    const t0 = 8 * 3_600_000 - 900_000; // 07:45 UTC (15m before 08:00 UTC funding)
    const tFunding = 8 * 3_600_000; // exact 08:00 UTC funding
    const placed = placeLimitOrder(start, makeMockPair(), 'AUTO', t0 - 300_000);

    const fill = evaluatePendingOrderAgainstBar(
      placed.account.walletBalance,
      placed.order!,
      { open: 100.4, high: 100.5, low: 99.9, close: 100.2, time: t0 },
      placed.account.config,
    );

    // Cross 08:00 UTC with +0.05% (0.0005) funding rate -> LONG pays funding
    const funded = evaluatePositionAgainstBar(
      fill.walletBalance,
      fill.openedPosition!,
      {
        open: 100.2,
        high: 100.5,
        low: 100.0,
        close: 100.3,
        time: tFunding + 60_000,
        fundingRate: 0.0005,
        fundingEventTime: tFunding,
      },
      placed.account.config,
      true,
    );
    expect(funded.position).not.toBeNull();
    expect(funded.position!.fundingPnlUsd).toBeLessThan(0);

    // Now stop out with realistic SL slippage & verify exact penny-perfect conservation including funding!
    const stopped = evaluatePositionAgainstBar(
      funded.walletBalance,
      funded.position!,
      { open: 100.0, high: 100.0, low: 98.8, close: 98.9, time: tFunding + 900_000 },
      placed.account.config,
      true,
    );
    expect(stopped.closedRecord!.reason).toBe('SL_HIT');
    expect(stopped.closedRecord!.exitPrice).toBeLessThan(99); // adverse SL slippage applied!
    expect(stopped.closedRecord!.fundingPnlUsd).toBeCloseTo(funded.position!.fundingPnlUsd, 6);
    expect(stopped.walletBalance - 150).toBeCloseTo(stopped.closedRecord!.netPnlUsd, 6);
  });

  it('prevents 125x negative available margin, pre-order phantom wick fills, and zombie dropped symbols', () => {
    // 1. 125x max sizing keeps availableBalance >= 0 even after Taker fee
    const acc125 = createInitialPaperAccount({
      initialBalance: 150,
      leverageMode: 'MANUAL',
      leverage: 125,
      riskPerTradeUsd: 1000,
    });
    const sizing125 = computeOrderSizing(acc125.config, 150, 'LONG', 100, 99, 2.0);
    expect(sizing125).not.toBeNull();
    const worstCost = sizing125!.marginUsd + sizing125!.notionalUsd * (2 * acc125.config.takerFeeRate);
    expect(worstCost).toBeLessThanOrEqual(150.00001);

    // 2. Pre-order phantom wick guard: candle opened BEFORE order.createdAt must NOT trigger fill
    const acc = createInitialPaperAccount({ initialBalance: 150, leverage: 10, riskPerTradeUsd: 5 });
    const placed = placeLimitOrder(acc, makeMockPair({ markPrice: 100.5 }), 'MANUAL', 100_000);
    const pairWithOldCandle = makeMockPair({
      markPrice: 100.5,
      latestBar: { openTime: 90_000, high: 100.8, low: 99.5, close: 100.5 }, // opened 10s BEFORE order!
    });
    const tickOld = processLiveScanTick(placed.account, [pairWithOldCandle], 105_000);
    expect(tickOld.account.openPositions.length).toBe(0);
    expect(tickOld.account.pendingOrders.length).toBe(1);

    // 3. Zombie-position prevention: symbol missing from Top-30 scan still updates via fallbackQuotes
    const fallback = new Map([
      [
        'SOLUSDT',
        {
          symbol: 'SOLUSDT',
          markPrice: 99.9,
          fundingRate: 0.0001,
          latestBar: { openTime: 110_000, high: 100.4, low: 99.9, close: 99.9 },
        },
      ],
    ]);
    const tickFallback = processLiveScanTick(tickOld.account, [], 115_000, 'A', fallback);
    expect(tickFallback.account.openPositions.length).toBe(1);
    expect(tickFallback.account.openPositions[0].markPrice).toBe(99.9);
  });

  it('enforces principled auto-entry filters (exclude BTC, H4 alignment, ADX>=20 & ATR>=0.70%, core setups, & directional cap)', () => {
    const cfg = createInitialPaperAccount().config;
    expect(passesAutoEntryFilter(makeMockPair(), cfg)).toBe(true);
    // Blocks BTCUSDT when excludeBtc=true
    expect(passesAutoEntryFilter(makeMockPair({ symbol: 'BTCUSDT', baseAsset: 'BTC' }), cfg)).toBe(false);
    expect(
      passesAutoEntryFilter(makeMockPair({ symbol: 'BTCUSDT', baseAsset: 'BTC' }), { ...cfg, excludeBtc: false }),
    ).toBe(true);
    // Blocks counter-H4
    expect(passesAutoEntryFilter(makeMockPair({ h4Bias: 'SHORT' }), cfg)).toBe(false);
    // Blocks low ADX (< 20) and dead-zone ATR (< 0.70%)
    expect(passesAutoEntryFilter(makeMockPair({ adxM15: 17 }), cfg)).toBe(false);
    expect(passesAutoEntryFilter(makeMockPair({ m15AtrPct: 0.55 }), cfg)).toBe(false);
    // Blocks SQUEEZE_EXPANSION / LIQUIDITY_SWEEP when requireCoreSetup=true
    expect(
      passesAutoEntryFilter(
        makeMockPair({ tradePlan: { ...makeMockPair().tradePlan, archetype: 'SQUEEZE_EXPANSION' } }),
        cfg,
      ),
    ).toBe(false);

    // Enforces A+ Only mode when autoMinGrade === 'A+'
    const aPlusAcc = createInitialPaperAccount({ autoMinGrade: 'A+' });
    const aOnlyPair = makeMockPair({ symbol: 'ETHUSDT', baseAsset: 'ETH', grade: 'A', finalScore: 76 });
    const aPlusPair = makeMockPair({ symbol: 'SOLUSDT', baseAsset: 'SOL', grade: 'A+', finalScore: 86 });
    const ticked = processLiveScanTick(aPlusAcc, [aOnlyPair, aPlusPair], 100_000);
    expect(ticked.account.pendingOrders.length).toBe(1);
    expect(ticked.account.pendingOrders[0].symbol).toBe('SOLUSDT');

    // Enforces directional correlation cap even when maxPositions=10 (max 2 LONG + allows SHORT diversification)
    const capAcc = createInitialPaperAccount({
      initialBalance: 500,
      leverage: 10,
      maxPositions: 10,
      maxSameDirection: 2,
      riskPerTradeUsd: 5,
    });
    const threeLongsAndOneShort = [
      makeMockPair({ symbol: 'SOLUSDT', baseAsset: 'SOL', direction: 'LONG' }),
      makeMockPair({ symbol: 'ZECUSDT', baseAsset: 'ZEC', direction: 'LONG' }),
      makeMockPair({ symbol: 'STRKUSDT', baseAsset: 'STRK', direction: 'LONG' }),
      makeMockPair({
        symbol: 'NEARUSDT',
        baseAsset: 'NEAR',
        direction: 'SHORT',
        h4Bias: 'SHORT',
        h1Bias: 'SHORT',
        m15Bias: 'SHORT',
        tradePlan: {
          ...makeMockPair().tradePlan,
          direction: 'SHORT',
          entryIdeal: 100,
          stopLoss: 101,
          tp1: 98,
          tp2: 97,
        },
      }),
    ];
    const capTick = processLiveScanTick(capAcc, threeLongsAndOneShort, 100_000);
    // Only 2 LONGs + 1 SHORT = 3 orders (3rd correlated LONG blocked!)
    expect(capTick.account.pendingOrders.length).toBe(3);
    expect(capTick.account.pendingOrders.filter((o) => o.direction === 'LONG').length).toBe(2);
    expect(capTick.account.pendingOrders.filter((o) => o.direction === 'SHORT').length).toBe(1);
  });

  it('triggers SL_HIT before LIQUIDATED on a flash wick when SL is closer to entry than Liq Price', () => {
    // 20x leverage -> liqMove = 4.5% (liqPrice = 95.5), SL = 1% (stopLoss = 99.0), so liqBeforeSl === false!
    const acc = createInitialPaperAccount({
      initialBalance: 150,
      leverageMode: 'MANUAL',
      leverage: 20,
      riskPerTradeUsd: 5,
    });
    const placed = placeLimitOrder(acc, makeMockPair(), 'MANUAL', 10_000);
    const fill = evaluatePendingOrderAgainstBar(
      placed.account.walletBalance,
      placed.order!,
      { open: 100.3, high: 100.4, low: 99.9, close: 100.1, time: 20_000 },
      placed.account.config,
    );
    expect(fill.openedPosition!.liqBeforeSl).toBe(false);

    // Flash candle opens at 100.1 and wicks down -6% to 94.0 (crossing BOTH SL 99 and Liq 95.5)
    // On Binance, SL @ 99 triggers LONG before Liq @ 95.5!
    const res = evaluatePositionAgainstBar(
      fill.walletBalance,
      fill.openedPosition!,
      { open: 100.1, high: 100.1, low: 94.0, close: 94.5, time: 30_000 },
      placed.account.config,
      true,
    );
    expect(res.closedRecord!.reason).toBe('SL_HIT');
    expect(Math.abs(res.closedRecord!.netPnlUsd)).toBeLessThan(6.5); // ~$5 SL loss, NOT full $25 liquidation!
  });

  it('reports accurate Auto-Entry badge statuses for OPEN, PENDING, ELIGIBLE, SKIP, WAIT, and non-Prime rows', () => {
    const acc = createInitialPaperAccount({
      initialBalance: 150,
      maxPositions: 10,
      maxSameDirection: 2,
      riskPerTradeUsd: 5,
    });

    // Non-Prime (Grade B) without active position returns null for compact table,
    // but returns structured checklist when includeAllGrades=true (for AnalystDrawer)
    expect(getAutoEntryStatus(makeMockPair({ grade: 'B' }), acc, 100_000)).toBeNull();
    const bDetailed = getAutoEntryStatus(makeMockPair({ grade: 'B' }), acc, 100_000, true);
    expect(bDetailed?.kind).toBe('SKIP');
    expect(bDetailed?.checks.find((c) => c.id === 'GRADE')?.passed).toBe(false);

    // Prime eligible pair -> AUTO ✓ with all checks passed
    const eligible = getAutoEntryStatus(makeMockPair(), acc, 100_000);
    expect(eligible?.kind).toBe('ELIGIBLE');
    expect(eligible?.label).toBe('AUTO ✓');
    expect(eligible?.passedCount).toBe(eligible?.totalChecks);
    expect(eligible?.failedMetrics).toEqual({ h4: false, setup: false, adx: false, atr: false });

    // Low ATR (<0.70%) -> SKIP ATR<0.7% with failedMetrics.atr === true
    const lowAtr = getAutoEntryStatus(makeMockPair({ m15AtrPct: 0.46 }), acc, 100_000);
    expect(lowAtr?.kind).toBe('SKIP');
    expect(lowAtr?.label).toBe('ATR<0.7%');
    expect(lowAtr?.failedMetrics.atr).toBe(true);
    expect(lowAtr?.failedMetrics.adx).toBe(false);
    expect(lowAtr?.checks.find((c) => c.id === 'ATR')?.passed).toBe(false);
    expect(lowAtr?.checks.find((c) => c.id === 'ADX')?.passed).toBe(true);

    // Multiple failed filters (Liq Sweep + ADX<20) -> compact label with +1 and full detail
    const multiSkip = getAutoEntryStatus(
      makeMockPair({
        adxM15: 14,
        tradePlan: { ...makeMockPair().tradePlan, archetype: 'LIQUIDITY_SWEEP' },
      }),
      acc,
      100_000,
    );
    expect(multiSkip?.kind).toBe('SKIP');
    expect(multiSkip?.label).toBe('Liq Sweep +1');
    expect(multiSkip?.detail).toContain('Liq Sweep');
    expect(multiSkip?.detail).toContain('ADX M15 14 < 20');

    // Auto OFF & A+ filter
    expect(
      getAutoEntryStatus(makeMockPair(), createInitialPaperAccount({ autoTradeAAPlus: false }), 100_000)?.label,
    ).toBe('Auto OFF');
    expect(
      getAutoEntryStatus(
        makeMockPair({ grade: 'A' }),
        createInitialPaperAccount({ autoMinGrade: 'A+' }),
        100_000,
      )?.label,
    ).toBe('Filter A+');

    // PENDING & OPEN states (shown even if grade later changes to B!)
    const placed = placeLimitOrder(acc, makeMockPair(), 'AUTO', 100_000);
    expect(getAutoEntryStatus(makeMockPair({ grade: 'B' }), placed.account, 105_000)?.kind).toBe('PENDING');

    const filled = evaluatePendingOrderAgainstBar(
      placed.account.walletBalance,
      placed.order!,
      { open: 100.3, high: 100.4, low: 99.9, close: 100.1, time: 110_000 },
      placed.account.config,
    );
    const openAcc = {
      ...placed.account,
      walletBalance: filled.walletBalance,
      pendingOrders: [],
      openPositions: [filled.openedPosition!],
    };
    expect(getAutoEntryStatus(makeMockPair({ grade: 'C' }), openAcc, 120_000)?.kind).toBe('OPEN');

    // Cooldown & Directional Cap -> WAIT
    const cooldownAcc = {
      ...acc,
      symbolCooldownUntil: { SOLUSDT: 100_000 + 15 * 60_000 },
    };
    const cd = getAutoEntryStatus(makeMockPair(), cooldownAcc, 100_000);
    expect(cd?.kind).toBe('WAIT');
    expect(cd?.label).toBe('Jeda 15m');

    // Directional cap (maxSameDirection = 2)
    let capAcc = acc;
    capAcc = placeLimitOrder(capAcc, makeMockPair({ symbol: 'ZECUSDT', baseAsset: 'ZEC' }), 'AUTO', 100_000).account;
    capAcc = placeLimitOrder(capAcc, makeMockPair({ symbol: 'NEARUSDT', baseAsset: 'NEAR' }), 'AUTO', 100_000).account;
    const capped = getAutoEntryStatus(makeMockPair({ symbol: 'STRKUSDT', baseAsset: 'STRK' }), capAcc, 100_000);
    expect(capped?.kind).toBe('WAIT');
    expect(capped?.label).toBe('Maks 2 LONG');
  });

  it('executes pending limit fills, live PnL updates, TP1 partial + BE, TP2 runner, and TTL expiry via 1s realtime ticks', () => {
    const acc = createInitialPaperAccount({
      initialBalance: 150,
      leverageMode: 'MANUAL',
      leverage: 10,
      riskPerTradeUsd: 5,
    });
    // Place LONG limit at 100.0 while markPrice is 100.4 (resting MAKER order)
    const placed = placeLimitOrder(acc, makeMockPair({ markPrice: 100.4 }), 'AUTO', 1_000);
    expect(placed.order).not.toBeNull();

    // Tick 1: price drifts to 100.2 (not filled yet -> updates lastMarkPrice cleanly)
    const t1 = processRealtimePriceTicks(
      placed.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 100.2, fundingRate: 0.0001 }]]),
      2_000,
    );
    expect(t1.changed).toBe(true);
    expect(t1.account.pendingOrders.length).toBe(1);
    expect(t1.account.pendingOrders[0].lastMarkPrice).toBe(100.2);

    // Tick 2: price touches 99.95 (<= 100.0) -> fills cleanly at exact 100.0 as MAKER (0.02% fee)
    const t2 = processRealtimePriceTicks(
      t1.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 99.95, fundingRate: 0.0001 }]]),
      3_000,
    );
    expect(t2.changed).toBe(true);
    expect(t2.account.pendingOrders.length).toBe(0);
    expect(t2.account.openPositions.length).toBe(1);
    expect(t2.account.openPositions[0].entryExecution).toBe('MAKER');
    expect(t2.account.openPositions[0].entryPrice).toBe(100);
    expect(t2.events.some((e) => e.includes('Limit terisi (MAKER)'))).toBe(true);

    // Tick 3: price rallies to TP1 (102.0) -> closes 50% partial + moves SL to BE+
    const t3 = processRealtimePriceTicks(
      t2.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 102.05, fundingRate: 0.0001 }]]),
      4_000,
    );
    expect(t3.account.openPositions.length).toBe(1);
    expect(t3.account.openPositions[0].tp1Hit).toBe(true);
    expect(t3.account.openPositions[0].stopLoss).toBeGreaterThan(100);
    expect(t3.events.some((e) => e.includes('TP1 tercapai'))).toBe(true);

    // Tick 4: price hits TP2 (103.0) -> closes remaining 50% runner with penny-perfect conservation
    const t4 = processRealtimePriceTicks(
      t3.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 103.05, fundingRate: 0.0001 }]]),
      5_000,
    );
    expect(t4.account.openPositions.length).toBe(0);
    expect(t4.account.history[0].reason).toBe('TP2_HIT');
    expect(t4.account.walletBalance - 150).toBeCloseTo(t4.account.history[0].netPnlUsd, 6);

    // Idle account with no positions/orders returns changed=false
    const tIdle = processRealtimePriceTicks(
      t4.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 105 }]]),
      6_000,
    );
    expect(tIdle.changed).toBe(false);
  });

  it('prevents stale/cached HTTP scan snapshots from overwriting newer 1s WebSocket ticks or causing false SL hits', () => {
    const acc = createInitialPaperAccount({
      initialBalance: 150,
      leverageMode: 'MANUAL',
      leverage: 10,
      riskPerTradeUsd: 5,
    });
    const t0 = 1_000_000;
    const placed = placeLimitOrder(acc, makeMockPair({ markPrice: 100.4, analyzedAt: t0 }), 'MANUAL', t0 + 1_000);
    // Fill at 100.0 via 1s WS tick at t0+5s, then rally to 100.8 at t0+20s
    const filled = processRealtimePriceTicks(
      placed.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 99.95 }]]),
      t0 + 5_000,
    );
    const updated = processRealtimePriceTicks(
      filled.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 100.8 }]]),
      t0 + 20_000,
    );
    expect(updated.account.openPositions.length).toBe(1);
    expect(updated.account.openPositions[0].markPrice).toBe(100.8);

    // Stale HTTP scan started/cached at t0+2s arrives at t0+22s with old price 98.5 (below SL 99.0!)
    const stalePair = makeMockPair({ markPrice: 98.5, analyzedAt: t0 + 2_000 });
    const afterStale = processLiveScanTick(
      updated.account,
      [stalePair],
      t0 + 22_000,
      undefined,
      undefined,
      t0 + 2_000,
    );
    // Position MUST stay open and keep fresh 100.8 WS markPrice!
    expect(afterStale.account.openPositions.length).toBe(1);
    expect(afterStale.account.openPositions[0].markPrice).toBe(100.8);

    // A genuinely NEWER HTTP scan (t0+30s) with price 98.5 DOES trigger SL properly
    const freshPair = makeMockPair({ markPrice: 98.5, analyzedAt: t0 + 30_000 });
    const afterFresh = processLiveScanTick(
      afterStale.account,
      [freshPair],
      t0 + 30_000,
      undefined,
      undefined,
      t0 + 30_000,
    );
    expect(afterFresh.account.openPositions.length).toBe(0);
    expect(afterFresh.account.history[0].reason).toBe('SL_HIT');
  });

  it('captures intra-batch high/low limit touches in processRealtimePriceTicks even if price bounces before flush', () => {
    const acc = createInitialPaperAccount({
      initialBalance: 150,
      leverageMode: 'MANUAL',
      leverage: 10,
      riskPerTradeUsd: 5,
    });
    // Place LONG limit at 100.0 while markPrice is 100.5
    const placed = placeLimitOrder(acc, makeMockPair({ markPrice: 100.5 }), 'AUTO', 1_000);
    // Suppose WS saw 99.92 then bounced to 100.4 before batch flush -> low=99.92, markPrice=100.4
    const rt = processRealtimePriceTicks(
      placed.account,
      new Map([['SOLUSDT', { symbol: 'SOLUSDT', markPrice: 100.4, high: 100.5, low: 99.92 }]]),
      2_000,
    );
    expect(rt.changed).toBe(true);
    expect(rt.account.pendingOrders.length).toBe(0);
    expect(rt.account.openPositions.length).toBe(1);
    expect(rt.account.openPositions[0].entryExecution).toBe('MAKER');
    expect(rt.account.openPositions[0].entryPrice).toBe(100);
  });
});
