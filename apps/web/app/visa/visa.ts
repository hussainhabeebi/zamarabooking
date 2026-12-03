// Shared by the visa pages (docs/visa.md).
export const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";
export const TENANT_HEADERS = { "x-tenant-slug": "zamra" };

export interface VisaService {
  id: string; country: string; category: "VISA" | "DOCUMENT" | string; name: string; duration: string | null;
  adultPrice: number | null; childPrice: number | null; currency: string; requirements: string[]; notes: string | null;
}

export function formatPrice(n: number, currency = "INR") {
  try { return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(n); }
  catch { return `${currency} ${Math.round(n)}`; }
}

/** Price-list estimate (same rule as the API); null = on request. */
export function estimate(s: Pick<VisaService, "adultPrice" | "childPrice">, adults: number, children: number): number | null {
  if (adults > 0 && s.adultPrice == null) return null;
  if (children > 0 && (s.childPrice ?? s.adultPrice) == null) return null;
  return adults * (s.adultPrice ?? 0) + children * (s.childPrice ?? s.adultPrice ?? 0);
}

export const STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  NEW: { bg: "#EAF3FD", fg: "#1D69C4" }, IN_PROGRESS: { bg: "#fff4e0", fg: "#7c4a03" }, DOCS_NEEDED: { bg: "#fee2e2", fg: "#991b1b" },
  APPROVED: { bg: "#dcfce7", fg: "#166534" }, REJECTED: { bg: "#f1f5f9", fg: "#475569" }, CANCELLED: { bg: "#f1f5f9", fg: "#475569" },
};
