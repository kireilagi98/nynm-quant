import { useEffect, useRef, useState } from 'react';

export type BinanceStreamState = 'IDLE' | 'CONNECTING' | 'LIVE' | 'RECONNECTING';

export interface BinanceStreamStatus {
  state: BinanceStreamState;
  symbolCount: number;
  lastTickAt: number | null;
}

export interface LiveKlineTick {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  quoteVolume: number;
  takerBuyQuoteVol: number;
  delta: number;
  isClosed: boolean;
}

export interface DynamicMarketTick {
  symbol: string;
  markPrice?: number;
  high?: number;
  low?: number;
  fundingRate?: number;
  kline?: LiveKlineTick;
}

const BINANCE_MARKET_STREAM = 'wss://fstream.binance.com/market/stream?streams=';
const MAX_SYMBOLS_PER_SOCKET = 45; // 45 * 2 = 90 streams (well below Binance's 200-stream limit)
const SYMBOL_CHANGE_DEBOUNCE_MS = 600;
const BATCH_FLUSH_INTERVAL_MS = 850;
const CANDLE_CLOSE_DEBOUNCE_MS = 4_000; // Give Binance REST nodes 4s after :00/:15/:30/:45 to publish closed klines
const STALE_WATCHDOG_MS = 25_000;
const BASE_RECONNECT_MS = 2_000;
const MAX_RECONNECT_MS = 30_000;

interface RawBinanceStreamFrame {
  stream?: string;
  data?: {
    e?: string;
    s?: string;
    p?: string; // markPriceUpdate: mark price
    r?: string; // markPriceUpdate: funding rate
    k?: {
      t?: number; // openTime
      T?: number; // closeTime
      s?: string;
      o?: string;
      h?: string;
      l?: string;
      c?: string;
      q?: string; // quote volume
      Q?: string; // taker buy quote volume
      x?: boolean; // is candle closed?
    };
  };
}

/**
 * Full-Dynamic Binance USD-M Futures WebSocket Stream (`@markPrice@1s` + `@kline_15m`):
 * - Uses 0 REST API weight & opens at most ONE combined WebSocket connection for the whole desk
 * - Sends ZERO outgoing control frames (streams passed in URL handshake)
 * - Streams real-time 1s Mark Price, Funding Rate, and live M15 OHLC + Taker Delta for all watched pairs
 * - Flushes directly from `onmessage` (immune to Chromium/Brave background-tab setInterval throttling)
 * - Preserves intra-batch markPrice high/low so rapid Limit/TP/SL touches are never lost
 * - Emits a single debounced `onCandleClose` event right after M15 close (`k.x === true`) so 6-pillar
 *   signals & Auto-Entry re-evaluate automatically on closed candles without 2-minute REST polling!
 */
export function useBinanceDynamicStream(
  symbolsKey: string,
  onBatchUpdate: (updates: ReadonlyMap<string, DynamicMarketTick>) => void,
  onCandleClose?: (closedOpenTime: number) => void,
): BinanceStreamStatus {
  const onBatchRef = useRef(onBatchUpdate);
  onBatchRef.current = onBatchUpdate;
  const onCandleCloseRef = useRef(onCandleClose);
  onCandleCloseRef.current = onCandleClose;
  const lastEmittedCloseRef = useRef<number>(0);

  const symbols = symbolsKey
    ? symbolsKey
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z0-9]{4,24}$/.test(s))
        .slice(0, MAX_SYMBOLS_PER_SOCKET)
    : [];
  const normalizedKey = symbols.join(',');

  const [status, setStatus] = useState<BinanceStreamStatus>({
    state: normalizedKey ? 'CONNECTING' : 'IDLE',
    symbolCount: symbols.length,
    lastTickAt: null,
  });

  useEffect(() => {
    if (!normalizedKey) {
      setStatus({ state: 'IDLE', symbolCount: 0, lastTickAt: null });
      return;
    }

    const activeSymbols = normalizedKey.split(',');
    const streams: string[] = [];
    for (const s of activeSymbols) {
      const lower = s.toLowerCase();
      streams.push(`${lower}@markPrice@1s`, `${lower}@kline_15m`);
    }
    const wsUrl = `${BINANCE_MARKET_STREAM}${streams.join('/')}`;

    let disposed = false;
    let ws: WebSocket | null = null;
    let connectTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let candleCloseTimer: number | null = null;
    let pendingClosedOpenTime = 0;
    let reconnectAttempt = 0;
    let lastMessageAt = 0;
    let lastFlushAt = 0;

    const pendingMap = new Map<string, DynamicMarketTick>();

    const flushBatch = () => {
      if (disposed) return;
      if (
        ws &&
        ws.readyState === WebSocket.OPEN &&
        lastMessageAt > 0 &&
        Date.now() - lastMessageAt > STALE_WATCHDOG_MS
      ) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      if (pendingMap.size === 0) return;
      const batch = new Map(pendingMap);
      pendingMap.clear();
      const now = Date.now();
      lastFlushAt = now;
      setStatus((prev) =>
        prev.state === 'LIVE' && prev.symbolCount === activeSymbols.length
          ? { ...prev, lastTickAt: now }
          : { state: 'LIVE', symbolCount: activeSymbols.length, lastTickAt: now },
      );
      onBatchRef.current(batch);
    };

    const watchdogTimer = window.setInterval(flushBatch, BATCH_FLUSH_INTERVAL_MS);

    const scheduleCandleCloseCallback = (openTime: number) => {
      if (disposed || openTime <= lastEmittedCloseRef.current) return;
      if (openTime > pendingClosedOpenTime) {
        pendingClosedOpenTime = openTime;
      }
      if (candleCloseTimer !== null) return;
      candleCloseTimer = window.setTimeout(() => {
        candleCloseTimer = null;
        if (disposed) return;
        const target = pendingClosedOpenTime;
        if (target > lastEmittedCloseRef.current) {
          lastEmittedCloseRef.current = target;
          onCandleCloseRef.current?.(target);
        }
      }, CANDLE_CLOSE_DEBOUNCE_MS);
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setStatus((prev) => ({
          state: 'RECONNECTING',
          symbolCount: activeSymbols.length,
          lastTickAt: prev.lastTickAt,
        }));
        return;
      }
      const exp = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** Math.min(reconnectAttempt, 5));
      const jitter = exp * (0.85 + Math.random() * 0.3);
      reconnectAttempt += 1;
      setStatus((prev) => ({
        state: 'RECONNECTING',
        symbolCount: activeSymbols.length,
        lastTickAt: prev.lastTickAt,
      }));
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        openSocket();
      }, Math.round(jitter));
    };

    const openSocket = () => {
      if (disposed || typeof WebSocket === 'undefined') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        scheduleReconnect();
        return;
      }

      setStatus((prev) => ({
        state: reconnectAttempt === 0 ? 'CONNECTING' : 'RECONNECTING',
        symbolCount: activeSymbols.length,
        lastTickAt: prev.lastTickAt,
      }));

      try {
        const socket = new WebSocket(wsUrl);
        ws = socket;

        socket.onopen = () => {
          if (disposed || ws !== socket) {
            socket.close();
            return;
          }
          // Backoff resets only inside onmessage once real market data actually arrives
          lastMessageAt = Date.now();
        };

        socket.onmessage = (event) => {
          if (disposed || ws !== socket) return;
          try {
            const frame = JSON.parse(String(event.data)) as RawBinanceStreamFrame;
            const d = frame?.data;
            if (!d || typeof d.e !== 'string') return;
            const now = Date.now();

            if (d.e === 'markPriceUpdate' && typeof d.s === 'string') {
              const markPrice = Number(d.p);
              if (!Number.isFinite(markPrice) || markPrice <= 0) return;
              reconnectAttempt = 0;
              lastMessageAt = now;
              const sym = d.s.toUpperCase();
              const parsedFunding = d.r !== undefined ? Number(d.r) : undefined;
              const prev = pendingMap.get(sym);
              pendingMap.set(sym, {
                symbol: sym,
                markPrice,
                high: prev?.high !== undefined ? Math.max(prev.high, markPrice) : markPrice,
                low: prev?.low !== undefined ? Math.min(prev.low, markPrice) : markPrice,
                fundingRate:
                  parsedFunding !== undefined && Number.isFinite(parsedFunding)
                    ? parsedFunding
                    : prev?.fundingRate,
                kline: prev?.kline,
              });
            } else if (d.e === 'kline' && d.k) {
              const k = d.k;
              const sym = (k.s || d.s || '').toUpperCase();
              const open = Number(k.o);
              const high = Number(k.h);
              const low = Number(k.l);
              const close = Number(k.c);
              const openTime = Number(k.t);
              const closeTime = Number(k.T);
              if (
                !sym ||
                !Number.isFinite(close) ||
                close <= 0 ||
                !Number.isFinite(openTime) ||
                openTime <= 0
              ) {
                return;
              }
              reconnectAttempt = 0;
              lastMessageAt = now;
              const quoteVolume = Number(k.q) || 0;
              const takerBuyQuoteVol = Number(k.Q) || 0;
              const delta = 2 * takerBuyQuoteVol - quoteVolume;
              const isClosed = Boolean(k.x);
              const prev = pendingMap.get(sym);
              pendingMap.set(sym, {
                symbol: sym,
                markPrice: prev?.markPrice,
                high: prev?.high,
                low: prev?.low,
                fundingRate: prev?.fundingRate,
                kline: {
                  openTime,
                  closeTime,
                  open,
                  high,
                  low,
                  close,
                  quoteVolume,
                  takerBuyQuoteVol,
                  delta,
                  isClosed,
                },
              });

              if (isClosed) {
                scheduleCandleCloseCallback(openTime);
              }
            } else {
              return;
            }

            // Direct flush from WS onmessage (immune to Chromium/Brave background-tab timer throttling!)
            if (now - lastFlushAt >= BATCH_FLUSH_INTERVAL_MS) {
              flushBatch();
            }
          } catch {
            // ignore malformed frame
          }
        };

        socket.onerror = () => {
          // onclose handles reconnect cleanly
        };

        socket.onclose = () => {
          if (ws === socket) ws = null;
          if (!disposed) scheduleReconnect();
        };
      } catch {
        scheduleReconnect();
      }
    };

    const handleOnline = () => {
      if (disposed) return;
      if (!ws) {
        reconnectAttempt = 0;
        if (reconnectTimer !== null) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        openSocket();
      }
    };

    const handleOffline = () => {
      if (disposed) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      setStatus((prev) => ({
        state: 'RECONNECTING',
        symbolCount: activeSymbols.length,
        lastTickAt: prev.lastTickAt,
      }));
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    connectTimer = window.setTimeout(() => {
      connectTimer = null;
      openSocket();
    }, SYMBOL_CHANGE_DEBOUNCE_MS);

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.clearInterval(watchdogTimer);
      if (connectTimer !== null) window.clearTimeout(connectTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (candleCloseTimer !== null) window.clearTimeout(candleCloseTimer);
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
    };
  }, [normalizedKey]);

  return status;
}
