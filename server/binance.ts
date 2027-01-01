import https from 'node:https';
import dns from 'node:dns';
import type { Candle } from '../shared/types.js';

dns.setDefaultResultOrder('ipv4first');

const FAPI_HOST = 'fapi.binance.com';
const REQUEST_TIMEOUT_MS = 8500;
const ipv4Agent = new https.Agent({
  keepAlive: true,
  maxSockets: 24,
  keepAliveMsecs: 15_000,
  family: 4,
});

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

let lastUsedWeight1m: number | null = null;
let exchangeInfoCache: { fetchedAt: number; map: Map<string, SymbolMeta> } | null = null;

export function getLastUsedWeight1m(): number | null {
  return lastUsedWeight1m;
}

export class BinanceHttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'BinanceHttpError';
    this.statusCode = statusCode;
  }
}

function httpsGetJson<T>(path: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: FAPI_HOST,
        path,
        method: 'GET',
        agent: ipv4Agent,
        family: 4,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': 'NYNM-Quant-Scanner/1.0',
          Accept: 'application/json',
        },
      },
      (res) => {
        const weightHeader = res.headers['x-mbx-used-weight-1m'];
        if (typeof weightHeader === 'string') {
          const parsed = Number(weightHeader);
          if (Number.isFinite(parsed)) lastUsedWeight1m = parsed;
        }

        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const body = Buffer.concat(chunks).toString('utf8');
          if (status === 429 || status === 418) {
            reject(new BinanceHttpError(status, `Binance rate limit hit (${status}) on ${path}`));
            return;
          }
          if (status < 200 || status >= 300) {
            reject(new BinanceHttpError(status, `Binance HTTP ${status} on ${path}`));
            return;
          }
          try {
            resolve(JSON.parse(body) as T);
          } catch (e) {
            reject(new Error(`Invalid JSON on ${path}: ${String(e)}`));
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Timeout after ${REQUEST_TIMEOUT_MS}ms on ${path}`));
    });
    req.on('error', (err) => reject(err));
    req.end();
  });
}

async function fetchJson<T>(path: string, retries = 1): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await httpsGetJson<T>(path);
    } catch (err) {
      lastError = err;
      // Never retry non-transient 4xx or rate-limit responses (400, 404, 418, 429)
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

export async function getPerpetualSymbolsMeta(): Promise<Map<string, SymbolMeta>> {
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

  const data = await fetchJson<RawExchangeInfo>('/fapi/v1/exchangeInfo');
  const map = new Map<string, SymbolMeta>();

  for (const s of data.symbols) {
    if (
      s.contractType === 'PERPETUAL' &&
      s.quoteAsset === 'USDT' &&
      s.status === 'TRADING' &&
      !EXCLUDED_BASE_ASSETS.has(s.baseAsset)
    ) {
      const priceFilter = s.filters.find((f) => f.filterType === 'PRICE_FILTER');
      const tickSize = priceFilter?.tickSize ? Number(priceFilter.tickSize) : Math.pow(10, -s.pricePrecision);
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
}

export async function getAllTickers24h(): Promise<Map<string, Ticker24h>> {
  interface RawTicker {
    symbol: string;
    lastPrice: string;
    priceChangePercent: string;
    quoteVolume: string;
    highPrice: string;
    lowPrice: string;
  }
  const rows = await fetchJson<RawTicker[]>('/fapi/v1/ticker/24hr');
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
}

export async function getAllPremiumIndex(): Promise<Map<string, PremiumIndexItem>> {
  interface RawPremium {
    symbol: string;
    markPrice: string;
    indexPrice: string;
    lastFundingRate: string;
    nextFundingTime: number;
  }
  const rows = await fetchJson<RawPremium[]>('/fapi/v1/premiumIndex');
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
}

export async function getAllBookTickers(): Promise<Map<string, BookTickerItem>> {
  interface RawBookTicker {
    symbol: string;
    bidPrice: string;
    bidQty: string;
    askPrice: string;
    askQty: string;
  }
  const rows = await fetchJson<RawBookTicker[]>('/fapi/v1/ticker/bookTicker');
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
}

export async function getKlines(
  symbol: string,
  interval: '15m' | '1h' | '4h',
  limit: number,
): Promise<Candle[]> {
  const raw = await fetchJson<(string | number)[][]>(
    `/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`,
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
}

export async function getOrderbookDepth(symbol: string, limit = 20): Promise<DepthSnapshot> {
  interface RawDepth {
    bids: [string, string][];
    asks: [string, string][];
  }
  const raw = await fetchJson<RawDepth>(
    `/fapi/v1/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
  );
  return {
    bids: raw.bids.map(([p, q]) => [Number(p), Number(q)]),
    asks: raw.asks.map(([p, q]) => [Number(p), Number(q)]),
  };
}

export async function getOpenInterestHist(
  symbol: string,
  period: '15m' = '15m',
  limit = 20,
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
    );
    return raw.map((r) => ({
      timestamp: Number(r.timestamp),
      sumOpenInterest: Number(r.sumOpenInterest),
      sumOpenInterestValue: Number(r.sumOpenInterestValue),
    }));
  } catch {
    return [];
  }
}

export async function getTakerLongShortRatio(
  symbol: string,
  period: '15m' = '15m',
  limit = 8,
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
    );
    return raw.map((r) => ({
      timestamp: Number(r.timestamp),
      buySellRatio: Number(r.buySellRatio),
      buyVol: Number(r.buyVol),
      sellVol: Number(r.sellVol),
    }));
  } catch {
    return [];
  }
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
