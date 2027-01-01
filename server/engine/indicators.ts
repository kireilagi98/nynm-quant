import type { Candle, Direction } from '../../shared/types.js';
import type { DepthSnapshot } from '../../shared/binanceClient.js';

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function roundToTick(price: number, tickSize: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(tickSize) || tickSize <= 0) return price;
  const decimals = Math.max(0, Math.round(-Math.log10(tickSize)));
  const stepped = Math.round(price / tickSize) * tickSize;
  return Number(stepped.toFixed(Math.min(8, decimals)));
}

export function calcEMA(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = new Array(values.length);
  let ema = values[0];
  out[0] = ema;
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function calcSMA(values: number[], period: number): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    const denom = Math.min(i + 1, period);
    out.push(sum / denom);
  }
  return out;
}

export function calcWilderATR(candles: Candle[], period = 14): number[] {
  if (candles.length === 0) return [];
  const trs: number[] = new Array(candles.length);
  trs[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    trs[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose),
    );
  }

  const atr: number[] = new Array(candles.length);
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    if (i < period) {
      sum += trs[i];
      atr[i] = sum / (i + 1);
    } else {
      atr[i] = (atr[i - 1] * (period - 1) + trs[i]) / period;
    }
  }
  return atr;
}

export function calcRSI(closes: number[], period = 14): number {
  if (closes.length < period + 2) return 50;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export interface AdxResult {
  adx: number;
  plusDI: number;
  minusDI: number;
}

export function calcADX(candles: Candle[], period = 14): AdxResult {
  if (candles.length < period * 2 + 2) {
    return { adx: 18, plusDI: 20, minusDI: 20 };
  }

  const trs: number[] = [];
  const plusDMs: number[] = [];
  const minusDMs: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDMs.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDMs.push(downMove > upMove && downMove > 0 ? downMove : 0);

    const prevClose = candles[i - 1].close;
    trs.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - prevClose),
        Math.abs(candles[i].low - prevClose),
      ),
    );
  }

  let smoothTR = trs.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlusDM = plusDMs.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinusDM = minusDMs.slice(0, period).reduce((a, b) => a + b, 0);

  const dxs: number[] = [];
  let lastPlusDI = 0;
  let lastMinusDI = 0;

  for (let i = period; i < trs.length; i++) {
    smoothTR = smoothTR - smoothTR / period + trs[i];
    smoothPlusDM = smoothPlusDM - smoothPlusDM / period + plusDMs[i];
    smoothMinusDM = smoothMinusDM - smoothMinusDM / period + minusDMs[i];

    const plusDI = smoothTR > 0 ? (100 * smoothPlusDM) / smoothTR : 0;
    const minusDI = smoothTR > 0 ? (100 * smoothMinusDM) / smoothTR : 0;
    lastPlusDI = plusDI;
    lastMinusDI = minusDI;

    const denom = plusDI + minusDI;
    const dx = denom > 0 ? (100 * Math.abs(plusDI - minusDI)) / denom : 0;
    dxs.push(dx);
  }

  if (dxs.length < period) {
    const avgDx = dxs.length > 0 ? dxs.reduce((a, b) => a + b, 0) / dxs.length : 18;
    return { adx: avgDx, plusDI: lastPlusDI, minusDI: lastMinusDI };
  }

  let adx = dxs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxs.length; i++) {
    adx = (adx * (period - 1) + dxs[i]) / period;
  }

  return { adx, plusDI: lastPlusDI, minusDI: lastMinusDI };
}

/**
 * Kaufman Efficiency Ratio: |Net Move| / Sum(|Bar-to-Bar Moves|)
 * 1.0 = perfectly smooth directional move, 0.0 = pure whipsaw noise.
 */
export function calcKaufmanER(closes: number[], period = 14): number {
  if (closes.length <= period) return 0.3;
  const end = closes.length - 1;
  const start = end - period;
  const netMove = Math.abs(closes[end] - closes[start]);
  let pathLength = 0;
  for (let i = start + 1; i <= end; i++) {
    pathLength += Math.abs(closes[i] - closes[i - 1]);
  }
  if (pathLength === 0) return 0;
  return clamp(netMove / pathLength, 0, 1);
}

/**
 * Bollinger Band Width (20, 2) percentile rank over available history (0-100).
 * Low rank (<= 20) indicates volatility compression / squeeze.
 */
export function calcBBWidthPercentile(closes: number[], period = 20, lookback = 80): number {
  if (closes.length < period + 10) return 50;
  const widths: number[] = [];

  for (let i = period - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    const mean = sum / period;
    let varSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = closes[j] - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / period);
    const width = mean > 0 ? (4 * std) / mean : 0;
    widths.push(width);
  }

  const window = widths.slice(-lookback);
  const current = window[window.length - 1];
  const below = window.filter((w) => w <= current).length;
  return (below / window.length) * 100;
}

/**
 * Session-anchored VWAP (UTC 00:00 daily anchor) with standard deviation bands.
 */
export interface VwapPoint {
  time: number;
  vwap: number;
  upper1: number;
  lower1: number;
  stdDev: number;
}

export function calcSessionVWAP(candles: Candle[]): VwapPoint[] {
  const out: VwapPoint[] = [];
  let currentDay = -1;
  let cumPV = 0;
  let cumV = 0;
  let cumPV2 = 0;

  for (const c of candles) {
    const day = Math.floor(c.openTime / 86_400_000);
    if (day !== currentDay) {
      currentDay = day;
      cumPV = 0;
      cumV = 0;
      cumPV2 = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(c.volume, 1e-9);
    cumPV += typical * vol;
    cumV += vol;
    cumPV2 += typical * typical * vol;

    const vwap = cumPV / cumV;
    const variance = Math.max(0, cumPV2 / cumV - vwap * vwap);
    const stdDev = Math.sqrt(variance);
    out.push({
      time: Math.floor(c.openTime / 1000),
      vwap,
      upper1: vwap + stdDev,
      lower1: vwap - stdDev,
      stdDev,
    });
  }

  return out;
}

/**
 * Confirmed Swing Pivots (zero repaint: requires `right` closed candles after pivot).
 */
export interface SwingPoint {
  index: number;
  price: number;
  time: number;
  type: 'HIGH' | 'LOW';
}

export function detectSwingPivots(candles: Candle[], left = 3, right = 3): SwingPoint[] {
  const pivots: SwingPoint[] = [];
  if (candles.length < left + right + 1) return pivots;

  for (let i = left; i < candles.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    const hi = candles[i].high;
    const lo = candles[i].low;

    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (candles[j].high >= hi) isHigh = false;
      if (candles[j].low <= lo) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      pivots.push({ index: i, price: hi, time: candles[i].openTime, type: 'HIGH' });
    }
    if (isLow) {
      pivots.push({ index: i, price: lo, time: candles[i].openTime, type: 'LOW' });
    }
  }
  return pivots;
}

export interface StructureDiagnosis {
  bias: Direction;
  event: string;
  lastSwingHigh: SwingPoint | null;
  lastSwingLow: SwingPoint | null;
  prevSwingHigh: SwingPoint | null;
  prevSwingLow: SwingPoint | null;
  sweptHigh: boolean;
  sweptLow: boolean;
  brokeUp: boolean;
  brokeDown: boolean;
}

export function analyzeMarketStructure(candles: Candle[], left = 3, right = 3): StructureDiagnosis {
  const pivots = detectSwingPivots(candles, left, right);
  const highs = pivots.filter((p) => p.type === 'HIGH');
  const lows = pivots.filter((p) => p.type === 'LOW');

  const lastSwingHigh = highs.length >= 1 ? highs[highs.length - 1] : null;
  const prevSwingHigh = highs.length >= 2 ? highs[highs.length - 2] : null;
  const lastSwingLow = lows.length >= 1 ? lows[lows.length - 1] : null;
  const prevSwingLow = lows.length >= 2 ? lows[lows.length - 2] : null;

  const closes = candles.map((c) => c.close);
  const ema20 = calcEMA(closes, 20);
  const ema50 = calcEMA(closes, 50);
  const lastCandle = candles[candles.length - 1];
  const lastEma20 = ema20[ema20.length - 1] ?? lastCandle.close;
  const lastEma50 = ema50[ema50.length - 1] ?? lastCandle.close;
  const prevEma20 = ema20[Math.max(0, ema20.length - 6)] ?? lastEma20;
  const prevEma50 = ema50[Math.max(0, ema50.length - 10)] ?? lastEma50;

  let bullPoints = 0;
  let bearPoints = 0;

  if (lastSwingHigh && prevSwingHigh) {
    if (lastSwingHigh.price > prevSwingHigh.price) bullPoints += 1;
    else if (lastSwingHigh.price < prevSwingHigh.price) bearPoints += 1;
  }
  if (lastSwingLow && prevSwingLow) {
    if (lastSwingLow.price > prevSwingLow.price) bullPoints += 1;
    else if (lastSwingLow.price < prevSwingLow.price) bearPoints += 1;
  }
  if (lastEma20 > lastEma50 && lastCandle.close > lastEma50) bullPoints += 1;
  if (lastEma20 < lastEma50 && lastCandle.close < lastEma50) bearPoints += 1;
  if (lastEma20 > prevEma20) bullPoints += 0.5;
  if (lastEma20 < prevEma20) bearPoints += 0.5;
  if (lastEma50 > prevEma50 && lastCandle.close > lastEma20) bullPoints += 0.5;
  if (lastEma50 < prevEma50 && lastCandle.close < lastEma20) bearPoints += 0.5;

  // Check recent 6 candles for BOS / Liquidity Sweep against last confirmed swing
  const recentWindow = candles.slice(-6);
  const brokeUp = Boolean(
    lastSwingHigh && recentWindow.some((c) => c.close > lastSwingHigh.price),
  );
  const brokeDown = Boolean(
    lastSwingLow && recentWindow.some((c) => c.close < lastSwingLow.price),
  );
  const sweptHigh = Boolean(
    lastSwingHigh &&
      recentWindow.some((c) => c.high > lastSwingHigh.price && c.close < lastSwingHigh.price) &&
      !brokeUp,
  );
  const sweptLow = Boolean(
    lastSwingLow &&
      recentWindow.some((c) => c.low < lastSwingLow.price && c.close > lastSwingLow.price) &&
      !brokeDown,
  );

  let bias: Direction = 'NEUTRAL';
  if (bullPoints >= 2 && bullPoints > bearPoints + 0.5) bias = 'LONG';
  else if (bearPoints >= 2 && bearPoints > bullPoints + 0.5) bias = 'SHORT';
  else if (brokeUp && !brokeDown && lastCandle.close > lastEma20) bias = 'LONG';
  else if (brokeDown && !brokeUp && lastCandle.close < lastEma20) bias = 'SHORT';

  let event = 'Range / Konsolidasi';
  if (brokeUp && bias === 'LONG') event = 'BOS Bullish (Lanjut Tren)';
  else if (brokeUp && bias !== 'LONG') event = 'CHoCH Bullish (Reversal Awal)';
  else if (brokeDown && bias === 'SHORT') event = 'BOS Bearish (Lanjut Tren)';
  else if (brokeDown && bias !== 'SHORT') event = 'CHoCH Bearish (Reversal Awal)';
  else if (sweptLow) event = 'Liquidity Sweep Low (Rejection)';
  else if (sweptHigh) event = 'Liquidity Sweep High (Rejection)';
  else if (bias === 'LONG') event = 'Struktur HH-HL (Uptrend)';
  else if (bias === 'SHORT') event = 'Struktur LH-LL (Downtrend)';

  return {
    bias,
    event,
    lastSwingHigh,
    lastSwingLow,
    prevSwingHigh,
    prevSwingLow,
    sweptHigh,
    sweptLow,
    brokeUp,
    brokeDown,
  };
}

/**
 * Exact quote-volume delta and Cumulative Volume Delta (CVD) from Binance takerBuyQuoteVol.
 */
export interface CvdAnalysis {
  deltas: number[];
  cvdSeries: number[];
  cvdSlopeNormalized: number;
  divergence: 'BULLISH_ABSORPTION' | 'BEARISH_DISTRIBUTION' | 'ALIGNED' | 'NONE';
}

export function analyzeRealCVD(candles: Candle[]): CvdAnalysis {
  const deltas: number[] = [];
  const cvdSeries: number[] = [];
  let running = 0;

  for (const c of candles) {
    const takerSellQuote = Math.max(0, c.quoteVolume - c.takerBuyQuoteVol);
    const delta = c.takerBuyQuoteVol - takerSellQuote;
    deltas.push(delta);
    running += delta;
    cvdSeries.push(running);
  }

  const lookback = Math.min(16, candles.length);
  const recentCvd = cvdSeries.slice(-lookback);
  const avgQuoteVol =
    candles.slice(-lookback).reduce((acc, c) => acc + c.quoteVolume, 0) / Math.max(1, lookback);

  // Linear regression slope of CVD normalized by average M15 quote volume
  const n = recentCvd.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += recentCvd[i];
    sumXY += i * recentCvd[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  const rawSlope = denom > 0 ? (n * sumXY - sumX * sumY) / denom : 0;
  const cvdSlopeNormalized = avgQuoteVol > 0 ? clamp(rawSlope / (avgQuoteVol * 0.15), -3, 3) : 0;

  // Divergence check: compare first half vs second half of last 16 closed candles
  let divergence: CvdAnalysis['divergence'] = 'NONE';
  if (candles.length >= 16) {
    const half = 8;
    const w1 = candles.slice(-16, -8);
    const w2 = candles.slice(-8);
    const c1 = cvdSeries.slice(-16, -8);
    const c2 = cvdSeries.slice(-8);

    const minPrice1 = Math.min(...w1.map((c) => c.low));
    const minPrice2 = Math.min(...w2.map((c) => c.low));
    const minCvd1 = Math.min(...c1);
    const minCvd2 = Math.min(...c2);

    const maxPrice1 = Math.max(...w1.map((c) => c.high));
    const maxPrice2 = Math.max(...w2.map((c) => c.high));
    const maxCvd1 = Math.max(...c1);
    const maxCvd2 = Math.max(...c2);

    const priceChange = (w2[half - 1].close - w1[0].open) / Math.max(1e-9, w1[0].open);
    const cvdChange = c2[half - 1] - c1[0];

    if (minPrice2 < minPrice1 * 0.999 && minCvd2 > minCvd1 + avgQuoteVol * 0.25) {
      divergence = 'BULLISH_ABSORPTION';
    } else if (maxPrice2 > maxPrice1 * 1.001 && maxCvd2 < maxCvd1 - avgQuoteVol * 0.25) {
      divergence = 'BEARISH_DISTRIBUTION';
    } else if (
      (priceChange > 0.002 && cvdChange > 0) ||
      (priceChange < -0.002 && cvdChange < 0)
    ) {
      divergence = 'ALIGNED';
    }
  }

  return { deltas, cvdSeries, cvdSlopeNormalized, divergence };
}

/**
 * Average wick fraction over recent closed candles (Stop-Hunt Noise Index).
 * 0.0 = solid marubozu bodies, 1.0 = pure doji/wick noise.
 */
export function calcWickNoiseRatio(candles: Candle[], lookback = 12): number {
  const slice = candles.slice(-lookback);
  if (slice.length === 0) return 0.5;

  let total = 0;
  let valid = 0;
  for (const c of slice) {
    const range = c.high - c.low;
    if (range <= 0) continue;
    const body = Math.abs(c.close - c.open);
    const wickFrac = clamp((range - body) / range, 0, 1);
    total += wickFrac;
    valid++;
  }
  return valid > 0 ? total / valid : 0.5;
}

/**
 * Relative Volume (RVOL): average quote volume of last 3 closed candles vs 20-candle baseline.
 */
export function calcRVOL(candles: Candle[], shortWindow = 3, baseWindow = 20): number {
  if (candles.length < baseWindow + shortWindow) return 1;
  const recent = candles.slice(-shortWindow);
  const baseline = candles.slice(-(baseWindow + shortWindow), -shortWindow);
  const recentAvg = recent.reduce((s, c) => s + c.quoteVolume, 0) / shortWindow;
  const baseAvg = baseline.reduce((s, c) => s + c.quoteVolume, 0) / baseWindow;
  if (baseAvg <= 0) return 1;
  return recentAvg / baseAvg;
}

/**
 * Orderbook microstructure metrics: depth within +/-0.25%, OBI, and 10k USDT sweep slippage.
 */
export interface OrderbookMicro {
  spreadBps: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  orderbookImbalance: number;
  slippage10kBps: number;
}

export function analyzeOrderbookMicro(
  bidPrice: number,
  askPrice: number,
  depth: DepthSnapshot,
): OrderbookMicro {
  const mid = (bidPrice + askPrice) / 2;
  const spreadBps = mid > 0 ? Math.max(0, ((askPrice - bidPrice) / mid) * 10_000) : 99;

  const bandPct = 0.0025; // +/- 0.25% from mid
  let bidDepthUsd = 0;
  let askDepthUsd = 0;

  for (const [p, q] of depth.bids) {
    if (p >= mid * (1 - bandPct)) bidDepthUsd += p * q;
  }
  for (const [p, q] of depth.asks) {
    if (p <= mid * (1 + bandPct)) askDepthUsd += p * q;
  }

  // Fallback to all top-20 depth if price step is wider than 0.25%
  if (bidDepthUsd === 0) {
    bidDepthUsd = depth.bids.reduce((s, [p, q]) => s + p * q, 0);
  }
  if (askDepthUsd === 0) {
    askDepthUsd = depth.asks.reduce((s, [p, q]) => s + p * q, 0);
  }

  const totalDepth = bidDepthUsd + askDepthUsd;
  const orderbookImbalance = totalDepth > 0 ? (bidDepthUsd - askDepthUsd) / totalDepth : 0;

  // Estimate market-order slippage for a $10,000 order sweeping both sides average
  const sweepSide = (levels: [number, number][], targetUsd: number): number => {
    if (levels.length === 0 || mid <= 0) return 25;
    let remaining = targetUsd;
    let weightedSum = 0;
    let filledUsd = 0;
    for (const [p, q] of levels) {
      const levelUsd = p * q;
      const take = Math.min(remaining, levelUsd);
      weightedSum += take * p;
      filledUsd += take;
      remaining -= take;
      if (remaining <= 0) break;
    }
    if (filledUsd <= 0) return 25;
    const avgFill = weightedSum / filledUsd;
    const unFilledPenalty = remaining > 0 ? 15 : 0;
    return (Math.abs(avgFill - mid) / mid) * 10_000 + unFilledPenalty;
  };

  const buySlip = sweepSide(depth.asks, 10_000);
  const sellSlip = sweepSide(depth.bids, 10_000);
  const slippage10kBps = (buySlip + sellSlip) / 2;

  return {
    spreadBps,
    bidDepthUsd,
    askDepthUsd,
    orderbookImbalance,
    slippage10kBps,
  };
}

/**
 * Rolling Pearson correlation & beta against BTC M15 log returns.
 */
export function calcBtcStats(
  pairCloses: number[],
  btcCloses: number[],
  lookback = 32,
): { correlation: number; beta: number; rs1h: number; rs4h: number } {
  const n = Math.min(pairCloses.length, btcCloses.length);
  if (n < 18) {
    return { correlation: 0.5, beta: 1, rs1h: 0, rs4h: 0 };
  }

  const pSlice = pairCloses.slice(-n);
  const bSlice = btcCloses.slice(-n);

  const rs1h =
    ((pSlice[n - 1] / pSlice[n - 5] - 1) - (bSlice[n - 1] / bSlice[n - 5] - 1)) * 100;
  const rs4h =
    ((pSlice[n - 1] / pSlice[n - 17] - 1) - (bSlice[n - 1] / bSlice[n - 17] - 1)) * 100;

  const w = Math.min(lookback, n - 1);
  const pRet: number[] = [];
  const bRet: number[] = [];
  for (let i = n - w; i < n; i++) {
    pRet.push(Math.log(Math.max(1e-9, pSlice[i] / pSlice[i - 1])));
    bRet.push(Math.log(Math.max(1e-9, bSlice[i] / bSlice[i - 1])));
  }

  const meanP = pRet.reduce((a, b) => a + b, 0) / pRet.length;
  const meanB = bRet.reduce((a, b) => a + b, 0) / bRet.length;

  let cov = 0;
  let varP = 0;
  let varB = 0;
  for (let i = 0; i < pRet.length; i++) {
    const dp = pRet[i] - meanP;
    const db = bRet[i] - meanB;
    cov += dp * db;
    varP += dp * dp;
    varB += db * db;
  }

  const correlation = varP > 0 && varB > 0 ? clamp(cov / Math.sqrt(varP * varB), -1, 1) : 0;
  const beta = varB > 0 ? clamp(cov / varB, -3, 5) : 1;

  return { correlation, beta, rs1h, rs4h };
}
