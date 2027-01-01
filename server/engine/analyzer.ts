import type {
  BtcContext,
  Candle,
  Direction,
  EntryReadiness,
  Grade,
  OIRegime,
  PairAnalysis,
  PairNarrative,
  PillarScore,
  QualityGate,
  SetupArchetype,
  SignalFreshness,
  SignalProvenance,
  TradeChecklistItem,
  TradePlan,
} from '../../shared/types.js';
import type {
  BookTickerItem,
  DepthSnapshot,
  OpenInterestPoint,
  PremiumIndexItem,
  SymbolMeta,
  TakerRatioPoint,
  Ticker24h,
} from '../../shared/binanceClient.js';
import {
  analyzeMarketStructure,
  analyzeOrderbookMicro,
  analyzeRealCVD,
  calcADX,
  calcBBWidthPercentile,
  calcBtcStats,
  calcEMA,
  calcKaufmanER,
  calcRSI,
  calcRVOL,
  calcSessionVWAP,
  calcWickNoiseRatio,
  calcWilderATR,
  clamp,
  roundToTick,
} from './indicators.js';

export interface PairRawInputs {
  meta: SymbolMeta;
  ticker: Ticker24h;
  premium: PremiumIndexItem;
  bookTicker: BookTickerItem;
  m15: Candle[];
  h1: Candle[];
  h4: Candle[];
  depth: DepthSnapshot;
  oiHist: OpenInterestPoint[];
  takerRatio: TakerRatioPoint[];
}

export interface BtcBenchmarkData {
  context: BtcContext;
  m15ClosedCloses: number[];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function buildBtcBenchmark(
  m15: Candle[],
  h1: Candle[],
  h4: Candle[],
  ticker: Ticker24h,
  premium: PremiumIndexItem,
): BtcBenchmarkData {
  const m15Closed = m15.length > 2 ? m15.slice(0, -1) : m15;
  const h1Closed = h1.length > 2 ? h1.slice(0, -1) : h1;
  const h4Closed = h4.length > 2 ? h4.slice(0, -1) : h4;

  const m15Closes = m15Closed.map((c) => c.close);
  const price = premium.markPrice || ticker.lastPrice || m15Closes[m15Closes.length - 1] || 0;

  const atrSeries = calcWilderATR(m15Closed, 14);
  const currentAtr = atrSeries[atrSeries.length - 1] || 0;
  const m15AtrPct = price > 0 ? (currentAtr / price) * 100 : 0;

  const m15Struct = analyzeMarketStructure(m15Closed, 3, 3);
  const h1Struct = analyzeMarketStructure(h1Closed, 3, 3);
  const h4Struct = analyzeMarketStructure(h4Closed, 2, 2);

  const kaufmanER = calcKaufmanER(m15Closes, 14);
  const adx = calcADX(m15Closed, 14).adx;

  const n = m15Closes.length;
  const change1hPct = n >= 5 ? (m15Closes[n - 1] / m15Closes[n - 5] - 1) * 100 : 0;
  const change4hPct = n >= 17 ? (m15Closes[n - 1] / m15Closes[n - 17] - 1) * 100 : 0;

  let regime: BtcContext['regime'] = 'CALM_RANGE';
  let regimeLabel = 'Range Tenang (Selektif Altcoin)';
  let warning: string | null = null;

  if (m15AtrPct >= 0.85 && kaufmanER < 0.25) {
    regime = 'VOLATILE_CHOP';
    regimeLabel = 'BTC Chop Volatil (Waspada Stop-Hunt)';
    warning =
      'BTC sedang volatil tanpa arah bersih (ER rendah). Kecilkan ukuran risiko (0.5R) dan hindari breakout palsu pada altcoin berkorelasi tinggi.';
  } else if (
    (h1Struct.bias === 'LONG' && m15Struct.bias === 'LONG' && (kaufmanER >= 0.16 || change4hPct >= 0.65)) ||
    (change4hPct > 1.2 && kaufmanER >= 0.3)
  ) {
    regime = 'TRENDING_UP';
    regimeLabel = 'BTC Tren Naik (Tailwind LONG)';
    if (m15AtrPct >= 1.1) {
      warning = 'BTC bergerak impulsif cepat. Tunggu pullback pada altcoin, hindari FOMO kejar candle.';
    }
  } else if (
    (h1Struct.bias === 'SHORT' && m15Struct.bias === 'SHORT' && (kaufmanER >= 0.16 || change4hPct <= -0.65)) ||
    (change4hPct < -1.2 && kaufmanER >= 0.3)
  ) {
    regime = 'TRENDING_DOWN';
    regimeLabel = 'BTC Tren Turun (Tailwind SHORT)';
    if (m15AtrPct >= 1.1) {
      warning = 'Tekanan jual BTC tinggi. Jangan melawan arus pada altcoin berkorelasi kuat.';
    }
  } else if (kaufmanER < 0.16 || (adx < 18 && m15AtrPct < 0.35)) {
    regime = 'CALM_RANGE';
    regimeLabel = 'BTC Kompresi / Range Tenang';
  }

  return {
    context: {
      price,
      change24hPct: ticker.priceChangePercent,
      change1hPct,
      change4hPct,
      m15AtrPct,
      h4Bias: h4Struct.bias,
      h1Bias: h1Struct.bias,
      m15Bias: m15Struct.bias,
      fundingRate: premium.lastFundingRate,
      kaufmanER,
      regime,
      regimeLabel,
      warning,
    },
    m15ClosedCloses: m15Closes,
  };
}

function classifyOIRegime(
  oiChange1hPct: number,
  oiChange4hPct: number,
  priceChange1hPct: number,
): { regime: OIRegime; label: string } {
  const oiDelta = Math.abs(oiChange1hPct) >= 0.4 ? oiChange1hPct : oiChange4hPct * 0.5;
  if (Math.abs(oiDelta) < 0.35 || Math.abs(priceChange1hPct) < 0.15) {
    return { regime: 'NEUTRAL', label: 'OI Netral / Rotasi Normal' };
  }
  if (priceChange1hPct > 0 && oiDelta > 0) {
    return { regime: 'NEW_LONGS', label: 'Harga Naik + OI Naik (Long Baru Masuk)' };
  }
  if (priceChange1hPct < 0 && oiDelta > 0) {
    return { regime: 'NEW_SHORTS', label: 'Harga Turun + OI Naik (Short Baru Masuk)' };
  }
  if (priceChange1hPct > 0 && oiDelta < 0) {
    return { regime: 'SHORT_COVERING', label: 'Harga Naik + OI Turun (Short Covering)' };
  }
  return { regime: 'LONG_LIQUIDATION', label: 'Harga Turun + OI Turun (De-leveraging Long)' };
}

function archetypeDisplay(a: SetupArchetype): string {
  switch (a) {
    case 'HTF_BREAK_RETEST':
      return 'HTF Trend Break & Retest';
    case 'VWAP_PULLBACK':
      return 'VWAP / EMA20 Pullback';
    case 'LIQUIDITY_SWEEP':
      return 'Liquidity Sweep Reversal';
    case 'SQUEEZE_EXPANSION':
      return 'Volatility Squeeze Expansion';
    case 'MEAN_REVERSION':
      return 'Counter-Trend Mean Reversion';
    case 'NO_SETUP':
      return 'Belum Ada Setup Bersih';
  }
}

export function analyzePair(
  inputs: PairRawInputs,
  btc: BtcBenchmarkData,
): PairAnalysis {
  const { meta, ticker, premium, bookTicker, m15, h1, h4, depth, oiHist, takerRatio } = inputs;

  // Zero-repainting discipline: structural indicators run on confirmed closed candles
  const m15Closed = m15.length > 3 ? m15.slice(0, -1) : m15;
  const h1Closed = h1.length > 3 ? h1.slice(0, -1) : h1;
  const h4Closed = h4.length > 3 ? h4.slice(0, -1) : h4;

  const m15Closes = m15Closed.map((c) => c.close);
  const h1Closes = h1Closed.map((c) => c.close);
  const lastClosed = m15Closed[m15Closed.length - 1];
  const livePrice = premium.markPrice || ticker.lastPrice || lastClosed.close;

  // Core indicators
  const ema20Series = calcEMA(m15Closes, 20);
  const ema50Series = calcEMA(m15Closes, 50);
  const ema20Price = ema20Series[ema20Series.length - 1] ?? livePrice;
  const ema50Price = ema50Series[ema50Series.length - 1] ?? livePrice;

  const atrSeries = calcWilderATR(m15Closed, 14);
  const atrM15 = Math.max(atrSeries[atrSeries.length - 1] || livePrice * 0.004, meta.tickSize * 4);
  const m15AtrPct = livePrice > 0 ? (atrM15 / livePrice) * 100 : 0;
  const medAtr50 = median(atrSeries.slice(-50)) || atrM15;
  const atrExpansionRatio = medAtr50 > 0 ? atrM15 / medAtr50 : 1;

  const adxResult = calcADX(m15Closed, 14);
  const rsiM15 = calcRSI(m15Closes, 14);
  const kaufmanER = calcKaufmanER(m15Closes, 14);
  const h1KaufmanER = calcKaufmanER(h1Closes, 12);
  const bbWidthPctRank = calcBBWidthPercentile(m15Closes, 20, 80);
  const wickNoiseRatio = calcWickNoiseRatio(m15Closed, 12);
  const rvolM15 = calcRVOL(m15Closed, 3, 20);

  // Session VWAP (UTC 00:00 anchor)
  const vwapSeries = calcSessionVWAP(m15Closed);
  const lastVwap = vwapSeries[vwapSeries.length - 1];
  const vwapPrice = lastVwap?.vwap ?? ema20Price;
  const vwapDistanceAtr = atrM15 > 0 ? (livePrice - vwapPrice) / atrM15 : 0;
  const ema20DistanceAtr = atrM15 > 0 ? (livePrice - ema20Price) / atrM15 : 0;

  // Multi-timeframe structure
  const m15Struct = analyzeMarketStructure(m15Closed, 3, 3);
  const h1Struct = analyzeMarketStructure(h1Closed, 3, 3);
  const h4Struct = analyzeMarketStructure(h4Closed, 2, 2);

  // Order flow & real CVD
  const cvd = analyzeRealCVD(m15Closed);
  const latestTakerRatio =
    takerRatio.length > 0
      ? takerRatio.slice(-3).reduce((s, r) => s + r.buySellRatio, 0) / Math.min(3, takerRatio.length)
      : (() => {
          const rec = m15Closed.slice(-4);
          const buy = rec.reduce((s, c) => s + c.takerBuyQuoteVol, 0);
          const sell = rec.reduce((s, c) => s + Math.max(0, c.quoteVolume - c.takerBuyQuoteVol), 0);
          return sell > 0 ? buy / sell : 1;
        })();

  // Open Interest delta & 4-quadrant regime
  let oiChange1hPct = 0;
  let oiChange4hPct = 0;
  if (oiHist.length >= 5) {
    const latestOI = oiHist[oiHist.length - 1].sumOpenInterest;
    const prev1h = oiHist[Math.max(0, oiHist.length - 5)].sumOpenInterest;
    const prev4h = oiHist[Math.max(0, oiHist.length - 17)].sumOpenInterest;
    if (prev1h > 0) oiChange1hPct = ((latestOI - prev1h) / prev1h) * 100;
    if (prev4h > 0) oiChange4hPct = ((latestOI - prev4h) / prev4h) * 100;
  }

  const priceChange1hPct =
    m15Closes.length >= 5
      ? (m15Closes[m15Closes.length - 1] / m15Closes[m15Closes.length - 5] - 1) * 100
      : 0;
  const oiDiagnosis = classifyOIRegime(oiChange1hPct, oiChange4hPct, priceChange1hPct);

  // Orderbook microstructure
  const bidPrice = bookTicker.bidPrice || livePrice;
  const askPrice = bookTicker.askPrice || livePrice;
  const obMicro = analyzeOrderbookMicro(bidPrice, askPrice, depth);

  // Funding & Mark-Index Basis
  const fundingRate = premium.lastFundingRate || 0;
  const markIndexBasisBps =
    premium.indexPrice > 0
      ? ((premium.markPrice - premium.indexPrice) / premium.indexPrice) * 10_000
      : 0;

  // BTC Relative Strength & Beta
  const btcStats =
    meta.symbol === 'BTCUSDT'
      ? { correlation: 1, beta: 1, rs1h: 0, rs4h: 0 }
      : calcBtcStats(m15Closes, btc.m15ClosedCloses, 32);

  // === 1. DIRECTIONAL CONVICTION SYNTHESIS ===
  let dirScore = 0;
  if (h4Struct.bias === 'LONG') dirScore += 1.4;
  else if (h4Struct.bias === 'SHORT') dirScore -= 1.4;

  if (h1Struct.bias === 'LONG') dirScore += 2.6;
  else if (h1Struct.bias === 'SHORT') dirScore -= 2.6;

  if (m15Struct.bias === 'LONG') dirScore += 2.0;
  else if (m15Struct.bias === 'SHORT') dirScore -= 2.0;

  if (m15Struct.brokeUp) dirScore += 1.2;
  if (m15Struct.brokeDown) dirScore -= 1.2;
  if (m15Struct.sweptLow && !m15Struct.brokeDown) dirScore += 1.1;
  if (m15Struct.sweptHigh && !m15Struct.brokeUp) dirScore -= 1.1;

  if (livePrice > vwapPrice) dirScore += 0.8;
  else if (livePrice < vwapPrice) dirScore -= 0.8;

  if (cvd.cvdSlopeNormalized > 0.35) dirScore += 1.1;
  else if (cvd.cvdSlopeNormalized < -0.35) dirScore -= 1.1;

  if (cvd.divergence === 'BULLISH_ABSORPTION') dirScore += 1.3;
  else if (cvd.divergence === 'BEARISH_DISTRIBUTION') dirScore -= 1.3;

  if (oiDiagnosis.regime === 'NEW_LONGS') dirScore += 0.9;
  else if (oiDiagnosis.regime === 'NEW_SHORTS') dirScore -= 0.9;

  if (latestTakerRatio > 1.08) dirScore += 0.4;
  else if (latestTakerRatio < 0.92) dirScore -= 0.4;

  let direction: Direction = 'NEUTRAL';
  const deadChop = kaufmanER < 0.14 && adxResult.adx < 15 && !m15Struct.sweptLow && !m15Struct.sweptHigh;
  if (!deadChop) {
    if (dirScore >= 2.2) direction = 'LONG';
    else if (dirScore <= -2.2) direction = 'SHORT';
  }

  // === 2. SETUP ARCHETYPE CLASSIFICATION ===
  const directionalExtAtr =
    direction === 'LONG'
      ? ema20DistanceAtr
      : direction === 'SHORT'
        ? -ema20DistanceAtr
        : Math.abs(ema20DistanceAtr);

  let archetype: SetupArchetype = 'NO_SETUP';
  if (direction === 'LONG') {
    if (m15Struct.sweptLow && (cvd.divergence === 'BULLISH_ABSORPTION' || h1Struct.bias === 'LONG')) {
      archetype = 'LIQUIDITY_SWEEP';
    } else if (bbWidthPctRank <= 26 && rvolM15 >= 1.15 && h1Struct.bias !== 'SHORT') {
      archetype = 'SQUEEZE_EXPANSION';
    } else if (h1Struct.bias === 'LONG' && m15Struct.brokeUp && directionalExtAtr <= 1.9) {
      archetype = 'HTF_BREAK_RETEST';
    } else if (h1Struct.bias !== 'SHORT' && Math.abs(vwapDistanceAtr) <= 1.45 && directionalExtAtr <= 1.8) {
      archetype = 'VWAP_PULLBACK';
    } else if (h1Struct.bias === 'SHORT' && (cvd.divergence === 'BULLISH_ABSORPTION' || vwapDistanceAtr < -1.5)) {
      archetype = 'MEAN_REVERSION';
    } else if (directionalExtAtr <= 2.2) {
      archetype = 'VWAP_PULLBACK';
    }
  } else if (direction === 'SHORT') {
    if (m15Struct.sweptHigh && (cvd.divergence === 'BEARISH_DISTRIBUTION' || h1Struct.bias === 'SHORT')) {
      archetype = 'LIQUIDITY_SWEEP';
    } else if (bbWidthPctRank <= 26 && rvolM15 >= 1.15 && h1Struct.bias !== 'LONG') {
      archetype = 'SQUEEZE_EXPANSION';
    } else if (h1Struct.bias === 'SHORT' && m15Struct.brokeDown && directionalExtAtr <= 1.9) {
      archetype = 'HTF_BREAK_RETEST';
    } else if (h1Struct.bias !== 'LONG' && Math.abs(vwapDistanceAtr) <= 1.45 && directionalExtAtr <= 1.8) {
      archetype = 'VWAP_PULLBACK';
    } else if (h1Struct.bias === 'LONG' && (cvd.divergence === 'BEARISH_DISTRIBUTION' || vwapDistanceAtr > 1.5)) {
      archetype = 'MEAN_REVERSION';
    } else if (directionalExtAtr <= 2.2) {
      archetype = 'VWAP_PULLBACK';
    }
  }

  // === 3. MECHANICAL TRADE PLAN (LIMIT RETEST ENTRY + STRUCTURAL SL + FEE-ADJUSTED R:R) ===
  const tradePlan = buildMechanicalTradePlan({
    direction,
    archetype,
    livePrice,
    ema20Price,
    ema20Series,
    vwapPrice,
    atrM15,
    directionalExtAtr,
    tickSize: meta.tickSize,
    m15Closed,
    m15Struct,
    spreadBps: obMicro.spreadBps,
    slippage10kBps: obMicro.slippage10kBps,
    h1Bias: h1Struct.bias,
    cvdSlope: cvd.cvdSlopeNormalized,
    oiRegime: oiDiagnosis.regime,
    fundingRate,
  });

  // === 4. SIX QUANTITATIVE PILLARS (0-100 EACH) ===
  // Pillar 1: Multi-TF Structure & Trend Quality (22%)
  let p1 = 35;
  if (direction !== 'NEUTRAL') {
    if (h1Struct.bias === direction) p1 += 24;
    else if (h1Struct.bias === 'NEUTRAL') p1 += 8;
    else p1 -= 12;

    if (h4Struct.bias === direction) p1 += 12;
    else if (h4Struct.bias === 'NEUTRAL') p1 += 4;
    else p1 -= 6;

    if (m15Struct.bias === direction) p1 += 12;
    if (
      (direction === 'LONG' && (m15Struct.brokeUp || m15Struct.sweptLow)) ||
      (direction === 'SHORT' && (m15Struct.brokeDown || m15Struct.sweptHigh))
    ) {
      p1 += 9;
    }
  }
  // Kaufman ER bonus/penalty (cleanliness of trend)
  p1 += clamp((kaufmanER - 0.22) * 35, -14, 14);
  p1 += clamp((h1KaufmanER - 0.25) * 18, -6, 8);
  // ADX directional clarity
  if (adxResult.adx >= 22 && adxResult.adx <= 48) p1 += 6;
  else if (adxResult.adx < 15) p1 -= 8;
  p1 = Math.round(clamp(p1, 0, 100));

  // Pillar 2: Order Flow, Real CVD & Derivatives Positioning (22%)
  let p2 = 42;
  const alignedCvdSlope =
    direction === 'LONG'
      ? cvd.cvdSlopeNormalized
      : direction === 'SHORT'
        ? -cvd.cvdSlopeNormalized
        : 0;
  p2 += clamp(alignedCvdSlope * 14, -18, 22);

  if (
    (direction === 'LONG' && cvd.divergence === 'BULLISH_ABSORPTION') ||
    (direction === 'SHORT' && cvd.divergence === 'BEARISH_DISTRIBUTION')
  ) {
    p2 += 16;
  } else if (
    (direction === 'LONG' && cvd.divergence === 'BEARISH_DISTRIBUTION') ||
    (direction === 'SHORT' && cvd.divergence === 'BULLISH_ABSORPTION')
  ) {
    p2 -= 18;
  } else if (cvd.divergence === 'ALIGNED') {
    p2 += 7;
  }

  // OI 4-quadrant confirmation
  if (
    (direction === 'LONG' && oiDiagnosis.regime === 'NEW_LONGS') ||
    (direction === 'SHORT' && oiDiagnosis.regime === 'NEW_SHORTS')
  ) {
    p2 += 15;
  } else if (
    (direction === 'LONG' && oiDiagnosis.regime === 'SHORT_COVERING') ||
    (direction === 'SHORT' && oiDiagnosis.regime === 'LONG_LIQUIDATION')
  ) {
    p2 -= 6;
  } else if (
    (direction === 'LONG' && oiDiagnosis.regime === 'NEW_SHORTS') ||
    (direction === 'SHORT' && oiDiagnosis.regime === 'NEW_LONGS')
  ) {
    p2 -= 14;
  }

  // Taker ratio alignment
  if (direction === 'LONG') {
    p2 += clamp((latestTakerRatio - 1) * 45, -10, 10);
  } else if (direction === 'SHORT') {
    p2 += clamp((1 - latestTakerRatio) * 45, -10, 10);
  }

  // Funding crowding adjustment
  const adverseFunding =
    direction === 'LONG' ? fundingRate : direction === 'SHORT' ? -fundingRate : Math.abs(fundingRate);
  if (adverseFunding > 0.0005) p2 -= 15;
  else if (adverseFunding > 0.0003) p2 -= 7;
  else if (adverseFunding < -0.0001 && direction !== 'NEUTRAL') p2 += 6; // fuel for squeeze in our favor
  p2 = Math.round(clamp(p2, 0, 100));

  // Pillar 3: Execution Microstructure & Liquidity Quality (18%)
  let p3 = 45;
  if (obMicro.spreadBps <= 1.5) p3 += 22;
  else if (obMicro.spreadBps <= 3.0) p3 += 15;
  else if (obMicro.spreadBps <= 5.0) p3 += 5;
  else if (obMicro.spreadBps <= 8.0) p3 -= 10;
  else p3 -= 25;

  const volM = ticker.quoteVolume / 1_000_000;
  if (volM >= 250) p3 += 16;
  else if (volM >= 80) p3 += 12;
  else if (volM >= 30) p3 += 7;
  else if (volM < 15) p3 -= 15;

  const minSideDepth = Math.min(obMicro.bidDepthUsd, obMicro.askDepthUsd);
  if (minSideDepth >= 150_000) p3 += 12;
  else if (minSideDepth >= 50_000) p3 += 8;
  else if (minSideDepth >= 20_000) p3 += 2;
  else p3 -= 14;

  // RVOL sweet spot (active interest without parabolic climax)
  if (rvolM15 >= 1.1 && rvolM15 <= 2.6) p3 += 8;
  else if (rvolM15 < 0.65) p3 -= 10;
  else if (rvolM15 > 3.8) p3 -= 5;

  // Orderbook Imbalance directional tailwind
  const alignedObi =
    direction === 'LONG'
      ? obMicro.orderbookImbalance
      : direction === 'SHORT'
        ? -obMicro.orderbookImbalance
        : 0;
  p3 += clamp(alignedObi * 10, -6, 7);
  p3 = Math.round(clamp(p3, 0, 100));

  // Pillar 4: Volatility & Fee-Adjusted Scalping Edge (16%)
  let p4 = 50;
  // Goldilocks M15 ATR%: 0.40% - 1.65% ideal for M15 scalping
  if (m15AtrPct >= 0.4 && m15AtrPct <= 1.65) p4 += 22;
  else if (m15AtrPct >= 0.3 && m15AtrPct <= 2.2) p4 += 12;
  else if (m15AtrPct < 0.22) p4 -= 26;
  else if (m15AtrPct > 2.8) p4 -= 22;

  // Fee drag penalty
  if (tradePlan.feeDragPctOfRisk <= 10) p4 += 14;
  else if (tradePlan.feeDragPctOfRisk <= 15) p4 += 6;
  else if (tradePlan.feeDragPctOfRisk > 22) p4 -= 20;
  else p4 -= 8;

  // Wick stop-hunt noise penalty (calibrated for crypto M15)
  if (wickNoiseRatio <= 0.48) p4 += 14;
  else if (wickNoiseRatio <= 0.58) p4 += 6;
  else if (wickNoiseRatio >= 0.72) p4 -= 22;
  else if (wickNoiseRatio >= 0.64) p4 -= 10;

  // Squeeze readiness bonus
  if (bbWidthPctRank <= 22 && atrExpansionRatio >= 0.9) p4 += 6;
  p4 = Math.round(clamp(p4, 0, 100));

  // Pillar 5: Timing, Value Zone & Anti-Chase Score (12%)
  let p5 = 50;
  if (direction !== 'NEUTRAL') {
    // Sweet spot: slightly pulled back or right on EMA20/VWAP (-0.5 to +1.0 ATR)
    if (directionalExtAtr >= -0.45 && directionalExtAtr <= 0.95) p5 += 28;
    else if (directionalExtAtr > 0.95 && directionalExtAtr <= 1.55) p5 += 12;
    else if (directionalExtAtr > 2.2) p5 -= 30;
    else if (directionalExtAtr > 1.55) p5 -= 10;
    else if (directionalExtAtr < -1.2) p5 -= 8;

    // VWAP proximity bonus
    const vwapAlignedDist = direction === 'LONG' ? vwapDistanceAtr : -vwapDistanceAtr;
    if (vwapAlignedDist >= -0.35 && vwapAlignedDist <= 1.25) p5 += 14;
    else if (vwapAlignedDist > 2.2) p5 -= 14;

    // RSI headroom
    if (direction === 'LONG') {
      if (rsiM15 >= 46 && rsiM15 <= 66) p5 += 10;
      else if (rsiM15 > 76) p5 -= 18;
    } else {
      if (rsiM15 >= 34 && rsiM15 <= 54) p5 += 10;
      else if (rsiM15 < 24) p5 -= 18;
    }
  } else {
    p5 = 35;
  }
  p5 = Math.round(clamp(p5, 0, 100));

  // Pillar 6: BTC Regime & Relative Strength Alpha (10%)
  let p6 = 52;
  if (meta.symbol === 'BTCUSDT') {
    p6 = btc.context.regime === 'VOLATILE_CHOP' ? 42 : 76;
  } else if (direction !== 'NEUTRAL') {
    const alignedRs4h = direction === 'LONG' ? btcStats.rs4h : -btcStats.rs4h;
    const alignedRs1h = direction === 'LONG' ? btcStats.rs1h : -btcStats.rs1h;
    p6 += clamp(alignedRs4h * 8, -18, 24);
    p6 += clamp(alignedRs1h * 10, -10, 14);

    if (
      (direction === 'LONG' && btc.context.regime === 'TRENDING_UP') ||
      (direction === 'SHORT' && btc.context.regime === 'TRENDING_DOWN')
    ) {
      p6 += 10;
    } else if (btc.context.regime === 'VOLATILE_CHOP' && btcStats.correlation > 0.65) {
      p6 -= 14;
    } else if (
      (direction === 'LONG' && btc.context.regime === 'TRENDING_DOWN' && btcStats.correlation > 0.7) ||
      (direction === 'SHORT' && btc.context.regime === 'TRENDING_UP' && btcStats.correlation > 0.7)
    ) {
      p6 -= 12;
    }
  }
  p6 = Math.round(clamp(p6, 0, 100));

  const pillars: PillarScore[] = [
    {
      id: 'STRUCTURE_HTF',
      label: 'Struktur Multi-TF & Kualitas Tren',
      weight: 22,
      score: p1,
      summary: `H4 ${h4Struct.bias} / H1 ${h1Struct.bias} / M15 ${m15Struct.bias} · ${m15Struct.event}`,
      metrics: [
        { label: 'Bias H4 / H1', value: `${h4Struct.bias} / ${h1Struct.bias}`, tone: h1Struct.bias === direction && direction !== 'NEUTRAL' ? 'pos' : 'neutral' },
        { label: 'Kaufman ER (M15)', value: kaufmanER.toFixed(2), tone: kaufmanER >= 0.35 ? 'pos' : kaufmanER < 0.2 ? 'neg' : 'warn' },
        { label: 'ADX(14) M15', value: adxResult.adx.toFixed(1), tone: adxResult.adx >= 22 ? 'pos' : 'warn' },
        { label: 'Event Struktur', value: m15Struct.event },
      ],
    },
    {
      id: 'ORDERFLOW_DERIVATIVES',
      label: 'Order Flow (CVD) & Derivatif (OI)',
      weight: 22,
      score: p2,
      summary: oiDiagnosis.label,
      metrics: [
        { label: 'CVD Slope M15', value: `${cvd.cvdSlopeNormalized >= 0 ? '+' : ''}${cvd.cvdSlopeNormalized.toFixed(2)}σ`, tone: alignedCvdSlope > 0.3 ? 'pos' : alignedCvdSlope < -0.3 ? 'neg' : 'neutral' },
        { label: 'OI Δ 1h / 4h', value: `${oiChange1hPct >= 0 ? '+' : ''}${oiChange1hPct.toFixed(2)}% / ${oiChange4hPct >= 0 ? '+' : ''}${oiChange4hPct.toFixed(2)}%` },
        { label: 'Taker Buy/Sell', value: latestTakerRatio.toFixed(2), tone: latestTakerRatio > 1.05 ? 'pos' : latestTakerRatio < 0.95 ? 'neg' : 'neutral' },
        { label: 'Funding / 8h', value: `${(fundingRate * 100).toFixed(4)}%`, tone: adverseFunding > 0.0004 ? 'neg' : 'neutral' },
      ],
    },
    {
      id: 'LIQUIDITY_MICRO',
      label: 'Likuiditas & Mikrostruktur Book',
      weight: 18,
      score: p3,
      summary: `Spread ${obMicro.spreadBps.toFixed(2)} bps · Slippage 10k ~${obMicro.slippage10kBps.toFixed(1)} bps`,
      metrics: [
        { label: 'Bid-Ask Spread', value: `${obMicro.spreadBps.toFixed(2)} bps`, tone: obMicro.spreadBps <= 3 ? 'pos' : obMicro.spreadBps > 6 ? 'neg' : 'warn' },
        { label: 'Depth ±0.25% (B/A)', value: `$${Math.round(obMicro.bidDepthUsd / 1000)}k / $${Math.round(obMicro.askDepthUsd / 1000)}k` },
        { label: 'Orderbook OBI', value: `${obMicro.orderbookImbalance >= 0 ? '+' : ''}${(obMicro.orderbookImbalance * 100).toFixed(1)}%` },
        { label: 'RVOL M15', value: `${rvolM15.toFixed(2)}x`, tone: rvolM15 >= 1.1 ? 'pos' : 'warn' },
      ],
    },
    {
      id: 'VOLATILITY_EDGE',
      label: 'Volatilitas & Efisiensi Fee',
      weight: 16,
      score: p4,
      summary: `ATR M15 ${m15AtrPct.toFixed(2)}% · Fee Drag ${tradePlan.feeDragPctOfRisk.toFixed(1)}% dari 1R`,
      metrics: [
        { label: 'M15 ATR(14) %', value: `${m15AtrPct.toFixed(2)}%`, tone: m15AtrPct >= 0.35 && m15AtrPct <= 2.0 ? 'pos' : 'warn' },
        { label: 'Fee+Spread Drag', value: `${tradePlan.feeDragPctOfRisk.toFixed(1)}% / 1R`, tone: tradePlan.feeDragPctOfRisk <= 14 ? 'pos' : tradePlan.feeDragPctOfRisk > 20 ? 'neg' : 'warn' },
        { label: 'Wick Stop-Hunt', value: `${(wickNoiseRatio * 100).toFixed(0)}%`, tone: wickNoiseRatio <= 0.5 ? 'pos' : wickNoiseRatio >= 0.62 ? 'neg' : 'warn' },
        { label: 'BB Squeeze Rank', value: `P${Math.round(bbWidthPctRank)}` },
      ],
    },
    {
      id: 'TIMING_VWAP',
      label: 'Timing Entry, VWAP & Anti-Chase',
      weight: 12,
      score: p5,
      summary: `Jarak EMA20 ${ema20DistanceAtr >= 0 ? '+' : ''}${ema20DistanceAtr.toFixed(2)} ATR · VWAP ${vwapDistanceAtr >= 0 ? '+' : ''}${vwapDistanceAtr.toFixed(2)} ATR`,
      metrics: [
        { label: 'Dist ke EMA20', value: `${ema20DistanceAtr >= 0 ? '+' : ''}${ema20DistanceAtr.toFixed(2)} ATR`, tone: Math.abs(ema20DistanceAtr) <= 1.2 ? 'pos' : Math.abs(ema20DistanceAtr) > 2.2 ? 'neg' : 'warn' },
        { label: 'Dist ke VWAP', value: `${vwapDistanceAtr >= 0 ? '+' : ''}${vwapDistanceAtr.toFixed(2)} ATR` },
        { label: 'RSI(14) M15', value: rsiM15.toFixed(1), tone: rsiM15 > 75 || rsiM15 < 25 ? 'warn' : 'neutral' },
        { label: 'Archetype', value: archetypeDisplay(archetype) },
      ],
    },
    {
      id: 'BTC_ALPHA',
      label: 'Relative Strength & Rezim BTC',
      weight: 10,
      score: p6,
      summary: `RS vs BTC 4h ${btcStats.rs4h >= 0 ? '+' : ''}${btcStats.rs4h.toFixed(2)}% · Corr ${btcStats.correlation.toFixed(2)}`,
      metrics: [
        { label: 'RS vs BTC (1h)', value: `${btcStats.rs1h >= 0 ? '+' : ''}${btcStats.rs1h.toFixed(2)}%` },
        { label: 'RS vs BTC (4h)', value: `${btcStats.rs4h >= 0 ? '+' : ''}${btcStats.rs4h.toFixed(2)}%` },
        { label: 'Korelasi / Beta', value: `${btcStats.correlation.toFixed(2)} / ${btcStats.beta.toFixed(2)}x` },
        { label: 'Rezim BTC', value: btc.context.regime },
      ],
    },
  ];

  // === 5. SIX HARD INSTITUTIONAL QUALITY GATES ===
  const gates = evaluateQualityGates({
    direction,
    archetype,
    spreadBps: obMicro.spreadBps,
    quoteVolume24h: ticker.quoteVolume,
    minSideDepthUsd: minSideDepth,
    slippage10kBps: obMicro.slippage10kBps,
    m15AtrPct,
    feeDragPctOfRisk: tradePlan.feeDragPctOfRisk,
    directionalExtAtr,
    wickNoiseRatio,
    kaufmanER,
    adverseFunding,
    markIndexBasisBps,
    h1Bias: h1Struct.bias,
    h4Bias: h4Struct.bias,
    cvdDivergence: cvd.divergence,
  });

  const rawScore = Math.round(
    pillars.reduce((acc, p) => acc + (p.score * p.weight) / 100, 0),
  );

  const failCount = gates.filter((g) => g.status === 'FAIL').length;
  const warnCount = gates.filter((g) => g.status === 'WARN').length;

  let finalScore = rawScore;
  let cappedByGate = false;

  if (direction === 'NEUTRAL' || archetype === 'NO_SETUP') {
    if (finalScore > 54) {
      finalScore = 54;
      cappedByGate = true;
    }
  } else if (failCount >= 2) {
    if (finalScore > 46) {
      finalScore = 46;
      cappedByGate = true;
    }
  } else if (failCount === 1) {
    if (finalScore > 61) {
      finalScore = 61;
      cappedByGate = true;
    }
  }

  let grade: Grade = 'AVOID';
  if (direction === 'NEUTRAL' || failCount >= 2) {
    grade = finalScore >= 50 && failCount <= 1 ? 'C' : 'AVOID';
  } else if (failCount === 1) {
    grade = finalScore >= 52 ? 'C' : 'AVOID';
  } else if (finalScore >= 81 && warnCount <= 1 && tradePlan.netRR1 >= 1.65) {
    grade = 'A+';
  } else if (finalScore >= 72 && warnCount <= 2 && tradePlan.netRR1 >= 1.5) {
    grade = 'A';
  } else if (finalScore >= 62) {
    grade = 'B';
  } else if (finalScore >= 50) {
    grade = 'C';
  } else {
    grade = 'AVOID';
  }

  const isPrime = grade === 'A+' || grade === 'A';

  // === 6. INDONESIAN PROFESSIONAL QUANT NARRATIVE ===
  const narrative = buildNarrative({
    symbol: meta.symbol,
    direction,
    grade,
    archetype,
    h4Bias: h4Struct.bias,
    h1Bias: h1Struct.bias,
    m15StructEvent: m15Struct.event,
    kaufmanER,
    cvdSlope: cvd.cvdSlopeNormalized,
    cvdDivergence: cvd.divergence,
    oiRegimeLabel: oiDiagnosis.label,
    spreadBps: obMicro.spreadBps,
    m15AtrPct,
    wickNoiseRatio,
    directionalExtAtr,
    fundingRate,
    rs4h: btcStats.rs4h,
    netRR1: tradePlan.netRR1,
    gates,
    btcContext: btc.context,
  });

  return {
    symbol: meta.symbol,
    baseAsset: meta.baseAsset,
    pricePrecision: meta.pricePrecision,
    qtyPrecision: meta.quantityPrecision,
    tickSize: meta.tickSize,

    markPrice: livePrice,
    lastPrice: ticker.lastPrice,
    priceChange24hPct: ticker.priceChangePercent,
    quoteVolume24h: ticker.quoteVolume,

    fundingRate,
    nextFundingTime: premium.nextFundingTime,
    markIndexBasisBps,

    spreadBps: obMicro.spreadBps,
    bidDepthUsd: obMicro.bidDepthUsd,
    askDepthUsd: obMicro.askDepthUsd,
    orderbookImbalance: obMicro.orderbookImbalance,
    slippage10kBps: obMicro.slippage10kBps,

    m15AtrPct,
    atrExpansionRatio,
    bbWidthPctRank,
    wickNoiseRatio,
    kaufmanER,
    h1KaufmanER,
    adxM15: adxResult.adx,
    rsiM15,

    rvolM15,
    cvdSlopeNormalized: cvd.cvdSlopeNormalized,
    cvdDivergence: cvd.divergence,
    takerBuySellRatio: latestTakerRatio,

    oiChange1hPct,
    oiChange4hPct,
    oiRegime: oiDiagnosis.regime,
    oiRegimeLabel: oiDiagnosis.label,

    h4Bias: h4Struct.bias,
    h1Bias: h1Struct.bias,
    m15Bias: m15Struct.bias,
    structureEvent: m15Struct.event,
    vwapPrice: roundToTick(vwapPrice, meta.tickSize),
    vwapDistanceAtr,
    ema20Price: roundToTick(ema20Price, meta.tickSize),
    ema50Price: roundToTick(ema50Price, meta.tickSize),
    ema20DistanceAtr,

    rsVsBtc1h: btcStats.rs1h,
    rsVsBtc4h: btcStats.rs4h,
    btcCorrelation: btcStats.correlation,
    betaToBtc: btcStats.beta,

    direction,
    rawScore,
    finalScore,
    grade,
    isPrime,
    cappedByGate,

    gates,
    pillars,
    tradePlan,
    narrative,
    latestBar:
      m15.length > 0
        ? {
            openTime: m15[m15.length - 1].openTime,
            high: m15[m15.length - 1].high,
            low: m15[m15.length - 1].low,
            close: m15[m15.length - 1].close,
          }
        : undefined,
    analyzedAt: Date.now(),
  };
}

interface TradePlanArgs {
  direction: Direction;
  archetype: SetupArchetype;
  livePrice: number;
  ema20Price: number;
  ema20Series: number[];
  vwapPrice: number;
  atrM15: number;
  directionalExtAtr: number;
  tickSize: number;
  m15Closed: Candle[];
  m15Struct: ReturnType<typeof analyzeMarketStructure>;
  spreadBps: number;
  slippage10kBps: number;
  h1Bias: Direction;
  cvdSlope: number;
  oiRegime: OIRegime;
  fundingRate: number;
}

function buildMechanicalTradePlan(a: TradePlanArgs): TradePlan {
  const {
    direction,
    archetype,
    livePrice,
    ema20Price,
    ema20Series,
    vwapPrice,
    atrM15,
    directionalExtAtr,
    tickSize,
    m15Closed,
    m15Struct,
    spreadBps,
    slippage10kBps,
    h1Bias,
    cvdSlope,
    oiRegime,
    fundingRate,
  } = a;

  const lastClosedCandle = m15Closed[m15Closed.length - 1];
  const basisCandleCloseTime = lastClosedCandle
    ? lastClosedCandle.closeTime + 1
    : Math.floor(Date.now() / 900_000) * 900_000;
  const validUntilTime = basisCandleCloseTime + 900_000;

  const recentLows = m15Closed.slice(-10).map((c) => c.low);
  const recentHighs = m15Closed.slice(-10).map((c) => c.high);
  const swingLowRef = m15Struct.lastSwingLow?.price ?? Math.min(...recentLows);
  const swingHighRef = m15Struct.lastSwingHigh?.price ?? Math.max(...recentHighs);

  // Realistic Binance Futures round-trip friction:
  // Limit entry (2 bps maker) + Taker stop/TP blended (5 bps) + live spread + 35% of 10k slippage
  const roundTripCostBps = 7.0 + spreadBps + Math.min(slippage10kBps * 0.35, 8);
  const roundTripCostPct = roundTripCostBps / 100; // bps -> %

  if (direction === 'NEUTRAL' || archetype === 'NO_SETUP') {
    const estStopPct = livePrice > 0 ? ((atrM15 * 1.25) / livePrice) * 100 : 1;
    const feeDrag = estStopPct > 0 ? (roundTripCostPct / estStopPct) * 100 : 100;
    const emptyProvenance: SignalProvenance = {
      basisCandleCloseTime,
      validUntilTime,
      triggerCandleTime: null,
      barsSinceTrigger: null,
      triggerLabel: 'Belum ada pemicu terkonfirmasi',
      freshness: 'NONE',
      freshnessLabel: 'Belum Ada Sinyal',
      distanceToEntryPct: 0,
      entryReadiness: 'NO_SETUP',
      entryReadinessLabel: 'Tunggu Konfirmasi Struktur M15',
      slAnchorCandleTime: null,
    };
    return {
      direction: 'NEUTRAL',
      archetype: 'NO_SETUP',
      archetypeLabel: archetypeDisplay('NO_SETUP'),
      entryZoneLow: roundToTick(livePrice - atrM15 * 0.2, tickSize),
      entryZoneHigh: roundToTick(livePrice + atrM15 * 0.2, tickSize),
      entryIdeal: roundToTick(livePrice, tickSize),
      stopLoss: roundToTick(livePrice - atrM15 * 1.25, tickSize),
      stopDistancePct: estStopPct,
      tp1: roundToTick(livePrice + atrM15 * 2.5, tickSize),
      tp2: roundToTick(livePrice + atrM15 * 3.75, tickSize),
      grossRR1: 0,
      grossRR2: 0,
      netRR1: 0,
      netRR2: 0,
      feeDragPctOfRisk: feeDrag,
      breakEvenWinRatePct: 100,
      invalidationReason: 'Struktur M15/H1 belum selaras atau harga sedang choppy. Tidak ada keunggulan statistik.',
      executionNote: 'WAIT — Jangan paksakan entry. Tunggu BOS valid atau retest ke zona nilai VWAP/EMA20.',
      checklist: [
        { id: 'c1', text: 'Bias H1 & struktur M15 selaras searah', passedAuto: false },
        { id: 'c2', text: 'Harga tidak overextended (> 2 ATR dari EMA20)', passedAuto: Math.abs(livePrice - ema20Price) / atrM15 <= 2.0 },
        { id: 'c3', text: 'Order flow CVD & OI mendukung arah', passedAuto: false },
        { id: 'c4', text: 'Net R:R setelah fee minimal 1:1.7', passedAuto: false },
      ],
      provenance: emptyProvenance,
    };
  }

  let entryIdeal = livePrice;
  let entryZoneLow = livePrice;
  let entryZoneHigh = livePrice;
  let stopLoss = livePrice;
  let invalidationReason = '';
  let executionNote = '';
  let slAnchorCandleTime: number | null = null;

  // Mathematically guarantee minStopDist < maxStopDist even on extreme-ATR coins
  const minStopDist = Math.max(livePrice * 0.004, Math.min(atrM15 * 0.85, livePrice * 0.022));
  const maxStopDist = Math.max(minStopDist * 1.15, Math.min(livePrice * 0.032, atrM15 * 2.35));

  const last6Candles = m15Closed.slice(-6);

  if (direction === 'LONG') {
    // Anchor limit entry toward value zone (blend of live price, EMA20, VWAP, or broken swing)
    const valueAnchor = Math.max(Math.min(ema20Price, livePrice), Math.min(vwapPrice, livePrice));
    const idealPullback =
      livePrice > valueAnchor + atrM15 * 0.45
        ? Math.max(valueAnchor + atrM15 * 0.15, livePrice - atrM15 * 0.45)
        : livePrice - atrM15 * 0.1;

    entryIdeal = roundToTick(Math.max(tickSize * 4, idealPullback), tickSize);
    const rawLow = roundToTick(Math.max(tickSize * 3, entryIdeal - atrM15 * 0.22), tickSize);
    const rawHigh = roundToTick(Math.max(entryIdeal, Math.min(livePrice + atrM15 * 0.05, entryIdeal + atrM15 * 0.22)), tickSize);
    entryZoneLow = Math.min(rawLow, entryIdeal);
    entryZoneHigh = Math.max(rawHigh, entryIdeal);

    const lowestRecentCandle = last6Candles.reduce((best, c) => (c.low < best.low ? c : best), last6Candles[0]);
    const useSwingLow = Boolean(m15Struct.lastSwingLow && m15Struct.lastSwingLow.price <= lowestRecentCandle.low);
    const structuralLow = useSwingLow ? m15Struct.lastSwingLow!.price : lowestRecentCandle.low;
    slAnchorCandleTime = useSwingLow ? m15Struct.lastSwingLow!.time : lowestRecentCandle.openTime;

    let rawStop = structuralLow - atrM15 * 0.25;
    const dist = entryIdeal - rawStop;
    if (dist < minStopDist) rawStop = entryIdeal - minStopDist;
    else if (dist > maxStopDist) rawStop = entryIdeal - maxStopDist;

    stopLoss = roundToTick(Math.max(tickSize, Math.min(rawStop, entryZoneLow - tickSize)), tickSize);
    invalidationReason = `Close M15 di bawah struktur low ${stopLoss} membatalkan tesis bullish (struktur HL rusak).`;
    executionNote =
      livePrice > entryZoneHigh
        ? `Pasang Limit Buy bertahap di zona ${entryZoneLow} – ${entryZoneHigh}. JANGAN market-buy mengejar candle!`
        : `Harga berada di zona nilai. Entry Limit di ${entryIdeal} dengan OCO SL/TP langsung aktif.`;
  } else {
    const valueAnchor = Math.min(Math.max(ema20Price, livePrice), Math.max(vwapPrice, livePrice));
    const idealPullback =
      livePrice < valueAnchor - atrM15 * 0.45
        ? Math.min(valueAnchor - atrM15 * 0.15, livePrice + atrM15 * 0.45)
        : livePrice + atrM15 * 0.1;

    entryIdeal = roundToTick(Math.max(tickSize * 4, idealPullback), tickSize);
    const rawLow = roundToTick(Math.min(entryIdeal, Math.max(livePrice - atrM15 * 0.05, entryIdeal - atrM15 * 0.22)), tickSize);
    const rawHigh = roundToTick(entryIdeal + atrM15 * 0.22, tickSize);
    entryZoneLow = Math.min(rawLow, entryIdeal);
    entryZoneHigh = Math.max(rawHigh, entryIdeal);

    const highestRecentCandle = last6Candles.reduce((best, c) => (c.high > best.high ? c : best), last6Candles[0]);
    const useSwingHigh = Boolean(m15Struct.lastSwingHigh && m15Struct.lastSwingHigh.price >= highestRecentCandle.high);
    const structuralHigh = useSwingHigh ? m15Struct.lastSwingHigh!.price : highestRecentCandle.high;
    slAnchorCandleTime = useSwingHigh ? m15Struct.lastSwingHigh!.time : highestRecentCandle.openTime;

    let rawStop = structuralHigh + atrM15 * 0.25;
    const dist = rawStop - entryIdeal;
    if (dist < minStopDist) rawStop = entryIdeal + minStopDist;
    else if (dist > maxStopDist) rawStop = entryIdeal + maxStopDist;

    stopLoss = roundToTick(Math.max(rawStop, entryZoneHigh + tickSize), tickSize);
    invalidationReason = `Close M15 di atas struktur high ${stopLoss} membatalkan tesis bearish (struktur LH rusak).`;
    executionNote =
      livePrice < entryZoneLow
        ? `Pasang Limit Sell di zona retest ${entryZoneLow} – ${entryZoneHigh}. JANGAN market-sell di dasar candle!`
        : `Harga berada di zona supply/nilai. Entry Limit di ${entryIdeal} dengan OCO SL/TP langsung aktif.`;
  }

  // Detect exact trigger candle timestamp & signal freshness (zero guessing)
  const nClosed = m15Closed.length;
  let triggerIdx: number | null = null;
  let triggerLabel = 'Tren Struktur M15';

  const recentStart = Math.max(0, nClosed - 6);
  if (direction === 'LONG') {
    if (m15Struct.sweptLow && m15Struct.lastSwingLow) {
      for (let i = nClosed - 1; i >= recentStart; i--) {
        if (m15Closed[i].low < m15Struct.lastSwingLow.price && m15Closed[i].close > m15Struct.lastSwingLow.price) {
          triggerIdx = i;
          triggerLabel = 'Liquidity Sweep Low';
          break;
        }
      }
    }
    if (triggerIdx === null && m15Struct.brokeUp && m15Struct.lastSwingHigh) {
      for (let i = recentStart; i < nClosed; i++) {
        if (m15Closed[i].close > m15Struct.lastSwingHigh.price) {
          triggerIdx = i;
          triggerLabel = 'BOS Bullish M15';
          break;
        }
      }
    }
    if (triggerIdx === null) {
      const scanStart = Math.max(1, nClosed - 24);
      for (let i = nClosed - 1; i >= scanStart; i--) {
        if (m15Closed[i].close > (ema20Series[i] ?? 0) && m15Closed[i - 1].close <= (ema20Series[i - 1] ?? 0)) {
          triggerIdx = i;
          triggerLabel = 'Cross EMA20 Naik';
          break;
        }
      }
    }
    if (triggerIdx === null && m15Struct.lastSwingLow) {
      triggerIdx = m15Struct.lastSwingLow.index;
      triggerLabel = 'Pivot Swing Low';
    }
  } else {
    if (m15Struct.sweptHigh && m15Struct.lastSwingHigh) {
      for (let i = nClosed - 1; i >= recentStart; i--) {
        if (m15Closed[i].high > m15Struct.lastSwingHigh.price && m15Closed[i].close < m15Struct.lastSwingHigh.price) {
          triggerIdx = i;
          triggerLabel = 'Liquidity Sweep High';
          break;
        }
      }
    }
    if (triggerIdx === null && m15Struct.brokeDown && m15Struct.lastSwingLow) {
      for (let i = recentStart; i < nClosed; i++) {
        if (m15Closed[i].close < m15Struct.lastSwingLow.price) {
          triggerIdx = i;
          triggerLabel = 'BOS Bearish M15';
          break;
        }
      }
    }
    if (triggerIdx === null) {
      const scanStart = Math.max(1, nClosed - 24);
      for (let i = nClosed - 1; i >= scanStart; i--) {
        if (m15Closed[i].close < (ema20Series[i] ?? 0) && m15Closed[i - 1].close >= (ema20Series[i - 1] ?? 0)) {
          triggerIdx = i;
          triggerLabel = 'Cross EMA20 Turun';
          break;
        }
      }
    }
    if (triggerIdx === null && m15Struct.lastSwingHigh) {
      triggerIdx = m15Struct.lastSwingHigh.index;
      triggerLabel = 'Pivot Swing High';
    }
  }

  const triggerCandleTime = triggerIdx !== null && m15Closed[triggerIdx] ? m15Closed[triggerIdx].openTime : null;
  const barsSinceTrigger = triggerIdx !== null ? Math.max(1, nClosed - triggerIdx) : null;

  let freshness: SignalFreshness = 'CONTINUATION';
  let freshnessLabel = 'PULLBACK · Lanjutan Tren';
  if (barsSinceTrigger !== null && barsSinceTrigger <= 3) {
    freshness = 'FRESH';
    freshnessLabel = 'FRESH · Baru Terbentuk';
  } else if (barsSinceTrigger !== null && barsSinceTrigger > 8) {
    freshness = 'LATE';
    freshnessLabel = 'LATE · Tren Sudah Panjang';
  }

  const distanceToEntryPct = livePrice > 0 ? ((entryIdeal - livePrice) / livePrice) * 100 : 0;
  let entryReadiness: EntryReadiness = 'IN_ZONE';
  let entryReadinessLabel = 'Di Dalam Zona Limit Entry';

  if (livePrice >= entryZoneLow && livePrice <= entryZoneHigh) {
    entryReadiness = 'IN_ZONE';
    entryReadinessLabel = 'Harga di Zona Limit Entry';
  } else if (directionalExtAtr > 2.0) {
    entryReadiness = 'OVEREXTENDED';
    entryReadinessLabel = 'Overextended — Jangan Kejar';
  } else if (
    (direction === 'LONG' && livePrice > entryZoneHigh) ||
    (direction === 'SHORT' && livePrice < entryZoneLow)
  ) {
    entryReadiness = 'WAIT_PULLBACK';
    entryReadinessLabel = `Tunggu Pullback ${distanceToEntryPct >= 0 ? '+' : ''}${distanceToEntryPct.toFixed(2)}% ke Limit`;
  } else {
    entryReadiness = 'IN_ZONE';
    entryReadinessLabel = 'Di Area Nilai (Cek Konfirmasi M15)';
  }

  const provenance: SignalProvenance = {
    basisCandleCloseTime,
    validUntilTime,
    triggerCandleTime,
    barsSinceTrigger,
    triggerLabel,
    freshness,
    freshnessLabel,
    distanceToEntryPct,
    entryReadiness,
    entryReadinessLabel,
    slAnchorCandleTime,
  };

  // Preserve unused refs cleanly if swingLowRef/swingHighRef not directly referenced
  void swingLowRef;
  void swingHighRef;

  const riskAbs = Math.max(Math.abs(entryIdeal - stopLoss), tickSize * 2);
  const stopDistancePct = entryIdeal > 0 ? (riskAbs / entryIdeal) * 100 : 1;

  const grossRR1 = 2.0;
  const grossRR2 = 3.0;
  const rawTp1 =
    direction === 'LONG' ? entryIdeal + riskAbs * grossRR1 : Math.max(tickSize * 2, entryIdeal - riskAbs * grossRR1);
  const rawTp2 =
    direction === 'LONG' ? entryIdeal + riskAbs * grossRR2 : Math.max(tickSize, entryIdeal - riskAbs * grossRR2);
  const tp1 = roundToTick(rawTp1, tickSize);
  const tp2 = roundToTick(rawTp2, tickSize);

  // Fee-adjusted Net R:R: Cost increases realized loss and trims realized win
  const feeDragR = stopDistancePct > 0 ? roundTripCostPct / stopDistancePct : 0.5;
  const netRR1 = Math.max(0.1, (grossRR1 - feeDragR) / (1 + feeDragR));
  const netRR2 = Math.max(0.2, (grossRR2 - feeDragR) / (1 + feeDragR));
  const feeDragPctOfRisk = feeDragR * 100;
  const breakEvenWinRatePct = (1 / (1 + netRR1)) * 100;

  const checklist: TradeChecklistItem[] = [
    {
      id: 'htf',
      text: `Konfluensi H1 searah (${h1Bias} vs rencana ${direction})`,
      passedAuto: h1Bias === direction,
    },
    {
      id: 'orderflow',
      text: `Order flow CVD & OI mendukung (${oiRegime.replace('_', ' ')})`,
      passedAuto:
        (direction === 'LONG' && (cvdSlope > 0.1 || oiRegime === 'NEW_LONGS')) ||
        (direction === 'SHORT' && (cvdSlope < -0.1 || oiRegime === 'NEW_SHORTS')),
    },
    {
      id: 'rr',
      text: `Net R:R TP1 setelah fee >= 1:1.65 (aktual 1:${netRR1.toFixed(2)})`,
      passedAuto: netRR1 >= 1.65,
    },
    {
      id: 'funding',
      text: `Funding tidak ekstrem melawan arah (${(fundingRate * 100).toFixed(4)}%)`,
      passedAuto: direction === 'LONG' ? fundingRate < 0.0004 : fundingRate > -0.0004,
    },
    {
      id: 'discipline',
      text: 'Limit order + Stop Loss OCO terpasang sebelum meninggalkan chart (tanpa geser SL)',
      passedAuto: false,
    },
  ];

  return {
    direction,
    archetype,
    archetypeLabel: archetypeDisplay(archetype),
    entryZoneLow,
    entryZoneHigh,
    entryIdeal,
    stopLoss,
    stopDistancePct,
    tp1,
    tp2,
    grossRR1,
    grossRR2,
    netRR1,
    netRR2,
    feeDragPctOfRisk,
    breakEvenWinRatePct,
    invalidationReason,
    executionNote,
    checklist,
    provenance,
  };
}

interface GateArgs {
  direction: Direction;
  archetype: SetupArchetype;
  spreadBps: number;
  quoteVolume24h: number;
  minSideDepthUsd: number;
  slippage10kBps: number;
  m15AtrPct: number;
  feeDragPctOfRisk: number;
  directionalExtAtr: number;
  wickNoiseRatio: number;
  kaufmanER: number;
  adverseFunding: number;
  markIndexBasisBps: number;
  h1Bias: Direction;
  h4Bias: Direction;
  cvdDivergence: PairAnalysis['cvdDivergence'];
}

function evaluateQualityGates(g: GateArgs): QualityGate[] {
  const gates: QualityGate[] = [];

  // 1. Liquidity & Spread Gate
  const volM = g.quoteVolume24h / 1_000_000;
  if (g.spreadBps <= 4.0 && volM >= 25 && g.minSideDepthUsd >= 25_000 && g.slippage10kBps <= 10) {
    gates.push({
      id: 'LIQUIDITY_SPREAD',
      label: 'Likuiditas & Spread',
      status: 'PASS',
      valueText: `${g.spreadBps.toFixed(2)} bps · $${volM.toFixed(0)}M`,
      thresholdText: '≤ 4.0 bps & ≥ $25M',
      reason: 'Orderbook dalam dan spread ketat, aman untuk eksekusi scalping M15.',
    });
  } else if (g.spreadBps <= 7.5 && volM >= 12 && g.slippage10kBps <= 18) {
    gates.push({
      id: 'LIQUIDITY_SPREAD',
      label: 'Likuiditas & Spread',
      status: 'WARN',
      valueText: `${g.spreadBps.toFixed(2)} bps · $${volM.toFixed(0)}M`,
      thresholdText: '≤ 4.0 bps & ≥ $25M',
      reason: 'Likuiditas cukup namun wajib pakai Limit Order agar tidak terkena slippage.',
    });
  } else {
    gates.push({
      id: 'LIQUIDITY_SPREAD',
      label: 'Likuiditas & Spread',
      status: 'FAIL',
      valueText: `${g.spreadBps.toFixed(2)} bps · Slip ${g.slippage10kBps.toFixed(1)} bps`,
      thresholdText: '≤ 7.5 bps & Slip ≤ 18 bps',
      reason: 'Book tipis atau spread terlalu lebar — risiko slippage merusak ekspektasi scalping.',
    });
  }

  // 2. Fee Efficiency & Goldilocks Volatility Gate
  if (g.m15AtrPct >= 0.3 && g.m15AtrPct <= 2.5 && g.feeDragPctOfRisk <= 16) {
    gates.push({
      id: 'FEE_EFFICIENCY',
      label: 'Volatilitas & Fee Edge',
      status: 'PASS',
      valueText: `ATR ${g.m15AtrPct.toFixed(2)}% · Drag ${g.feeDragPctOfRisk.toFixed(1)}%`,
      thresholdText: 'ATR 0.3–2.5% · Drag ≤ 16%',
      reason: 'Rentang gerak M15 ideal; biaya fee + spread tidak menggerus R:R secara signifikan.',
    });
  } else if (g.m15AtrPct >= 0.22 && g.m15AtrPct <= 3.2 && g.feeDragPctOfRisk <= 24) {
    gates.push({
      id: 'FEE_EFFICIENCY',
      label: 'Volatilitas & Fee Edge',
      status: 'WARN',
      valueText: `ATR ${g.m15AtrPct.toFixed(2)}% · Drag ${g.feeDragPctOfRisk.toFixed(1)}%`,
      thresholdText: 'ATR 0.3–2.5% · Drag ≤ 16%',
      reason: 'Biaya transaksi agak berat atau volatilitas mulai tinggi — gunakan Maker Limit.',
    });
  } else {
    gates.push({
      id: 'FEE_EFFICIENCY',
      label: 'Volatilitas & Fee Edge',
      status: 'FAIL',
      valueText: `ATR ${g.m15AtrPct.toFixed(2)}% · Drag ${g.feeDragPctOfRisk.toFixed(1)}%`,
      thresholdText: 'ATR 0.22–3.2% · Drag ≤ 24%',
      reason:
        g.m15AtrPct < 0.22
          ? 'Market terlalu mati — fee Binance akan memakan profit scalping.'
          : 'Volatilitas ekstrem / fee drag terlalu besar untuk scalping terukur.',
    });
  }

  // 3. Anti-Chase Extension Gate
  if (g.directionalExtAtr <= 1.65) {
    gates.push({
      id: 'ANTI_CHASE',
      label: 'Anti-Chase / Jarak Nilai',
      status: 'PASS',
      valueText: `${g.directionalExtAtr >= 0 ? '+' : ''}${g.directionalExtAtr.toFixed(2)} ATR`,
      thresholdText: '≤ +1.65 ATR dari EMA20',
      reason: 'Harga dekat zona nilai; R:R optimal tanpa mengejar candle panjang.',
    });
  } else if (g.directionalExtAtr <= 2.35) {
    gates.push({
      id: 'ANTI_CHASE',
      label: 'Anti-Chase / Jarak Nilai',
      status: 'WARN',
      valueText: `+${g.directionalExtAtr.toFixed(2)} ATR`,
      thresholdText: '≤ +1.65 ATR dari EMA20',
      reason: 'Harga mulai jauh dari EMA20 — wajib tunggu pullback ke Limit Zone.',
    });
  } else {
    gates.push({
      id: 'ANTI_CHASE',
      label: 'Anti-Chase / Jarak Nilai',
      status: 'FAIL',
      valueText: `+${g.directionalExtAtr.toFixed(2)} ATR`,
      thresholdText: '≤ +2.35 ATR dari EMA20',
      reason: 'Overextended parah! Masuk sekarang = mengejar puncak/dasar dengan risiko snapback tinggi.',
    });
  }

  // 4. Wick Cleanliness / Stop-Hunt Gate (calibrated for Binance Futures M15 distributions)
  if (g.wickNoiseRatio <= 0.6 && g.kaufmanER >= 0.18) {
    gates.push({
      id: 'WICK_CLEANLINESS',
      label: 'Kebersihan Candle (Anti Stop-Hunt)',
      status: 'PASS',
      valueText: `Wick ${(g.wickNoiseRatio * 100).toFixed(0)}% · ER ${g.kaufmanER.toFixed(2)}`,
      thresholdText: 'Wick ≤ 60% & ER ≥ 0.18',
      reason: 'Body candle tegas dan cukup bersih, risiko sapuan stop-loss acak relatif terkendali.',
    });
  } else if (g.wickNoiseRatio <= 0.72 && g.kaufmanER >= 0.1) {
    gates.push({
      id: 'WICK_CLEANLINESS',
      label: 'Kebersihan Candle (Anti Stop-Hunt)',
      status: 'WARN',
      valueText: `Wick ${(g.wickNoiseRatio * 100).toFixed(0)}% · ER ${g.kaufmanER.toFixed(2)}`,
      thresholdText: 'Wick ≤ 60% & ER ≥ 0.18',
      reason: 'Sumbu candle agak panjang atau efisiensi tren sedang — gunakan Limit Order & beri buffer SL.',
    });
  } else {
    gates.push({
      id: 'WICK_CLEANLINESS',
      label: 'Kebersihan Candle (Anti Stop-Hunt)',
      status: 'FAIL',
      valueText: `Wick ${(g.wickNoiseRatio * 100).toFixed(0)}% · ER ${g.kaufmanER.toFixed(2)}`,
      thresholdText: 'Wick ≤ 72% & ER ≥ 0.10',
      reason: 'Market sangat choppy / penuh sumbu stop-hunt. Tidak layak untuk scalping presisi.',
    });
  }

  // 5. Funding & Positioning Safety Gate
  const fundingBps = g.adverseFunding * 10_000;
  const fmtSigned = (v: number, dec = 2) => `${v >= 0 ? '+' : ''}${v.toFixed(dec)}`;
  const basisAbs = Math.abs(g.markIndexBasisBps);

  if (fundingBps <= 3.5 && basisAbs <= 18) {
    gates.push({
      id: 'FUNDING_SAFETY',
      label: 'Keamanan Funding & Basis',
      status: 'PASS',
      valueText: `${fmtSigned(fundingBps)} bps`,
      thresholdText: 'Adverse ≤ +3.5 bps · |Basis| ≤ 18',
      reason: 'Positioning derivatif sehat, tidak terjebak kerumunan funding atau dislokasi basis ekstrem.',
    });
  } else if (fundingBps <= 7.0 && basisAbs <= 30) {
    const basisDriven = fundingBps <= 3.5 && basisAbs > 18;
    gates.push({
      id: 'FUNDING_SAFETY',
      label: 'Keamanan Funding & Basis',
      status: 'WARN',
      valueText: `${fmtSigned(fundingBps)} bps · Basis ${fmtSigned(g.markIndexBasisBps, 0)} bps`,
      thresholdText: 'Adverse ≤ +3.5 bps · |Basis| ≤ 18',
      reason: basisDriven
        ? 'Selisih harga Mark–Index cukup lebar — waspadai volatilitas arb atau snapback cepat.'
        : 'Funding mulai padat searah posisi — waspadai flush mendadak menjelang jam funding.',
    });
  } else {
    const basisDriven = fundingBps <= 7.0 && basisAbs > 30;
    gates.push({
      id: 'FUNDING_SAFETY',
      label: 'Keamanan Funding & Basis',
      status: 'FAIL',
      valueText: `${fmtSigned(fundingBps)} bps · Basis ${fmtSigned(g.markIndexBasisBps, 0)} bps`,
      thresholdText: 'Adverse ≤ +7.0 bps · |Basis| ≤ 30',
      reason: basisDriven
        ? 'Dislokasi Mark–Index Basis ekstrem! Harga futures menyimpang jauh dari indeks spot.'
        : 'Crowded trade ekstrem! Risiko long/short squeeze sangat tinggi.',
    });
  }

  // 6. HTF Confluence Gate
  const counterConfirmed =
    (g.direction === 'LONG' && g.cvdDivergence === 'BULLISH_ABSORPTION') ||
    (g.direction === 'SHORT' && g.cvdDivergence === 'BEARISH_DISTRIBUTION');

  if (g.direction !== 'NEUTRAL' && g.h1Bias === g.direction && g.h4Bias !== (g.direction === 'LONG' ? 'SHORT' : 'LONG')) {
    gates.push({
      id: 'HTF_CONFLUENCE',
      label: 'Konfluensi Higher Timeframe',
      status: 'PASS',
      valueText: `H4 ${g.h4Bias} · H1 ${g.h1Bias}`,
      thresholdText: 'H1 searah & H4 tidak lawan',
      reason: 'Arus besar H1 & H4 mendukung setup M15 secara penuh.',
    });
  } else if (
    g.direction !== 'NEUTRAL' &&
    (g.h1Bias === g.direction || g.h1Bias === 'NEUTRAL' || counterConfirmed)
  ) {
    gates.push({
      id: 'HTF_CONFLUENCE',
      label: 'Konfluensi Higher Timeframe',
      status: 'WARN',
      valueText: `H4 ${g.h4Bias} · H1 ${g.h1Bias}`,
      thresholdText: 'H1 searah penuh',
      reason: 'Konfluensi parsial / counter-trend terkonfirmasi — targetkan TP1 lebih disiplin.',
    });
  } else {
    gates.push({
      id: 'HTF_CONFLUENCE',
      label: 'Konfluensi Higher Timeframe',
      status: 'FAIL',
      valueText: `H4 ${g.h4Bias} · H1 ${g.h1Bias}`,
      thresholdText: 'Setup jelas & tidak melawan H4+H1',
      reason:
        g.direction === 'NEUTRAL'
          ? 'Belum ada arah dominan yang layak ditradingkan.'
          : 'Melawan tren H4 dan H1 tanpa konfirmasi absorpsi order flow yang kuat.',
    });
  }

  return gates;
}

interface NarrativeArgs {
  symbol: string;
  direction: Direction;
  grade: Grade;
  archetype: SetupArchetype;
  h4Bias: Direction;
  h1Bias: Direction;
  m15StructEvent: string;
  kaufmanER: number;
  cvdSlope: number;
  cvdDivergence: PairAnalysis['cvdDivergence'];
  oiRegimeLabel: string;
  spreadBps: number;
  m15AtrPct: number;
  wickNoiseRatio: number;
  directionalExtAtr: number;
  fundingRate: number;
  rs4h: number;
  netRR1: number;
  gates: QualityGate[];
  btcContext: BtcContext;
}

function buildNarrative(n: NarrativeArgs): PairNarrative {
  const strengths: string[] = [];
  const risks: string[] = [];

  if (n.direction !== 'NEUTRAL' && n.h1Bias === n.direction) {
    strengths.push(`Struktur H1 (${n.h1Bias}) selaras penuh dengan momentum M15 (${n.m15StructEvent}).`);
  }
  if (n.kaufmanER >= 0.32) {
    strengths.push(`Pergerakan harga bersih dengan Kaufman Efficiency Ratio ${n.kaufmanER.toFixed(2)} (minim whipsaw).`);
  }
  if (
    (n.direction === 'LONG' && n.cvdSlope > 0.35) ||
    (n.direction === 'SHORT' && n.cvdSlope < -0.35)
  ) {
    strengths.push(`Order flow real M15 (CVD slope ${n.cvdSlope >= 0 ? '+' : ''}${n.cvdSlope.toFixed(2)}σ) mengonfirmasi agresivitas taker searah posisi.`);
  }
  if (n.cvdDivergence === 'BULLISH_ABSORPTION' && n.direction === 'LONG') {
    strengths.push('Terdeteksi Bullish CVD Absorption: pembeli pasif menyerap tekanan jual di area low.');
  } else if (n.cvdDivergence === 'BEARISH_DISTRIBUTION' && n.direction === 'SHORT') {
    strengths.push('Terdeteksi Bearish CVD Distribution: penjual pasif menahan kenaikan di area high.');
  }
  if (n.spreadBps <= 3.0) {
    strengths.push(`Eksekusi sangat efisien: spread ketat ${n.spreadBps.toFixed(2)} bps dengan ATR M15 ${n.m15AtrPct.toFixed(2)}%.`);
  }
  if (
    (n.direction === 'LONG' && n.rs4h > 0.6) ||
    (n.direction === 'SHORT' && n.rs4h < -0.6)
  ) {
    strengths.push(`Relative Strength unggul terhadap BTC (${n.rs4h >= 0 ? '+' : ''}${n.rs4h.toFixed(2)}% dalam 4 jam).`);
  }
  if (strengths.length === 0) {
    strengths.push(`Likuiditas mencukupi dengan ATR M15 ${n.m15AtrPct.toFixed(2)}% dan rezim OI: ${n.oiRegimeLabel}.`);
  }

  for (const gate of n.gates) {
    if (gate.status === 'FAIL' || gate.status === 'WARN') {
      risks.push(`[${gate.status}] ${gate.label}: ${gate.reason}`);
    }
  }
  if (n.btcContext.warning && n.symbol !== 'BTCUSDT') {
    risks.push(`Konteks BTC: ${n.btcContext.warning}`);
  }
  if (risks.length === 0) {
    risks.push('Seluruh 6 gerbang kualitas kuantitatif lulus. Risiko utama tinggal kedisiplinan mengeksekusi Limit Order & menjaga Stop Loss.');
  }

  let headline = `${n.symbol} — Setup ${n.direction} Grade ${n.grade} (${archetypeDisplay(n.archetype)})`;
  let summary = '';

  if (n.direction === 'NEUTRAL' || n.grade === 'AVOID') {
    headline = `${n.symbol} — Belum Layak Scalping M15 (Grade ${n.grade})`;
    summary = `Mesin kuantitatif menilai ${n.symbol} belum memiliki keunggulan statistik saat ini. Struktur H4/H1 (${n.h4Bias}/${n.h1Bias}) atau kualitas eksekusi tidak memenuhi syarat disiplin; lebih bijak menunggu konfirmasi baru daripada memaksakan posisi.`;
  } else {
    summary = `${n.symbol} menunjukkan peluang ${n.direction} berbasis ${archetypeDisplay(n.archetype)} dengan rezim derivatif "${n.oiRegimeLabel}". Setelah memperhitungkan estimasi fee Binance Futures & spread (${n.spreadBps.toFixed(2)} bps), proyeksi Net R:R menuju TP1 berada di 1:${n.netRR1.toFixed(2)}.`;
  }

  return {
    headline,
    summary,
    strengths: strengths.slice(0, 4),
    risks: risks.slice(0, 4),
  };
}
