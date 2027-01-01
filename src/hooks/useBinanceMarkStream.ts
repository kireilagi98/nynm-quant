import { useEffect, useRef, useState } from 'react';
import type { RealtimePriceTick } from '../../shared/paperEngine';

export type BinanceStreamState = 'IDLE' | 'CONNECTING' | 'LIVE' | 'RECONNECTING';

export interface BinanceStreamStatus {
  state: BinanceStreamState;
  symbolCount: number;
  lastTickAt: number | null;
}

const BINANCE_FSTREAM_COMBINED = 'wss://fstream.binance.com/market/stream?streams=';
const MAX_STREAMS_PER_SOCKET = 50; // Binance hard limit is 200; we stay far below it
const SYMBOL_CHANGE_DEBOUNCE_MS = 600;
const BATCH_FLUSH_INTERVAL_MS = 750;
const STALE_WATCHDOG_MS = 20_000;
const BASE_RECONNECT_MS = 2_000;
const MAX_RECONNECT_MS = 30_000;

interface BinanceMarkPriceMessage {
  stream?: string;
  data?: {
    e?: string;
    s?: string;
    p?: string; // Mark price
    r?: string; // Funding rate
  };
}

/**
 * Rate-limit-safe Binance USD-M Futures combined WebSocket stream (`@markPrice@1s`):
 * - Uses 0 REST API weight (never impacts Binance 2400/min REST quota)
 * - Opens at most ONE single combined WebSocket connection for active/pending paper symbols
 * - Sends ZERO outgoing WS control frames (streams passed in URL handshake)
 * - Closes completely when symbol list is empty (0 connections, 0 bandwidth)
 * - Debounces symbol-set changes (600ms) + exponential backoff with jitter (2s..30s) + offline pause
 * - Coalesces ticks into a single batch callback (~750ms) so React renders smoothly once/sec
 */
export function useBinanceMarkStream(
  symbolsKey: string,
  onBatchTicks: (ticks: ReadonlyMap<string, RealtimePriceTick>) => void,
): BinanceStreamStatus {
  const onBatchRef = useRef(onBatchTicks);
  onBatchRef.current = onBatchTicks;

  const symbols = symbolsKey
    ? symbolsKey
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z0-9]{4,24}$/.test(s))
        .slice(0, MAX_STREAMS_PER_SOCKET)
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
    const streamPath = activeSymbols.map((s) => `${s.toLowerCase()}@markPrice@1s`).join('/');
    const wsUrl = `${BINANCE_FSTREAM_COMBINED}${streamPath}`;

    let disposed = false;
    let ws: WebSocket | null = null;
    let connectTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;
    let lastMessageAt = 0;
    let lastFlushAt = 0;

    const pendingTicks = new Map<string, RealtimePriceTick>();

    const flushTicks = () => {
      if (disposed) return;
      if (ws && ws.readyState === WebSocket.OPEN && lastMessageAt > 0 && Date.now() - lastMessageAt > STALE_WATCHDOG_MS) {
        // Silent-socket recovery with safe backoff
        try {
          ws.close();
        } catch {
          // ignore
        }
        return;
      }
      if (pendingTicks.size === 0) return;
      const batch = new Map(pendingTicks);
      pendingTicks.clear();
      const now = Date.now();
      lastFlushAt = now;
      setStatus((prev) =>
        prev.state === 'LIVE' && prev.symbolCount === activeSymbols.length
          ? { ...prev, lastTickAt: now }
          : { state: 'LIVE', symbolCount: activeSymbols.length, lastTickAt: now },
      );
      onBatchRef.current(batch);
    };

    const flushTimer = window.setInterval(flushTicks, BATCH_FLUSH_INTERVAL_MS);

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
      if (disposed) return;
      if (typeof WebSocket === 'undefined') return;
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
          // Do NOT reset reconnectAttempt here — wait until real data arrives in onmessage so silent sockets still escalate backoff
          lastMessageAt = Date.now();
        };

        socket.onmessage = (event) => {
          if (disposed || ws !== socket) return;
          try {
            const msg = JSON.parse(String(event.data)) as BinanceMarkPriceMessage;
            const d = msg?.data;
            if (!d || typeof d.s !== 'string') return;
            const markPrice = Number(d.p);
            if (!Number.isFinite(markPrice) || markPrice <= 0) return;
            reconnectAttempt = 0;
            const now = Date.now();
            lastMessageAt = now;
            const parsedFunding = d.r !== undefined ? Number(d.r) : undefined;
            const sym = d.s.toUpperCase();
            const prevTick = pendingTicks.get(sym);
            pendingTicks.set(sym, {
              symbol: sym,
              markPrice,
              high: prevTick?.high !== undefined ? Math.max(prevTick.high, markPrice) : markPrice,
              low: prevTick?.low !== undefined ? Math.min(prevTick.low, markPrice) : markPrice,
              fundingRate:
                parsedFunding !== undefined && Number.isFinite(parsedFunding)
                  ? parsedFunding
                  : prevTick?.fundingRate,
            });
            // Flush directly from WS onmessage (immune to Chromium/Brave background-tab setInterval throttling!)
            if (now - lastFlushAt >= BATCH_FLUSH_INTERVAL_MS) {
              flushTicks();
            }
          } catch {
            // ignore malformed frame
          }
        };

        socket.onerror = () => {
          // onclose handles backoff cleanly — avoid double-scheduling reconnects
        };

        socket.onclose = () => {
          if (ws === socket) ws = null;
          if (!disposed) {
            scheduleReconnect();
          }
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

    // Debounce initial open slightly so rapid multi-order batches share 1 clean connection
    connectTimer = window.setTimeout(() => {
      connectTimer = null;
      openSocket();
    }, SYMBOL_CHANGE_DEBOUNCE_MS);

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.clearInterval(flushTimer);
      if (connectTimer !== null) window.clearTimeout(connectTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore close errors
        }
        ws = null;
      }
    };
  }, [normalizedKey]);

  return status;
}
