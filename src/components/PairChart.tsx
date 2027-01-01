import { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import { ArrowsClockwise, LockSimple, WarningCircle } from '@phosphor-icons/react';
import type {
  LockedTradePlan,
  PairAnalysis,
  PairDetailChartResponse,
} from '../../shared/types';
import type { LiveKlineTick } from '../hooks/useBinanceDynamicStream';
import { formatLocalClock } from '../utils/format';
import { fetchPairChart } from '../services/dataClient';

interface PairChartProps {
  pair: PairAnalysis;
  activeLockedPlan?: LockedTradePlan | null;
  liveKline?: LiveKlineTick;
  syncKey?: number;
}

export function PairChart({ pair, activeLockedPlan, liveKline, syncKey }: PairChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const focusTriggerRef = useRef<(() => void) | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const deltaSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const cvdSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const chartMetaRef = useRef<{
    symbol: string;
    lastCandleTime: number;
    prevClosedCvd: number;
  } | null>(null);
  const [chartData, setChartData] = useState<PairDetailChartResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showKeyLevels, setShowKeyLevels] = useState(true);
  const [lowerMode, setLowerMode] = useState<'DELTA' | 'CVD'>('DELTA');
  const [reloadTick, setReloadTick] = useState(0);

  const prov = pair.tradePlan.provenance;
  const hasTriggerTime = Boolean(
    prov.triggerCandleTime &&
      pair.tradePlan.direction !== 'NEUTRAL' &&
      pair.tradePlan.archetype !== 'NO_SETUP',
  );

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    setLoading((prev) => (chartData?.symbol === pair.symbol ? prev : true));
    setError(null);
    setChartData((prev) => (prev?.symbol === pair.symbol ? prev : null));

    fetchPairChart(pair.symbol, controller.signal)
      .then((json) => {
        if (active) {
          setChartData(json);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!active || err?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Gagal memuat data chart M15.');
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [pair.symbol, reloadTick, syncKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !chartData || chartData.symbol !== pair.symbol || chartData.candles.length === 0) {
      return;
    }

    const tickPrecision =
      pair.tickSize > 0
        ? Math.min(8, Math.max(0, Math.round(-Math.log10(pair.tickSize))))
        : Math.min(pair.pricePrecision, 8);

    const chartHeight = el.clientHeight > 180 ? el.clientHeight : 290;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: chartHeight,
      layout: {
        background: { color: '#11161F' },
        textColor: '#94A3B8',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: '#1A2230' },
        horzLines: { color: '#1A2230' },
      },
      crosshair: {
        vertLine: { color: '#475569', width: 1, style: LineStyle.Dashed },
        horzLine: { color: '#475569', width: 1, style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: '#232D3F',
        scaleMargins: { top: 0.1, bottom: 0.28 },
      },
      timeScale: {
        borderColor: '#232D3F',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
      },
    });

    const candleTimes = new Set(chartData.candles.map((c) => c.time));
    const trigSec =
      hasTriggerTime && prov.triggerCandleTime ? Math.floor(prov.triggerCandleTime / 1000) : null;
    const slSec =
      hasTriggerTime && prov.slAnchorCandleTime ? Math.floor(prov.slAnchorCandleTime / 1000) : null;

    // Full-height subtle vertical spotlight column directly behind the exact "AWAL SINYAL" candle
    if (trigSec && candleTimes.has(trigSec)) {
      const spotlightSeries = chart.addSeries(HistogramSeries, {
        priceScaleId: 'spotlight',
        priceLineVisible: false,
        lastValueVisible: false,
        base: 0,
      });
      chart.priceScale('spotlight').applyOptions({
        visible: false,
        scaleMargins: { top: 0, bottom: 0 },
      });
      const spotColor =
        pair.tradePlan.direction === 'LONG'
          ? 'rgba(52, 211, 153, 0.16)'
          : 'rgba(251, 113, 133, 0.16)';
      spotlightSeries.setData(
        chartData.candles.map((c) => ({
          time: c.time as Time,
          value: c.time === trigSec ? 1 : 0,
          color: c.time === trigSec ? spotColor : 'rgba(0,0,0,0)',
        })),
      );
    }

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#34D399',
      downColor: '#FB7185',
      borderUpColor: '#34D399',
      borderDownColor: '#FB7185',
      wickUpColor: '#34D399',
      wickDownColor: '#FB7185',
      priceFormat: {
        type: 'price',
        precision: tickPrecision,
        minMove: pair.tickSize > 0 ? pair.tickSize : Math.pow(10, -tickPrecision),
      },
    });

    candleSeries.setData(
      chartData.candles.map((c) => ({
        time: c.time as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    candleSeriesRef.current = candleSeries;
    const lastCandle = chartData.candles[chartData.candles.length - 1];
    const prevCvdPoint =
      chartData.cvd.length >= 2 ? chartData.cvd[chartData.cvd.length - 2].value : 0;
    chartMetaRef.current = {
      symbol: chartData.symbol,
      lastCandleTime: lastCandle ? lastCandle.time : 0,
      prevClosedCvd: prevCvdPoint,
    };

    // Prominent "AWAL SINYAL" marker + "SL REF" marker (only when spaced far enough to avoid text overlap) + optional "LOCK" marker
    const markers: SeriesMarker<Time>[] = [];
    const MIN_LABEL_GAP_SEC = 6 * 900; // 6 M15 candles so labels never collide horizontally

    if (
      slSec &&
      candleTimes.has(slSec) &&
      (!trigSec || Math.abs(slSec - trigSec) >= MIN_LABEL_GAP_SEC)
    ) {
      markers.push({
        time: slSec as Time,
        position: pair.tradePlan.direction === 'LONG' ? 'belowBar' : 'aboveBar',
        color: '#F43F5E',
        shape: 'circle',
        size: 1,
        text: 'SL REF',
      });
    }

    if (trigSec && candleTimes.has(trigSec)) {
      const trigTag = prov.triggerLabel.includes('Sweep')
        ? 'AWAL · SWEEP'
        : prov.triggerLabel.includes('BOS')
          ? 'AWAL · BOS'
          : 'AWAL SINYAL';
      markers.push({
        time: trigSec as Time,
        position: pair.tradePlan.direction === 'LONG' ? 'belowBar' : 'aboveBar',
        color: pair.tradePlan.direction === 'LONG' ? '#34D399' : '#FB7185',
        shape: pair.tradePlan.direction === 'LONG' ? 'arrowUp' : 'arrowDown',
        size: 2,
        text: trigTag,
      });
    }

    if (activeLockedPlan) {
      const lockBucketSec = Math.floor(activeLockedPlan.lockedAt / 900_000) * 900;
      const nearestCandle = chartData.candles.reduce((best, c) =>
        Math.abs(c.time - lockBucketSec) < Math.abs(best.time - lockBucketSec) ? c : best,
      );
      if (Math.abs(nearestCandle.time - lockBucketSec) <= 3600 && nearestCandle.time !== trigSec) {
        const closeToTrig = Boolean(trigSec && Math.abs(nearestCandle.time - trigSec) < MIN_LABEL_GAP_SEC);
        const lockPos = closeToTrig
          ? activeLockedPlan.direction === 'LONG'
            ? 'aboveBar'
            : 'belowBar'
          : activeLockedPlan.direction === 'LONG'
            ? 'belowBar'
            : 'aboveBar';
        markers.push({
          time: nearestCandle.time as Time,
          position: lockPos,
          color: '#2DD4BF',
          shape: 'circle',
          size: 1,
          text: 'LOCK',
        });
      }
    }

    if (markers.length > 0) {
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      createSeriesMarkers(candleSeries, markers);
    }

    const ema20Series = chart.addSeries(LineSeries, {
      color: '#2DD4BF',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    ema20Series.setData(chartData.ema20.map((p) => ({ time: p.time as Time, value: p.value })));

    const ema50Series = chart.addSeries(LineSeries, {
      color: '#FBBF24',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    ema50Series.setData(chartData.ema50.map((p) => ({ time: p.time as Time, value: p.value })));

    const vwapSeries = chart.addSeries(LineSeries, {
      color: '#C084FC',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    vwapSeries.setData(chartData.vwap.map((p) => ({ time: p.time as Time, value: p.value })));

    if (lowerMode === 'DELTA') {
      const deltaSeries = chart.addSeries(HistogramSeries, {
        priceScaleId: 'delta',
        priceFormat: { type: 'volume' },
        priceLineVisible: false,
        lastValueVisible: false,
      });
      chart.priceScale('delta').applyOptions({
        scaleMargins: { top: 0.78, bottom: 0 },
      });
      deltaSeries.setData(
        chartData.candles.map((c) => ({
          time: c.time as Time,
          value: c.delta,
          color: c.delta >= 0 ? 'rgba(52, 211, 153, 0.5)' : 'rgba(251, 113, 133, 0.5)',
        })),
      );
      deltaSeriesRef.current = deltaSeries;
      cvdSeriesRef.current = null;
    } else {
      const cvdSeries = chart.addSeries(LineSeries, {
        priceScaleId: 'cvd',
        color: '#38BDF8',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      chart.priceScale('cvd').applyOptions({
        scaleMargins: { top: 0.78, bottom: 0.02 },
      });
      cvdSeries.setData(chartData.cvd.map((p) => ({ time: p.time as Time, value: p.value })));
      cvdSeriesRef.current = cvdSeries;
      deltaSeriesRef.current = null;
    }

    if (activeLockedPlan) {
      candleSeries.createPriceLine({
        price: activeLockedPlan.entryIdeal,
        color: '#2DD4BF',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'LOCK ENTRY',
      });
      candleSeries.createPriceLine({
        price: activeLockedPlan.stopLoss,
        color: '#FB7185',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'LOCK SL',
      });
      candleSeries.createPriceLine({
        price: activeLockedPlan.tp1,
        color: '#34D399',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `LOCK TP1 (1:${activeLockedPlan.netRR1.toFixed(1)})`,
      });
      candleSeries.createPriceLine({
        price: activeLockedPlan.tp2,
        color: '#6EE7B7',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: `LOCK TP2 (1:${activeLockedPlan.netRR2.toFixed(1)})`,
      });
    } else if (pair.tradePlan.direction !== 'NEUTRAL' && pair.tradePlan.archetype !== 'NO_SETUP') {
      candleSeries.createPriceLine({
        price: pair.tradePlan.entryIdeal,
        color: '#2DD4BF',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'LIMIT ENTRY',
      });
      candleSeries.createPriceLine({
        price: pair.tradePlan.stopLoss,
        color: '#FB7185',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'STOP LOSS',
      });
      candleSeries.createPriceLine({
        price: pair.tradePlan.tp1,
        color: '#34D399',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `TP1 (1:${pair.tradePlan.netRR1.toFixed(1)})`,
      });
      candleSeries.createPriceLine({
        price: pair.tradePlan.tp2,
        color: '#6EE7B7',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: `TP2 (1:${pair.tradePlan.netRR2.toFixed(1)})`,
      });
    }

    if (showKeyLevels) {
      for (const lvl of chartData.keyLevels) {
        candleSeries.createPriceLine({
          price: lvl.price,
          color: lvl.kind === 'pdh' || lvl.kind === 'resistance' ? '#64748B' : '#475569',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: lvl.label,
        });
      }
    }

    // Smart initial zoom: frame ~48 latest M15 candles AND guarantee the AWAL SINYAL & SL REF candles are clearly visible!
    const applySmartZoom = () => {
      const total = chartData.candles.length;
      const lastIdx = total - 1;
      const trigIdx = trigSec ? chartData.candles.findIndex((c) => c.time === trigSec) : -1;
      const slIdx = slSec ? chartData.candles.findIndex((c) => c.time === slSec) : -1;

      let fromIdx = Math.max(0, lastIdx - 48);
      if (trigIdx !== -1) fromIdx = Math.min(fromIdx, Math.max(0, trigIdx - 10));
      if (slIdx !== -1) fromIdx = Math.min(fromIdx, Math.max(0, slIdx - 8));

      chart.timeScale().setVisibleLogicalRange({
        from: fromIdx,
        to: lastIdx + 4,
      });
    };
    focusTriggerRef.current = applySmartZoom;

    let fitted = false;
    if (el.clientWidth > 100) {
      applySmartZoom();
      fitted = true;
    }

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w > 100) {
          chart.applyOptions({ width: w, ...(h > 180 ? { height: h } : {}) });
          if (!fitted) {
            applySmartZoom();
            fitted = true;
          }
        }
      }
    });
    observer.observe(el);

    return () => {
      focusTriggerRef.current = null;
      candleSeriesRef.current = null;
      deltaSeriesRef.current = null;
      cvdSeriesRef.current = null;
      chartMetaRef.current = null;
      observer.disconnect();
      chart.remove();
    };
  }, [
    chartData,
    pair.symbol,
    pair.tickSize,
    pair.pricePrecision,
    pair.tradePlan.direction,
    pair.tradePlan.archetype,
    pair.tradePlan.entryIdeal,
    pair.tradePlan.stopLoss,
    pair.tradePlan.tp1,
    pair.tradePlan.tp2,
    pair.tradePlan.netRR1,
    pair.tradePlan.netRR2,
    activeLockedPlan,
    showKeyLevels,
    lowerMode,
    hasTriggerTime,
    prov.triggerCandleTime,
    prov.slAnchorCandleTime,
    prov.triggerLabel,
  ]);

  // Smooth in-place 1s WebSocket candlestick & Delta/CVD updates (ZERO chart re-creation / flicker!)
  useEffect(() => {
    const meta = chartMetaRef.current;
    const cs = candleSeriesRef.current;
    if (!liveKline || !meta || !cs || meta.symbol !== pair.symbol) return;
    const timeSec = Math.floor(liveKline.openTime / 1000);
    if (!Number.isFinite(timeSec) || timeSec < meta.lastCandleTime) return;
    try {
      cs.update({
        time: timeSec as Time,
        open: liveKline.open,
        high: liveKline.high,
        low: liveKline.low,
        close: liveKline.close,
      });
      if (deltaSeriesRef.current) {
        deltaSeriesRef.current.update({
          time: timeSec as Time,
          value: liveKline.delta,
          color: liveKline.delta >= 0 ? 'rgba(52, 211, 153, 0.5)' : 'rgba(251, 113, 133, 0.5)',
        });
      }
      if (cvdSeriesRef.current) {
        cvdSeriesRef.current.update({
          time: timeSec as Time,
          value: meta.prevClosedCvd + liveKline.delta,
        });
      }
      if (timeSec > meta.lastCandleTime) {
        meta.lastCandleTime = timeSec;
      }
    } catch {
      // ignore out-of-order candle update during timeframe boundary rollover
    }
  }, [liveKline, pair.symbol, lowerMode]);

  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#11161F]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#171D28] px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-semibold text-slate-200">{pair.baseAsset} · M15</span>
          {liveKline && (
            <span
              title="Candle & Delta bergerak live via WebSocket Binance"
              className="inline-flex items-center gap-1 rounded border border-emerald-400/30 bg-emerald-400/12 px-1 py-0 text-[9px] font-semibold text-emerald-200"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              LIVE
            </span>
          )}
          {activeLockedPlan && (
            <span className="inline-flex items-center gap-1 rounded border border-teal-400/35 bg-teal-400/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-teal-200">
              <LockSimple size={9} weight="fill" /> LOCKED
            </span>
          )}
          {hasTriggerTime && prov.triggerCandleTime && (
            <button
              type="button"
              onClick={() => focusTriggerRef.current?.()}
              title="Klik untuk fokus ulang chart ke bar awal sinyal terbentuk"
              className={`num inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-semibold transition hover:brightness-110 ${
                pair.tradePlan.direction === 'LONG'
                  ? 'border-emerald-400/35 bg-emerald-400/14 text-emerald-200'
                  : 'border-rose-400/35 bg-rose-400/14 text-rose-200'
              }`}
            >
              {pair.tradePlan.direction === 'LONG' ? '▲' : '▼'} Awal {formatLocalClock(prov.triggerCandleTime)}
              {prov.barsSinceTrigger ? ` (${prov.barsSinceTrigger}b)` : ''}
            </button>
          )}
          <span className="inline-flex items-center gap-1 text-teal-300">
            <span className="h-0.5 w-2 bg-teal-300" /> E20
          </span>
          <span className="inline-flex items-center gap-1 text-amber-300">
            <span className="h-0.5 w-2 bg-amber-300" /> E50
          </span>
          <span className="inline-flex items-center gap-1 text-purple-300">
            <span className="h-0.5 w-2 border-t border-dashed border-purple-300" /> VWAP
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLowerMode((m) => (m === 'DELTA' ? 'CVD' : 'DELTA'))}
            className="cursor-pointer rounded-md border border-white/[0.08] bg-[#11161F] px-2 py-1 font-mono text-[10px] text-teal-200 transition hover:border-teal-400/35"
          >
            {lowerMode === 'DELTA' ? 'Delta' : 'CVD'}
          </button>
          <button
            type="button"
            onClick={() => setShowKeyLevels((v) => !v)}
            className={`cursor-pointer rounded-md border px-2 py-1 font-mono text-[10px] transition ${
              showKeyLevels
                ? 'border-teal-400/35 bg-teal-400/12 text-teal-200'
                : 'border-white/[0.08] bg-[#11161F] text-slate-400'
            }`}
          >
            H1/PDH
          </button>
          <button
            type="button"
            onClick={() => setReloadTick((t) => t + 1)}
            title="Muat ulang chart M15"
            className="cursor-pointer rounded-md border border-white/[0.08] bg-[#11161F] p-1 text-slate-400 hover:text-slate-200"
          >
            <ArrowsClockwise size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      <div className="relative h-[260px] w-full sm:h-[300px]">
        {(loading || chartData?.symbol !== pair.symbol) && !error && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#11161F]/90 text-xs text-slate-400">
            Memuat candlestick M15 {pair.symbol}...
          </div>
        )}
        {error && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[#11161F] p-4 text-center">
            <WarningCircle size={22} className="text-rose-300" />
            <p className="text-xs text-rose-200">{error}</p>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="cursor-pointer rounded-lg border border-white/10 bg-[#1B2332] px-3 py-1 text-[11px] text-slate-200"
            >
              Coba Lagi
            </button>
          </div>
        )}
        <div ref={containerRef} className="h-full w-full" />
      </div>
    </div>
  );
}
