import { serverAuthHeaders } from "../../../lib/server";
import { CertificationExport } from "./CertificationExport";
const SERVER_API   = process.env.API_BASE_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";
const SERVER_TOKEN = process.env.ADMIN_SERVICE_TOKEN ?? "";

const STATUS_COLORS: Record<string, { bg: string; color: string }> = {
  SEARCHED:        { bg: "#1e293b", color: "#64748b" },
  HELD:            { bg: "#422006", color: "#fbbf24" },
  PAYMENT_PENDING: { bg: "#422006", color: "#f59e0b" },
  PAYMENT_FAILED:  { bg: "#450a0a", color: "#f87171" },
  CONFIRMED:       { bg: "#052e16", color: "#4ade80" },
  TICKETED:        { bg: "#052e16", color: "#16a34a" },
  CANCELLED:       { bg: "#1e293b", color: "#94a3b8" },
  REFUND_PENDING:  { bg: "#1e1b4b", color: "#a5b4fc" },
  REFUNDED:        { bg: "#1e1b4b", color: "#8b5cf6" },
};

interface Booking {
  id:          string;
  status:      string;
  origin:      string;
  destination: string;
  departureDate: string;
  pnr:         string | null;
  supplier:    string;
  totalAmount: string;
  currency:    string;
  channel:     string;
  createdAt:   string;
  customerId:  string | null;
  leadPassenger: string | null;
  airline:     string | null;
  flightNumber: string | null;
  paymentStatus: string | null;
  paid:        boolean;
}

const PAGE = 50;
const FILTERS = ["q", "status", "payment", "origin", "destination", "from", "to"] as const;

async function getBookings(sp: Record<string, string>): Promise<{ bookings: Booking[]; total: number }> {
  try {
    const params = new URLSearchParams();
    for (const k of FILTERS) if (sp[k]?.trim()) params.set(k, sp[k].trim());
    params.set("limit", String(PAGE));
    params.set("offset", String((Math.max(1, Number(sp.page) || 1) - 1) * PAGE));
    const res = await fetch(`${SERVER_API}/api/admin/bookings?${params}`, {
      headers: await serverAuthHeaders(),
      cache: "no-store",
    });
    if (!res.ok) return { bookings: [], total: 0 };
    return res.json();
  } catch {
    return { bookings: [], total: 0 };
  }
}

const field = { background: "#1e293b", color: "#f1f5f9", border: "1px solid #334155", borderRadius: 8, padding: "9px 12px", fontSize: 13 } as const;
const th = { textAlign: "left", padding: "11px 12px", fontSize: 11, textTransform: "uppercase", color: "#64748b", fontWeight: 700, whiteSpace: "nowrap" } as const;
const td = { padding: "11px 12px", color: "#e2e8f0", fontSize: 13, verticalAlign: "top" } as const;
const PAYMENT_LABEL: Record<string, string> = { SUCCESS: "Paid", PENDING: "Pending", FAILED: "Failed", REFUNDED: "Refunded", PARTIAL_REFUND: "Part refunded", CANCELLED: "Cancelled" };

export default async function AdminBookingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const sp = await searchParams;
  const { bookings, total } = await getBookings(sp);
  const page = Math.max(1, Number(sp.page) || 1);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const link = (p: number) => {
    const q = new URLSearchParams();
    for (const k of FILTERS) if (sp[k]) q.set(k, sp[k]);
    q.set("page", String(p));
    return `/bookings?${q}`;
  };
  const filtered = FILTERS.some((k) => sp[k]);

  const currSym = (c: string) =>
    c === "INR" ? "₹" : c === "AED" ? "د.إ" : "$";

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, color: "#f1f5f9" }}>Bookings</h1>
        <span style={{ color: "#64748b", fontSize: 14 }}>{total.toLocaleString("en-IN")} {filtered ? "found" : "total"}</span>
      </div>

      {/* Filters */}
      <form method="GET" style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
        <input name="q" defaultValue={sp.q ?? ""} placeholder="Booking ID, PNR, ZB customer ID, mobile, email or passenger" style={{ ...field, flex: "1 1 320px" }} />
        <select name="status" defaultValue={sp.status ?? ""} style={field}>
          <option value="">All statuses</option>
          {Object.keys(STATUS_COLORS).map((s) => (
            <option key={s} value={s}>{s.replace(/_/g, " ")}</option>
          ))}
        </select>
        <select name="payment" defaultValue={sp.payment ?? ""} style={field}>
          <option value="">Paid or not</option><option value="paid">Paid</option><option value="unpaid">Not paid</option>
        </select>
        <input name="origin" defaultValue={sp.origin ?? ""} placeholder="From (CCJ)" maxLength={3} style={{ ...field, width: 100, textTransform: "uppercase" }} />
        <input name="destination" defaultValue={sp.destination ?? ""} placeholder="To (DXB)" maxLength={3} style={{ ...field, width: 100, textTransform: "uppercase" }} />
        <label style={{ color: "#94a3b8", fontSize: 11, display: "grid", gap: 3 }}>Travel from<input type="date" name="from" defaultValue={sp.from ?? ""} style={field} /></label>
        <label style={{ color: "#94a3b8", fontSize: 11, display: "grid", gap: 3 }}>Travel to<input type="date" name="to" defaultValue={sp.to ?? ""} style={field} /></label>
        <button type="submit" style={{ background: "#0D4B96", color: "white", border: "none", borderRadius: 8, padding: "10px 20px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>Search</button>
        {filtered && <a href="/bookings" style={{ color: "#93c5fd", fontSize: 13, padding: "10px 4px" }}>Clear</a>}
      </form>

      {/* Table */}
      <div style={{ background: "#1e293b", borderRadius: 12, overflowX: "auto", marginBottom: 16 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ background: "#0f172a" }}>
              {["Booking", "Customer", "Passenger", "Route", "Airline / flight", "Travel", "Amount", "Payment", "Status", "PNR", ""].map((h) => (
                <th key={h} style={th}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bookings.length === 0 && (
              <tr>
                <td colSpan={11} style={{ padding: "32px 16px", textAlign: "center", color: "#64748b" }}>No bookings found</td>
              </tr>
            )}
            {bookings.map((b) => {
              const sc = STATUS_COLORS[b.status] ?? { bg: "#1e293b", color: "#94a3b8" };
              return (
                <tr key={b.id} style={{ borderBottom: "1px solid #0f172a" }}>
                  <td style={td}>
                    <a href={`/bookings/${b.id}`} style={{ color: "#93c5fd", fontFamily: "monospace", textDecoration: "none" }}>{b.id.slice(0, 8)}</a>
                    <div style={{ color: "#64748b", fontSize: 11 }}>{new Date(b.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
                  </td>
                  <td style={td}>{b.customerId ? <a href={`/customers/${b.customerId}`} style={{ color: "#93c5fd", fontWeight: 700, textDecoration: "none" }}>{b.customerId}</a> : <span style={{ color: "#64748b" }}>guest</span>}</td>
                  <td style={td}>{b.leadPassenger ?? "—"}</td>
                  <td style={{ ...td, fontWeight: 600, color: "#f1f5f9", whiteSpace: "nowrap" }}>{b.origin} → {b.destination}</td>
                  <td style={td}>{[b.airline, b.flightNumber].filter(Boolean).join(" ") || "—"}<div style={{ color: "#64748b", fontSize: 11 }}>{b.supplier}</div></td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{new Date(b.departureDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</td>
                  <td style={{ ...td, fontWeight: 600, whiteSpace: "nowrap" }}>{currSym(b.currency)}{Number(b.totalAmount).toLocaleString("en-IN")}</td>
                  <td style={{ ...td, color: b.paid ? "#4ade80" : "#fbbf24", fontWeight: 600 }}>{b.paymentStatus ? (PAYMENT_LABEL[b.paymentStatus] ?? b.paymentStatus) : "Not paid"}</td>
                  <td style={td}>
                    <span style={{ background: sc.bg, color: sc.color, borderRadius: 6, padding: "3px 8px", fontSize: 11, fontWeight: 700, whiteSpace: "nowrap" }}>
                      {b.status.replace(/_/g, " ")}
                    </span>
                    {/* Poomas / manual fare paid, ticket not issued by staff yet */}
                    {b.status === "CONFIRMED" && ["POOMAS", "AKBAR", "MANUAL"].includes(b.supplier) && (
                      <span style={{ display: "block", marginTop: 4, color: "#fde047", fontSize: 11, fontWeight: 700 }}>Needs ticket</span>
                    )}
                  </td>
                  <td style={{ ...td, fontFamily: "monospace" }}>{b.pnr ?? "—"}</td>
                  <td style={td}>
                    <a href={`/bookings/${b.id}`} style={{ color: "#6366f1", fontSize: 13, textDecoration: "none", whiteSpace: "nowrap" }}>Details →</a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 24 }}>
          {page > 1 && <a href={link(page - 1)} style={{ color: "#93c5fd", fontSize: 13 }}>← Previous</a>}
          <span style={{ color: "#64748b", fontSize: 13 }}>Page {page} of {pages}</span>
          {page < pages && <a href={link(page + 1)} style={{ color: "#93c5fd", fontSize: 13 }}>Next →</a>}
        </div>
      )}

      <CertificationExport />
    </div>
  );
}
