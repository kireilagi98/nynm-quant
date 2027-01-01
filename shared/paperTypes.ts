import type { Direction, Grade, SetupArchetype } from './types.js';

export type PaperOrderSource = 'AUTO' | 'MANUAL';
export type EntryExecutionKind = 'MAKER' | 'TAKER';
export type AutoMinGrade = 'A+' | 'A';
export type BacktestMinGrade = 'A+' | 'A' | 'B';
export type LeverageMode = 'AUTO' | 'MANUAL';

export type PaperCloseReason =
  | 'TP2_HIT'
  | 'TP1_BE'
  | 'SL_HIT'
  | 'LIQUIDATED'
  | 'MANUAL_CLOSE'
  | 'EXPIRED'
  | 'CANCELLED';

export interface PaperConfig {
  initialBalance: number; // default 150 USDT
  leverageMode: LeverageMode; // 'AUTO' adjusts leverage per trade to fit size & maxPositions safely
  leverage: number; // manual fallback 1..125x
  maxPositions: number; // default 10 (open + pending combined)
  riskPerTradeUsd: number; // default 5 USDT (~3.33% of $150)
  autoTradeAAPlus: boolean; // auto place Pending Limit on eligible grade
  autoMinGrade: AutoMinGrade; // 'A+' = A+ only; 'A' = A+ & A
  pendingTtlMinutes: number; // auto cancel unfilled pending limit (default 60m = 4 M15 bars)
  makerFeeRate: number; // Binance USD-M VIP0 default 0.0002 (0.02%), BNB -10% = 0.00018
  takerFeeRate: number; // Binance USD-M VIP0 default 0.0005 (0.05%), BNB -10% = 0.00045
  /** Principled Auto-Entry discipline filters */
  excludeBtc: boolean; // Keep BTC as regime compass; focus M15 scalping on trending altcoins
  requireH4Alignment: boolean; // Require H4 === H1 === M15 full multi-timeframe confluence
  requireTrendEnergy: boolean; // In-play volatility & energy: require ADX(14) >= 20 and M15 ATR >= 0.70%
  requireCoreSetup: boolean; // Focus auto-entry on trend continuation (VWAP Pullback & Break & Retest)
  maxSameDirection: number; // Portfolio beta correlation cap per direction (0 = unlimited, default 3)
}

export interface PaperOrder {
  id: string;
  symbol: string;
  baseAsset: string;
  direction: Exclude<Direction, 'NEUTRAL'>;
  grade: Grade;
  score: number;
  archetype: SetupArchetype;
  source: PaperOrderSource;
  leverage: number;
  limitPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  liqPrice: number;
  liqBeforeSl: boolean;
  qty: number;
  notionalUsd: number;
  marginUsd: number;
  riskUsd: number;
  spreadBps: number;
  pricePrecision: number;
  lastMarkPrice: number;
  createdAt: number;
  lastUpdatedAt?: number;
  expiresAt: number;
}

export interface PaperPosition {
  id: string;
  symbol: string;
  baseAsset: string;
  direction: Exclude<Direction, 'NEUTRAL'>;
  grade: Grade;
  score: number;
  archetype: SetupArchetype;
  source: PaperOrderSource;
  entryExecution: EntryExecutionKind;
  leverage: number;
  entryPrice: number;
  initialStopLoss: number;
  stopLoss: number; // moves to Break-Even (+fees/slippage) after TP1 hit
  tp1: number;
  tp2: number;
  liqPrice: number;
  liqBeforeSl: boolean;
  initialQty: number;
  remainingQty: number;
  initialNotionalUsd: number;
  marginUsd: number; // remaining isolated margin
  riskUsd: number;
  spreadBps: number;
  tp1Hit: boolean;
  realizedPartialPnl: number; // net PnL realized from 50% TP1 close (excluding entryFee)
  fundingPnlUsd: number; // cumulative funding (+ = received, - = paid)
  lastFundingSettledAt: number;
  entryFeePaid: number;
  feesPaid: number;
  pricePrecision: number;
  markPrice: number;
  openedAt: number;
  lastUpdatedAt: number;
}

export interface PaperTradeRecord {
  id: string;
  symbol: string;
  baseAsset: string;
  direction: Exclude<Direction, 'NEUTRAL'>;
  grade: Grade;
  score: number;
  archetype: SetupArchetype;
  source: PaperOrderSource;
  entryExecution?: EntryExecutionKind;
  leverage: number;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  notionalUsd: number;
  marginUsed: number;
  tp1Hit: boolean;
  reason: PaperCloseReason;
  netPnlUsd: number;
  roePct: number;
  rMultiple: number;
  feesPaid: number;
  fundingPnlUsd?: number;
  pricePrecision: number;
  openedAt: number;
  closedAt: number;
}

export interface PaperAccountState {
  config: PaperConfig;
  walletBalance: number;
  peakEquity: number;
  maxDrawdownPct: number;
  pendingOrders: PaperOrder[];
  openPositions: PaperPosition[];
  history: PaperTradeRecord[];
  /** Last close timestamp per symbol to prevent immediate re-entry on same candle */
  symbolCooldownUntil: Record<string, number>;
  lastTickAt: number | null;
}

export interface PaperAccountMetrics {
  walletBalance: number;
  unrealizedPnl: number;
  equity: number;
  usedMargin: number;
  pendingMargin: number;
  availableBalance: number;
  totalNetPnl: number;
  totalReturnPct: number;
  usedSlots: number;
  maxSlots: number;
  closedTrades: number;
  winCount: number;
  lossCount: number;
  winRatePct: number;
  profitFactor: number;
  totalFeesPaid: number;
  totalFundingPnl: number;
  maxDrawdownPct: number;
  liquidationsCount: number;
}

export interface LiveQuoteFallback {
  symbol: string;
  markPrice: number;
  fundingRate: number;
  spreadBps?: number;
  fetchedAt?: number;
  latestBar?: {
    openTime: number;
    high: number;
    low: number;
    close: number;
  };
}

export interface BacktestConfig {
  initialBalance: number;
  leverageMode?: LeverageMode;
  leverage: number;
  maxPositions: number;
  riskPerTradeUsd: number;
  makerFeeRate?: number;
  takerFeeRate?: number;
  excludeBtc?: boolean;
  requireH4Alignment?: boolean;
  requireTrendEnergy?: boolean;
  requireCoreSetup?: boolean;
  maxSameDirection?: number;
  days: 3 | 5 | 7;
  universeLimit: 8 | 12 | 16;
  minGrade: BacktestMinGrade; // 'A+' = A+ only; 'A' = A+ & A; 'B' = A+, A, B
  pendingTtlBars: number; // default 4 M15 bars = 60 min
}

export interface BacktestEquityPoint {
  time: number;
  equity: number;
  drawdownPct: number;
  openCount: number;
}

export interface BacktestPairSummary {
  symbol: string;
  baseAsset: string;
  trades: number;
  wins: number;
  netPnlUsd: number;
}

export interface BacktestResult {
  config: BacktestConfig;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  fromTime: number;
  toTime: number;
  barsSimulated: number;
  symbolsTested: string[];
  signalsDetected: number;
  ordersPlaced: number;
  ordersExpired: number;
  metrics: PaperAccountMetrics;
  equityCurve: BacktestEquityPoint[];
  trades: PaperTradeRecord[];
  pairBreakdown: BacktestPairSummary[];
  notes: string[];
}
