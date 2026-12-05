// WhatsApp automation along the customer journey (docs/whatsapp-cloud-api.md):
//
//   payment received   PAYMENT_CAPTURED (queue)              utility   once per booking
//   booking confirmed  NOTIFY_BOOKING_CONFIRMATION (queue)   utility   (queue-consumer.ts)
//   ticket issued      NOTIFY_BOOKING_CONFIRMATION, update "TICKET_NUMBERS"   utility   once
//   trip reminder      hourly cron, departure tomorrow (India time)           utility   once
//   unfinished booking hourly cron, unpaid web booking 1–23 h old             marketing once
//   fare drop          lib/fare-insights.ts                                   marketing
//
// Consent: utility messages go to the phone given for the booking (the customer asked for
// the booking). The unfinished-booking reminder is sent only when the customer ticked
// "WhatsApp updates & reminders" (bookings.whatsapp_phone), never after a STOP reply, and
// never when the same customer has since paid for that route and date.

import type { Db } from "@zamrabooking/db";
import { bookings, payments } from "@zamrabooking/db/schema";
import { and, eq, gte, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import type { Env } from "../types.js";
import { money, sendCustomerWhatsApp, WEB_URL } from "./customer-notify.js";

type Booking = typeof bookings.$inferSelect;

const PAID_PAYMENT = ["SUCCESS", "PARTIAL_REFUND", "REFUNDED"];

const route = (b: Pick<Booking, "origin" | "destination">) => `${b.origin} → ${b.destination}`;
const dayLabel = (d: Date | string) => new Date(d).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const istDay = (t: number) => new Date(t + 5.5 * 3600_000).toISOString().slice(0, 10);
const bookingRef = (b: Pick<Booking, "id" | "pnr">) => b.pnr || b.id.slice(0, 8).toUpperCase();

export function searchAgainUrl(b: Pick<Booking, "origin" | "destination" | "departureDate" | "adultCount" | "childCount" | "infantCount" | "currency">) {
  return `${WEB_URL}/search?${new URLSearchParams({
    origin: b.origin, destination: b.destination, departureDate: new Date(b.departureDate).toISOString().slice(0, 10),
    adults: String(b.adultCount || 1), children: String(b.childCount ?? 0), infants: String(b.infantCount ?? 0),
    cabinClass: "ECONOMY", tripType: "ONEWAY", currency: b.currency, sort: "price",
  })}`;
}

// ── Payment received ─────────────────────────────────────────────────────────
export async function sendPaymentReceived(env: Env, db: Db, b: Booking) {
  const phone = b.contactPhone || b.whatsappPhone;
  if (!phone) return;
  const amount = money(Number(b.totalAmount), b.currency);
  await sendCustomerWhatsApp(env, db, b.tenantId, {
    phone, category: "payment", bookingId: b.id, onceKey: `payment-received:${b.id}`,
    text: `💳 *Payment received* — ${amount}\n${route(b)} on ${dayLabel(b.departureDate)}\nBooking ref: ${bookingRef(b)}\nWe're confirming your seats with the airline now. Your e-ticket follows shortly.`,
    template: { key: "payment_received", bodyParams: [amount, route(b), dayLabel(b.departureDate), bookingRef(b)] },
  });
}

// ── Ticket issued ────────────────────────────────────────────────────────────
export async function sendTicketIssued(env: Env, db: Db, b: Booking) {
  const phone = b.contactPhone || b.whatsappPhone;
  if (!phone || !b.pnr) return;
  const tickets = (b.ticketNumbers ?? []).join(", ") || "-";
  await sendCustomerWhatsApp(env, db, b.tenantId, {
    phone, category: "ticket", bookingId: b.id, onceKey: `ticket-issued:${b.id}`,
    text: `🎫 *Ticket issued* — ${route(b)} on ${dayLabel(b.departureDate)}\nPNR: *${b.pnr}*\nTicket no.: ${tickets}\nYour e-ticket is in your email and under My Trips: ${WEB_URL}/trips`,
    template: { key: "ticket_issued", bodyParams: [route(b), dayLabel(b.departureDate), b.pnr, tickets], buttonUrlParam: "trips" },
  });
}

// ── Group fare paid: staff alert ─────────────────────────────────────────────
// Sent to the staff numbers in Admin → Manual fares ("WhatsApp alerts for group bookings") once a
// group-fare booking is paid, so the team can issue the ticket. Utility template
// zamra_group_booking_alert; plain text only reaches a number that messaged us in the last 24 hours.
export type GroupSeatOutcome = "SOLD" | "RETAKEN" | "OVERSOLD" | "NO_HOLD" | "ERROR" | string;

export function groupAlertSeats(outcome: GroupSeatOutcome) {
  return outcome === "OVERSOLD" ? "OVERSOLD - seats were sold to someone else, check before issuing"
    : outcome === "NO_HOLD" || outcome === "ERROR" ? "Not confirmed - check seats left in Admin"
    : "Confirmed";
}

export async function sendGroupBookingAlert(env: Env, db: Db, b: Booking, phones: string[], outcome: GroupSeatOutcome) {
  if (!phones.length) return { sent: 0 };
  const fd = (b.flightData ?? {}) as Record<string, any>;
  const fare = (fd.offline?.fare ?? {}) as Record<string, any>;
  const flight = [fd.airlineName ?? fare.airlineName, fd.flightNumber ?? fare.flightNumber].filter(Boolean).join(" ") || "-";
  const dep = typeof fd.departureTime === "string" ? fd.departureTime : null;
  const time = dep && /T\d\d:\d\d/.test(dep) ? dep.slice(11, 16) : "";
  const pax = b.adultCount + b.childCount + b.infantCount;
  const [lead] = await db.all<{ name: string }>(sql`SELECT first_name || ' ' || last_name AS name FROM booking_passengers
    WHERE booking_id = ${b.id} ORDER BY rowid LIMIT 1`).catch(() => []);
  const customer = [lead?.name, b.contactPhone].filter(Boolean).join(", ") || b.contactEmail || "-";
  const amount = money(Number(b.totalAmount), b.currency);
  const date = `${dayLabel(b.departureDate)}${time ? ` ${time}` : ""}`;
  const ref = bookingRef(b);
  const seats = groupAlertSeats(outcome);
  const params = [route(b), date, flight, String(pax), customer, amount, ref, seats].map((v) => v.replace(/[\n\t]+/g, " ").replace(/ {4,}/g, "   "));
  let sent = 0;
  for (const phone of phones) {
    const r = await sendCustomerWhatsApp(env, db, b.tenantId, {
      phone, category: "staff", bookingId: b.id, onceKey: `group-alert:${b.id}:${phone}`,
      text: `👥 *Group fare booked* — ${params[0]} on ${params[1]}\nFlight: ${params[2]}\nTravellers: ${params[3]}\nCustomer: ${params[4]}\nPaid: ${params[5]}\nBooking: ${params[6]}\nSeats: ${params[7]}\nIssue the ticket and enter the PNR in Admin → Bookings.`,
      template: { key: "group_booking_alert", bodyParams: params },
    });
    if (r.ok && !r.skipped) sent++;
  }
  return { sent };
}

// ── Hourly cron: trip reminders + unfinished bookings ───────────────────────

const REMINDER_BATCH = 50;

export async function runWhatsAppReminders(env: Env, db: Db, now = Date.now()) {
  const out = { tripReminders: 0, unfinished: 0 };

  // Trip reminder: departing tomorrow (India time), paid and confirmed, sent from 08:00 IST.
  const istHour = new Date(now + 5.5 * 3600_000).getUTCHours();
  if (istHour >= 8) {
    const tomorrow = istDay(now + 86_400_000);
    const trips = await db.select().from(bookings).where(and(
      inArray(bookings.status, ["CONFIRMED", "TICKETED", "REISSUED"]),
      gte(bookings.departureDate, new Date(`${tomorrow}T00:00:00.000Z`)),
      lte(bookings.departureDate, new Date(`${tomorrow}T23:59:59.999Z`)),
      isNotNull(bookings.contactPhone),
    )).limit(REMINDER_BATCH * 4);
    for (const b of trips) {
      const fd = (b.flightData ?? {}) as Record<string, unknown>;
      const dep = typeof fd.departureTime === "string" ? fd.departureTime : null;
      const time = dep ? new Date(dep).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "";
      const r = await sendCustomerWhatsApp(env, db, b.tenantId, {
        phone: b.contactPhone!, category: "reminder", bookingId: b.id, onceKey: `trip-reminder:${b.id}`,
        text: `🧳 *Trip reminder* — ${route(b)} tomorrow${time ? ` at ${time}` : ""}\nPNR: ${b.pnr ?? "-"}\nCheck in online 48–24 h before departure and reach the airport 3 hours early for international flights. Carry your passport / ID and e-ticket.`,
        template: { key: "trip_reminder", bodyParams: [route(b), dayLabel(b.departureDate), time || "-", b.pnr ?? "-"] },
      });
      if (r.ok && !r.skipped) out.tripReminders++;
      if (out.tripReminders >= REMINDER_BATCH) break;
    }
  }

  // Unfinished booking: website booking created 1–23 h ago, still unpaid, the customer opted in.
  const unpaid = await db.select().from(bookings).where(and(
    eq(bookings.channel, "B2C_WEB"),
    inArray(bookings.status, ["PAYMENT_PENDING", "HELD", "PAYMENT_FAILED"]),
    isNotNull(bookings.whatsappPhone),
    gte(bookings.createdAt, new Date(now - 23 * 3600_000)),
    lte(bookings.createdAt, new Date(now - 3600_000)),
    gte(bookings.departureDate, new Date(`${istDay(now)}T00:00:00.000Z`)),
  )).limit(REMINDER_BATCH * 4);
  for (const b of unpaid) {
    if (await paidSince(db, b)) continue;
    const link = searchAgainUrl(b);
    const r = await sendCustomerWhatsApp(env, db, b.tenantId, {
      phone: b.whatsappPhone!, category: "checkout", bookingId: b.id, promotional: true, onceKey: `unfinished:${b.id}`,
      text: `✈️ Your ${route(b)} booking for ${dayLabel(b.departureDate)} isn't finished yet.\nFares change quickly — check today's live price and seats here:\n${link}\nReply STOP to stop reminders.`,
      template: { key: "booking_reminder", bodyParams: [route(b), dayLabel(b.departureDate)], buttonUrlParam: link.slice(WEB_URL.length + 1) },
    });
    if (r.ok && !r.skipped) out.unfinished++;
    if (out.unfinished >= REMINDER_BATCH) break;
  }
  return out;
}

// The same customer (phone or email) already paid for this route and date.
async function paidSince(db: Db, b: Booking) {
  const contact = [b.whatsappPhone, b.contactPhone, b.contactEmail].filter(Boolean) as string[];
  const [hit] = await db.select({ id: bookings.id }).from(bookings).where(and(
    eq(bookings.tenantId, b.tenantId),
    ne(bookings.id, b.id),
    eq(bookings.origin, b.origin),
    eq(bookings.destination, b.destination),
    eq(bookings.departureDate, b.departureDate),
    sql`(${bookings.contactPhone} IN ${contact} OR ${bookings.contactEmail} IN ${contact} OR ${bookings.whatsappPhone} IN ${contact})`,
    sql`EXISTS (SELECT 1 FROM ${payments} p WHERE p.booking_id = ${bookings.id} AND p.status IN ${PAID_PAYMENT})`,
  )).limit(1);
  return Boolean(hit);
}
