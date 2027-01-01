import type { Direction, Grade, PairAnalysis } from './types.js';
import type {
  BacktestMinGrade,
  EntryExecutionKind,
  LiveQuoteFallback,
  PaperAccountMetrics,
  PaperAccountState,
  PaperCloseReason,
  PaperConfig,
  PaperOrder,
  PaperOrderSource,
  PaperPosition,
  PaperTradeRecord,
} from './paperTypes.js';

export const DEFAULT_PAPER_CONFIG: PaperConfig = {
  initialBalance: 150,
  leverageMode: 'AUTO',
  leverage: 10,
  maxPositions: 10,
  riskPerTradeUsd: 5,
  autoTradeAAPlus: true,
  autoMinGrade: 'A',
  pendingTtlMinutes: 60,
  makerFeeRate: 0.0002, // Binance USD-M VIP0 Maker 0.02%
  takerFeeRate: 0.0005, // Binance USD-M VIP0 Taker 0.05%
  excludeBtc: true,
  requireH4Alignment: true,
  requireTrendEnergy: true,
  requireCoreSetup: true,
  maxSameDirection: 3,
};

const MAINT_MARGIN_RATE = 0.005; // 0.5% conservative Binance tier-1 isolated MMR + liquidation fee buffer
const COOLDOWN_AFTER_CLOSE_MS = 30 * 60_000; // 2 M15 bars cooldown per symbol after closing
const EIGHT_HOURS_MS = 8 * 3_600_000;
const MAX_EXECUTED_HISTORY = 300;
const MAX_CANCELLED_HISTORY = 60;

export interface PriceBar {
  open?: number;
  high: number;
  low: number;
  close: number;
  time: number;
  /** Optional funding rate active when an 8h funding settlement occurs on this bar */
  fundingRate?: number;
  /** Optional exact timestamp of an 8h funding settlement occurring inside this bar */
  fundingEventTime?: number;
}

export interface ComputedOrderSizing {
  leverage: number;
  qty: number;
  notionalUsd: number;
  marginUsd: number;
  liqPrice: number;
  liqBeforeSl: boolean;
  effectiveRiskUsd: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundToPrecision(price: number, precision: number): number {
  const p = clamp(Math.round(precision || 4), 0, 8);
  return Number(price.toFixed(p));
}

function uid(prefix: string, symbol: string, now: number): string {
  return `${prefix}-${symbol}-${now}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Realistic Binance Stop-Market / Market-Order adverse slippage fraction from symbol spread */
export function estimateMarketSlippageFrac(spreadBps?: number): number {
  const halfSpreadBps = Number.isFinite(spreadBps) && (spreadBps ?? 0) > 0 ? (spreadBps! / 2) : 1.0;
  // Minimum 1.5 bps (0.015%), capped at 12 bps (0.12%)
  return clamp((halfSpreadBps + 1.0) / 10_000, 0.00015, 0.0012);
}

/** Apply adverse execution slippage for Market / Stop-Market orders */
function applyAdverseSlippage(
  price: number,
  side: 'BUY' | 'SELL',
  spreadBps: number,
  precision: number,
): number {
  const slip = estimateMarketSlippageFrac(spreadBps);
  const raw = side === 'BUY' ? price * (1 + slip) : price * (1 - slip);
  return roundToPrecision(Math.max(0.00000001, raw), precision);
}

export function sanitizePaperConfig(partial?: Partial<PaperConfig>): PaperConfig {
  const base = { ...DEFAULT_PAPER_CONFIG, ...partial };
  return {
    initialBalance: clamp(Number(base.initialBalance) || 150, 10, 1_000_000),
    leverageMode: base.leverageMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
    leverage: clamp(Math.round(Number(base.leverage) || 10), 1, 125),
    maxPositions: clamp(Math.round(Number(base.maxPositions) || 10), 1, 30),
    riskPerTradeUsd: clamp(Number(base.riskPerTradeUsd) || 5, 0.5, 100_000),
    autoTradeAAPlus: Boolean(base.autoTradeAAPlus),
    autoMinGrade: base.autoMinGrade === 'A+' ? 'A+' : 'A',
    pendingTtlMinutes: clamp(Math.round(Number(base.pendingTtlMinutes) || 60), 15, 480),
    makerFeeRate: clamp(
      Number.isFinite(Number(base.makerFeeRate)) ? Number(base.makerFeeRate) : 0.0002,
      0,
      0.01,
    ),
    takerFeeRate: clamp(
      Number.isFinite(Number(base.takerFeeRate)) ? Number(base.takerFeeRate) : 0.0005,
      0,
      0.01,
    ),
    excludeBtc: base.excludeBtc !== undefined ? Boolean(base.excludeBtc) : true,
    requireH4Alignment:
      base.requireH4Alignment !== undefined ? Boolean(base.requireH4Alignment) : true,
    requireTrendEnergy:
      base.requireTrendEnergy !== undefined ? Boolean(base.requireTrendEnergy) : true,
    requireCoreSetup:
      base.requireCoreSetup !== undefined ? Boolean(base.requireCoreSetup) : true,
    maxSameDirection: clamp(
      Number.isFinite(Number(base.maxSameDirection)) ? Math.round(Number(base.maxSameDirection)) : 3,
      0,
      30,
    ),
  };
}

/**
 * Principled institutional auto-entry quality filter shared identically by Live Paper Trading
 * and Historical Walk-Forward Backtesting.
 */
export function passesAutoEntryFilter(pair: PairAnalysis, config: PaperConfig): boolean {
  const dir = pair.tradePlan.direction;
  if (dir === 'NEUTRAL' || pair.tradePlan.archetype === 'NO_SETUP') return false;
  if (config.excludeBtc && pair.symbol === 'BTCUSDT') return false;
  if (config.requireH4Alignment && pair.h4Bias !== dir) return false;
  if (config.requireTrendEnergy && (pair.adxM15 < 20 || pair.m15AtrPct < 0.7)) return false;
  if (
    config.requireCoreSetup &&
    pair.tradePlan.archetype !== 'VWAP_PULLBACK' &&
    pair.tradePlan.archetype !== 'HTF_BREAK_RETEST'
  ) {
    return false;
  }
  return true;
}

export interface AutoEntryStatus {
  kind: 'OPEN' | 'PENDING' | 'ELIGIBLE' | 'WAIT' | 'SKIP';
  label: string;
  detail: string;
}

function shortSetupLabel(archetype: PairAnalysis['tradePlan']['archetype']): string {
  switch (archetype) {
    case 'LIQUIDITY_SWEEP':
      return 'Liq Sweep';
    case 'SQUEEZE_EXPANSION':
      return 'BB Squeeze';
    case 'MEAN_REVERSION':
      return 'Mean Rev';
    case 'NO_SETUP':
      return 'No Setup';
    case 'VWAP_PULLBACK':
      return 'VWAP Pullback';
    case 'HTF_BREAK_RETEST':
      return 'Break & Retest';
  }
}

/**
 * Single-source-of-truth status explaining why a pair IS or IS NOT auto-ordered
 * by Live Paper Trading (matches processLiveScanTick & passesAutoEntryFilter 1:1).
 * Returns null for non-A/A+ pairs that have no active position or pending order.
 */
export function getAutoEntryStatus(
  pair: PairAnalysis,
  account: PaperAccountState,
  now = Date.now(),
): AutoEntryStatus | null {
  if (account.openPositions.some((p) => p.symbol === pair.symbol)) {
    return {
      kind: 'OPEN',
      label: 'AKTIF',
      detail: 'Posisi sedang aktif berjalan di Paper Trading Desk.',
    };
  }
  if (account.pendingOrders.some((o) => o.symbol === pair.symbol)) {
    return {
      kind: 'PENDING',
      label: 'PENDING',
      detail: 'Pending Limit Order sedang antre di Paper Trading Desk.',
    };
  }

  // Only show Auto-Entry eligibility/skip indicator for Prime (A+ / A) signals
  if (pair.grade !== 'A+' && pair.grade !== 'A') return null;

  const cfg = account.config;
  if (!cfg.autoTradeAAPlus) {
    return {
      kind: 'SKIP',
      label: 'Auto OFF',
      detail: 'Mode Auto A/A+ di Paper Trading sedang nonaktif.',
    };
  }

  if (cfg.autoMinGrade === 'A+' && pair.grade !== 'A+') {
    return {
      kind: 'SKIP',
      label: 'Filter A+',
      detail: 'Filter Paper Desk hanya mengizinkan Grade A+ (pair ini Grade A).',
    };
  }

  const dir = pair.tradePlan.direction;
  const archetype = pair.tradePlan.archetype;
  const shortReasons: string[] = [];
  const fullReasons: string[] = [];

  if (dir === 'NEUTRAL' || archetype === 'NO_SETUP') {
    shortReasons.push('No Setup');
    fullReasons.push('belum ada arah/setup aktif');
  } else {
    if (cfg.excludeBtc && pair.symbol === 'BTCUSDT') {
      shortReasons.push('BTC Kompas');
      fullReasons.push('BTC dikecualikan (dipakai sebagai kompas arah)');
    }
    if (cfg.requireH4Alignment && pair.h4Bias !== dir) {
      shortReasons.push('Beda H4');
      fullReasons.push(`bias H4 (${pair.h4Bias}) tidak searah ${dir}`);
    }
    if (
      cfg.requireCoreSetup &&
      archetype !== 'VWAP_PULLBACK' &&
      archetype !== 'HTF_BREAK_RETEST'
    ) {
      shortReasons.push(shortSetupLabel(archetype));
      fullReasons.push(`setup ${shortSetupLabel(archetype)} dilewati (hanya Pullback & Break)`);
    }
    if (cfg.requireTrendEnergy) {
      if (pair.adxM15 < 20) {
        shortReasons.push('ADX<20');
        fullReasons.push(`ADX M15 ${pair.adxM15.toFixed(0)} < 20`);
      }
      if (pair.m15AtrPct < 0.7) {
        shortReasons.push('ATR<0.7%');
        fullReasons.push(`ATR M15 ${pair.m15AtrPct.toFixed(2)}% < 0.70%`);
      }
    }
  }

  if (shortReasons.length > 0) {
    const label =
      shortReasons.length === 1
        ? shortReasons[0]
        : `${shortReasons[0]} +${shortReasons.length - 1}`;
    return {
      kind: 'SKIP',
      label,
      detail: `Tertahan filter Auto-Entry: ${fullReasons.join(' · ')}. Tetap bisa klik Order Paper manual.`,
    };
  }

  // Quality filters all passed — check live account runtime constraints
  const cooldownUntil = account.symbolCooldownUntil[pair.symbol] ?? 0;
  if (cooldownUntil > now) {
    const mins = Math.max(1, Math.ceil((cooldownUntil - now) / 60_000));
    return {
      kind: 'WAIT',
      label: `Jeda ${mins}m`,
      detail: `Cooldown ${mins} menit setelah posisi sebelumnya ditutup agar tidak langsung re-entry.`,
    };
  }

  if (dir !== 'NEUTRAL' && !passesDirectionalExposureCap(account, dir)) {
    return {
      kind: 'WAIT',
      label: `Maks ${cfg.maxSameDirection} ${dir}`,
      detail: `Batas maksimal ${cfg.maxSameDirection} posisi/order searah ${dir} sudah tercapai.`,
    };
  }

  if (account.openPositions.length + account.pendingOrders.length >= cfg.maxPositions) {
    return {
      kind: 'WAIT',
      label: 'Slot Penuh',
      detail: `Slot maksimal Paper Trading (${cfg.maxPositions}/${cfg.maxPositions}) sudah terisi penuh.`,
    };
  }

  const metrics = computeAccountMetrics(account);
  const spreadBps = Number.isFinite(pair.spreadBps) && pair.spreadBps > 0 ? pair.spreadBps : 2.0;
  const sizing =
    dir !== 'NEUTRAL'
      ? computeOrderSizing(
          cfg,
          metrics.availableBalance,
          dir,
          pair.tradePlan.entryIdeal,
          pair.tradePlan.stopLoss,
          spreadBps,
          account.walletBalance,
        )
      : null;
  if (!sizing) {
    return {
      kind: 'WAIT',
      label: 'Margin Kurang',
      detail: 'Margin tersedia belum cukup untuk order minimal $5 notional.',
    };
  }

  return {
    kind: 'ELIGIBLE',
    label: 'AUTO ✓',
    detail: 'Lolos seluruh filter Auto-Entry — siap dipasang Limit Order pada scan berikutnya.',
  };
}

/** Prevents correlated crypto beta pile-up (e.g., 10 simultaneous LONGs blowing up on one BTC wick) */
export function passesDirectionalExposureCap(
  account: PaperAccountState,
  direction: Exclude<Direction, 'NEUTRAL'>,
): boolean {
  const cap = account.config.maxSameDirection;
  if (!cap || cap <= 0) return true;
  const currentSameDir =
    account.openPositions.filter((p) => p.direction === direction).length +
    account.pendingOrders.filter((o) => o.direction === direction).length;
  return currentSameDir < cap;
}

export function createInitialPaperAccount(
  partialConfig?: Partial<PaperConfig>,
): PaperAccountState {
  const config = sanitizePaperConfig(partialConfig);
  return {
    config,
    walletBalance: config.initialBalance,
    peakEquity: config.initialBalance,
    maxDrawdownPct: 0,
    pendingOrders: [],
    openPositions: [],
    history: [],
    symbolCooldownUntil: {},
    lastTickAt: null,
  };
}

export function computePositionUnrealizedPnl(pos: PaperPosition, markPrice = pos.markPrice): number {
  if (pos.remainingQty <= 0 || markPrice <= 0) return 0;
  return pos.direction === 'LONG'
    ? (markPrice - pos.entryPrice) * pos.remainingQty
    : (pos.entryPrice - markPrice) * pos.remainingQty;
}

export function computeAccountMetrics(account: PaperAccountState): PaperAccountMetrics {
  const usedMargin = account.openPositions.reduce((s, p) => s + p.marginUsd, 0);
  const pendingMargin = account.pendingOrders.reduce((s, o) => s + o.marginUsd, 0);
  const unrealizedPnl = account.openPositions.reduce(
    (s, p) => s + computePositionUnrealizedPnl(p),
    0,
  );
  const equity = Math.max(0, account.walletBalance + unrealizedPnl);
  const availableBalance = Math.max(0, account.walletBalance - usedMargin - pendingMargin);

  const executedTrades = account.history.filter(
    (h) => h.reason !== 'EXPIRED' && h.reason !== 'CANCELLED',
  );
  const wins = executedTrades.filter((h) => h.netPnlUsd > 0);
  const losses = executedTrades.filter((h) => h.netPnlUsd <= 0);
  const grossWin = wins.reduce((s, h) => s + h.netPnlUsd, 0);
  const grossLoss = Math.abs(losses.reduce((s, h) => s + h.netPnlUsd, 0));

  const profitFactor =
    grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99.9 : 0;

  const totalFeesPaid =
    account.history.reduce((s, h) => s + h.feesPaid, 0) +
    account.openPositions.reduce((s, p) => s + p.feesPaid, 0);

  const totalFundingPnl =
    account.history.reduce((s, h) => s + (h.fundingPnlUsd ?? 0), 0) +
    account.openPositions.reduce((s, p) => s + (p.fundingPnlUsd ?? 0), 0);

  const liquidationsCount = executedTrades.filter((h) => h.reason === 'LIQUIDATED').length;
  const totalNetPnl = equity - account.config.initialBalance;
  const totalReturnPct =
    account.config.initialBalance > 0
      ? (totalNetPnl / account.config.initialBalance) * 100
      : 0;

  return {
    walletBalance: account.walletBalance,
    unrealizedPnl,
    equity,
    usedMargin,
    pendingMargin,
    availableBalance,
    totalNetPnl,
    totalReturnPct,
    usedSlots: account.openPositions.length + account.pendingOrders.length,
    maxSlots: account.config.maxPositions,
    closedTrades: executedTrades.length,
    winCount: wins.length,
    lossCount: losses.length,
    winRatePct: executedTrades.length > 0 ? (wins.length / executedTrades.length) * 100 : 0,
    profitFactor,
    totalFeesPaid,
    totalFundingPnl,
    maxDrawdownPct: account.maxDrawdownPct,
    liquidationsCount,
  };
}

export function computeOrderSizing(
  config: PaperConfig,
  availableBalance: number,
  direction: Exclude<Direction, 'NEUTRAL'>,
  entryPrice: number,
  stopLoss: number,
  spreadBps = 2.0,
  walletBalance = availableBalance,
): ComputedOrderSizing | null {
  if (entryPrice <= 0 || stopLoss <= 0 || availableBalance < 1) return null;
  if (direction === 'LONG' && stopLoss >= entryPrice) return null;
  if (direction === 'SHORT' && stopLoss <= entryPrice) return null;

  const stopDistPct = Math.abs(entryPrice - stopLoss) / entryPrice;
  if (stopDistPct < 0.0005) return null;

  const slSlippage = estimateMarketSlippageFrac(spreadBps);
  const slCostFrac = stopDistPct + config.makerFeeRate + config.takerFeeRate + slSlippage;
  const desiredNotional = config.riskPerTradeUsd / slCostFrac;

  let leverage = clamp(Math.round(config.leverage), 1, 125);
  if (config.leverageMode === 'AUTO') {
    // Choose minimum leverage needed so isolated margin fits wallet/maxPositions cleanly,
    // while strictly capping leverage so Liq Price stays >= 1.35x stop distance (never Liq < SL).
    const refWallet = Math.max(availableBalance, walletBalance, config.initialBalance * 0.25);
    const slotBudget = Math.max(4, (refWallet * 0.85) / Math.max(1, config.maxPositions));
    const neededLev = Math.ceil(desiredNotional / slotBudget);
    const maxSafeLev = Math.max(
      1,
      Math.floor(1 / (stopDistPct * 1.35 + MAINT_MARGIN_RATE)),
    );
    leverage = clamp(Math.min(Math.max(2, neededLev), maxSafeLev), 1, 125);
  }

  // Exact Binance Isolated Margin + 2x Taker fee buffer so even 125x NEVER produces negative availableBalance
  const marginAndFeeRate = 1 / leverage + 2 * config.takerFeeRate;
  const maxNotionalByMargin = Math.max(0, availableBalance) / marginAndFeeRate;
  const notionalUsd = Math.min(desiredNotional, maxNotionalByMargin);

  // Binance USD-M Futures minimum notional is 5 USDT
  if (!Number.isFinite(notionalUsd) || notionalUsd < 5) return null;

  const qty = notionalUsd / entryPrice;
  const marginUsd = notionalUsd / leverage;

  // Conservative Binance Isolated Liquidation approximation (1/lev - MMR)
  const liqMovePct = Math.max(0.002, 1 / leverage - MAINT_MARGIN_RATE);
  const liqPrice =
    direction === 'LONG'
      ? entryPrice * (1 - liqMovePct)
      : entryPrice * (1 + liqMovePct);
  const liqBeforeSl =
    direction === 'LONG' ? liqPrice >= stopLoss : liqPrice <= stopLoss;

  const effectiveRiskUsd = Math.min(marginUsd + notionalUsd * config.takerFeeRate, notionalUsd * slCostFrac);

  return {
    leverage,
    qty,
    notionalUsd,
    marginUsd,
    liqPrice,
    liqBeforeSl,
    effectiveRiskUsd,
  };
}

function updateDrawdownStats(account: PaperAccountState): PaperAccountState {
  const m = computeAccountMetrics(account);
  const peakEquity = Math.max(account.peakEquity, m.equity);
  const ddPct = peakEquity > 0 ? ((peakEquity - m.equity) / peakEquity) * 100 : 0;
  return {
    ...account,
    peakEquity,
    maxDrawdownPct: Math.max(account.maxDrawdownPct, ddPct),
  };
}

/** Keeps executed trades up to 300 without letting expired/cancelled pending orders evict real trade history */
function appendHistory(
  history: PaperTradeRecord[],
  record: PaperTradeRecord,
): PaperTradeRecord[] {
  const merged = [record, ...history];
  const executed: PaperTradeRecord[] = [];
  const inactive: PaperTradeRecord[] = [];
  for (const r of merged) {
    if (r.reason === 'EXPIRED' || r.reason === 'CANCELLED') {
      if (inactive.length < MAX_CANCELLED_HISTORY) inactive.push(r);
    } else if (executed.length < MAX_EXECUTED_HISTORY) {
      executed.push(r);
    }
  }
  return [...executed, ...inactive].sort((a, b) => b.closedAt - a.closedAt);
}

export function placeLimitOrder(
  account: PaperAccountState,
  pair: PairAnalysis,
  source: PaperOrderSource,
  now = Date.now(),
  ttlMsOverride?: number,
): { account: PaperAccountState; order: PaperOrder | null; error?: string } {
  const tp = pair.tradePlan;
  if (tp.direction === 'NEUTRAL' || tp.archetype === 'NO_SETUP') {
    return { account, order: null, error: 'Pair belum memiliki setup directional aktif.' };
  }

  const usedSlots = account.openPositions.length + account.pendingOrders.length;
  if (usedSlots >= account.config.maxPositions) {
    return {
      account,
      order: null,
      error: `Slot maksimal (${account.config.maxPositions}) sudah penuh.`,
    };
  }

  const hasExisting =
    account.openPositions.some((p) => p.symbol === pair.symbol) ||
    account.pendingOrders.some((o) => o.symbol === pair.symbol);
  if (hasExisting) {
    return {
      account,
      order: null,
      error: `${pair.baseAsset} sudah memiliki posisi atau pending order aktif.`,
    };
  }

  const metrics = computeAccountMetrics(account);
  const spreadBps = Number.isFinite(pair.spreadBps) && pair.spreadBps > 0 ? pair.spreadBps : 2.0;
  const sizing = computeOrderSizing(
    account.config,
    metrics.availableBalance,
    tp.direction,
    tp.entryIdeal,
    tp.stopLoss,
    spreadBps,
    account.walletBalance,
  );
  if (!sizing) {
    return {
      account,
      order: null,
      error: 'Margin tersedia tidak mencukupi untuk order minimal $5 notional.',
    };
  }

  const ttlMs = ttlMsOverride ?? account.config.pendingTtlMinutes * 60_000;
  const order: PaperOrder = {
    id: uid('ORD', pair.symbol, now),
    symbol: pair.symbol,
    baseAsset: pair.baseAsset,
    direction: tp.direction,
    grade: pair.grade,
    score: pair.finalScore,
    archetype: tp.archetype,
    source,
    leverage: sizing.leverage,
    limitPrice: tp.entryIdeal,
    stopLoss: tp.stopLoss,
    tp1: tp.tp1,
    tp2: tp.tp2,
    liqPrice: sizing.liqPrice,
    liqBeforeSl: sizing.liqBeforeSl,
    qty: sizing.qty,
    notionalUsd: sizing.notionalUsd,
    marginUsd: sizing.marginUsd,
    riskUsd: sizing.effectiveRiskUsd,
    spreadBps,
    pricePrecision: pair.pricePrecision,
    lastMarkPrice: pair.markPrice,
    createdAt: now,
    expiresAt: now + ttlMs,
  };

  return {
    account: {
      ...account,
      pendingOrders: [order, ...account.pendingOrders],
    },
    order,
  };
}

export function cancelPendingOrder(
  account: PaperAccountState,
  orderId: string,
  now = Date.now(),
  reason: 'CANCELLED' | 'EXPIRED' = 'CANCELLED',
): PaperAccountState {
  const target = account.pendingOrders.find((o) => o.id === orderId);
  if (!target) return account;

  const rec: PaperTradeRecord = {
    id: target.id,
    symbol: target.symbol,
    baseAsset: target.baseAsset,
    direction: target.direction,
    grade: target.grade,
    score: target.score,
    archetype: target.archetype,
    source: target.source,
    leverage: target.leverage,
    entryPrice: target.limitPrice,
    exitPrice: target.lastMarkPrice,
    qty: target.qty,
    notionalUsd: target.notionalUsd,
    marginUsed: target.marginUsd,
    tp1Hit: false,
    reason,
    netPnlUsd: 0,
    roePct: 0,
    rMultiple: 0,
    feesPaid: 0,
    fundingPnlUsd: 0,
    pricePrecision: target.pricePrecision,
    openedAt: target.createdAt,
    closedAt: now,
  };

  return {
    ...account,
    pendingOrders: account.pendingOrders.filter((o) => o.id !== orderId),
    history: appendHistory(account.history, rec),
  };
}

/**
 * Settles Binance 8-hour funding fee when an open position crosses 00:00 / 08:00 / 16:00 UTC
 * (or an explicit historical fundingEventTime). Positive funding: LONG pays, SHORT receives.
 */
function settlePositionFunding(
  walletBalance: number,
  pos: PaperPosition,
  barTime: number,
  markPrice: number,
  fundingRate?: number,
  fundingEventTime?: number,
): { walletBalance: number; position: PaperPosition } {
  if (fundingRate === undefined || !Number.isFinite(fundingRate) || fundingRate === 0) {
    return { walletBalance, position: pos };
  }

  let shouldSettle = false;
  let settledAt = barTime;

  if (fundingEventTime !== undefined) {
    if (fundingEventTime > pos.lastFundingSettledAt && fundingEventTime <= barTime) {
      shouldSettle = true;
      settledAt = fundingEventTime;
    }
  } else {
    const prevBucket = Math.floor(pos.lastFundingSettledAt / EIGHT_HOURS_MS);
    const currBucket = Math.floor(barTime / EIGHT_HOURS_MS);
    if (currBucket > prevBucket) {
      shouldSettle = true;
      settledAt = currBucket * EIGHT_HOURS_MS;
    }
  }

  if (!shouldSettle) return { walletBalance, position: pos };

  const notional = pos.remainingQty * markPrice;
  // Positive fundingRate => LONG pays (-), SHORT receives (+)
  const rawFundingDelta = (pos.direction === 'LONG' ? -1 : 1) * notional * fundingRate;
  // Clamp wallet floor honestly
  const nextWallet = Math.max(0, walletBalance + rawFundingDelta);
  const actualFundingDelta = nextWallet - walletBalance;

  return {
    walletBalance: nextWallet,
    position: {
      ...pos,
      fundingPnlUsd: (pos.fundingPnlUsd ?? 0) + actualFundingDelta,
      lastFundingSettledAt: settledAt,
    },
  };
}

function finalizePosition(
  walletBalance: number,
  pos: PaperPosition,
  rawTriggerPrice: number,
  reason: PaperCloseReason,
  closedAt: number,
  config: PaperConfig,
): { walletBalance: number; record: PaperTradeRecord } {
  const isLong = pos.direction === 'LONG';
  let exitPrice = rawTriggerPrice;
  let finalDelta = 0;
  let exitFee = 0;

  if (reason === 'LIQUIDATED') {
    // Isolated Margin: entire remaining isolated margin is wiped (liquidation clearance fee absorbed within margin)
    finalDelta = -pos.marginUsd;
    exitFee = 0;
  } else {
    // Apply realistic adverse slippage on Stop-Market SL/BE and Market Close (Limit TP2 gets exact limit price)
    const isMarketExit = reason === 'SL_HIT' || reason === 'TP1_BE' || reason === 'MANUAL_CLOSE';
    if (isMarketExit) {
      exitPrice = applyAdverseSlippage(
        rawTriggerPrice,
        isLong ? 'SELL' : 'BUY',
        pos.spreadBps || 2.0,
        pos.pricePrecision,
      );
    }

    const grossFinal = isLong
      ? (exitPrice - pos.entryPrice) * pos.remainingQty
      : (pos.entryPrice - exitPrice) * pos.remainingQty;
    const feeRate = reason === 'TP2_HIT' ? config.makerFeeRate : config.takerFeeRate;
    exitFee = pos.remainingQty * exitPrice * feeRate;

    // Isolated Margin invariant: single isolated position can NEVER lose more than its remaining margin
    finalDelta = Math.max(-pos.marginUsd, grossFinal - exitFee);
  }

  const nextWallet = Math.max(0, walletBalance + finalDelta);
  const actualWalletDelta = nextWallet - walletBalance;
  const totalFees = pos.feesPaid + exitFee;
  const fundingPnl = pos.fundingPnlUsd ?? 0;

  // Exact conservation identity:
  // walletChangeForTrade = -entryFeePaid + realizedPartialPnl + fundingPnl + actualWalletDelta
  const totalNetPnl = pos.realizedPartialPnl + fundingPnl + actualWalletDelta - pos.entryFeePaid;
  const initialMargin = pos.initialNotionalUsd / Math.max(1, pos.leverage);
  const roePct = initialMargin > 0 ? (totalNetPnl / initialMargin) * 100 : 0;
  const rMultiple = pos.riskUsd > 0 ? totalNetPnl / pos.riskUsd : 0;

  const record: PaperTradeRecord = {
    id: pos.id,
    symbol: pos.symbol,
    baseAsset: pos.baseAsset,
    direction: pos.direction,
    grade: pos.grade,
    score: pos.score,
    archetype: pos.archetype,
    source: pos.source,
    entryExecution: pos.entryExecution ?? 'MAKER',
    leverage: pos.leverage,
    entryPrice: pos.entryPrice,
    exitPrice,
    qty: pos.initialQty,
    notionalUsd: pos.initialNotionalUsd,
    marginUsed: initialMargin,
    tp1Hit: pos.tp1Hit,
    reason,
    netPnlUsd: totalNetPnl,
    roePct,
    rMultiple,
    feesPaid: totalFees,
    fundingPnlUsd: fundingPnl,
    pricePrecision: pos.pricePrecision,
    openedAt: pos.openedAt,
    closedAt,
  };

  return { walletBalance: nextWallet, record };
}

export function closePositionMarket(
  account: PaperAccountState,
  positionId: string,
  now = Date.now(),
): PaperAccountState {
  const pos = account.openPositions.find((p) => p.id === positionId);
  if (!pos) return account;

  const { walletBalance, record } = finalizePosition(
    account.walletBalance,
    pos,
    pos.markPrice,
    'MANUAL_CLOSE',
    now,
    account.config,
  );

  return updateDrawdownStats({
    ...account,
    walletBalance,
    openPositions: account.openPositions.filter((p) => p.id !== positionId),
    history: appendHistory(account.history, record),
    symbolCooldownUntil: {
      ...account.symbolCooldownUntil,
      [pos.symbol]: now + COOLDOWN_AFTER_CLOSE_MS,
    },
  });
}

/**
 * Evaluates a single price bar against an open position using conservative institutional order:
 * 0) 8h Funding Settlement (if crossed) -> 1) Liquidation -> 2) Stop Loss / Break-Even (with real slippage)
 * -> 3) TP1 (50% Maker Limit + move SL to fee-covered BE) -> 4) TP2 (50% Maker Limit runner)
 */
export function evaluatePositionAgainstBar(
  walletBalance: number,
  pos: PaperPosition,
  bar: PriceBar,
  config: PaperConfig,
  allowTakeProfit = true,
): { walletBalance: number; position: PaperPosition | null; closedRecord: PaperTradeRecord | null } {
  const isLong = pos.direction === 'LONG';

  // 0. Settle Binance 8-hour funding fee if crossed during this bar
  const funded = settlePositionFunding(
    walletBalance,
    pos,
    bar.time,
    bar.close,
    bar.fundingRate,
    bar.fundingEventTime,
  );
  let nextWallet = funded.walletBalance;
  let updatedPos = funded.position;

  // 1. Liquidation vs Stop Loss exact physical ordering:
  // On Binance Futures, Liquidation only beats SL if Liq is closer to entry than SL (liqBeforeSl),
  // OR if price gapped past Liq on bar open. Otherwise Stop Loss triggers FIRST before price reaches Liq!
  const hitLiq = isLong ? bar.low <= updatedPos.liqPrice : bar.high >= updatedPos.liqPrice;
  const gappedPastLiq =
    bar.open !== undefined &&
    (isLong ? bar.open <= updatedPos.liqPrice : bar.open >= updatedPos.liqPrice);
  const hitSl = isLong ? bar.low <= updatedPos.stopLoss : bar.high >= updatedPos.stopLoss;

  if (hitLiq && (updatedPos.liqBeforeSl || gappedPastLiq || !hitSl)) {
    const res = finalizePosition(nextWallet, updatedPos, updatedPos.liqPrice, 'LIQUIDATED', bar.time, config);
    return { walletBalance: res.walletBalance, position: null, closedRecord: res.record };
  }

  // 2. Stop Loss / Break-Even check SECOND (conservative: SL wins over TP if both touched inside same bar)
  if (hitSl) {
    const reason: PaperCloseReason = updatedPos.tp1Hit ? 'TP1_BE' : 'SL_HIT';
    const res = finalizePosition(nextWallet, updatedPos, updatedPos.stopLoss, reason, bar.time, config);
    return { walletBalance: res.walletBalance, position: null, closedRecord: res.record };
  }

  updatedPos = {
    ...updatedPos,
    markPrice: bar.close,
    lastUpdatedAt: bar.time,
  };

  if (allowTakeProfit) {
    let triggeredTp1ThisBar = false;

    // 3. TP1: close 50% at TP1 Limit (Maker 0.02%, 0 slippage) & trail SL to fee+slippage covered Break-Even
    const hitTp1 =
      !updatedPos.tp1Hit && (isLong ? bar.high >= updatedPos.tp1 : bar.low <= updatedPos.tp1);
    if (hitTp1) {
      triggeredTp1ThisBar = true;
      const closeQty = updatedPos.remainingQty * 0.5;
      const gross1 = isLong
        ? (updatedPos.tp1 - updatedPos.entryPrice) * closeQty
        : (updatedPos.entryPrice - updatedPos.tp1) * closeQty;
      const fee1 = closeQty * updatedPos.tp1 * config.makerFeeRate;
      const net1 = gross1 - fee1;
      nextWallet = Math.max(0, nextWallet + net1);

      const entryFeeRate =
        updatedPos.entryExecution === 'TAKER' ? config.takerFeeRate : config.makerFeeRate;
      const slipFrac = estimateMarketSlippageFrac(updatedPos.spreadBps);
      const beOffset = entryFeeRate + config.takerFeeRate + slipFrac + 0.0002;
      const rawBeStop = isLong
        ? updatedPos.entryPrice * (1 + beOffset)
        : updatedPos.entryPrice * (1 - beOffset);
      // Cap BE safely strictly before TP1
      const cappedBeStop = isLong
        ? Math.min(rawBeStop, updatedPos.entryPrice + (updatedPos.tp1 - updatedPos.entryPrice) * 0.25)
        : Math.max(rawBeStop, updatedPos.entryPrice - (updatedPos.entryPrice - updatedPos.tp1) * 0.25);
      const beStop = roundToPrecision(cappedBeStop, updatedPos.pricePrecision);

      updatedPos = {
        ...updatedPos,
        tp1Hit: true,
        remainingQty: updatedPos.remainingQty - closeQty,
        marginUsd: updatedPos.marginUsd * 0.5,
        stopLoss: beStop,
        realizedPartialPnl: updatedPos.realizedPartialPnl + net1,
        feesPaid: updatedPos.feesPaid + fee1,
      };
    }

    // 4. TP2: close remaining 50% runner.
    // Conservative guard: if TP1 just triggered on THIS bar, only trigger same-bar TP2 if bar CLOSE also stayed beyond TP2.
    const hitTp2 =
      updatedPos.tp1Hit &&
      (triggeredTp1ThisBar
        ? isLong
          ? bar.close >= updatedPos.tp2
          : bar.close <= updatedPos.tp2
        : isLong
          ? bar.high >= updatedPos.tp2
          : bar.low <= updatedPos.tp2);
    if (hitTp2) {
      const res = finalizePosition(nextWallet, updatedPos, updatedPos.tp2, 'TP2_HIT', bar.time, config);
      return { walletBalance: res.walletBalance, position: null, closedRecord: res.record };
    }
  }

  return { walletBalance: nextWallet, position: updatedPos, closedRecord: null };
}

/**
 * Evaluates a single price bar against a pending Limit Order:
 * checks TTL expiry, runaway TP1 miss, and Limit Entry fill (distinguishing resting MAKER vs immediate marketable TAKER + slippage).
 */
export function evaluatePendingOrderAgainstBar(
  walletBalance: number,
  order: PaperOrder,
  bar: PriceBar,
  config: PaperConfig,
): {
  walletBalance: number;
  pendingOrder: PaperOrder | null;
  openedPosition: PaperPosition | null;
  closedRecord: PaperTradeRecord | null;
} {
  // 1. Check TTL expiry
  if (bar.time >= order.expiresAt) {
    const expiredRec: PaperTradeRecord = {
      id: order.id,
      symbol: order.symbol,
      baseAsset: order.baseAsset,
      direction: order.direction,
      grade: order.grade,
      score: order.score,
      archetype: order.archetype,
      source: order.source,
      leverage: order.leverage,
      entryPrice: order.limitPrice,
      exitPrice: bar.close,
      qty: order.qty,
      notionalUsd: order.notionalUsd,
      marginUsed: order.marginUsd,
      tp1Hit: false,
      reason: 'EXPIRED',
      netPnlUsd: 0,
      roePct: 0,
      rMultiple: 0,
      feesPaid: 0,
      fundingPnlUsd: 0,
      pricePrecision: order.pricePrecision,
      openedAt: order.createdAt,
      closedAt: bar.time,
    };
    return { walletBalance, pendingOrder: null, openedPosition: null, closedRecord: expiredRec };
  }

  const isLong = order.direction === 'LONG';

  // 2. Check limit fill touch
  const touchedLimit = isLong ? bar.low <= order.limitPrice : bar.high >= order.limitPrice;

  if (!touchedLimit) {
    const missedToTp1 = isLong ? bar.high >= order.tp1 : bar.low <= order.tp1;
    if (missedToTp1) {
      const expiredRec: PaperTradeRecord = {
        id: order.id,
        symbol: order.symbol,
        baseAsset: order.baseAsset,
        direction: order.direction,
        grade: order.grade,
        score: order.score,
        archetype: order.archetype,
        source: order.source,
        leverage: order.leverage,
        entryPrice: order.limitPrice,
        exitPrice: bar.close,
        qty: order.qty,
        notionalUsd: order.notionalUsd,
        marginUsed: order.marginUsd,
        tp1Hit: false,
        reason: 'EXPIRED',
        netPnlUsd: 0,
        roePct: 0,
        rMultiple: 0,
        feesPaid: 0,
        fundingPnlUsd: 0,
        pricePrecision: order.pricePrecision,
        openedAt: order.createdAt,
        closedAt: bar.time,
      };
      return { walletBalance, pendingOrder: null, openedPosition: null, closedRecord: expiredRec };
    }

    return {
      walletBalance,
      pendingOrder: { ...order, lastMarkPrice: bar.close },
      openedPosition: null,
      closedRecord: null,
    };
  }

  // 3. Real Binance Maker vs Taker classification:
  // If limit crosses the opening/market price immediately (marketable limit), fills as TAKER (0.05% + half-spread).
  // If resting on the book and touched during the bar, fills cleanly at exact limitPrice as MAKER (0.02%, 0 slippage).
  const refOpen = bar.open ?? order.lastMarkPrice;
  const isMarketable = isLong ? refOpen <= order.limitPrice : refOpen >= order.limitPrice;
  const entryExecution: EntryExecutionKind = isMarketable ? 'TAKER' : 'MAKER';

  let fillPrice = order.limitPrice;
  if (isMarketable) {
    const slippedOpen = applyAdverseSlippage(
      refOpen,
      isLong ? 'BUY' : 'SELL',
      order.spreadBps || 2.0,
      order.pricePrecision,
    );
    // Real limit order still cannot fill worse than its own limitPrice cap
    fillPrice = isLong
      ? Math.min(order.limitPrice, slippedOpen)
      : Math.max(order.limitPrice, slippedOpen);
  }

  const entryNotional = order.qty * fillPrice;
  const entryFeeRate = entryExecution === 'TAKER' ? config.takerFeeRate : config.makerFeeRate;
  const entryFee = entryNotional * entryFeeRate;
  const walletAfterFee = Math.max(0, walletBalance - entryFee);
  const actualEntryFee = walletBalance - walletAfterFee;

  const liqMovePct = Math.max(0.002, 1 / order.leverage - MAINT_MARGIN_RATE);
  const liqPrice = isLong ? fillPrice * (1 - liqMovePct) : fillPrice * (1 + liqMovePct);
  const liqBeforeSl = isLong ? liqPrice >= order.stopLoss : liqPrice <= order.stopLoss;

  const newPos: PaperPosition = {
    id: order.id,
    symbol: order.symbol,
    baseAsset: order.baseAsset,
    direction: order.direction,
    grade: order.grade,
    score: order.score,
    archetype: order.archetype,
    source: order.source,
    entryExecution,
    leverage: order.leverage,
    entryPrice: fillPrice,
    initialStopLoss: order.stopLoss,
    stopLoss: order.stopLoss,
    tp1: order.tp1,
    tp2: order.tp2,
    liqPrice,
    liqBeforeSl,
    initialQty: order.qty,
    remainingQty: order.qty,
    initialNotionalUsd: entryNotional,
    marginUsd: entryNotional / order.leverage,
    riskUsd: order.riskUsd,
    spreadBps: order.spreadBps || 2.0,
    tp1Hit: false,
    realizedPartialPnl: 0,
    fundingPnlUsd: 0,
    lastFundingSettledAt: bar.time,
    entryFeePaid: actualEntryFee,
    feesPaid: actualEntryFee,
    pricePrecision: order.pricePrecision,
    markPrice: bar.close,
    openedAt: bar.time,
    lastUpdatedAt: bar.time,
  };

  // Conservative same-bar guard: check Liq & SL on fill bar (never assume same-bar TP on fill bar)
  const guard = evaluatePositionAgainstBar(walletAfterFee, newPos, bar, config, false);
  return {
    walletBalance: guard.walletBalance,
    pendingOrder: null,
    openedPosition: guard.position,
    closedRecord: guard.closedRecord,
  };
}

/**
 * Live Paper Trading tick executed on every scan update:
 * 1) Evaluates Open Positions against latest markPrice, strict post-creation M15 high/low & 8h funding
 * 2) Evaluates Pending Limit Orders (fills & expiries) — including symbols that dropped out of Top-30 via fallbackQuotes
 * 3) Auto-places new Pending Limit Orders on Grade A / A+ setups up to maxPositions
 */
export function processLiveScanTick(
  account: PaperAccountState,
  pairs: PairAnalysis[],
  now = Date.now(),
  minAutoGrade?: BacktestMinGrade,
  fallbackQuotes?: Map<string, LiveQuoteFallback>,
): { account: PaperAccountState; events: string[] } {
  const bySymbol = new Map<string, PairAnalysis>();
  for (const p of pairs) bySymbol.set(p.symbol, p);

  const events: string[] = [];
  let wallet = account.walletBalance;
  const nextOpen: PaperPosition[] = [];
  const nextPending: PaperOrder[] = [];
  let nextHistory = [...account.history];
  const nextCooldown = { ...account.symbolCooldownUntil };

  // STRICT post-timestamp bar range: ONLY include candle high/low if candle opened STRICTLY AFTER refTime (no phantom pre-order wicks!)
  const resolveLiveBar = (symbol: string, refTime: number): PriceBar | null => {
    const live = bySymbol.get(symbol);
    if (live) {
      const lb = live.latestBar;
      if (lb && lb.openTime >= refTime) {
        return {
          high: Math.max(lb.high, live.markPrice),
          low: Math.min(lb.low, live.markPrice),
          close: live.markPrice,
          time: now,
          fundingRate: live.fundingRate,
        };
      }
      return {
        high: live.markPrice,
        low: live.markPrice,
        close: live.markPrice,
        time: now,
        fundingRate: live.fundingRate,
      };
    }

    const fb = fallbackQuotes?.get(symbol);
    if (fb && fb.markPrice > 0) {
      const lb = fb.latestBar;
      if (lb && lb.openTime >= refTime) {
        return {
          high: Math.max(lb.high, fb.markPrice),
          low: Math.min(lb.low, fb.markPrice),
          close: fb.markPrice,
          time: now,
          fundingRate: fb.fundingRate,
        };
      }
      return {
        high: fb.markPrice,
        low: fb.markPrice,
        close: fb.markPrice,
        time: now,
        fundingRate: fb.fundingRate,
      };
    }

    return null;
  };

  // 1. Update open positions
  for (const pos of account.openPositions) {
    const bar = resolveLiveBar(pos.symbol, pos.lastUpdatedAt);
    if (!bar) {
      nextOpen.push(pos);
      continue;
    }
    const res = evaluatePositionAgainstBar(wallet, pos, bar, account.config, true);
    wallet = res.walletBalance;
    if (res.closedRecord) {
      nextHistory = appendHistory(nextHistory, res.closedRecord);
      nextCooldown[pos.symbol] = now + COOLDOWN_AFTER_CLOSE_MS;
      events.push(
        `${pos.baseAsset} ${res.closedRecord.reason.replace('_', ' ')} (${res.closedRecord.netPnlUsd >= 0 ? '+' : ''}$${res.closedRecord.netPnlUsd.toFixed(2)})`,
      );
    } else if (res.position) {
      if (!pos.tp1Hit && res.position.tp1Hit) {
        events.push(`${pos.baseAsset} TP1 tercapai (50% profit diamankan, SL geser ke BE)`);
      }
      nextOpen.push(res.position);
    }
  }

  // 2. Update pending limit orders
  for (const ord of account.pendingOrders) {
    const bar = resolveLiveBar(ord.symbol, ord.createdAt);
    if (!bar) {
      if (now >= ord.expiresAt) {
        const exp = evaluatePendingOrderAgainstBar(
          wallet,
          ord,
          { high: ord.lastMarkPrice, low: ord.lastMarkPrice, close: ord.lastMarkPrice, time: now },
          account.config,
        );
        if (exp.closedRecord) nextHistory = appendHistory(nextHistory, exp.closedRecord);
      } else {
        nextPending.push(ord);
      }
      continue;
    }
    const res = evaluatePendingOrderAgainstBar(wallet, ord, bar, account.config);
    wallet = res.walletBalance;
    if (res.closedRecord) {
      nextHistory = appendHistory(nextHistory, res.closedRecord);
      if (res.closedRecord.reason !== 'EXPIRED') {
        nextCooldown[ord.symbol] = now + COOLDOWN_AFTER_CLOSE_MS;
      }
    } else if (res.openedPosition) {
      nextOpen.push(res.openedPosition);
      events.push(
        `Limit terisi (${res.openedPosition.entryExecution}): ${ord.baseAsset} ${ord.direction} ${ord.leverage}x @${res.openedPosition.entryPrice}`,
      );
    } else if (res.pendingOrder) {
      nextPending.push(res.pendingOrder);
    }
  }

  let nextState: PaperAccountState = {
    ...account,
    walletBalance: wallet,
    openPositions: nextOpen,
    pendingOrders: nextPending,
    history: nextHistory,
    symbolCooldownUntil: nextCooldown,
    lastTickAt: now,
  };

  // 3. Auto-place Pending Limit Orders on eligible grade setups up to maxPositions
  if (nextState.config.autoTradeAAPlus) {
    const effectiveMinGrade = minAutoGrade ?? nextState.config.autoMinGrade;
    const eligibleGrades = new Set<Grade>(
      effectiveMinGrade === 'A+'
        ? ['A+']
        : effectiveMinGrade === 'A'
          ? ['A+', 'A']
          : ['A+', 'A', 'B'],
    );
    for (const pair of pairs) {
      if (nextState.openPositions.length + nextState.pendingOrders.length >= nextState.config.maxPositions) {
        break;
      }
      if (!eligibleGrades.has(pair.grade)) continue;
      if (!passesAutoEntryFilter(pair, nextState.config)) continue;
      if (
        pair.tradePlan.direction !== 'NEUTRAL' &&
        !passesDirectionalExposureCap(nextState, pair.tradePlan.direction)
      ) {
        continue;
      }
      if ((nextState.symbolCooldownUntil[pair.symbol] ?? 0) > now) continue;

      const placed = placeLimitOrder(nextState, pair, 'AUTO', now);
      if (placed.order) {
        nextState = placed.account;
        events.push(
          `Auto Limit (${pair.grade}): ${pair.baseAsset} ${placed.order.direction} @${placed.order.limitPrice}`,
        );
      }
    }
  }

  return {
    account: updateDrawdownStats(nextState),
    events,
  };
}
