import type { PairDetailChartResponse, ScanParams, ScanResponse } from '../../shared/types';
import type { LiveQuoteFallback } from '../../shared/paperTypes';
import {
  BinanceHttpError,
  createBinanceClient,
  type BinanceJsonTransport,
} from '../../shared/binanceClient';
import { createScanner } from '../../shared/scannerCore';

const FAPI_BASE = 'https://fapi.binance.com';
const BROWSER_TIMEOUT_MS = 10_000;
const CUSTOM_API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '';

let lastBrowserWeight1m: number | null = null;

function isPrivateOrLocalHost(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  return false;
}

function shouldTryBackendApi(): boolean {
  if (CUSTOM_API_BASE) return true;
  if (typeof window === 'undefined') return false;
  if (new URLSearchParams(window.location.search).get('mode') === 'direct') return false;
  return isPrivateOrLocalHost(window.location.hostname);
}

let backendAvailable: boolean = shouldTryBackendApi();

function linkSignals(external?: AbortSignal, timeoutMs = BROWSER_TIMEOUT_MS): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('Request timeout')), timeoutMs);

  const onExternalAbort = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) {
      controller.abort(external.reason);
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      if (external) external.removeEventListener('abort', onExternalAbort);
    },
  };
}

const browserTransport: BinanceJsonTransport = {
  async getJson<T>(path: string, externalSignal?: AbortSignal): Promise<T> {
    const { signal, cleanup } = linkSignals(externalSignal, BROWSER_TIMEOUT_MS);
    try {
      // Plain CORS Simple Request (no custom headers -> zero OPTIONS preflight overhead)
      const res = await fetch(`${FAPI_BASE}${path}`, {
        cache: 'no-store',
        signal,
      });

      const weight = res.headers.get('x-mbx-used-weight-1m');
      if (weight) {
        const parsed = Number(weight);
        if (Number.isFinite(parsed)) lastBrowserWeight1m = parsed;
      }

      if (res.status === 429 || res.status === 418) {
        throw new BinanceHttpError(
          res.status,
          'Rate limit Binance tercapai. Tunggu beberapa detik lalu coba scan lagi.',
        );
      }
      if (res.status === 451) {
        throw new BinanceHttpError(
          451,
          'Akses ke fapi.binance.com dibatasi wilayah (HTTP 451). Nonaktifkan VPN US atau gunakan jaringan Indonesia/SG.',
        );
      }
      if (!res.ok) {
        throw new BinanceHttpError(res.status, `Binance HTTP ${res.status} pada ${path}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      if (externalSignal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (err instanceof BinanceHttpError) throw err;
      if (err instanceof TypeError) {
        throw new Error(
          'Gagal menghubungi Binance Futures langsung dari browser. Pastikan internet aktif atau aktifkan DNS 1.1.1.1 jika ISP memblokir fapi.binance.com.',
        );
      }
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      cleanup();
    }
  },
  getLastUsedWeight1m: () => lastBrowserWeight1m,
};

export const browserBinanceClient = createBinanceClient(browserTransport);
const browserScanner = createScanner(browserBinanceClient, 6);

function isJsonResponse(res: Response): boolean {
  const ct = res.headers.get('content-type') || '';
  return ct.toLowerCase().includes('application/json');
}

export async function fetchMarketScan(
  params: ScanParams,
  signal?: AbortSignal,
): Promise<ScanResponse> {
  if (backendAvailable) {
    const qs = new URLSearchParams({
      limit: String(params.limit),
      minVolumeM: String(params.minVolumeM),
      ...(params.forceRefresh ? { force: '1' } : {}),
    });
    try {
      const res = await fetch(`${CUSTOM_API_BASE}/api/scan?${qs.toString()}`, { signal });
      if (res.ok && isJsonResponse(res)) {
        return (await res.json()) as ScanResponse;
      }
      // Static hosting (Netlify / vite preview) returns 404 or SPA index.html -> switch to direct Binance
      if (res.status === 404 || !isJsonResponse(res)) {
        backendAvailable = false;
      } else {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Gagal menghubungi API scanner (HTTP ${res.status})`);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      if (backendAvailable) throw err;
    }
  }

  return browserScanner.runMarketScan(params, signal);
}

export async function fetchPairChart(
  symbol: string,
  signal?: AbortSignal,
): Promise<PairDetailChartResponse> {
  if (backendAvailable) {
    try {
      const res = await fetch(
        `${CUSTOM_API_BASE}/api/pair/${encodeURIComponent(symbol)}/chart`,
        { signal },
      );
      if (res.ok && isJsonResponse(res)) {
        return (await res.json()) as PairDetailChartResponse;
      }
      if (res.status === 404 && !isJsonResponse(res)) {
        backendAvailable = false;
      } else if (!isJsonResponse(res)) {
        backendAvailable = false;
      } else {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Gagal memuat chart M15 (HTTP ${res.status})`);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      if (backendAvailable) throw err;
    }
  }

  return browserScanner.getPairDetailChart(symbol, signal);
}

/**
 * Fetches live markPrice, fundingRate, and latest M15 candle for open/pending paper symbols
 * that dropped out of the Top-N volume universe, preventing zombie/frozen positions.
 */
export async function fetchFallbackQuotes(
  symbols: string[],
  signal?: AbortSignal,
): Promise<Map<string, LiveQuoteFallback>> {
  const out = new Map<string, LiveQuoteFallback>();
  if (symbols.length === 0) return out;

  try {
    const premiumMap = await browserBinanceClient.getAllPremiumIndex(signal);
    await Promise.all(
      symbols.map(async (sym) => {
        const prem = premiumMap.get(sym);
        if (!prem || prem.markPrice <= 0) return;
        let latestBar: LiveQuoteFallback['latestBar'];
        try {
          const klines = await browserBinanceClient.getKlines(sym, '15m', 2, signal);
          const last = klines[klines.length - 1];
          if (last) {
            latestBar = {
              openTime: last.openTime,
              high: last.high,
              low: last.low,
              close: last.close,
            };
          }
        } catch {
          // fallback to markPrice only if kline fetch fails
        }
        out.set(sym, {
          symbol: sym,
          markPrice: prem.markPrice,
          fundingRate: prem.lastFundingRate,
          fetchedAt: Date.now(),
          latestBar,
        });
      }),
    );
  } catch {
    // non-fatal; existing open positions will retry on next scan
  }
  return out;
}
