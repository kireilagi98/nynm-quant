import type { Candle } from './types.js';

export interface SymbolMeta {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  pricePrecision: number;
  quantityPrecision: number;
  tickSize: number;
}

export interface Ticker24h {
  symbol: string;
  lastPrice: number;
  priceChangePercent: number;
  quoteVolume: number;
  highPrice: number;
  lowPrice: number;
}

export interface PremiumIndexItem {
  symbol: string;
  markPrice: number;
  indexPrice: number;
  lastFundingRate: number;
  nextFundingTime: number;
}

export interface BookTickerItem {
  symbol: string;
  bidPrice: number;
  bidQty: number;
  askPrice: number;
  askQty: number;
}

export interface DepthSnapshot {
  bids: [number, number][];
  asks: [number, number][];
}

export interface OpenInterestPoint {
  timestamp: number;
  sumOpenInterest: number;
  sumOpenInterestValue: number;
}

export interface TakerRatioPoint {
  timestamp: number;
  buySellRatio: number;
  buyVol: number;
  sellVol: number;
}

export interface FundingRatePoint {
  fundingTime: number;
  fundingRate: number;
}

export class BinanceHttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'BinanceHttpError';
    this.statusCode = statusCode;
  }
}

export interface BinanceJsonTransport {
  getJson<T>(path: string, signal?: AbortSignal): Promise<T>;
  getLastUsedWeight1m(): number | null;
}

export interface BinanceClient {
  getLastUsedWeight1m(): number | null;
  getPerpetualSymbolsMeta(signal?: AbortSignal): Promise<Map<string, SymbolMeta>>;
  getAllTickers24h(signal?: AbortSignal): Promise<Map<string, Ticker24h>>;
  getAllPremiumIndex(signal?: AbortSignal): Promise<Map<string, PremiumIndexItem>>;
  getAllBookTickers(signal?: AbortSignal): Promise<Map<string, BookTickerItem>>;
  getKlines(
    symbol: string,
    interval: '15m' | '1h' | '4h',
    limit: number,
    signal?: AbortSignal,
  ): Promise<Candle[]>;
  getOrderbookDepth(symbol: string, limit?: number, signal?: AbortSignal): Promise<DepthSnapshot>;
  getOpenInterestHist(
    symbol: string,
    period?: '15m',
    limit?: number,
    signal?: AbortSignal,
  ): Promise<OpenInterestPoint[]>;
  getTakerLongShortRatio(
    symbol: string,
    period?: '15m',
    limit?: number,
    signal?: AbortSignal,
  ): Promise<TakerRatioPoint[]>;
  getFundingRateHistory(
    symbol: string,
    limit?: number,
    signal?: AbortSignal,
  ): Promise<FundingRatePoint[]>;
}

const EXCLUDED_BASE_ASSETS = new Set([
  'USDC',
  'BUSD',
  'FDUSD',
  'TUSD',
  'USDP',
  'DAI',
  'EUR',
  'USDE',
  'USD1',
  'PAXG',
  'XAU',
  'XAG',
]);

export function createBinanceClient(transport: BinanceJsonTransport): BinanceClient {
  let exchangeInfoCache: { fetchedAt: number; map: Map<string, SymbolMeta> } | null = null;

  async function fetchJson<T>(path: string, retries = 1, signal?: AbortSignal): Promise<T> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      try {
        return await transport.getJson<T>(path, signal);
      } catch (err) {
        lastError = err;
        if ((err as Error)?.name === 'AbortError') throw err;
        // Never retry non-transient 4xx or rate-limit responses (400, 404, 418, 429, 451)
        if (err instanceof BinanceHttpError && err.statusCode >= 400 && err.statusCode < 500) {
          throw err;
        }
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  return {
    getLastUsedWeight1m(): number | null {
      return transport.getLastUsedWeight1m();
    },

    async getPerpetualSymbolsMeta(signal?: AbortSignal): Promise<Map<string, SymbolMeta>> {
      const now = Date.now();
      if (exchangeInfoCache && now - exchangeInfoCache.fetchedAt < 15 * 60 * 1000) {
        return exchangeInfoCache.map;
      }

      interface RawFilter {
        filterType: string;
        tickSize?: string;
      }
      interface RawSymbol {
        symbol: string;
        baseAsset: string;
        quoteAsset: string;
        contractType: string;
        status: string;
        pricePrecision: number;
        quantityPrecision: number;
        filters: RawFilter[];
      }
      interface RawExchangeInfo {
        symbols: RawSymbol[];
      }

      const data = await fetchJson<RawExchangeInfo>('/fapi/v1/exchangeInfo', 1, signal);
      const map = new Map<string, SymbolMeta>();

      for (const s of data.symbols) {
        if (
          s.contractType === 'PERPETUAL' &&
          s.quoteAsset === 'USDT' &&
          s.status === 'TRADING' &&
          !EXCLUDED_BASE_ASSETS.has(s.baseAsset)
        ) {
          const priceFilter = s.filters.find((f) => f.filterType === 'PRICE_FILTER');
          const tickSize = priceFilter?.tickSize
            ? Number(priceFilter.tickSize)
            : Math.pow(10, -s.pricePrecision);
          map.set(s.symbol, {
            symbol: s.symbol,
            baseAsset: s.baseAsset,
            quoteAsset: s.quoteAsset,
            pricePrecision: s.pricePrecision,
            quantityPrecision: s.quantityPrecision,
            tickSize: Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.0001,
          });
        }
      }

      exchangeInfoCache = { fetchedAt: now, map };
      return map;
    },

    async getAllTickers24h(signal?: AbortSignal): Promise<Map<string, Ticker24h>> {
      interface RawTicker {
        symbol: string;
        lastPrice: string;
        priceChangePercent: string;
        quoteVolume: string;
        highPrice: string;
        lowPrice: string;
      }
      const rows = await fetchJson<RawTicker[]>('/fapi/v1/ticker/24hr', 1, signal);
      const map = new Map<string, Ticker24h>();
      for (const r of rows) {
        map.set(r.symbol, {
          symbol: r.symbol,
          lastPrice: Number(r.lastPrice),
          priceChangePercent: Number(r.priceChangePercent),
          quoteVolume: Number(r.quoteVolume),
          highPrice: Number(r.highPrice),
          lowPrice: Number(r.lowPrice),
        });
      }
      return map;
    },

    async getAllPremiumIndex(signal?: AbortSignal): Promise<Map<string, PremiumIndexItem>> {
      interface RawPremium {
        symbol: string;
        markPrice: string;
        indexPrice: string;
        lastFundingRate: string;
        nextFundingTime: number;
      }
      const rows = await fetchJson<RawPremium[]>('/fapi/v1/premiumIndex', 1, signal);
      const map = new Map<string, PremiumIndexItem>();
      for (const r of rows) {
        map.set(r.symbol, {
          symbol: r.symbol,
          markPrice: Number(r.markPrice),
          indexPrice: Number(r.indexPrice),
          lastFundingRate: Number(r.lastFundingRate),
          nextFundingTime: Number(r.nextFundingTime),
        });
      }
      return map;
    },

    async getAllBookTickers(signal?: AbortSignal): Promise<Map<string, BookTickerItem>> {
      interface RawBookTicker {
        symbol: string;
        bidPrice: string;
        bidQty: string;
        askPrice: string;
        askQty: string;
      }
      const rows = await fetchJson<RawBookTicker[]>('/fapi/v1/ticker/bookTicker', 1, signal);
      const map = new Map<string, BookTickerItem>();
      for (const r of rows) {
        map.set(r.symbol, {
          symbol: r.symbol,
          bidPrice: Number(r.bidPrice),
          bidQty: Number(r.bidQty),
          askPrice: Number(r.askPrice),
          askQty: Number(r.askQty),
        });
      }
      return map;
    },

    async getKlines(
      symbol: string,
      interval: '15m' | '1h' | '4h',
      limit: number,
      signal?: AbortSignal,
    ): Promise<Candle[]> {
      const raw = await fetchJson<(string | number)[][]>(
        `/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`,
        1,
        signal,
      );
      return raw.map((k) => ({
        openTime: Number(k[0]),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
        closeTime: Number(k[6]),
        quoteVolume: Number(k[7]),
        trades: Number(k[8]),
        takerBuyBaseVol: Number(k[9]),
        takerBuyQuoteVol: Number(k[10]),
      }));
    },

    async getOrderbookDepth(
      symbol: string,
      limit = 20,
      signal?: AbortSignal,
    ): Promise<DepthSnapshot> {
      interface RawDepth {
        bids: [string, string][];
        asks: [string, string][];
      }
      const raw = await fetchJson<RawDepth>(
        `/fapi/v1/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
        1,
        signal,
      );
      return {
        bids: raw.bids.map(([p, q]) => [Number(p), Number(q)]),
        asks: raw.asks.map(([p, q]) => [Number(p), Number(q)]),
      };
    },

    async getOpenInterestHist(
      symbol: string,
      period: '15m' = '15m',
      limit = 20,
      signal?: AbortSignal,
    ): Promise<OpenInterestPoint[]> {
      interface RawOI {
        timestamp: number;
        sumOpenInterest: string;
        sumOpenInterestValue: string;
      }
      try {
        const raw = await fetchJson<RawOI[]>(
          `/futures/data/openInterestHist?symbol=${encodeURIComponent(symbol)}&period=${period}&limit=${limit}`,
          0,
          signal,
        );
        return raw.map((r) => ({
          timestamp: Number(r.timestamp),
          sumOpenInterest: Number(r.sumOpenInterest),
          sumOpenInterestValue: Number(r.sumOpenInterestValue),
        }));
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        return [];
      }
    },

    async getTakerLongShortRatio(
      symbol: string,
      period: '15m' = '15m',
      limit = 8,
      signal?: AbortSignal,
    ): Promise<TakerRatioPoint[]> {
      interface RawTaker {
        timestamp: number;
        buySellRatio: string;
        buyVol: string;
        sellVol: string;
      }
      try {
        const raw = await fetchJson<RawTaker[]>(
          `/futures/data/takerlongshortRatio?symbol=${encodeURIComponent(symbol)}&period=${period}&limit=${limit}`,
          0,
          signal,
        );
        return raw.map((r) => ({
          timestamp: Number(r.timestamp),
          buySellRatio: Number(r.buySellRatio),
          buyVol: Number(r.buyVol),
          sellVol: Number(r.sellVol),
        }));
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        return [];
      }
    },

    async getFundingRateHistory(
      symbol: string,
      limit = 25,
      signal?: AbortSignal,
    ): Promise<FundingRatePoint[]> {
      interface RawFunding {
        fundingTime: number;
        fundingRate: string;
      }
      try {
        const raw = await fetchJson<RawFunding[]>(
          `/fapi/v1/fundingRate?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
          0,
          signal,
        );
        return raw
          .map((r) => ({
            fundingTime: Number(r.fundingTime),
            fundingRate: Number(r.fundingRate),
          }))
          .filter((r) => Number.isFinite(r.fundingTime) && Number.isFinite(r.fundingRate))
          .sort((a, b) => a.fundingTime - b.fundingTime);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        return [];
      }
    },
  };
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let cursor = 0;

  async function runNext(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      try {
        const value = await worker(items[idx], idx);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  }

  const poolCount = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: poolCount }, () => runNext()));
  return results;
}
