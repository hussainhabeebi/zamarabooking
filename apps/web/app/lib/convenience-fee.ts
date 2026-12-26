// Convenience fee shown at checkout. The API charges it (apps/api/src/lib/convenience-fee.ts);
// this copy of the formula only displays it. Keep the two in step.

export type FeeTier = "STANDARD" | "PREMIUM";
export type FeeGateway = "PHONEPE" | "NOMOD";

export interface ConvenienceFeeConfig {
  enabled: boolean;
  gstPct: number;
  coverGst: boolean;
  grossUp: boolean;
  rates: Record<FeeGateway, Record<FeeTier, number>>;
}

// From GET /api/payments/config; null while loading or when the API predates the fee.
export function readFeeConfig(d: { convenienceFee?: ConvenienceFeeConfig } | null | undefined): ConvenienceFeeConfig | null {
  const f = d?.convenienceFee;
  return f && f.rates?.PHONEPE && f.rates?.NOMOD ? f : null;
}

// Fee on a fare, rounded up to a whole unit (₹240.48 → ₹241). 0 when switched off.
export function convenienceFee(cfg: ConvenienceFeeConfig | null, amount: number, gateway: FeeGateway, tier: FeeTier): number {
  if (!cfg?.enabled || !(amount > 0)) return 0;
  const ratePct = cfg.rates[gateway]?.[tier] ?? 0;
  if (!(ratePct > 0)) return 0;
  const effective = (ratePct / 100) * (cfg.coverGst ? 1 + cfg.gstPct / 100 : 1);
  if (effective >= 0.5) return 0;
  const raw = cfg.grossUp ? amount / (1 - effective) - amount : amount * effective;
  return Math.ceil(Math.round(raw * 1000) / 1000);
}
