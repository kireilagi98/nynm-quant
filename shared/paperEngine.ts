import type { Direction, Grade, PairAnalysis } from './types.js';
import type {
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
  leverage: 10,
  maxPositions: 3,
  riskPerTradeUsd: 5,
  autoTradeAAPlus: true,
  pendingTtlMinutes: 60,
  makerFeeRate: 0.0002,
  takerFeeRate: 0.0005,
};

const MAINT_MARGIN_RATE = 0.005; // 0.5% conservative Binance isolated MMR + clearance buffer
const COOLDOWN_AFTER_CLOSE_MS = 30 * 60_000; // 2 M15 bars cooldown per symbol after closing
const MAX_HISTORY_RECORDS = 200;

export interface PriceBar {
  open?: number;
  high: number;
  low: number;
  close: number;
  time: number;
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

function uid(prefix: string, symbol: string, now: number): string {
  return `${prefix}-${symbol}-${now}-${Math.random().toString(36).slice(2, 6)}`;
}

export function sanitizePaperConfig(partial?: Partial<PaperConfig>): PaperConfig {
  const base = { ...DEFAULT_PAPER_CONFIG, ...partial };
  return {
    initialBalance: clamp(Number(base.initialBalance) || 150, 10, 1_000_000),
    leverage: clamp(Math.round(Number(base.leverage) || 10), 1, 125),
    maxPositions: clamp(Math.round(Number(base.maxPositions) || 3), 1, 10),
    riskPerTradeUsd: clamp(Number(base.riskPerTradeUsd) || 5, 0.5, 100_000),
    autoTradeAAPlus: Boolean(base.autoTradeAAPlus),
    pendingTtlMinutes: clamp(Math.round(Number(base.pendingTtlMinutes) || 60), 15, 480),
    makerFeeRate: clamp(Number(base.makerFeeRate) || 0.0002, 0, 0.01),
    takerFeeRate: clamp(Number(base.takerFeeRate) || 0.0005, 0, 0.01),
  };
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
): ComputedOrderSizing | null {
  if (entryPrice <= 0 || stopLoss <= 0 || availableBalance < 1) return null;
  if (direction === 'LONG' && stopLoss >= entryPrice) return null;
  if (direction === 'SHORT' && stopLoss <= entryPrice) return null;

  const leverage = clamp(Math.round(config.leverage), 1, 125);
  const stopDistPct = Math.abs(entryPrice - stopLoss) / entryPrice;
  if (stopDistPct < 0.0005) return null;

  const slRoundTripFee = config.makerFeeRate + config.takerFeeRate;
  const desiredNotional = config.riskPerTradeUsd / (stopDistPct + slRoundTripFee);

  // Isolated margin affordable from available balance (keep 4% buffer for entry fee & rounding)
  const maxNotionalByMargin = Math.max(0, availableBalance * 0.96) * leverage;
  const notionalUsd = Math.min(desiredNotional, maxNotionalByMargin);

  // Binance USD-M Futures minimum notional is 5 USDT
  if (!Number.isFinite(notionalUsd) || notionalUsd < 5) return null;

  const qty = notionalUsd / entryPrice;
  const marginUsd = notionalUsd / leverage;

  // Conservative Binance Isolated Liquidation approximation
  const liqMovePct = Math.max(0.002, 1 / leverage - MAINT_MARGIN_RATE);
  const liqPrice =
    direction === 'LONG'
      ? entryPrice * (1 - liqMovePct)
      : entryPrice * (1 + liqMovePct);
  const liqBeforeSl =
    direction === 'LONG' ? liqPrice >= stopLoss : liqPrice <= stopLoss;

  const effectiveRiskUsd = notionalUsd * (stopDistPct + slRoundTripFee);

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

function appendHistory(
  history: PaperTradeRecord[],
  record: PaperTradeRecord,
): PaperTradeRecord[] {
  return [record, ...history].slice(0, MAX_HISTORY_RECORDS);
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
  const sizing = computeOrderSizing(
    account.config,
    metrics.availableBalance,
    tp.direction,
    tp.entryIdeal,
    tp.stopLoss,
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

function finalizePosition(
  walletBalance: number,
  pos: PaperPosition,
  exitPrice: number,
  reason: PaperCloseReason,
  closedAt: number,
  config: PaperConfig,
): { walletBalance: number; record: PaperTradeRecord } {
  let finalDelta = 0;
  let exitFee = 0;

  if (reason === 'LIQUIDATED') {
    // Entire remaining isolated margin is wiped (entryFee was already deducted at open)
    finalDelta = -pos.marginUsd;
    exitFee = 0;
  } else {
    const grossFinal =
      pos.direction === 'LONG'
        ? (exitPrice - pos.entryPrice) * pos.remainingQty
        : (pos.entryPrice - exitPrice) * pos.remainingQty;
    const feeRate =
      reason === 'TP2_HIT' ? config.makerFeeRate : config.takerFeeRate;
    exitFee = pos.remainingQty * exitPrice * feeRate;
    finalDelta = grossFinal - exitFee;
  }

  const nextWallet = Math.max(0, walletBalance + finalDelta);
  const totalFees = pos.feesPaid + exitFee;
  // Total trade net PnL includes entryFeePaid (already deducted at open), partial TP1 net PnL, and finalDelta
  const totalNetPnl = pos.realizedPartialPnl + finalDelta - pos.entryFeePaid;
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
 * 1) Liquidation -> 2) Stop Loss / Break-Even -> 3) TP1 (50% partial + move SL to BE) -> 4) TP2 (runner)
 */
export function evaluatePositionAgainstBar(
  walletBalance: number,
  pos: PaperPosition,
  bar: PriceBar,
  config: PaperConfig,
  allowTakeProfit = true,
): { walletBalance: number; position: PaperPosition | null; closedRecord: PaperTradeRecord | null } {
  const isLong = pos.direction === 'LONG';

  // 1. Liquidation check FIRST (worst-case honest check)
  const hitLiq = isLong ? bar.low <= pos.liqPrice : bar.high >= pos.liqPrice;
  if (hitLiq) {
    const res = finalizePosition(walletBalance, pos, pos.liqPrice, 'LIQUIDATED', bar.time, config);
    return { walletBalance: res.walletBalance, position: null, closedRecord: res.record };
  }

  // 2. Stop Loss / Break-Even check SECOND (conservative: SL wins over TP if both inside same candle)
  const hitSl = isLong ? bar.low <= pos.stopLoss : bar.high >= pos.stopLoss;
  if (hitSl) {
    const reason: PaperCloseReason = pos.tp1Hit ? 'TP1_BE' : 'SL_HIT';
    const res = finalizePosition(walletBalance, pos, pos.stopLoss, reason, bar.time, config);
    return { walletBalance: res.walletBalance, position: null, closedRecord: res.record };
  }

  let nextWallet = walletBalance;
  let updatedPos: PaperPosition = {
    ...pos,
    markPrice: bar.close,
    lastUpdatedAt: bar.time,
  };

  if (allowTakeProfit) {
    // 3. TP1: close 50% at TP1 Limit (Maker) & trail SL to Break-Even (+0.08% fee buffer)
    const hitTp1 = !updatedPos.tp1Hit && (isLong ? bar.high >= updatedPos.tp1 : bar.low <= updatedPos.tp1);
    if (hitTp1) {
      const closeQty = updatedPos.remainingQty * 0.5;
      const gross1 = isLong
        ? (updatedPos.tp1 - updatedPos.entryPrice) * closeQty
        : (updatedPos.entryPrice - updatedPos.tp1) * closeQty;
      const fee1 = closeQty * updatedPos.tp1 * config.makerFeeRate;
      const net1 = gross1 - fee1;
      nextWallet = Math.max(0, nextWallet + net1);

      const beStop = isLong
        ? updatedPos.entryPrice * 1.0008
        : updatedPos.entryPrice * 0.9992;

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

    // 4. TP2: close remaining 50% runner
    const hitTp2 = updatedPos.tp1Hit && (isLong ? bar.high >= updatedPos.tp2 : bar.low <= updatedPos.tp2);
    if (hitTp2) {
      const res = finalizePosition(nextWallet, updatedPos, updatedPos.tp2, 'TP2_HIT', bar.time, config);
      return { walletBalance: res.walletBalance, position: null, closedRecord: res.record };
    }
  }

  return { walletBalance: nextWallet, position: updatedPos, closedRecord: null };
}

/**
 * Evaluates a single price bar against a pending Limit Order:
 * checks expiry, runaway TP1 miss, and Limit Entry fill (+ conservative same-bar SL/Liq guard).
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
    // Cancel if price already ran away and hit TP1 without ever filling our Limit Entry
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

  // 3. Limit Filled -> open position & deduct Maker entry fee
  const fillPrice =
    bar.open !== undefined && ((isLong && bar.open < order.limitPrice) || (!isLong && bar.open > order.limitPrice))
      ? bar.open
      : order.limitPrice;

  const entryNotional = order.qty * fillPrice;
  const entryFee = entryNotional * config.makerFeeRate;
  const walletAfterFee = Math.max(0, walletBalance - entryFee);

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
    tp1Hit: false,
    realizedPartialPnl: 0,
    entryFeePaid: entryFee,
    feesPaid: entryFee,
    pricePrecision: order.pricePrecision,
    markPrice: bar.close,
    openedAt: bar.time,
    lastUpdatedAt: bar.time,
  };

  // Conservative same-bar guard: check Liq & SL on fill bar (do NOT assume same-bar TP on fill bar)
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
 * 1) Evaluates Open Positions against latest markPrice & live candle high/low
 * 2) Evaluates Pending Limit Orders (fills & expiries)
 * 3) Auto-places new Pending Limit Orders on Grade A / A+ setups up to maxPositions
 */
export function processLiveScanTick(
  account: PaperAccountState,
  pairs: PairAnalysis[],
  now = Date.now(),
  minAutoGrade: 'A' | 'B' = 'A',
): { account: PaperAccountState; events: string[] } {
  const bySymbol = new Map<string, PairAnalysis>();
  for (const p of pairs) bySymbol.set(p.symbol, p);

  const events: string[] = [];
  let wallet = account.walletBalance;
  const nextOpen: PaperPosition[] = [];
  const nextPending: PaperOrder[] = [];
  let nextHistory = [...account.history];
  const nextCooldown = { ...account.symbolCooldownUntil };

  // Build conservative bar for a live pair (uses latest M15 candle range ONLY if it opened/updated after order/position timestamp)
  const buildLiveBar = (pair: PairAnalysis, refTime: number): PriceBar => {
    const lb = pair.latestBar;
    if (lb && lb.openTime >= refTime - 60_000) {
      return {
        high: Math.max(lb.high, pair.markPrice),
        low: Math.min(lb.low, pair.markPrice),
        close: pair.markPrice,
        time: now,
      };
    }
    return {
      high: pair.markPrice,
      low: pair.markPrice,
      close: pair.markPrice,
      time: now,
    };
  };

  // 1. Update open positions
  for (const pos of account.openPositions) {
    const live = bySymbol.get(pos.symbol);
    if (!live) {
      nextOpen.push(pos);
      continue;
    }
    const bar = buildLiveBar(live, pos.lastUpdatedAt);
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
    const live = bySymbol.get(ord.symbol);
    if (!live) {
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
    const bar = buildLiveBar(live, ord.createdAt);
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
        `Limit terisi: ${ord.baseAsset} ${ord.direction} ${ord.leverage}x @${res.openedPosition.entryPrice}`,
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

  // 3. Auto-place Pending Limit Orders on eligible A+ / A signals up to maxPositions
  if (nextState.config.autoTradeAAPlus) {
    const eligibleGrades = new Set<Grade>(minAutoGrade === 'A' ? ['A+', 'A'] : ['A+', 'A', 'B']);
    for (const pair of pairs) {
      if (nextState.openPositions.length + nextState.pendingOrders.length >= nextState.config.maxPositions) {
        break;
      }
      if (!eligibleGrades.has(pair.grade)) continue;
      if (pair.tradePlan.direction === 'NEUTRAL' || pair.tradePlan.archetype === 'NO_SETUP') continue;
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
