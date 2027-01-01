import type {
  KeyLevelLine,
  MarketBreadth,
  PairAnalysis,
  PairDetailChartResponse,
  ScanParams,
  ScanResponse,
} from './types.js';
import { type BinanceClient, mapWithConcurrency } from './binanceClient.js';
import { analyzePair, buildBtcBenchmark, type BtcBenchmarkData } from '../server/engine/analyzer.js';
import {
  analyzeMarketStructure,
  analyzeRealCVD,
  calcEMA,
  calcSessionVWAP,
  roundToTick,
} from '../server/engine/indicators.js';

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

export interface ScannerService {
  runMarketScan(params: ScanParams, signal?: AbortSignal): Promise<ScanResponse>;
  getPairDetailChart(symbol: string, signal?: AbortSignal): Promise<PairDetailChartResponse>;
}

const SCAN_CACHE_TTL_MS = 25_000;

export function createScanner(client: BinanceClient, concurrency = 5): ScannerService {
  let cachedScan: CachedScan | null = null;
  let inFlightScan: { key: string; promise: Promise<ScanResponse> } | null = null;

  async function executeScan(
    limit: number,
    minVolumeM: number,
    signal?: AbortSignal,
  ): Promise<ScanResponse> {
    const startedAt = Date.now();

    // Step 1: Fetch lightweight universe snapshots in parallel (4 requests total)
    const [metaMap, tickersMap, premiumMap, bookMap] = await Promise.all([
      client.getPerpetualSymbolsMeta(signal),
      client.getAllTickers24h(signal),
      client.getAllPremiumIndex(signal),
      client.getAllBookTickers(signal),
    ]);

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
      client.getKlines('BTCUSDT', '15m', 120, signal),
      client.getKlines('BTCUSDT', '1h', 90, signal),
      client.getKlines('BTCUSDT', '4h', 60, signal),
    ]);

    const btcBenchmark: BtcBenchmarkData = buildBtcBenchmark(
      btcM15,
      btcH1,
      btcH4,
      btcTicker,
      btcPremium,
    );

    // Step 3: Analyze each candidate pair with controlled concurrency
    const settled = await mapWithConcurrency(
      candidates,
      concurrency,
      async (symbol): Promise<PairAnalysis> => {
        const meta = metaMap.get(symbol)!;
        const ticker = tickersMap.get(symbol)!;
        const premium = premiumMap.get(symbol)!;
        const bookTicker = bookMap.get(symbol)!;

        const isBtc = symbol === 'BTCUSDT';
        const [m15, h1, h4, depth, oiHist, takerRatio] = await Promise.all([
          isBtc ? Promise.resolve(btcM15) : client.getKlines(symbol, '15m', 120, signal),
          isBtc ? Promise.resolve(btcH1) : client.getKlines(symbol, '1h', 90, signal),
          isBtc ? Promise.resolve(btcH4) : client.getKlines(symbol, '4h', 60, signal),
          client.getOrderbookDepth(symbol, 20, signal),
          client.getOpenInterestHist(symbol, '15m', 20, signal),
          client.getTakerLongShortRatio(symbol, '15m', 8, signal),
        ]);

        return analyzePair(
          { meta, ticker, premium, bookTicker, m15, h1, h4, depth, oiHist, takerRatio },
          btcBenchmark,
        );
      },
    );

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const pairs: PairAnalysis[] = [];
    let failedCount = 0;

    for (const r of settled) {
      if (r.status === 'fulfilled') {
        pairs.push(r.value);
      } else {
        failedCount++;
      }
    }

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
      actionableCount: pairs.filter(
        (p) => p.grade === 'A+' || p.grade === 'A' || p.grade === 'B',
      ).length,
      avgAtrPct:
        pairs.length > 0 ? pairs.reduce((s, p) => s + p.m15AtrPct, 0) / pairs.length : 0,
      avgSpreadBps:
        pairs.length > 0 ? pairs.reduce((s, p) => s + p.spreadBps, 0) / pairs.length : 0,
      avgFundingBps:
        pairs.length > 0
          ? (pairs.reduce((s, p) => s + p.fundingRate, 0) / pairs.length) * 10_000
          : 0,
    };

    return {
      scannedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      universeSize: eligible.length,
      analyzedCount: pairs.length,
      failedCount,
      usedWeight1m: client.getLastUsedWeight1m(),
      btcContext: btcBenchmark.context,
      marketBreadth,
      pairs,
    };
  }

  return {
    async runMarketScan(params: ScanParams, signal?: AbortSignal): Promise<ScanResponse> {
      const limit = Math.max(10, Math.min(45, Math.round(params.limit || 25)));
      const minVolumeM = Math.max(5, Math.min(500, Number(params.minVolumeM || 20)));
      const cacheKey = `${limit}:${minVolumeM}`;

      if (
        !params.forceRefresh &&
        cachedScan &&
        cachedScan.key === cacheKey &&
        Date.now() < cachedScan.expiresAt
      ) {
        return cachedScan.response;
      }

      if (!signal && inFlightScan && inFlightScan.key === cacheKey) {
        return inFlightScan.promise;
      }

      const job = executeScan(limit, minVolumeM, signal);
      if (!signal) {
        inFlightScan = { key: cacheKey, promise: job };
      }

      try {
        const response = await job;
        cachedScan = {
          key: cacheKey,
          response,
          expiresAt: Date.now() + SCAN_CACHE_TTL_MS,
        };
        return response;
      } finally {
        if (inFlightScan?.key === cacheKey && inFlightScan.promise === job) {
          inFlightScan = null;
        }
      }
    },

    async getPairDetailChart(
      symbol: string,
      signal?: AbortSignal,
    ): Promise<PairDetailChartResponse> {
      const cleanSymbol = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const metaMap = await client.getPerpetualSymbolsMeta(signal);
      const meta = metaMap.get(cleanSymbol);
      if (!meta) {
        throw new SymbolNotFoundError(cleanSymbol);
      }

      const [m15, h1] = await Promise.all([
        client.getKlines(cleanSymbol, '15m', 120, signal),
        client.getKlines(cleanSymbol, '1h', 72, signal),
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

      const latestH1Time = h1.length > 0 ? h1[h1.length - 1].openTime : Date.now();
      const currentDay = Math.floor(latestH1Time / 86_400_000);
      const prevDayCandles = h1.filter(
        (c) => Math.floor(c.openTime / 86_400_000) === currentDay - 1,
      );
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
    },
  };
}
