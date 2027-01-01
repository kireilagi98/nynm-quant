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
  placeLimitOrder,
  processLiveScanTick,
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
  it('defaults to $150 balance, free leverage 1..125x, max 3 positions, and detects high-leverage Liq < SL', () => {
    const acc = createInitialPaperAccount();
    expect(acc.config.initialBalance).toBe(150);
    expect(acc.config.maxPositions).toBe(3);

    // 10x leverage with 1% SL -> Liq move ~9.5% >> 1% SL (safe)
    const safe10x = computeOrderSizing(acc.config, 150, 'LONG', 100, 99);
    expect(safe10x).not.toBeNull();
    expect(safe10x!.liqBeforeSl).toBe(false);
    expect(safe10x!.marginUsd).toBeLessThan(150);

    // 100x leverage with 1% SL -> Liq move ~0.5% < 1% SL (honest Liq-before-SL flag!)
    const risky100x = computeOrderSizing({ ...acc.config, leverage: 100 }, 150, 'LONG', 100, 99);
    expect(risky100x).not.toBeNull();
    expect(risky100x!.leverage).toBe(100);
    expect(risky100x!.liqBeforeSl).toBe(true);
    expect(risky100x!.liqPrice).toBeGreaterThan(99);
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
    const start = createInitialPaperAccount({ initialBalance: 150, leverage: 100, riskPerTradeUsd: 5 });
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
    const placed2 = placeLimitOrder(acc, makeMockPair(), 'MANUAL', 20_000);
    const ticked = processLiveScanTick(
      placed2.account,
      [makeMockPair({ markPrice: 99.9, latestBar: { openTime: 20_000, high: 100.2, low: 99.9, close: 99.9 } })],
      25_000,
    );
    expect(ticked.account.openPositions.length).toBe(1);

    const closed = closePositionMarket(ticked.account, ticked.account.openPositions[0].id, 30_000);
    expect(closed.openPositions.length).toBe(0);
    const executed = closed.history.filter((h) => h.reason === 'MANUAL_CLOSE');
    expect(executed.length).toBe(1);
    expect(closed.walletBalance - 150).toBeCloseTo(executed[0].netPnlUsd, 6);
  });
});
