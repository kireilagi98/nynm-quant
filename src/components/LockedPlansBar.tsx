import { LockSimple, X } from '@phosphor-icons/react';
import type { LockedTradePlan, PairAnalysis } from '../../shared/types';
import { formatLocalClock, formatPrice } from '../utils/format';

export interface LockedPlanLiveStatus {
  code: 'PENDING' | 'ACTIVE' | 'HIT_TP1' | 'HIT_TP2' | 'HIT_SL';
  label: string;
  pillClass: string;
  detail: string;
  unrealizedR: number | null;
}

export function evaluateLockedPlanStatus(
  plan: LockedTradePlan,
  livePrice: number | null,
): LockedPlanLiveStatus {
  if (!livePrice || !Number.isFinite(livePrice)) {
    return {
      code: 'PENDING',
      label: 'Terkunci',
      pillClass: 'border-white/15 bg-white/[0.05] text-slate-300',
      detail: 'Menunggu harga live',
      unrealizedR: null,
    };
  }

  const riskAbs = Math.max(Math.abs(plan.entryIdeal - plan.stopLoss), 1e-9);
  const isLong = plan.direction === 'LONG';

  const hitSl = isLong ? livePrice <= plan.stopLoss : livePrice >= plan.stopLoss;
  const hitTp2 = isLong ? livePrice >= plan.tp2 : livePrice <= plan.tp2;
  const hitTp1 = isLong ? livePrice >= plan.tp1 : livePrice <= plan.tp1;

  const inOrPastEntry =
    Boolean(plan.triggeredAt) ||
    (isLong ? livePrice <= plan.entryZoneHigh : livePrice >= plan.entryZoneLow);

  if (hitSl && inOrPastEntry) {
    return {
      code: 'HIT_SL',
      label: 'HIT SL',
      pillClass: 'border-rose-400/40 bg-rose-400/16 text-rose-200',
      detail: `Invalidasi tersentuh (-$${plan.riskUsd.toFixed(1)})`,
      unrealizedR: -1,
    };
  }
  if (hitTp2 && inOrPastEntry) {
    return {
      code: 'HIT_TP2',
      label: 'HIT TP2',
      pillClass: 'border-emerald-300/45 bg-emerald-400/20 text-emerald-100',
      detail: `Target Runner tercapai (+$${(plan.riskUsd * plan.netRR2).toFixed(1)})`,
      unrealizedR: plan.netRR2,
    };
  }
  if (hitTp1 && inOrPastEntry) {
    return {
      code: 'HIT_TP1',
      label: 'HIT TP1',
      pillClass: 'border-emerald-400/40 bg-emerald-400/16 text-emerald-200',
      detail: `Target Utama tercapai (+$${(plan.riskUsd * plan.netRR1).toFixed(1)})`,
      unrealizedR: plan.netRR1,
    };
  }

  if (inOrPastEntry) {
    const rawR = isLong
      ? (livePrice - plan.entryIdeal) / riskAbs
      : (plan.entryIdeal - livePrice) / riskAbs;
    const estUsd = rawR * plan.riskUsd;
    return {
      code: 'ACTIVE',
      label: 'AKTIF',
      pillClass:
        rawR >= 0
          ? 'border-teal-400/40 bg-teal-400/16 text-teal-200'
          : 'border-amber-400/35 bg-amber-400/14 text-amber-200',
      detail: `Floating ${rawR >= 0 ? '+' : ''}${rawR.toFixed(2)}R (${estUsd >= 0 ? '+' : '-'}$${Math.abs(estUsd).toFixed(1)})`,
      unrealizedR: rawR,
    };
  }

  const distPct = ((plan.entryIdeal - livePrice) / livePrice) * 100;
  return {
    code: 'PENDING',
    label: 'WAIT LIMIT',
    pillClass: 'border-sky-400/35 bg-sky-400/14 text-sky-200',
    detail: `Jarak ${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}% ke Limit`,
    unrealizedR: null,
  };
}

interface LockedPlansBarProps {
  plans: LockedTradePlan[];
  pairsBySymbol: Map<string, PairAnalysis>;
  livePrices?: Record<string, number>;
  selectedSymbol: string | null;
  onSelectSymbol: (symbol: string) => void;
  onUnlock: (symbol: string) => void;
}

export function LockedPlansBar({
  plans,
  pairsBySymbol,
  livePrices,
  selectedSymbol,
  onSelectSymbol,
  onUnlock,
}: LockedPlansBarProps) {
  if (plans.length === 0) return null;

  return (
    <section className="surface-card rounded-xl px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-teal-200">
          <LockSimple size={14} weight="fill" />
          <span>Plan Terkunci ({plans.length})</span>
        </div>

        <div className="flex flex-1 items-center gap-2 overflow-x-auto pb-0.5 sm:flex-wrap sm:pb-0">
          {plans.map((plan) => {
            const live = pairsBySymbol.get(plan.symbol);
            const livePx = livePrices?.[plan.symbol] ?? live?.markPrice ?? null;
            const st = evaluateLockedPlanStatus(plan, livePx);
            const isSel = plan.symbol === selectedSymbol;

            return (
              <div
                key={plan.symbol}
                className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                  isSel
                    ? 'border-teal-400/45 bg-teal-400/12'
                    : 'border-white/[0.08] bg-[#11161F] hover:border-white/15'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectSymbol(plan.symbol)}
                  className="flex cursor-pointer items-center gap-2 text-left"
                >
                  <span className="font-mono font-bold text-slate-100">{plan.baseAsset}</span>
                  <span
                    className={`font-mono text-[10px] font-semibold ${
                      plan.direction === 'LONG' ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {plan.direction}
                  </span>
                  <span className="num text-[10px] text-slate-400">
                    @{formatPrice(plan.entryIdeal, plan.pricePrecision)} ({formatLocalClock(plan.lockedAt)})
                  </span>
                  <span className={`num rounded border px-1.5 py-0.5 text-[10px] font-semibold ${st.pillClass}`}>
                    {st.label}
                  </span>
                  <span className="num hidden text-[10px] text-slate-300 sm:inline">
                    {st.detail}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onUnlock(plan.symbol)}
                  aria-label={`Lepas kunci plan ${plan.symbol}`}
                  title="Lepas kunci plan"
                  className="cursor-pointer rounded p-0.5 text-slate-500 transition hover:bg-white/10 hover:text-slate-200"
                >
                  <X size={12} weight="bold" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
