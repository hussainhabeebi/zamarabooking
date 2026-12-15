// AKBAR SPLR FARES sheet (docs/akbar-special-sheet.md): AKB-SPCL fares from customer searches are
// recorded per flight + date and written to a view-only Google Sheet tab. Fake sheet; no Google calls.
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { flightLabel, isAkbarSpecial, recordAkbarSpecialFares, SHEET_HEADER, tabIsOurs, writeAkbarSpecialSheet, saveAkbarSheetSettings, type TabWriter } from "../src/lib/akbar-special-sheet.js";
import { flightSourcesAdminRoutes } from "../src/routes/admin/flight-sources.js";

const T = "ak-tenant";
let db: any, pg: TestSql, env: any;
const NOW = new Date("2026-12-15T06:00:00Z");
const LINK = "https://docs.google.com/spreadsheets/d/1xlWmWqjIwMVHn9Eah7d270nxuton2v43b_ZAMgaFvT4/edit?gid=0#gid=0";

function memoryKv() {
  const m = new Map<string, string>();
  return { store: m, async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); } };
}
function fakeTab(initial: string[][] = []) {
  const state = { table: initial.map((r) => [...r]), writes: 0 };
  const sheets: TabWriter = {
    async tabTitle(id, gid) { assert.equal(id, "1xlWmWqjIwMVHn9Eah7d270nxuton2v43b_ZAMgaFvT4"); assert.equal(gid, 0); return "AKBAR SPLR FARES"; },
    async readTab() { return state.table.map((r) => [...r]); },
    async replaceTab(_id, _title, _gid, rows) { state.table = rows.map((r) => [...r]); state.writes++; },
  };
  return { state, sheets };
}
const shape = (over: Record<string, unknown> = {}) => ({
  origin: "CCJ", destination: "JED", departureDate: "2026-12-20", tripType: "ONEWAY", cabinClass: "ECONOMY",
  adults: 1, children: 0, infants: 0, currency: "INR", fareType: "REGULAR", ...over,
}) as any;
const fare = (over: Record<string, unknown> = {}) => ({
  supplier: "AKBAR", fareIdentifier: "AKB-SPCL", airline: "SV", airlineName: "SAUDI ARABIAN AIRLINES", flightNumber: "713",
  origin: "CCJ", destination: "JED", departureTime: "2026-12-20T09:55:00", arrivalTime: "2026-12-20T13:45:00", stops: 0,
  totalFare: 20000, displayPrice: 20500, currency: "INR", baggage: { checked: "30 KG", cabin: "7 KG" }, seatsLeft: 9, ...over,
});

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'AK', 'ak')`, [T]);
});
beforeEach(async () => {
  await pg.query(`DELETE FROM akbar_special_fares`);
  env = { TENANT_CACHE_KV: memoryKv() };
});

test("special fare detection and flight labels", () => {
  assert.equal(isAkbarSpecial({ supplier: "AKBAR", fareIdentifier: "AKB-SPCL" }), true);
  assert.equal(isAkbarSpecial({ supplier: "AKBAR", fareIdentifier: "akb_spcl" }), true);
  assert.equal(isAkbarSpecial({ supplier: "AKBAR", fareIdentifier: "PUBLISHED" }), false);
  assert.equal(isAkbarSpecial({ supplier: "TRIPJACK", fareIdentifier: "AKB-SPCL" }), false);
  assert.equal(flightLabel("SV", "713"), "SV 713");
  assert.equal(flightLabel("6E", "6E2101"), "6E 2101");
  assert.equal(flightLabel("SV", "SV 713|SV 304"), "SV 713 / SV 304");
});

test("records only AKB-SPCL fares of plain one-way adult searches, per adult with markup; latest price wins", async () => {
  // Other fares and the same flight's dearer special option are ignored.
  assert.equal(await recordAkbarSpecialFares(db, T, shape(), [fare(), fare({ displayPrice: 23000 }), fare({ fareIdentifier: "PUBLISHED", flightNumber: "715" })], NOW), 1);
  // Not recorded: children / infants (price split unknown), round trips, other cabins.
  assert.equal(await recordAkbarSpecialFares(db, T, shape({ children: 1 }), [fare()], NOW), 0);
  assert.equal(await recordAkbarSpecialFares(db, T, shape({ tripType: "ROUNDTRIP" }), [fare()], NOW), 0);
  assert.equal(await recordAkbarSpecialFares(db, T, shape({ cabinClass: "BUSINESS" }), [fare()], NOW), 0);
  // Two adults: the total is halved.
  const later = new Date(NOW.getTime() + 3600_000);
  await recordAkbarSpecialFares(db, T, shape({ adults: 2 }), [fare({ totalFare: 42000, displayPrice: 43000, seatsLeft: 4 })], later);
  const rows = (await pg.query(`SELECT * FROM akbar_special_fares`)).rows as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].flight_number, "SV 713");
  assert.equal(rows[0].airline_name, "Saudia");
  assert.equal(rows[0].price, 21500);
  assert.equal(rows[0].seats_left, 4);
  assert.equal(rows[0].departure_time, "09:55");
  assert.equal(rows[0].first_seen, NOW.toISOString());
  assert.equal(rows[0].last_seen, later.toISOString());
});

test("writes the upcoming fares to the tab, sorted; old and stale fares are left out", async () => {
  await saveAkbarSheetSettings(env, T, { enabled: true, sheetUrl: LINK });
  await recordAkbarSpecialFares(db, T, shape(), [fare({ departureTime: "2026-12-20T20:30:00", arrivalTime: "2026-12-21T01:20:00", flightNumber: "715", seatsLeft: undefined })], NOW);
  await recordAkbarSpecialFares(db, T, shape({ departureDate: "2026-12-18", origin: "COK" }), [fare({ origin: "COK", departureTime: "2026-12-18T04:10:00", arrivalTime: "2026-12-18T08:00:00", stops: 1 })], NOW);
  await recordAkbarSpecialFares(db, T, shape(), [fare()], NOW);
  // Seen only 5 days ago: may be sold out, not shown.
  await recordAkbarSpecialFares(db, T, shape({ departureDate: "2026-12-25" }), [fare({ departureTime: "2026-12-25T09:55:00", arrivalTime: "2026-12-25T13:45:00" })], new Date(NOW.getTime() - 5 * 86_400_000));
  // Travel date long past: deleted on write.
  await recordAkbarSpecialFares(db, T, shape({ departureDate: "2026-12-10" }), [fare({ departureTime: "2026-12-10T09:55:00", arrivalTime: "2026-12-10T13:45:00" })], new Date("2026-12-09T06:00:00Z"));

  const { state, sheets } = fakeTab();
  const r = await writeAkbarSpecialSheet(env, db, T, { sheets, now: NOW });
  assert.deepEqual([r.ok, r.rows, r.error], [true, 3, undefined]);
  assert.deepEqual(state.table[0], SHEET_HEADER);
  assert.deepEqual(state.table.slice(1).map((row) => [row[0], row[2], row[3], row[4], row[5], row[6], row[7], row[9], row[10]]), [
    ["COK-JED", "SV 713", "18-Dec-2026", "04:10", "08:00", "1 stop", "20500", "30 KG check-in, 7 KG cabin", "9"],
    ["CCJ-JED", "SV 713", "20-Dec-2026", "09:55", "13:45", "Non-stop", "20500", "30 KG check-in, 7 KG cabin", "9"],
    ["CCJ-JED", "SV 715", "20-Dec-2026", "20:30", "01:20 (+1)", "Non-stop", "20500", "30 KG check-in, 7 KG cabin", ""],
  ]);
  assert.equal(state.table[1][11], "15-Dec-2026 11:30");   // last seen, India time
  assert.equal(((await pg.query(`SELECT count(*) AS n FROM akbar_special_fares WHERE travel_date = '2026-12-10'`)).rows[0] as any).n, 0);
  const saved = await env.TENANT_CACHE_KV.get(`admin_settings:${T}:akbar_special_sheet`, "json");
  assert.equal(saved.lastWrite.rows, 3);
});

test("never replaces a tab holding other data unless confirmed", async () => {
  await saveAkbarSheetSettings(env, T, { enabled: true, sheetUrl: LINK });
  assert.equal(tabIsOurs([]), true);
  assert.equal(tabIsOurs([["", ""], []]), true);
  assert.equal(tabIsOurs([["Sector (From → To)", "Airline"]]), true);
  const other = [["Name", "Phone"], ["Ali", "123"]];
  const { state, sheets } = fakeTab(other);
  const r = await writeAkbarSpecialSheet(env, db, T, { sheets, now: NOW });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /already has other data/);
  assert.equal(state.writes, 0);
  const forced = await writeAkbarSpecialSheet(env, db, T, { sheets, now: NOW, force: true });
  assert.equal(forced.ok, true);
  assert.deepEqual(state.table, [SHEET_HEADER]);
});

test("admin settings: link checked, not the group fares tab; staff can't save or force", async () => {
  const as = (role: string) => new Hono<any>().use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", role); c.set("userId", null); await next(); })
    .route("/fs", flightSourcesAdminRoutes);
  const admin = as("TENANT_ADMIN"), staff = as("STAFF");
  const put = (app: Hono<any>, body: unknown) => app.request("/fs/akbar-special-sheet", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  assert.equal((await put(admin, { enabled: true, sheetUrl: "https://example.com/x" })).status, 400);
  await env.TENANT_CACHE_KV.put(`admin_settings:${T}:group_sheet`, JSON.stringify({ sheetUrl: LINK }));
  assert.match(((await (await put(admin, { enabled: true, sheetUrl: LINK })).json()) as any).error, /group fares tab/);
  await env.TENANT_CACHE_KV.delete(`admin_settings:${T}:group_sheet`);
  assert.equal((await put(staff, { enabled: true, sheetUrl: LINK })).status, 403);
  assert.equal((await put(admin, { enabled: true, sheetUrl: LINK })).status, 200);
  await recordAkbarSpecialFares(db, T, shape(), [fare()], new Date());
  const got = await (await admin.request("/fs/akbar-special-sheet", {}, env)).json() as any;
  assert.deepEqual([got.settings.enabled, got.settings.sheetUrl, got.counts.shown >= 0], [true, LINK, true]);
  assert.equal((await staff.request("/fs/akbar-special-sheet/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: true }) }, env)).status, 403);
  // No service account here: a clear error, nothing written.
  const sync = await admin.request("/fs/akbar-special-sheet/sync", { method: "POST" }, env);
  assert.equal(sync.status, 422);
  assert.match(((await sync.json()) as any).error, /service account/);
});
