import type {
  KeyLevelLine,
  MarketBreadth,
  PairAnalysis,
  PairDetailChartResponse,
  ScanParams,
  ScanResponse,
} from '../shared/types.js';
import {
  getAllBookTickers,
  getAllPremiumIndex,
  getAllTickers24h,
  getKlines,
  getLastUsedWeight1m,
  getOpenInterestHist,
  getOrderbookDepth,
  getPerpetualSymbolsMeta,
  getTakerLongShortRatio,
  mapWithConcurrency,
} from './binance.js';
import { analyzePair, buildBtcBenchmark, type BtcBenchmarkData } from './engine/analyzer.js';
import {
  analyzeMarketStructure,
  analyzeRealCVD,
  calcEMA,
  calcSessionVWAP,
  roundToTick,
} from './engine/indicators.js';

interface CachedScan {
  key: string;
  response: ScanResponse;
  expiresAt: number;
}

export class SymbolNotFoundError extends Error {
  constructor(symbol: string) {
    super(`Simbol Binance Futures USD-M "${symbol}" tidak ditemukan atau tidak aktif.`);
    this.name = 'SymbolNotFoundError';
  }
}

const SCAN_CACHE_TTL_MS = 25_000;
let cachedScan: CachedScan | null = null;
let inFlightScan: { key: string; promise: Promise<ScanResponse> } | null = null;

export async function runMarketScan(params: ScanParams): Promise<ScanResponse> {
  const limit = Math.max(10, Math.min(45, Math.round(params.limit || 25)));
  const minVolumeM = Math.max(5, Math.min(500, Number(params.minVolumeM || 20)));
  const cacheKey = `${limit}:${minVolumeM}`;

  if (!params.forceRefresh && cachedScan && cachedScan.key === cacheKey && Date.now() < cachedScan.expiresAt) {
    return cachedScan.response;
  }

  if (inFlightScan && inFlightScan.key === cacheKey) {
    return inFlightScan.promise;
  }

  const job = executeScan(limit, minVolumeM);
  inFlightScan = { key: cacheKey, promise: job };

  try {
    const response = await job;
    cachedScan = {
      key: cacheKey,
      response,
      expiresAt: Date.now() + SCAN_CACHE_TTL_MS,
    };
    return response;
  } finally {
    if (inFlightScan?.key === cacheKey) {
      inFlightScan = null;
    }
  }
}

async function executeScan(limit: number, minVolumeM: number): Promise<ScanResponse> {
  const startedAt = Date.now();

  // Step 1: Fetch lightweight universe snapshots in parallel (4 requests total)
  const [metaMap, tickersMap, premiumMap, bookMap] = await Promise.all([
    getPerpetualSymbolsMeta(),
    getAllTickers24h(),
    getAllPremiumIndex(),
    getAllBookTickers(),
  ]);

  // Build liquid candidate universe sorted by 24h Quote Volume
  const minQuoteVol = minVolumeM * 1_000_000;
  const candidates: string[] = [];

  const eligible = Array.from(metaMap.values())
    .map((meta) => {
      const t = tickersMap.get(meta.symbol);
      const p = premiumMap.get(meta.symbol);
      const b = bookMap.get(meta.symbol);
      if (!t || !p || !b) return null;
      if (t.quoteVolume < minQuoteVol) return null;
      return { symbol: meta.symbol, quoteVolume: t.quoteVolume };
    })
    .filter((x): x is { symbol: string; quoteVolume: number } => x !== null)
    .sort((a, b) => b.quoteVolume - a.quoteVolume);

  for (const item of eligible.slice(0, limit)) {
    candidates.push(item.symbol);
  }
  if (!candidates.includes('BTCUSDT') && metaMap.has('BTCUSDT')) {
    candidates.unshift('BTCUSDT');
    if (candidates.length > limit) candidates.pop();
  }

  // Step 2: Fetch BTCUSDT benchmark first so Relative Strength, Beta & BTC Regime are exact
  const btcMeta = metaMap.get('BTCUSDT');
  const btcTicker = tickersMap.get('BTCUSDT');
  const btcPremium = premiumMap.get('BTCUSDT');
  if (!btcMeta || !btcTicker || !btcPremium) {
    throw new Error('Gagal memuat data benchmark BTCUSDT dari Binance Futures.');
  }

  const [btcM15, btcH1, btcH4] = await Promise.all([
    getKlines('BTCUSDT', '15m', 120),
    getKlines('BTCUSDT', '1h', 90),
    getKlines('BTCUSDT', '4h', 60),
  ]);

  const btcBenchmark: BtcBenchmarkData = buildBtcBenchmark(
    btcM15,
    btcH1,
    btcH4,
    btcTicker,
    btcPremium,
  );

  // Step 3: Analyze each candidate pair with controlled concurrency (5 workers)
  const settled = await mapWithConcurrency(candidates, 5, async (symbol): Promise<PairAnalysis> => {
    const meta = metaMap.get(symbol)!;
    const ticker = tickersMap.get(symbol)!;
    const premium = premiumMap.get(symbol)!;
    const bookTicker = bookMap.get(symbol)!;

    const isBtc = symbol === 'BTCUSDT';
    const [m15, h1, h4, depth, oiHist, takerRatio] = await Promise.all([
      isBtc ? Promise.resolve(btcM15) : getKlines(symbol, '15m', 120),
      isBtc ? Promise.resolve(btcH1) : getKlines(symbol, '1h', 90),
      isBtc ? Promise.resolve(btcH4) : getKlines(symbol, '4h', 60),
      getOrderbookDepth(symbol, 20),
      getOpenInterestHist(symbol, '15m', 20),
      getTakerLongShortRatio(symbol, '15m', 8),
    ]);

    return analyzePair(
      { meta, ticker, premium, bookTicker, m15, h1, h4, depth, oiHist, takerRatio },
      btcBenchmark,
    );
  });

  const pairs: PairAnalysis[] = [];
  let failedCount = 0;

  for (const r of settled) {
    if (r.status === 'fulfilled') {
      pairs.push(r.value);
    } else {
      failedCount++;
    }
  }

  // Sort by institutional rank: Grade priority -> Final Score -> Net R:R -> Volume
  const gradeRank: Record<PairAnalysis['grade'], number> = {
    'A+': 5,
    A: 4,
    B: 3,
    C: 2,
    AVOID: 1,
  };

  pairs.sort((a, b) => {
    if (gradeRank[b.grade] !== gradeRank[a.grade]) return gradeRank[b.grade] - gradeRank[a.grade];
    if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
    if (b.tradePlan.netRR1 !== a.tradePlan.netRR1) return b.tradePlan.netRR1 - a.tradePlan.netRR1;
    return b.quoteVolume24h - a.quoteVolume24h;
  });

  const marketBreadth: MarketBreadth = {
    bullishCount: pairs.filter((p) => p.direction === 'LONG').length,
    bearishCount: pairs.filter((p) => p.direction === 'SHORT').length,
    neutralCount: pairs.filter((p) => p.direction === 'NEUTRAL').length,
    primeCount: pairs.filter((p) => p.isPrime).length,
    actionableCount: pairs.filter((p) => p.grade === 'A+' || p.grade === 'A' || p.grade === 'B').length,
    avgAtrPct:
      pairs.length > 0 ? pairs.reduce((s, p) => s + p.m15AtrPct, 0) / pairs.length : 0,
    avgSpreadBps:
      pairs.length > 0 ? pairs.reduce((s, p) => s + p.spreadBps, 0) / pairs.length : 0,
    avgFundingBps:
      pairs.length > 0 ? (pairs.reduce((s, p) => s + p.fundingRate, 0) / pairs.length) * 10_000 : 0,
  };

  return {
    scannedAt: Date.now(),
    durationMs: Date.now() - startedAt,
    universeSize: eligible.length,
    analyzedCount: pairs.length,
    failedCount,
    usedWeight1m: getLastUsedWeight1m(),
    btcContext: btcBenchmark.context,
    marketBreadth,
    pairs,
  };
}

export async function getPairDetailChart(symbol: string): Promise<PairDetailChartResponse> {
  const cleanSymbol = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const metaMap = await getPerpetualSymbolsMeta();
  const meta = metaMap.get(cleanSymbol);
  if (!meta) {
    throw new SymbolNotFoundError(cleanSymbol);
  }

  const [m15, h1] = await Promise.all([
    getKlines(cleanSymbol, '15m', 120),
    getKlines(cleanSymbol, '1h', 72),
  ]);

  const tickSize = meta.tickSize ?? 0.0001;

  const closes = m15.map((c) => c.close);
  const ema20Arr = calcEMA(closes, 20);
  const ema50Arr = calcEMA(closes, 50);
  const vwapArr = calcSessionVWAP(m15);
  const cvdObj = analyzeRealCVD(m15);

  const candles = m15.map((c, idx) => ({
    time: Math.floor(c.openTime / 1000),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.quoteVolume,
    delta: cvdObj.deltas[idx] ?? 0,
  }));

  const ema20 = m15.map((c, i) => ({
    time: Math.floor(c.openTime / 1000),
    value: roundToTick(ema20Arr[i], tickSize),
  }));

  const ema50 = m15.map((c, i) => ({
    time: Math.floor(c.openTime / 1000),
    value: roundToTick(ema50Arr[i], tickSize),
  }));

  const vwap = vwapArr.map((v) => ({
    time: v.time,
    value: roundToTick(v.vwap, tickSize),
  }));

  const cvd = m15.map((c, i) => ({
    time: Math.floor(c.openTime / 1000),
    value: Math.round(cvdObj.cvdSeries[i] ?? 0),
  }));

  // Compute key institutional reference levels (PDH/PDL from previous UTC day + H1 swings)
  const keyLevels: KeyLevelLine[] = [];
  const h1Struct = analyzeMarketStructure(h1.slice(0, -1), 3, 3);
  if (h1Struct.lastSwingHigh) {
    keyLevels.push({
      price: roundToTick(h1Struct.lastSwingHigh.price, tickSize),
      label: 'H1 Swing High',
      kind: 'resistance',
    });
  }
  if (h1Struct.lastSwingLow) {
    keyLevels.push({
      price: roundToTick(h1Struct.lastSwingLow.price, tickSize),
      label: 'H1 Swing Low',
      kind: 'support',
    });
  }

  // Previous UTC day High / Low anchored from actual Binance H1 candle clock (immune to local PC clock skew)
  const latestH1Time = h1.length > 0 ? h1[h1.length - 1].openTime : Date.now();
  const currentDay = Math.floor(latestH1Time / 86_400_000);
  const prevDayCandles = h1.filter((c) => Math.floor(c.openTime / 86_400_000) === currentDay - 1);
  if (prevDayCandles.length >= 6) {
    const pdh = Math.max(...prevDayCandles.map((c) => c.high));
    const pdl = Math.min(...prevDayCandles.map((c) => c.low));
    keyLevels.push({ price: roundToTick(pdh, tickSize), label: 'PDH', kind: 'pdh' });
    keyLevels.push({ price: roundToTick(pdl, tickSize), label: 'PDL', kind: 'pdl' });
  }

  return {
    symbol: cleanSymbol,
    fetchedAt: Date.now(),
    candles,
    ema20,
    ema50,
    vwap,
    cvd,
    keyLevels,
  };
}
