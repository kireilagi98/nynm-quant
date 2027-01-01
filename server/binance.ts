import https from 'node:https';
import dns from 'node:dns';
import {
  BinanceHttpError,
  createBinanceClient,
  mapWithConcurrency,
  type BinanceJsonTransport,
} from '../shared/binanceClient.js';

export type {
  BookTickerItem,
  DepthSnapshot,
  OpenInterestPoint,
  PremiumIndexItem,
  SymbolMeta,
  TakerRatioPoint,
  Ticker24h,
} from '../shared/binanceClient.js';
export { BinanceHttpError, mapWithConcurrency };

dns.setDefaultResultOrder('ipv4first');

const FAPI_HOST = 'fapi.binance.com';
const REQUEST_TIMEOUT_MS = 8500;
const ipv4Agent = new https.Agent({
  keepAlive: true,
  maxSockets: 24,
  keepAliveMsecs: 15_000,
  family: 4,
});

let lastUsedWeight1m: number | null = null;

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

const nodeTransport: BinanceJsonTransport = {
  getJson: httpsGetJson,
  getLastUsedWeight1m: () => lastUsedWeight1m,
};

export const serverBinanceClient = createBinanceClient(nodeTransport);

export const getLastUsedWeight1m = serverBinanceClient.getLastUsedWeight1m;
export const getPerpetualSymbolsMeta = serverBinanceClient.getPerpetualSymbolsMeta;
export const getAllTickers24h = serverBinanceClient.getAllTickers24h;
export const getAllPremiumIndex = serverBinanceClient.getAllPremiumIndex;
export const getAllBookTickers = serverBinanceClient.getAllBookTickers;
export const getKlines = serverBinanceClient.getKlines;
export const getOrderbookDepth = serverBinanceClient.getOrderbookDepth;
export const getOpenInterestHist = serverBinanceClient.getOpenInterestHist;
export const getTakerLongShortRatio = serverBinanceClient.getTakerLongShortRatio;
