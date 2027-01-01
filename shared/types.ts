export type Direction = 'LONG' | 'SHORT' | 'NEUTRAL';
export type Grade = 'A+' | 'A' | 'B' | 'C' | 'AVOID';
export type GateStatus = 'PASS' | 'WARN' | 'FAIL';
export type SignalFreshness = 'FRESH' | 'CONTINUATION' | 'LATE' | 'NONE';
export type EntryReadiness = 'IN_ZONE' | 'WAIT_PULLBACK' | 'OVEREXTENDED' | 'NO_SETUP';

export type SetupArchetype =
  | 'HTF_BREAK_RETEST'
  | 'VWAP_PULLBACK'
  | 'LIQUIDITY_SWEEP'
  | 'SQUEEZE_EXPANSION'
  | 'MEAN_REVERSION'
  | 'NO_SETUP';

export type OIRegime =
  | 'NEW_LONGS'
  | 'NEW_SHORTS'
  | 'SHORT_COVERING'
  | 'LONG_LIQUIDATION'
  | 'NEUTRAL';

export type BtcRegime =
  | 'TRENDING_UP'
  | 'TRENDING_DOWN'
  | 'VOLATILE_CHOP'
  | 'CALM_RANGE';

export interface Candle {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  trades: number;
  takerBuyBaseVol: number;
  takerBuyQuoteVol: number;
}

export interface QualityGate {
  id:
    | 'LIQUIDITY_SPREAD'
    | 'FEE_EFFICIENCY'
    | 'ANTI_CHASE'
    | 'WICK_CLEANLINESS'
    | 'FUNDING_SAFETY'
    | 'HTF_CONFLUENCE';
  label: string;
  status: GateStatus;
  valueText: string;
  thresholdText: string;
  reason: string;
}

export interface PillarMetric {
  label: string;
  value: string;
  tone?: 'pos' | 'neg' | 'warn' | 'neutral';
}

export interface PillarScore {
  id:
    | 'STRUCTURE_HTF'
    | 'ORDERFLOW_DERIVATIVES'
    | 'LIQUIDITY_MICRO'
    | 'VOLATILITY_EDGE'
    | 'TIMING_VWAP'
    | 'BTC_ALPHA';
  label: string;
  weight: number;
  score: number;
  summary: string;
  metrics: PillarMetric[];
}

export interface TradeChecklistItem {
  id: string;
  text: string;
  passedAuto: boolean;
}

export interface SignalProvenance {
  basisCandleCloseTime: number;
  validUntilTime: number;
  triggerCandleTime: number | null;
  barsSinceTrigger: number | null;
  triggerLabel: string;
  freshness: SignalFreshness;
  freshnessLabel: string;
  distanceToEntryPct: number;
  entryReadiness: EntryReadiness;
  entryReadinessLabel: string;
  slAnchorCandleTime: number | null;
}

export interface TradePlan {
  direction: Direction;
  archetype: SetupArchetype;
  archetypeLabel: string;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryIdeal: number;
  stopLoss: number;
  stopDistancePct: number;
  tp1: number;
  tp2: number;
  grossRR1: number;
  grossRR2: number;
  netRR1: number;
  netRR2: number;
  feeDragPctOfRisk: number;
  breakEvenWinRatePct: number;
  invalidationReason: string;
  executionNote: string;
  checklist: TradeChecklistItem[];
  provenance: SignalProvenance;
}

export interface LockedTradePlan {
  symbol: string;
  baseAsset: string;
  pricePrecision: number;
  qtyPrecision: number;
  direction: 'LONG' | 'SHORT';
  grade: Grade;
  archetypeLabel: string;
  lockedAt: number;
  basisCandleCloseTime: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryIdeal: number;
  stopLoss: number;
  stopDistancePct: number;
  tp1: number;
  tp2: number;
  netRR1: number;
  netRR2: number;
  riskUsd: number;
  qtyCoins: number;
  notionalUsd: number;
  leverage: number;
  /** Tracks whether live price has entered the limit zone at least once since locking */
  triggeredAt: number | null;
}

export interface PairNarrative {
  headline: string;
  summary: string;
  strengths: string[];
  risks: string[];
}

export interface PairAnalysis {
  symbol: string;
  baseAsset: string;
  pricePrecision: number;
  qtyPrecision: number;
  tickSize: number;

  markPrice: number;
  lastPrice: number;
  priceChange24hPct: number;
  quoteVolume24h: number;

  fundingRate: number;
  nextFundingTime: number;
  markIndexBasisBps: number;

  spreadBps: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  orderbookImbalance: number;
  slippage10kBps: number;

  m15AtrPct: number;
  atrExpansionRatio: number;
  bbWidthPctRank: number;
  wickNoiseRatio: number;
  kaufmanER: number;
  h1KaufmanER: number;
  adxM15: number;
  rsiM15: number;

  rvolM15: number;
  cvdSlopeNormalized: number;
  cvdDivergence: 'BULLISH_ABSORPTION' | 'BEARISH_DISTRIBUTION' | 'ALIGNED' | 'NONE';
  takerBuySellRatio: number;

  oiChange1hPct: number;
  oiChange4hPct: number;
  oiRegime: OIRegime;
  oiRegimeLabel: string;

  h4Bias: Direction;
  h1Bias: Direction;
  m15Bias: Direction;
  structureEvent: string;
  vwapPrice: number;
  vwapDistanceAtr: number;
  ema20Price: number;
  ema50Price: number;
  ema20DistanceAtr: number;

  rsVsBtc1h: number;
  rsVsBtc4h: number;
  btcCorrelation: number;
  betaToBtc: number;

  direction: Direction;
  rawScore: number;
  finalScore: number;
  grade: Grade;
  isPrime: boolean;
  cappedByGate: boolean;

  gates: QualityGate[];
  pillars: PillarScore[];
  tradePlan: TradePlan;
  narrative: PairNarrative;
  latestBar?: {
    openTime: number;
    high: number;
    low: number;
    close: number;
  };
  analyzedAt: number;
}

export interface BtcContext {
  price: number;
  change24hPct: number;
  change1hPct: number;
  change4hPct: number;
  m15AtrPct: number;
  h4Bias: Direction;
  h1Bias: Direction;
  m15Bias: Direction;
  fundingRate: number;
  kaufmanER: number;
  regime: BtcRegime;
  regimeLabel: string;
  warning: string | null;
}

export interface MarketBreadth {
  bullishCount: number;
  bearishCount: number;
  neutralCount: number;
  primeCount: number;
  actionableCount: number;
  avgAtrPct: number;
  avgSpreadBps: number;
  avgFundingBps: number;
}

export interface ScanResponse {
  scannedAt: number;
  durationMs: number;
  universeSize: number;
  analyzedCount: number;
  failedCount: number;
  usedWeight1m: number | null;
  btcContext: BtcContext;
  marketBreadth: MarketBreadth;
  pairs: PairAnalysis[];
}

export interface ChartPoint {
  time: number;
  value: number;
}

export interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  delta: number;
}

export interface KeyLevelLine {
  price: number;
  label: string;
  kind: 'support' | 'resistance' | 'pdh' | 'pdl' | 'vwap';
}

export interface PairDetailChartResponse {
  symbol: string;
  fetchedAt: number;
  candles: ChartCandle[];
  ema20: ChartPoint[];
  ema50: ChartPoint[];
  vwap: ChartPoint[];
  cvd: ChartPoint[];
  keyLevels: KeyLevelLine[];
}

export interface ScanParams {
  limit: number;
  minVolumeM: number;
  forceRefresh?: boolean;
}
