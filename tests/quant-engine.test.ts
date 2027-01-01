import { describe, expect, it } from 'vitest';
import type { Candle } from '../shared/types.js';
import {
  analyzeOrderbookMicro,
  analyzeRealCVD,
  calcKaufmanER,
  calcSessionVWAP,
  calcWickNoiseRatio,
} from '../server/engine/indicators.js';
import { analyzePair, buildBtcBenchmark, type PairRawInputs } from '../server/engine/analyzer.js';

function makeSeries(
  count: number,
  startPrice: number,
  stepFn: (i: number, prev: number) => {
    close: number;
    wickMult?: number;
    takerBuyFrac?: number;
    quoteVol?: number;
  },
  intervalMs = 900_000,
): Candle[] {
  const startTime = Date.UTC(2027, 0, 1, 0, 0, 0);
  const candles: Candle[] = [];
  let prev = startPrice;

  for (let i = 0; i < count; i++) {
    const res = stepFn(i, prev);
    const open = prev;
    const close = res.close;
    const body = Math.max(Math.abs(close - open), prev * 0.0025);
    const wick = body * (res.wickMult ?? 0.25);
    const high = Math.max(open, close) + wick;
    const low = Math.min(open, close) - wick;
    const quoteVolume = res.quoteVol ?? 4_000_000;
    const takerBuyFrac = res.takerBuyFrac ?? 0.62;
    const volume = quoteVolume / close;

    candles.push({
      openTime: startTime + i * intervalMs,
      closeTime: startTime + (i + 1) * intervalMs - 1,
      open,
      high,
      low,
      close,
      volume,
      quoteVolume,
      trades: 1200,
      takerBuyBaseVol: volume * takerBuyFrac,
      takerBuyQuoteVol: quoteVolume * takerBuyFrac,
    });
    prev = close;
  }

  return candles;
}

describe('Quant Engine Indicators', () => {
  it('distinguishes clean trend vs whipsaw chop with Kaufman ER', () => {
    const smoothTrend = Array.from({ length: 30 }, (_, i) => 100 + i * 1.2);
    const chop = Array.from({ length: 30 }, (_, i) => 100 + (i % 2 === 0 ? 2 : -2));

    expect(calcKaufmanER(smoothTrend, 14)).toBeGreaterThan(0.95);
    expect(calcKaufmanER(chop, 14)).toBeLessThan(0.1);
  });

  it('computes positive CVD slope under sustained taker buy dominance', () => {
    const candles = makeSeries(40, 100, (_i, prev) => ({
      close: prev * 1.002,
      takerBuyFrac: 0.72,
    }));
    const cvd = analyzeRealCVD(candles);
    expect(cvd.cvdSlopeNormalized).toBeGreaterThan(0.8);
    expect(cvd.cvdSeries[cvd.cvdSeries.length - 1]).toBeGreaterThan(0);
  });

  it('computes exact spread, OBI, and 10k slippage from orderbook depth', () => {
    const micro = analyzeOrderbookMicro(100.0, 100.02, {
      bids: [
        [100.0, 800],
        [99.98, 1200],
      ],
      asks: [
        [100.02, 400],
        [100.05, 600],
      ],
    });
    expect(micro.spreadBps).toBeCloseTo(2.0, 1);
    expect(micro.orderbookImbalance).toBeGreaterThan(0.25);
    expect(micro.slippage10kBps).toBeLessThan(4);
  });

  it('detects high wick stop-hunt ratio on doji/whipsaw candles', () => {
    const spiky = makeSeries(20, 50, (_i, prev) => ({
      close: prev * 1.0005,
      wickMult: 4.0,
    }));
    expect(calcWickNoiseRatio(spiky, 12)).toBeGreaterThan(0.8);
  });

  it('anchors session VWAP cleanly across UTC day boundaries', () => {
    const candles = makeSeries(120, 100, (i, prev) => ({
      close: prev + (i > 96 ? 1.5 : 0.1),
    }));
    const vwap = calcSessionVWAP(candles);
    expect(vwap.length).toBe(candles.length);
    expect(vwap[vwap.length - 1].vwap).toBeGreaterThan(vwap[90].vwap);
  });
});

describe('Full Institutional Pair Analyzer & Hard Quality Gates', () => {
  function buildCleanInputs(overrides?: {
    spreadBps?: number;
    wickMult?: number;
    fundingRate?: number;
    lateSpike?: boolean;
  }): PairRawInputs {
    const spreadBps = overrides?.spreadBps ?? 1.5;
    const wickMult = overrides?.wickMult ?? 0.25;

    // Steady uptrend with realistic swing pullbacks + gentle final pullback to EMA20
    const m15 = makeSeries(110, 100, (i, prev) => {
      const wave = Math.sin(i / 2.8) * 0.0055;
      let drift = 0.0026 + wave;
      if (i >= 104 && i <= 107) drift = -0.0022; // healthy pullback into value zone
      if (i >= 108) drift = overrides?.lateSpike ? 0.055 : 0.004;
      return {
        close: prev * (1 + drift),
        wickMult,
        takerBuyFrac: 0.64,
        quoteVol: i >= 104 ? 6_500_000 : 4_200_000,
      };
    });

    const h1 = makeSeries(
      80,
      85,
      (i, prev) => ({
        close: prev * (1 + 0.0032 + Math.sin(i / 3) * 0.0055),
        wickMult: 0.25,
        takerBuyFrac: 0.6,
      }),
      3_600_000,
    );

    const h4 = makeSeries(
      50,
      70,
      (i, prev) => ({
        close: prev * (1 + 0.005 + Math.sin(i / 2.5) * 0.008),
        wickMult: 0.25,
        takerBuyFrac: 0.6,
      }),
      14_400_000,
    );

    const lastClose = m15[m15.length - 1].close;
    const halfSpread = lastClose * (spreadBps / 20_000);

    return {
      meta: {
        symbol: 'SOLUSDT',
        baseAsset: 'SOL',
        quoteAsset: 'USDT',
        pricePrecision: 3,
        quantityPrecision: 1,
        tickSize: 0.001,
      },
      ticker: {
        symbol: 'SOLUSDT',
        lastPrice: lastClose,
        priceChangePercent: 5.4,
        quoteVolume: 480_000_000,
        highPrice: lastClose * 1.02,
        lowPrice: lastClose * 0.94,
      },
      premium: {
        symbol: 'SOLUSDT',
        markPrice: lastClose,
        indexPrice: lastClose * 0.9999,
        lastFundingRate: overrides?.fundingRate ?? 0.0001,
        nextFundingTime: Date.now() + 3_600_000,
      },
      bookTicker: {
        symbol: 'SOLUSDT',
        bidPrice: lastClose - halfSpread,
        bidQty: 2000,
        askPrice: lastClose + halfSpread,
        askQty: 1500,
      },
      m15,
      h1,
      h4,
      depth: {
        bids: [
          [lastClose - halfSpread, 2000],
          [lastClose * 0.999, 3000],
        ],
        asks: [
          [lastClose + halfSpread, 1500],
          [lastClose * 1.001, 2200],
        ],
      },
      oiHist: Array.from({ length: 20 }, (_, i) => ({
        timestamp: Date.now() - (20 - i) * 900_000,
        sumOpenInterest: 1_000_000 * (1 + i * 0.004),
        sumOpenInterestValue: 1_000_000 * (1 + i * 0.004) * lastClose,
      })),
      takerRatio: Array.from({ length: 8 }, (_, i) => ({
        timestamp: Date.now() - (8 - i) * 900_000,
        buySellRatio: 1.24,
        buyVol: 5_000_000,
        sellVol: 4_000_000,
      })),
    };
  }

  function buildBtc() {
    const btcM15 = makeSeries(110, 90_000, (_i, prev) => ({
      close: prev * 1.001,
      takerBuyFrac: 0.56,
    }));
    const btcH1 = makeSeries(80, 86_000, (_i, prev) => ({ close: prev * 1.0012 }), 3_600_000);
    const btcH4 = makeSeries(50, 82_000, (_i, prev) => ({ close: prev * 1.002 }), 14_400_000);
    const last = btcM15[btcM15.length - 1].close;
    return buildBtcBenchmark(
      btcM15,
      btcH1,
      btcH4,
      {
        symbol: 'BTCUSDT',
        lastPrice: last,
        priceChangePercent: 2.1,
        quoteVolume: 12_000_000_000,
        highPrice: last * 1.01,
        lowPrice: last * 0.97,
      },
      {
        symbol: 'BTCUSDT',
        markPrice: last,
        indexPrice: last,
        lastFundingRate: 0.0001,
        nextFundingTime: Date.now() + 3_600_000,
      },
    );
  }

  it('grades a clean, aligned, liquid pullback trend setup as Prime (A / A+) with valid Net R:R', () => {
    const result = analyzePair(buildCleanInputs(), buildBtc());
    expect(result.direction).toBe('LONG');
    expect(['A+', 'A']).toContain(result.grade);
    expect(result.isPrime).toBe(true);
    expect(result.tradePlan.netRR1).toBeGreaterThan(1.55);
    expect(result.tradePlan.stopLoss).toBeLessThan(result.tradePlan.entryIdeal);
    expect(result.tradePlan.tp1).toBeGreaterThan(result.tradePlan.entryIdeal);
    expect(result.gates.filter((g) => g.status === 'FAIL').length).toBe(0);
  });

  it('enforces Hard Quality Gates and blocks Prime grade on wide spread + extreme crowded funding', () => {
    const toxic = buildCleanInputs({
      spreadBps: 14,
      fundingRate: 0.0012,
      wickMult: 3.5,
    });
    const result = analyzePair(toxic, buildBtc());
    const failCount = result.gates.filter((g) => g.status === 'FAIL').length;
    expect(failCount).toBeGreaterThanOrEqual(2);
    expect(result.isPrime).toBe(false);
    expect(['C', 'AVOID']).toContain(result.grade);
    expect(result.finalScore).toBeLessThanOrEqual(46);
  });

  it('caps a high-scoring setup via cappedByGate when a single hard gate fails (crowded funding)', () => {
    const crowded = buildCleanInputs({ fundingRate: 0.0012 });
    const result = analyzePair(crowded, buildBtc());
    expect(result.rawScore).toBeGreaterThan(61);
    expect(result.finalScore).toBeLessThanOrEqual(61);
    expect(result.cappedByGate).toBe(true);
    expect(result.isPrime).toBe(false);
  });

  it('triggers ANTI_CHASE gate when price spikes parabolically far above EMA20', () => {
    const chased = buildCleanInputs({ lateSpike: true });
    const result = analyzePair(chased, buildBtc());
    const antiChaseGate = result.gates.find((g) => g.id === 'ANTI_CHASE');
    expect(antiChaseGate?.status).toBe('FAIL');
    expect(result.isPrime).toBe(false);
  });

  it('never produces +- formatting or mislabels basis dislocation on negative adverse funding', () => {
    const inputs = buildCleanInputs({ fundingRate: -0.0062 });
    inputs.premium.indexPrice = inputs.premium.markPrice * 1.0092; // -92 bps basis dislocation
    const result = analyzePair(inputs, buildBtc());
    const fundGate = result.gates.find((g) => g.id === 'FUNDING_SAFETY');
    expect(fundGate?.status).toBe('FAIL');
    expect(fundGate?.valueText).not.toContain('+-');
    expect(fundGate?.reason).toMatch(/Dislokasi Mark–Index Basis/i);
  });

  it('maintains valid entryZoneLow <= entryIdeal <= entryZoneHigh and positive TP on extreme-ATR coins', () => {
    const inputs = buildCleanInputs({ wickMult: 0.25 });
    // Synthesize ~5% M15 ATR swings
    inputs.m15 = makeSeries(110, 10, (i, prev) => ({
      close: prev * (1 + 0.004 + Math.sin(i / 2.2) * 0.035),
      wickMult: 0.2,
      takerBuyFrac: 0.65,
    }));
    const last = inputs.m15[inputs.m15.length - 1].close;
    inputs.ticker.lastPrice = last;
    inputs.premium.markPrice = last;
    inputs.premium.indexPrice = last;
    inputs.bookTicker.bidPrice = last * 0.9999;
    inputs.bookTicker.askPrice = last * 1.0001;

    const result = analyzePair(inputs, buildBtc());
    const tp = result.tradePlan;
    expect(tp.entryZoneLow).toBeLessThanOrEqual(tp.entryIdeal);
    expect(tp.entryIdeal).toBeLessThanOrEqual(tp.entryZoneHigh);
    expect(tp.tp1).toBeGreaterThan(0);
    expect(tp.tp2).toBeGreaterThan(0);
  });

  it('clamps crossed bookTicker spreadBps to >= 0', () => {
    const micro = analyzeOrderbookMicro(100.05, 100.0, {
      bids: [[100.05, 100]],
      asks: [[100.0, 100]],
    });
    expect(micro.spreadBps).toBe(0);
  });

  it('classifies flat low-ER BTC as CALM_RANGE rather than falsely trending', () => {
    const flatM15 = makeSeries(110, 50_000, (i, prev) => ({
      close: prev * (1 + (i % 2 === 0 ? 0.0012 : -0.00125)),
    }));
    const flatH1 = makeSeries(80, 50_000, (_i, prev) => ({ close: prev * (1 - 0.0004) }), 3_600_000);
    const flatH4 = makeSeries(50, 50_000, (_i, prev) => ({ close: prev * 1.0002 }), 14_400_000);
    const last = flatM15[flatM15.length - 1].close;
    const btc = buildBtcBenchmark(
      flatM15,
      flatH1,
      flatH4,
      { symbol: 'BTCUSDT', lastPrice: last, priceChangePercent: -0.2, quoteVolume: 1e10, highPrice: last * 1.01, lowPrice: last * 0.99 },
      { symbol: 'BTCUSDT', markPrice: last, indexPrice: last, lastFundingRate: 0.0001, nextFundingTime: Date.now() + 3_600_000 },
    );
    expect(btc.context.regime).toBe('CALM_RANGE');
  });

  it('populates signal provenance with valid candle timestamps, freshness, trigger, and SL anchor', () => {
    const result = analyzePair(buildCleanInputs(), buildBtc());
    const prov = result.tradePlan.provenance;
    expect(prov.basisCandleCloseTime).toBeGreaterThan(0);
    expect(prov.validUntilTime).toBe(prov.basisCandleCloseTime + 900_000);
    expect(['FRESH', 'CONTINUATION', 'LATE']).toContain(prov.freshness);
    expect(prov.triggerCandleTime).not.toBeNull();
    expect(prov.slAnchorCandleTime).not.toBeNull();
    expect(prov.barsSinceTrigger).toBeGreaterThanOrEqual(1);
    expect(['IN_ZONE', 'WAIT_PULLBACK', 'OVEREXTENDED']).toContain(prov.entryReadiness);
  });
});
