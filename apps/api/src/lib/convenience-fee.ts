// Customer convenience fee: the payment gateway's charge, passed on to website
// customers (B2C) at checkout. Agents (B2B) never pay it.
//
// Rates come from Admin → Settings → Payments → Convenience fee. Defaults are the
// PhonePe charge sheet: 1.99% on UPI, debit cards, Visa / Mastercard / RuPay credit
// cards and net banking; 2.94% on Amex, Diners and corporate credit cards. GST
// (18%) is charged by the gateway on top of its fee.
//
// The gateway takes its fee on the WHOLE amount charged (fare + our fee), so the
// fee is "grossed up": charge = fare / (1 − rate × (1 + GST)). The company then
// receives the full fare after the gateway's deduction.
//
// The fee is non-refundable on cancellations (the gateway keeps its fee). An
// automatic refund for a booking that could not be ticketed still returns the
// whole payment, fee included (queue-consumer triggerAutoRefund refunds the
// captured payment amount).

export type FeeGateway = "PHONEPE" | "NOMOD" | "RAZORPAY";
// STANDARD: UPI, debit cards, Visa / Mastercard / RuPay credit cards, net banking.
// PREMIUM:  Amex, Diners and corporate credit cards.
export type FeeTier = "STANDARD" | "PREMIUM";

export interface ConvenienceFeeSettings {
  enabled:  boolean;
  gstPct:   number;               // GST the gateway adds on its own fee
  coverGst: boolean;              // include that GST in the customer's fee
  grossUp:  boolean;              // fee covers the gateway's charge on the fee itself
  phonepe:  { standardPct: number; premiumPct: number };
  nomod:    { pct: number };      // one rate for every Nomod payment
}

export const DEFAULT_CONVENIENCE_FEE: ConvenienceFeeSettings = {
  enabled:  true,
  gstPct:   18,
  coverGst: true,
  grossUp:  true,
  phonepe:  { standardPct: 1.99, premiumPct: 2.94 },
  nomod:    { pct: 0 },
};

const pct = (v: unknown, fallback: number, max = 10) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
};

// Saved settings merged over the defaults; anything invalid falls back.
export function resolveConvenienceFee(settings: { convenienceFee?: Partial<ConvenienceFeeSettings> } | null | undefined): ConvenienceFeeSettings {
  const s = settings?.convenienceFee ?? {};
  const d = DEFAULT_CONVENIENCE_FEE;
  return {
    enabled:  s.enabled !== false,
    gstPct:   pct(s.gstPct, d.gstPct, 50),
    coverGst: s.coverGst !== false,
    grossUp:  s.grossUp !== false,
    phonepe:  { standardPct: pct(s.phonepe?.standardPct, d.phonepe.standardPct), premiumPct: pct(s.phonepe?.premiumPct, d.phonepe.premiumPct) },
    nomod:    { pct: pct(s.nomod?.pct, d.nomod.pct) },
  };
}

// The gateway's rate (in %) for this payment, before GST.
export function gatewayRatePct(fee: ConvenienceFeeSettings, gateway: FeeGateway, tier: FeeTier): number {
  if (gateway === "PHONEPE") return tier === "PREMIUM" ? fee.phonepe.premiumPct : fee.phonepe.standardPct;
  if (gateway === "NOMOD") return fee.nomod.pct;
  return 0;
}

// Fee on a fare amount, rounded UP to a whole currency unit (₹240.48 → ₹241).
// Same formula as apps/web/app/lib/convenience-fee.ts: keep them in step.
export function convenienceFeeFor(amount: number, ratePct: number, fee: Pick<ConvenienceFeeSettings, "gstPct" | "coverGst" | "grossUp">): number {
  if (!(amount > 0) || !(ratePct > 0)) return 0;
  const effective = (ratePct / 100) * (fee.coverGst ? 1 + fee.gstPct / 100 : 1);
  if (effective >= 0.5) return 0;   // nonsense settings: never charge a huge fee
  const raw = fee.grossUp ? amount / (1 - effective) - amount : amount * effective;
  return Math.ceil(Math.round(raw * 1000) / 1000);
}

// What the public payment config tells the checkout pages (no secrets).
export function publicConvenienceFee(fee: ConvenienceFeeSettings) {
  return {
    enabled: fee.enabled, gstPct: fee.gstPct, coverGst: fee.coverGst, grossUp: fee.grossUp,
    rates: {
      PHONEPE: { STANDARD: fee.phonepe.standardPct, PREMIUM: fee.phonepe.premiumPct },
      NOMOD:   { STANDARD: fee.nomod.pct, PREMIUM: fee.nomod.pct },
    },
  };
}
