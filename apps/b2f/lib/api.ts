// ZAMRA B2F API client. Calls the ZamraBooking API (/api/b2f/*) with the freelancer's token
// (cookie "zamra_b2f_token", set at sign-in; read by middleware.ts to protect /app).

export const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";
export const TENANT = "zamra";
const COOKIE = "zamra_b2f_token";

export function getToken(): string {
  if (typeof document === "undefined") return "";
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
}

export function setToken(token: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${7 * 86400}; SameSite=Lax${secure}`;
}

export function signOut() {
  document.cookie = `${COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  window.location.assign("/login");
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public data?: unknown) { super(message); }
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown; auth?: boolean } = {}): Promise<T> {
  const { json, auth = true, headers, ...rest } = init;
  const token = auth ? getToken() : "";
  const res = await fetch(`${API}${path}`, {
    ...rest,
    ...(json !== undefined ? { body: JSON.stringify(json), method: rest.method ?? "POST" } : {}),
    headers: {
      "x-tenant-slug": TENANT,
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers ?? {}),
    },
  });
  const type = res.headers.get("content-type") ?? "";
  const data = type.includes("application/json") ? await res.json().catch(() => ({})) : await res.text();
  if (res.status === 401 && auth && typeof window !== "undefined" && !path.startsWith("/api/b2f/auth")) {
    signOut();
    throw new ApiError("Please sign in again.", 401);
  }
  if (!res.ok) {
    const d = data as { error?: string; message?: string };
    throw new ApiError(typeof data === "string" ? data.slice(0, 200) : d.error ?? d.message ?? `Something went wrong (${res.status})`, res.status, data);
  }
  return data as T;
}

/** Opens a signed-in file (study material) in a new tab. */
export async function openFile(path: string) {
  const win = window.open("", "_blank");
  const res = await fetch(`${API}${path}`, { headers: { "x-tenant-slug": TENANT, Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) { win?.close(); throw new ApiError(`Couldn't open the file (${res.status})`, res.status); }
  const url = URL.createObjectURL(await res.blob());
  if (win) win.location.href = url; else window.location.assign(url);
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

export const posterUrl = (id: string) => `${API}/api/b2f/public/posters/${id}/image`;

export function money(n: number | string | null | undefined, cur = "INR") {
  const v = Number(n ?? 0);
  try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur, maximumFractionDigits: 0 }).format(v); } catch { return `${cur} ${v}`; }
}

/** Wallet amounts: paise shown when there are any, so a balance is never rounded up. */
export function moneyExact(n: number | string | null | undefined, cur = "INR") {
  const v = Number(n ?? 0);
  const frac = Math.round(Math.abs(v) * 100) % 100 !== 0;
  try { return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur, minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: 2 }).format(v); } catch { return `${cur} ${v}`; }
}

export const fmtDate = (s: string | null | undefined) => (s ? new Date(s.length === 10 ? `${s}T00:00:00` : s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");
export const fmtDateTime = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

export const STATUS_LABEL: Record<string, string> = {
  SUBMITTED: "Submitted", IN_PROGRESS: "Checking fares", QUOTED: "Fare quoted", APPROVED: "Approved — ticketing", TICKETED: "Ticket issued",
  CANCELLED: "Cancelled", REJECTED: "Not possible",
  PENDING_PAYMENT: "Payment due", PAYMENT_SUBMITTED: "Payment being verified", ACTIVE: "Active",
  ENQUIRY: "Enquiry", BOOKED: "Booked", TRAVELLED: "Travelled", LOST: "Lost",
  PENDING: "Pending", CONTACTED: "Contacted", INTERESTED: "Interested", NOT_INTERESTED: "Not interested", DONE: "Done",
};
export const STATUS_TONE: Record<string, string> = {
  SUBMITTED: "info", IN_PROGRESS: "warn", QUOTED: "warn", APPROVED: "info", TICKETED: "ok", CANCELLED: "mute", REJECTED: "bad",
  PENDING_PAYMENT: "warn", PAYMENT_SUBMITTED: "info", ACTIVE: "ok", APPROVED_PAY: "ok",
  ENQUIRY: "info", BOOKED: "ok", TRAVELLED: "ok", LOST: "mute", PENDING: "warn", CONTACTED: "info", INTERESTED: "ok", NOT_INTERESTED: "mute", DONE: "ok",
};
