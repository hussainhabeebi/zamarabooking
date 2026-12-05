import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { groupAlertSeats, runWhatsAppReminders, sendGroupBookingAlert, sendPaymentReceived, sendTicketIssued } from "../src/lib/whatsapp-automation.js";
import { updateDeliveryStatus } from "../src/routes/webhooks/whatsapp.js";
import { setWaOptOut } from "../src/lib/whatsapp-cloud.js";

const T = "wa-test-tenant";
let db: any, pg: TestSql, d1: any;
let env: any;
let sent: any[];

function memoryKv(init: Record<string, string> = {}) {
  const store = new Map(Object.entries(init));
  return {
    async get(k: string, t?: string) { const v = store.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; },
    async put(k: string, v: string) { store.set(k, v); },
    async delete(k: string) { store.delete(k); },
  };
}
const rows = async (q: string, p: unknown[] = []) => (await pg.query<any>(q, p)).rows;

before(async () => {
  ({ db, pg, d1 } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'WA test', 'wa-test')`, [T]);
});

beforeEach(async () => {
  await pg.exec(`DELETE FROM whatsapp_logs; DELETE FROM payments; DELETE FROM booking_passengers; DELETE FROM bookings;`);
  env = {
    DB: d1,
    TENANT_CACHE_KV: memoryKv({ [`admin_settings:${T}:whatsapp`]: JSON.stringify({ enabled: true, provider: "WABA_DIRECT", cloud: { accessToken: "tok", phoneNumberId: "555" } }) }),
  };
  sent = [];
  let n = 0;
  globalThis.fetch = (async (_url: string, init: any) => {
    sent.push(JSON.parse(init.body));
    return Response.json({ messages: [{ id: `wamid.${++n}` }] });
  }) as any;
});

async function addBooking(id: string, o: { status?: string; createdAt?: number; dep?: string; phone?: string | null; waPhone?: string | null; email?: string; paid?: boolean; pnr?: string | null; tickets?: string[] } = {}) {
  await pg.query(`INSERT INTO bookings (id, tenant_id, channel, status, trip_type, cabin_class, origin, destination, departure_date, flight_data,
      adult_count, base_fare, taxes, markup, total_amount, currency, supplier, contact_email, contact_phone, whatsapp_phone, pnr, ticket_numbers, created_at)
    VALUES ($1, $2, 'B2C_WEB', $3, 'ONEWAY', 'ECONOMY', 'CCJ', 'DXB', $4, '{"departureTime":"2026-12-20T04:30:00Z"}', 1, 18500, 0, 0, 18500, 'INR', 'AKBAR', $5, $6, $7, $8, $9, $10)`,
    [id, T, o.status ?? "PAYMENT_PENDING", `${o.dep ?? "2026-12-20"}T00:00:00.000Z`, o.email ?? `${id}@example.com`,
      o.phone === undefined ? "+919847012345" : o.phone, o.waPhone ?? null, o.pnr ?? null, JSON.stringify(o.tickets ?? []),
      new Date(o.createdAt ?? Date.now()).toISOString()]);
  if (o.paid) await pg.query(`INSERT INTO payments (booking_id, gateway, amount, currency, status) VALUES ($1, 'PHONEPE', 18500, 'INR', 'SUCCESS')`, [id]);
}
const booking = async (id: string) => (await db.query.bookings.findFirst({ where: (b: any, { eq }: any) => eq(b.id, id) }));

test("payment received and ticket issued: template, logged, sent once", async () => {
  await addBooking("b-pay", { status: "TICKETED", pnr: "ABC123", tickets: ["0981234567890"] });
  const b = await booking("b-pay");
  await sendPaymentReceived(env, db, b);
  await sendPaymentReceived(env, db, b);   // queue retry
  await sendTicketIssued(env, db, b);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].template.name, "zamra_payment_received");
  assert.equal(sent[0].template.components[0].parameters[0].text, "₹18,500");
  assert.equal(sent[1].template.name, "zamra_ticket_issued");
  assert.equal(sent[1].template.components[0].parameters[2].text, "ABC123");
  const log = await rows(`SELECT category, status, template, booking_id, provider_id FROM whatsapp_logs ORDER BY created_at, category`);
  assert.deepEqual(log.map((r) => [r.category, r.status]).sort(), [["payment", "SENT"], ["ticket", "SENT"]]);
  assert.ok(log.every((r) => r.booking_id === "b-pay"));

  // Meta webhook statuses: delivered then read; a late "delivered" never downgrades "read".
  const wamid = log.find((r) => r.category === "ticket").provider_id;
  await updateDeliveryStatus(env, wamid, "read", null);
  await updateDeliveryStatus(env, wamid, "delivered", null);
  assert.equal((await rows(`SELECT status FROM whatsapp_logs WHERE provider_id = $1`, [wamid]))[0].status, "READ");
});

test("reminders: trip tomorrow, unfinished opted-in booking; skips paid, not opted in, STOP", async () => {
  // 2026-12-19 10:00 IST
  const now = Date.parse("2026-12-19T04:30:00Z");
  await addBooking("trip", { status: "TICKETED", pnr: "PNR1", dep: "2026-12-20" });
  await addBooking("trip-later", { status: "TICKETED", pnr: "PNR2", dep: "2026-12-22" });
  await addBooking("unfinished", { waPhone: "+919800000001", createdAt: now - 3 * 3600_000, dep: "2026-12-24" });
  await addBooking("too-new", { waPhone: "+919800000002", createdAt: now - 10 * 60_000, dep: "2026-12-24" });
  await addBooking("no-consent", { waPhone: null, createdAt: now - 3 * 3600_000, dep: "2026-12-24" });
  await addBooking("paid-later-a", { waPhone: "+919800000003", email: "same@example.com", createdAt: now - 5 * 3600_000, dep: "2026-12-24" });
  await addBooking("paid-later-b", { status: "CONFIRMED", email: "same@example.com", phone: "+919800000099", createdAt: now - 4 * 3600_000, dep: "2026-12-24", paid: true });
  await addBooking("stopped", { waPhone: "+919800000004", createdAt: now - 3 * 3600_000, dep: "2026-12-24" });
  await setWaOptOut(env, "+919800000004", true);

  const r = await runWhatsAppReminders(env, db, now);
  assert.deepEqual(r, { tripReminders: 1, unfinished: 1 });
  const names = sent.map((m) => [m.to, m.template.name]);
  assert.deepEqual(names, [["919847012345", "zamra_trip_reminder"], ["919800000001", "zamra_booking_reminder"]]);
  assert.match(sent[1].template.components[1].parameters[0].text, /^search\?origin=CCJ&destination=DXB&departureDate=2026-12-24/);
  // Next hour: nothing is repeated; the booking that was under an hour old is now due.
  assert.deepEqual(await runWhatsAppReminders(env, db, now + 3600_000), { tripReminders: 0, unfinished: 1 });
  assert.equal(sent.length, 3);
  assert.equal(sent[2].to, "919800000002");
  assert.equal((await rows(`SELECT status FROM whatsapp_logs WHERE booking_id = 'stopped'`))[0].status, "SKIPPED");
});

test("no trip reminders before 08:00 India time", async () => {
  await addBooking("trip", { status: "TICKETED", pnr: "PNR1", dep: "2026-12-20" });
  const r = await runWhatsAppReminders(env, db, Date.parse("2026-12-19T00:30:00Z"));   // 06:00 IST
  assert.equal(r.tripReminders, 0);
});

test("group fare paid: staff alert to each saved number, template, once per booking and number", async () => {
  await addBooking("b-group", { status: "CONFIRMED", paid: true });
  await pg.query(`UPDATE bookings SET supplier = 'MANUAL', adult_count = 3, flight_data = $1 WHERE id = 'b-group'`,
    [JSON.stringify({ airlineName: "IndiGo", flightNumber: "6E1401", departureTime: "2026-12-20T04:35:00", offline: { groupFare: true } })]);
  await pg.query(`INSERT INTO booking_passengers (booking_id, passenger_type, first_name, last_name) VALUES ('b-group', 'ADULT', 'Faisal', 'K')`);
  const b = await booking("b-group");
  const r = await sendGroupBookingAlert(env, db, b, ["+919846606758", "+919800000099"], "SOLD");
  await sendGroupBookingAlert(env, db, b, ["+919846606758"], "ALREADY_SOLD");   // queue retry: not sent again
  assert.equal(r.sent, 2);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((m) => m.to).sort(), ["919800000099", "919846606758"]);
  assert.equal(sent[0].template.name, "zamra_group_booking_alert");
  const params = sent[0].template.components[0].parameters.map((p: any) => p.text);
  assert.equal(params.length, 8);
  assert.equal(params[0], "CCJ → DXB");
  assert.ok(params[1].endsWith("04:35"));
  assert.deepEqual(params.slice(2), ["IndiGo 6E1401", "3", "Faisal K, +919847012345", "₹18,500", "B-GROUP", "Confirmed"]);
  const log = await rows(`SELECT category, status FROM whatsapp_logs WHERE booking_id = 'b-group'`);
  assert.deepEqual(log.map((l) => [l.category, l.status]), [["staff", "SENT"], ["staff", "SENT"]]);
  // No numbers saved: nothing sent.
  assert.deepEqual(await sendGroupBookingAlert(env, db, b, [], "SOLD"), { sent: 0 });
  assert.match(groupAlertSeats("OVERSOLD"), /^OVERSOLD/);
  assert.match(groupAlertSeats("NO_HOLD"), /^Not confirmed/);
});
