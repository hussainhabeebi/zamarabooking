"use client";
import Link from "next/link";
import { fmtDate, money } from "../lib/api";
import { Status } from "./Shell";

export type Booking = {
  id: string; requestCode: string; customerName: string; customerPhone: string | null; customerEmail: string | null; tripType: string; origin: string; destination: string;
  departDate: string; returnDate: string | null; adults: number; children: number; infants: number; cabin: string; preferredAirline: string | null;
  passengers: { type: string; title?: string; firstName: string; lastName: string; dob?: string; passport?: string }[] | null; notes: string | null;
  status: string; statusLabel: string; quotedFare: number | null; currency: string; quoteNote: string | null; pnr: string | null; ticketNumbers: string | null; airline: string | null;
  createdAt: string; updatedAt: string;
};

export default function BookingRow({ b }: { b: Booking }) {
  return (
    <Link href={`/app/bookings/${b.id}`} className="card" style={{ textDecoration: "none", color: "inherit", display: "block" }}>
      <div className="row between">
        <div className="grow"><b>{b.origin} → {b.destination}</b> <span className="tiny muted">{b.requestCode}</span>
          <div className="small muted">{b.customerName} · {fmtDate(b.departDate)}{b.returnDate ? ` ↩ ${fmtDate(b.returnDate)}` : ""} · {b.adults + b.children + b.infants} pax</div></div>
        <div style={{ textAlign: "right" }}><Status s={b.status} />{b.quotedFare !== null && <div className="small" style={{ marginTop: 4 }}><b>{money(b.quotedFare, b.currency)}</b></div>}{b.pnr && <div className="tiny muted">PNR {b.pnr}</div>}</div>
      </div>
    </Link>
  );
}
