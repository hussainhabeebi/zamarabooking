// Group fares sheet (docs/group-sheet.md): Zamra IDs, the flight check (fill in red, flag typed
// differences, Accept / Keep mine) and the import as group fares. Fake Google Sheet + fake schedule API.
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { createSheetButtonKey, decideFlightCheck, listFlightChecks, mapColumns, sheetButtonSync, readRow, saveGroupSheetSettings, sheetDate, syncGroupSheet, type SheetsLike } from "../src/lib/group-sheet.js";
import { findScheduledFlight, readFlight, type ScheduleClient, type ScheduledFlight } from "../src/lib/flight-schedule.js";
import { columnLetter, sheetRef } from "../src/lib/google-sheets.js";
import { flightSourcesAdminRoutes } from "../src/routes/admin/flight-sources.js";
import { groupFareRoutes } from "../src/routes/group-fares.js";

const T = "gs-tenant";
let db: any, pg: TestSql, env: any;
const NOW = new Date("2026-12-01T06:00:00Z");
const LINK = "https://docs.google.com/spreadsheets/d/1W65BMljDPPFLx1qExYVj70_bwSm9XaG_2p4y7FoQ0_U/edit?gid=270826586#gid=270826586";
const HEADER = ["Sector (From → To)", "Airline", "Flight Number", "Departure Date", "Departure Time", "Arrival Time", "Group Fare Price", "Currency", "Available Seats", "Booking Deadline", "Baggage Allowance"];

function memoryKv() {
  const m = new Map<string, string>();
  return { store: m, async get(k: string, t?: string) { const v = m.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); } };
}

// A tab in memory: writes change it; red cells are remembered.
function fakeSheet(rows: string[][]) {
  const table = rows.map((r) => [...r]);
  const red = new Set<string>();
  const sheets: SheetsLike = {
    async tabTitle(id, gid) { assert.equal(id, "1W65BMljDPPFLx1qExYVj70_bwSm9XaG_2p4y7FoQ0_U"); assert.equal(gid, 270826586); return "Live Rates"; },
    async readTab() { return table.map((r) => [...r]); },
    async writeCells(_id, _title, _gid, cells) {
      for (const c of cells) {
        while (table.length <= c.row) table.push([]);
        while (table[c.row].length <= c.col) table[c.row].push("");
        table[c.row][c.col] = c.value;
        if (c.red) red.add(`${c.row}:${c.col}`); else red.delete(`${c.row}:${c.col}`);
      }
    },
  };
  return { table, red, sheets };
}

// Schedule API stand-in: flights by number, departures by airport.
function fakeSchedule(flights: ScheduledFlight[]) {
  const calls: string[] = [];
  const api: ScheduleClient = {
    async byNumber(fn, date) { calls.push(`n:${fn}:${date}`); return flights.filter((f) => f.flightNumber === fn && f.departureDate === date); },
    async departures(origin, date, a, b) {
      calls.push(`d:${origin}:${date}:${a}-${b}`);
      return flights.filter((f) => f.origin === origin && f.departureDate === date && Number(f.departureTime.slice(0, 2)) >= a && Number(f.departureTime.slice(0, 2)) < b)
        .map((f) => ({ ...f, arrivalTime: null, arrivalDayOffset: 0 }));   // airport lists may lack arrivals
    },
  };
  return { api, calls };
}
const flight = (fn: string, o: string, d: string, date: string, dep: string, arr: string, off = 0): ScheduledFlight =>
  ({ flightNumber: fn, airline: fn.slice(0, 2), origin: o, destination: d, departureDate: date, departureTime: dep, arrivalTime: arr, arrivalDayOffset: off });
const SCHEDULE = [
  flight("SV713", "CCJ", "JED", "2026-12-06", "09:55", "16:45"),
  flight("SV715", "CCJ", "JED", "2026-12-06", "20:30", "01:20", 1),
  flight("OV123", "CCJ", "JED", "2026-12-07", "04:05", "11:10"),
];
const sheetRows = () => [
  HEADER,
  ["CCJ → JED", "SAUDI AIRLINES (SV)", "SV 713", "2026-12-06", "09:55", "16:45", "40900", "INR", "20", "2026-12-04", "30 kg check-in + 7 kg cabin"],
  ["CCJ → JED", "SAUDI AIRLINES (SV)", "", "2026-12-06", "10:00", "13:55", "40499", "INR", "", "", "30 kg check-in + 7 kg cabin"],
  ["CCJ → JED", "SALAM AIR (OV)", "", "2026-12-07", "04:05", "11:10", "36000", "INR", "", "", "20 kg check-in + 5 kg cabin"],
  ["Calicut to Jeddah", "SAUDI AIRLINES (SV)", "SV 713", "2026-12-06", "09:55", "16:45", "40900", "INR", "", "", ""],
  ["CCJ → JED", "SAUDI AIRLINES (SV)", "SV 711", "2026-11-20", "09:55", "16:45", "39000", "INR", "5", "", ""],
];
const fares = async () => (await pg.query<any>(`SELECT * FROM manual_fares WHERE source = 'GROUP_SHEET' ORDER BY departure_time, flight_number`)).rows;

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'GS', 'gs')`, [T]);
});
beforeEach(async () => {
  await pg.exec(`DELETE FROM manual_fares; DELETE FROM group_sheet_rows; DELETE FROM flight_checks; DELETE FROM manual_fare_seat_holds; DELETE FROM audit_logs;`);
  env = { TENANT_CACHE_KV: memoryKv(), SESSIONS_KV: memoryKv(), FARE_CACHE_KV: memoryKv(), JWT_SECRET: "s" };
  await saveGroupSheetSettings(env, T, { enabled: true, sheetUrl: LINK, autoPublish: false, flightCheck: true, defaultSeats: 0 });
});

test("reading: columns by name, sector, airline code in brackets, dates, deadline, baggage", () => {
  const { cols, missing } = mapColumns(HEADER);
  assert.deepEqual(missing, []);
  assert.equal(cols.price, 6);
  assert.equal(cols.zamraId, undefined);
  const r = readRow(sheetRows()[1], cols, 1, "K1") as any;
  assert.equal(r.origin, "CCJ"); assert.equal(r.destination, "JED"); assert.equal(r.airline, "SV"); assert.equal(r.airlineName, "SAUDI AIRLINES");
  assert.equal(r.flightNumber, "SV713"); assert.equal(r.price, 40900); assert.equal(r.seats, 20);
  assert.equal(r.saleEndsAt.toISOString(), "2026-12-04T18:29:00.000Z");   // end of the day, India time
  assert.equal(r.checkedBaggage, "30 kg"); assert.equal(r.cabinBaggage, "7 kg");
  assert.match(readRow(sheetRows()[4], cols, 4, "K4") as string, /sector/);
  assert.equal(sheetDate("6-Dec-2026"), "2026-12-06");
  assert.equal(sheetDate("Dec 6, 2026"), "2026-12-06");
  assert.equal(sheetDate("06/12/2026"), "2026-12-06");
  assert.equal(columnLetter(0), "A"); assert.equal(columnLetter(11), "L"); assert.equal(columnLetter(26), "AA");
  assert.deepEqual(sheetRef(LINK), { spreadsheetId: "1W65BMljDPPFLx1qExYVj70_bwSm9XaG_2p4y7FoQ0_U", gid: 270826586 });
  assert.deepEqual(readFlight({ number: "SV 713", airline: { iata: "SV" }, departure: { airport: { iata: "CCJ" }, scheduledTime: { local: "2026-12-06 20:30+05:30" } },
    arrival: { airport: { iata: "JED" }, scheduledTime: { local: "2026-12-07 01:20+03:00" } } }),
    { flightNumber: "SV713", airline: "SV", origin: "CCJ", destination: "JED", departureDate: "2026-12-06", departureTime: "20:30", arrivalTime: "01:20", arrivalDayOffset: 1 });
});

test("finding the flight: by number, else the airline's departure closest to the typed time", async () => {
  const { api } = fakeSchedule(SCHEDULE);
  assert.equal((await findScheduledFlight(api, { airline: "SV", origin: "CCJ", destination: "JED", date: "2026-12-06", flightNumber: "SV 713" }))?.departureTime, "09:55");
  const byTime = await findScheduledFlight(api, { airline: "SV", origin: "CCJ", destination: "JED", date: "2026-12-06", departureTime: "10:00" });
  assert.equal(byTime?.flightNumber, "SV713"); assert.equal(byTime?.arrivalTime, "16:45");   // arrival read by number
  assert.equal(await findScheduledFlight(api, { airline: "SV", origin: "CCJ", destination: "JED", date: "2026-12-06", departureTime: "15:00" }), null);   // nothing within 3 h
  assert.equal(await findScheduledFlight(api, { airline: "SV", origin: "CCJ", destination: "JED", date: "2026-12-06" }), null);   // two flights, no time: can't tell
  assert.equal((await findScheduledFlight(api, { airline: "OV", origin: "CCJ", destination: "JED", date: "2026-12-07" }))?.flightNumber, "OV123");
});

test("sync: IDs, empty flight numbers filled in red, typed times never changed but flagged, rows imported", async () => {
  const s = fakeSheet(sheetRows());
  const sch = fakeSchedule(SCHEDULE);
  const r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: NOW });
  assert.equal(r.ok, true, r.errors.join("; "));
  // Zamra ID column added after the last column; every row has an ID.
  assert.equal(s.table[0][11], "Zamra ID");
  assert.ok(s.table.slice(1).every((row) => /^Z[0-9A-F]{8}$/.test(row[11])));
  // Row 3: flight number filled (red); its typed times differ from the schedule → not changed, flagged.
  assert.equal(s.table[2][2], "SV 713"); assert.ok(s.red.has("2:2"));
  assert.equal(s.table[2][4], "10:00"); assert.equal(s.table[2][5], "13:55");
  // Row 4: Salam Air flight number filled in red, times already right.
  assert.equal(s.table[3][2], "OV 123"); assert.ok(s.red.has("3:2"));
  // Row 2: typed and correct → nothing written, nothing red.
  assert.ok(!s.red.has("1:2") && !s.red.has("1:4"));
  assert.equal(r.filled, 2); assert.equal(r.mismatches, 1);
  const checks = (await pg.query<any>(`SELECT * FROM flight_checks WHERE status = 'PENDING'`)).rows;
  assert.equal(checks.length, 1);
  assert.deepEqual([checks[0].sheet_row, checks[0].sheet_flight_number, checks[0].sheet_departure_time, checks[0].api_departure_time, checks[0].api_arrival_time], [3, "SV713", "10:00", "09:55", "16:45"]);
  // Imported: rows 2–4 (row 5 bad sector, row 6 departed). Not published until staff publish them.
  const f = await fares();
  assert.equal(r.imported, 3); assert.equal(f.length, 3);
  assert.ok(f.every((x: any) => x.is_group_fare && !x.is_published && x.is_active));
  const sv = f.find((x: any) => x.departure_time === "09:55");
  assert.deepEqual([sv.flight_number, sv.seats_available, Number(sv.adult_fare), sv.checked_baggage, sv.cabin_baggage, sv.title], ["SV713", 20, 40900, "30 kg", "7 kg", "Saudia group fare CCJ → JED"]);
  assert.equal(f.find((x: any) => x.departure_time === "10:00").seats_available, 0);   // seats empty in the sheet: not bookable yet
  assert.ok(r.errors.some((e) => /Row 5: sector/.test(e)));
});

test("next syncs: no repeat lookups, stable rows, seats follow the sheet less held seats, removed rows deactivated", async () => {
  const s = fakeSheet(sheetRows());
  const sch = fakeSchedule(SCHEDULE);
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: NOW });
  const lookups = sch.calls.length;
  const sv = (await fares()).find((x: any) => x.departure_time === "09:55");
  await pg.query(`UPDATE manual_fares SET seats_available = 18, is_published = 1, title = 'Umrah special' WHERE id = $1`, [sv.id]);   // 2 sold; staff published it
  await pg.query(`INSERT INTO manual_fare_seat_holds (tenant_id, manual_fare_id, booking_id, seats, status, expires_at) VALUES ($1, $2, 'b-held', 2, 'HELD', '2026-12-01T07:00:00Z')`, [T, sv.id]);
  // Sheet unchanged: Zamra's count stays; nothing looked up again.
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: new Date(NOW.getTime() + 3_600_000) });
  assert.equal(sch.calls.length, lookups);
  let f = await fares();
  assert.equal(f.length, 3);
  assert.equal(f.find((x: any) => x.id === sv.id).seats_available, 18);
  // Supplier changes seats to 15 and the price: 15 − 2 being paid for = 13; Admin's Published and title kept.
  s.table[1][8] = "15"; s.table[1][6] = "41500";
  s.table.splice(3, 1);   // Salam Air row removed
  const r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: new Date(NOW.getTime() + 7_200_000) });
  f = await fares();
  const again = f.find((x: any) => x.id === sv.id);
  assert.deepEqual([again.seats_available, again.seats_total, Number(again.adult_fare), !!again.is_published, again.title], [13, 15, 41500, true, "Umrah special"]);
  assert.equal(r.deactivated, 1);
  assert.equal(f.find((x: any) => x.flight_number === "OV123").is_active, 0);
});

test("Accept writes the schedule into the sheet in red; Keep mine is not flagged again; Zamra's own values refresh", async () => {
  const s = fakeSheet(sheetRows());
  const sch = fakeSchedule(SCHEDULE);
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: NOW });
  const [check] = (await pg.query<any>(`SELECT id FROM flight_checks WHERE status = 'PENDING'`)).rows;
  const r = await decideFlightCheck(env, db, T, check.id, "accept", null, { sheets: s.sheets, now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual([s.table[2][4], s.table[2][5]], ["09:55", "16:45"]);
  assert.ok(s.red.has("2:4") && s.red.has("2:5"));
  const fare = (await fares()).find((x: any) => x.adult_fare == 40499);
  assert.deepEqual([fare.departure_time, fare.arrival_time], ["09:55", "16:45"]);
  assert.equal((await decideFlightCheck(env, db, T, check.id, "keep", null, { sheets: s.sheets, now: NOW }) as any).status, 409);   // already decided

  // Someone types a new time on row 2: flagged; Keep mine → the next check leaves it alone.
  s.table[1][4] = "10:30";
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: new Date(NOW.getTime() + 3_600_000) });
  const [c2] = (await pg.query<any>(`SELECT id, sheet_departure_time FROM flight_checks WHERE status = 'PENDING'`)).rows;
  assert.equal(c2.sheet_departure_time, "10:30");
  await decideFlightCheck(env, db, T, c2.id, "keep", null, { sheets: s.sheets, now: NOW });
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: new Date(NOW.getTime() + 9 * 86_400_000 - 5 * 86_400_000) });
  assert.equal((await pg.query<any>(`SELECT count(*) AS n FROM flight_checks WHERE status = 'PENDING'`)).rows[0].n, 0);
  assert.equal(s.table[1][4], "10:30");

  // The airline renumbers the Salam Air flight: the number Zamra filled (still unchanged) is refreshed in red.
  const renumbered = fakeSchedule([...SCHEDULE.filter((f) => f.flightNumber !== "OV123"), flight("OV125", "CCJ", "JED", "2026-12-07", "04:05", "11:10")]);
  await pg.query(`UPDATE group_sheet_rows SET checked_at = '2026-11-01T00:00:00.000Z'`);   // due for the weekly re-check
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: renumbered.api, now: new Date(NOW.getTime() + 5 * 86_400_000) });
  assert.equal(s.table[3][2], "OV 125");
  assert.ok(s.red.has("3:2"));
});

test("not set up: clear messages, nothing imported", async () => {
  await saveGroupSheetSettings(env, T, { enabled: true, sheetUrl: "", autoPublish: false, flightCheck: true, defaultSeats: 0 });
  assert.match((await syncGroupSheet(env, db, T, { now: NOW })).errors[0], /link/);
  await saveGroupSheetSettings(env, T, { enabled: true, sheetUrl: LINK, autoPublish: false, flightCheck: true, defaultSeats: 0 });
  assert.match((await syncGroupSheet(env, db, T, { now: NOW })).errors[0], /service account/);
  const s = fakeSheet([["Sector", "Airline"]]);
  assert.match((await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: NOW })).errors[0], /Missing column/);
  // No schedule API: rows with a flight number and times still import; the others wait.
  const s2 = fakeSheet(sheetRows());
  const r = await syncGroupSheet(env, db, T, { sheets: s2.sheets, schedule: null, now: NOW });
  assert.equal(r.imported, 1);
  assert.equal(r.filled, 0);
});

test("Admin: settings checked and audited; a sheet group fare keeps the sheet's price when edited", async () => {
  const app = new Hono<any>().use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "TENANT_ADMIN"); c.set("userId", null); await next(); })
    .route("/fs", flightSourcesAdminRoutes);
  const put = (path: string, body: unknown) => app.request(`/fs${path}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  assert.equal((await put("/group-sheet", { enabled: true, sheetUrl: "https://example.com/x", autoPublish: true, flightCheck: true, defaultSeats: 0 })).status, 400);
  assert.equal((await put("/group-sheet", { enabled: true, sheetUrl: LINK, autoPublish: true, flightCheck: true, defaultSeats: 9 })).status, 200);
  const got = await (await app.request("/fs/group-sheet", {}, env)).json() as any;
  assert.deepEqual([got.settings.autoPublish, got.settings.defaultSeats, got.serviceAccountEmail, got.flightApiConfigured], [true, 9, null, false]);

  const s = fakeSheet(sheetRows());
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: NOW });
  const [fare] = await fares();
  const res = await put(`/manual/fares/${fare.id}`, {
    date: "2026-12-06", origin: "CCJ", destination: "JED", airline: "SV", flight_number: "SV 999", departure_time: "01:00", arrival_time: "02:00",
    adult_fare: "1", currency: "INR", seats: "99", group_fare: true, published: true, title: "Umrah Dec", min_pax: "2", max_pax: "", seats_total: "", sale_ends_at: "",
  });
  assert.equal(res.status, 200);
  const [after] = (await pg.query<any>(`SELECT * FROM manual_fares WHERE id = $1`, [fare.id])).rows;
  assert.deepEqual([after.flight_number, Number(after.adult_fare), after.seats_available, !!after.is_published, after.title, after.min_pax], ["SV713", 40900, 20, true, "Umrah Dec", 2]);
  const actions = (await pg.query<any>(`SELECT action FROM audit_logs`)).rows.map((r: any) => r.action);
  assert.ok(actions.includes("GROUP_SHEET_SETTINGS_SAVED") && actions.includes("MANUAL_FARE_UPDATED"));
});

test("Google client: signs in with the service account key, reads the tab, writes values then red text", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { jwtVerify, importSPKI } = await import("jose");
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const { SheetsClient } = await import("../src/lib/google-sheets.js");
  const calls: { url: string; body?: any }[] = [];
  const fake = (async (url: string, init: any = {}) => {
    calls.push({ url, body: init.body });
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const assertion = new URLSearchParams(init.body).get("assertion")!;
      const { payload } = await jwtVerify(assertion, await importSPKI(publicKey.export({ type: "spki", format: "pem" }).toString(), "RS256"));
      assert.equal(payload.iss, "zamra-sheets@p.iam.gserviceaccount.com");
      assert.equal(payload.scope, "https://www.googleapis.com/auth/spreadsheets");
      return Response.json({ access_token: "tok" });
    }
    assert.equal(init.headers.Authorization, "Bearer tok");
    if (url.includes("fields=sheets.properties")) return Response.json({ sheets: [{ properties: { sheetId: 0, title: "Other" } }, { properties: { sheetId: 270826586, title: "Live Rates" } }] });
    if (url.includes("/values/")) return Response.json({ values: [HEADER] });
    if (url.includes(":batchUpdate")) return Response.json({});
    return Response.json({ error: { message: "The caller does not have permission" } }, { status: 403 });
  }) as unknown as typeof fetch;
  const c = new SheetsClient({ client_email: "zamra-sheets@p.iam.gserviceaccount.com", private_key: pem }, fake);
  assert.equal(await c.tabTitle("ID", 270826586), "Live Rates");
  assert.deepEqual(await c.readTab("ID", "Live Rates"), [HEADER]);
  await c.writeCells("ID", "Live Rates", 270826586, [{ row: 2, col: 2, value: "SV 713", red: true }, { row: 0, col: 11, value: "Zamra ID" }]);
  const values = JSON.parse(calls.find((x) => x.url.includes("values:batchUpdate"))!.body);
  assert.deepEqual(values.data.map((d: any) => d.range), ["'Live Rates'!C3", "'Live Rates'!L1"]);
  assert.equal(values.valueInputOption, "USER_ENTERED");
  const fmt = JSON.parse(calls.find((x) => x.url.endsWith(":batchUpdate") && !x.url.includes("values"))!.body);
  assert.equal(fmt.requests.length, 1);
  assert.deepEqual(fmt.requests[0].repeatCell.range, { sheetId: 270826586, startRowIndex: 2, endRowIndex: 3, startColumnIndex: 2, endColumnIndex: 3 });
  assert.equal(calls.filter((x) => x.url.includes("oauth2")).length, 1);   // one sign-in per sync
  await assert.rejects(c.call("https://sheets.googleapis.com/v4/spreadsheets/X/other"), /Share the sheet with zamra-sheets@p\.iam\.gserviceaccount\.com as Editor/);
});

test("Google and schedule clients call the global fetch as a plain function (Cloudflare 'Illegal invocation')", async () => {
  const { SheetsClient } = await import("../src/lib/google-sheets.js");
  const { aeroDataBox } = await import("../src/lib/flight-schedule.js");
  const { generateKeyPairSync } = await import("node:crypto");
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const real = globalThis.fetch;
  const seen: string[] = [];
  // Like Workers: throws when called as a method of another object.
  globalThis.fetch = function (this: unknown, url: any) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation: function called with incorrect `this` reference.");
    seen.push(String(url));
    if (String(url).includes("oauth2")) return Promise.resolve(Response.json({ access_token: "tok" }));
    if (String(url).includes("rapidapi")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({ sheets: [{ properties: { sheetId: 5, title: "Tab" } }] }));
  } as typeof fetch;
  try {
    assert.equal(await new SheetsClient({ client_email: "a@b.iam.gserviceaccount.com", private_key: pem }).tabTitle("ID", 5), "Tab");
    assert.deepEqual(await aeroDataBox("key").byNumber("SV713", "2026-12-06"), []);
    assert.equal(seen.length, 3);
  } finally {
    globalThis.fetch = real;
  }
});

test("Google client: a write past the tab's last column adds the column first (15-column tab, Zamra ID in P)", async () => {
  const { SheetsClient } = await import("../src/lib/google-sheets.js");
  const { generateKeyPairSync } = await import("node:crypto");
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  let cols = 15;
  const order: string[] = [];
  const fake = (async (url: string, init: any = {}) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "tok" });
    if (url.includes("fields=sheets.properties")) return Response.json({ sheets: [{ properties: { sheetId: 270826586, title: "Live Fares", gridProperties: { rowCount: 1067, columnCount: cols } } }] });
    const body = JSON.parse(init.body);
    if (url.endsWith("values:batchUpdate")) {
      order.push("values");
      for (const d of body.data) if (d.range.includes("!P") && cols < 16) return Response.json({ error: { message: "Range exceeds grid limits" } }, { status: 400 });
      return Response.json({});
    }
    for (const r of body.requests) {
      if (r.appendDimension) { order.push(`append:${r.appendDimension.dimension}:${r.appendDimension.length}`); cols += r.appendDimension.length; }
      else order.push("format");
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  const c = new SheetsClient({ client_email: "a@b.iam.gserviceaccount.com", private_key: pem }, fake);
  const title = await c.tabTitle("ID", 270826586);
  await c.writeCells("ID", title, 270826586, [{ row: 0, col: 15, value: "Zamra ID" }, { row: 1, col: 15, value: "ZABC12345" }]);
  assert.deepEqual(order, ["append:COLUMNS:1", "values"]);
  await c.writeCells("ID", title, 270826586, [{ row: 2, col: 15, value: "ZDEF67890" }]);   // room already made
  assert.deepEqual(order, ["append:COLUMNS:1", "values", "values"]);
});

test("infant fare setting, Child / Infant Fare columns, airline names, bulk publish", async () => {
  const { infantFareFor, airlineDisplayName } = await import("../src/lib/group-sheet.js");
  assert.equal(infantFareFor(40900, null, { infantFareMode: "free", infantFareValue: 0 }), null);
  assert.equal(infantFareFor(40900, null, { infantFareMode: "fixed", infantFareValue: 5000 }), 5000);
  assert.equal(infantFareFor(40900, null, { infantFareMode: "percent", infantFareValue: 10 }), 4090);
  assert.equal(infantFareFor(40900, 3000, { infantFareMode: "percent", infantFareValue: 10 }), 3000);   // the sheet's own value wins
  assert.equal(airlineDisplayName("6E", "Indigo"), "IndiGo");
  assert.equal(airlineDisplayName("IX", "AIR INDIA EXPRESS"), "Air India Express");
  assert.equal(airlineDisplayName("ZZ", "SOME NEW AIRWAYS"), "Some New Airways");
  assert.equal(airlineDisplayName("ZZ", "Some Airline"), "Some Airline");

  await saveGroupSheetSettings(env, T, { enabled: true, sheetUrl: LINK, autoPublish: false, flightCheck: false, defaultSeats: 9, infantFareMode: "percent", infantFareValue: 10 });
  const rows = sheetRows();
  rows[0] = [...HEADER, "Child Fare", "Infant Fare"];
  rows[1] = [...rows[1], "38000", "4500"];
  const s = fakeSheet(rows);
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: NOW });
  const [f] = await fares();
  assert.deepEqual([f.airline_name, Number(f.child_fare), Number(f.infant_fare), f.seats_available, f.title], ["Saudia", 38000, 4500, 20, "Saudia group fare CCJ → JED"]);
  // Without the column values: a child pays the adult fare (a child price set earlier, here in Admin, is
  // cleared), infant from the setting (10 %).
  s.table[1][11] = ""; s.table[1][12] = "";   // column 13 is the Zamra ID
  await pg.query(`UPDATE manual_fares SET child_fare = '39000' WHERE id = $1`, [f.id]);
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: NOW });
  const [g] = await fares();
  assert.deepEqual([g.child_fare, Number(g.infant_fare)], [null, 4090]);
  // Child Fare column deleted from the sheet altogether (with others the system doesn't read): same.
  await pg.query(`UPDATE manual_fares SET child_fare = '38000' WHERE id = $1`, [f.id]);
  const noChild = sheetRows();
  noChild[0] = [...HEADER, "Cabin Class", "Infant Fare"];
  noChild[1] = [...noChild[1], "Economy", "4500"];
  await syncGroupSheet(env, db, T, { sheets: fakeSheet(noChild).sheets, schedule: null, now: NOW });
  const [h] = await fares();
  assert.deepEqual([h.id, h.child_fare, Number(h.infant_fare)], [f.id, null, 4500]);

  // Bulk publish / unpublish: group fares only, audited once.
  const app = new Hono<any>().use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "TENANT_ADMIN"); c.set("userId", null); await next(); })
    .route("/fs", flightSourcesAdminRoutes);
  const [plain] = (await pg.query<any>(`INSERT INTO manual_fares (tenant_id, travel_date, origin, destination, airline, flight_number, departure_time, arrival_time, adult_fare)
    VALUES ($1, '2026-12-10', 'COK', 'DXB', 'IX', 'IX1', '10:00', '12:00', 9000) RETURNING id`, [T])).rows;
  const post = (body: unknown) => app.request("/fs/manual/fares/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  const r = await post({ ids: [g.id, plain.id], action: "publish" });
  assert.equal(r.status, 200);
  assert.equal((await r.json() as any).updated, 1);
  assert.equal((await pg.query<any>(`SELECT is_published FROM manual_fares WHERE id = $1`, [g.id])).rows[0].is_published, 1);
  assert.equal((await pg.query<any>(`SELECT is_published FROM manual_fares WHERE id = $1`, [plain.id])).rows[0].is_published, 0);
  assert.equal((await (await post({ ids: [g.id], action: "unpublish" })).json() as any).updated, 1);
  assert.equal((await post({ ids: ["x"], action: "publish" })).status, 400);
  const log = (await pg.query<any>(`SELECT action FROM audit_logs WHERE action LIKE 'GROUP_FARES_%'`)).rows.map((x: any) => x.action);
  assert.deepEqual(log.sort(), ["GROUP_FARES_PUBLISHED", "GROUP_FARES_UNPUBLISHED"]);
  // Infant setting checked by the API.
  const put = await app.request("/fs/group-sheet", { method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, sheetUrl: LINK, autoPublish: false, flightCheck: true, defaultSeats: 0, infantFareMode: "percent", infantFareValue: 150 }) }, env);
  assert.equal(put.status, 400);
});

test("sorted or pasted-over sheet: each fare stays on its own flight, no duplicates", async () => {
  const s = fakeSheet(sheetRows());
  const sch = fakeSchedule(SCHEDULE);
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: NOW });
  const before = await fares();
  const idOf = (fn: string) => before.find((x: any) => x.flight_number === fn).id;
  const [sv713, sv715ish, ov] = [idOf("SV713"), before.find((x: any) => x.departure_time === "10:00").id, idOf("OV123")];
  // Rows A–K re-sorted (rows 2 and 4 swapped) while the Zamra ID column stayed put.
  const swap = (a: number, b: number) => { for (let c = 0; c < 11; c++) [s.table[a][c], s.table[b][c]] = [s.table[b][c], s.table[a][c]]; };
  swap(1, 3);
  let r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: new Date(NOW.getTime() + 3_600_000) });
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.relinked, 2);
  let f = await fares();
  assert.equal(f.length, 3); assert.equal(r.deactivated, 0);
  assert.deepEqual([f.find((x: any) => x.id === sv713).flight_number, f.find((x: any) => x.id === ov).flight_number], ["SV713", "OV123"]);
  assert.ok(f.every((x: any) => x.is_active));
  // The IDs in the sheet now follow the rows.
  const keyOf = async (id: string) => (await pg.query<any>(`SELECT row_key FROM group_sheet_rows WHERE manual_fare_id = $1`, [id])).rows[0].row_key;
  assert.equal(s.table[3][11], await keyOf(sv713)); assert.equal(s.table[1][11], await keyOf(ov));
  // Whole list pasted again without the Zamra IDs: the same fares are found again.
  for (const row of s.table.slice(1)) row[11] = "";
  r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: new Date(NOW.getTime() + 7_200_000) });
  f = await fares();
  assert.equal(f.length, 3); assert.equal(r.deactivated, 0);
  assert.deepEqual(f.map((x: any) => x.id).sort(), [sv713, sv715ish, ov].sort());
  // A row changed to another date under the same ID: a new fare; the old one comes off the website.
  s.table[3][3] = "2026-12-09";
  r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: new Date(NOW.getTime() + 10_800_000) });
  f = await fares();
  assert.equal(f.length, 4); assert.equal(r.deactivated, 1);
  assert.equal(f.find((x: any) => x.id === sv713).travel_date, "2026-12-06");
  assert.equal(f.find((x: any) => x.id === sv713).is_active, 0);
});

test("rows without flight number / times: why they wait; quota stops the check; soonest first", async () => {
  const rows = [HEADER,
    ["CCJ → JED", "SAUDI AIRLINES (SV)", "", "2026-12-20", "", "", "40000", "INR", "", "", ""],
    ["CCJ → JED", "SAUDI AIRLINES (SV)", "", "2026-12-06", "", "", "40000", "INR", "", "", ""],
    ["COK → JED", "SAUDI AIRLINES (SV)", "", "2026-12-08", "", "", "40000", "INR", "", "", ""],
  ];
  const s = fakeSheet(rows);
  const sch = fakeSchedule(SCHEDULE);
  // One lookup an hour: the soonest date (06 Dec, two SV flights → can't tell which) goes first.
  let r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: NOW, maxLookups: 1 });
  assert.ok(sch.calls.every((c) => c.includes("2026-12-06")));
  assert.match(r.errors[0], /3 upcoming rows are not on the website yet.*2 waiting for the flight check.*1 not found in the airline schedule/);
  assert.ok(r.errors.some((e) => /Row 3: .*not found in the airline schedule: type the flight number/.test(e)));
  assert.ok(r.errors.some((e) => /Row 2: .*waiting for the flight check/.test(e)));
  // Plan limit reached: stops at the first refusal instead of trying every row.
  let n = 0;
  const limited: ScheduleClient = { async byNumber() { n++; throw new Error("Flight schedule API: HTTP 429 Too many requests"); }, async departures() { n++; throw new Error("Flight schedule API: HTTP 429 Too many requests"); } };
  r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: limited, now: new Date(NOW.getTime() + 3_600_000) });
  assert.equal(n, 1);
  assert.match(r.errors[0], /Flight check paused.*plan limit reached/);
});

test("Accept all / Keep mine for all: the same flight with the same difference on several dates, decided once", async () => {
  const ix = (date: string) => flight("IX381", "CCJ", "DOH", date, "10:40", "12:40");
  const sch = fakeSchedule([...SCHEDULE, ix("2026-12-19"), ix("2026-12-20"), ix("2026-12-21")]);
  const row = (date: string, dep = "10:35") => ["CCJ → DOH", "AIR INDIA EXPRESS (IX)", "IX 381", date, dep, "12:20", "20000", "INR", "9", "", ""];
  const s = fakeSheet([HEADER, row("2026-12-19"), row("2026-12-20"), row("2026-12-21", "10:30"), ...sheetRows().slice(1)]);
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: sch.api, now: NOW });
  const pending = async () => (await pg.query<any>(`SELECT * FROM flight_checks WHERE status = 'PENDING' ORDER BY travel_date`)).rows;
  let p = await pending();
  assert.equal(p.length, 4);   // 3 × IX 381 + the SV row
  const first = p.find((x: any) => x.travel_date === "2026-12-19");
  // Accept all: the two dates with exactly 10:35 → 12:20 are fixed together; 21 Dec (typed 10:30) and the SV row stay.
  const r: any = await decideFlightCheck(env, db, T, first.id, "accept", null, { sheets: s.sheets, now: NOW }, { sameFlight: true });
  assert.equal(r.ok, true); assert.equal(r.decided, 2);
  assert.deepEqual([s.table[1][4], s.table[1][5], s.table[2][4], s.table[2][5]], ["10:40", "12:40", "10:40", "12:40"]);
  assert.ok(s.red.has("1:4") && s.red.has("2:5"));
  assert.equal(s.table[3][4], "10:30");
  p = await pending();
  assert.deepEqual(p.map((x: any) => x.travel_date), ["2026-12-06", "2026-12-21"]);
  const ixFares = (await fares()).filter((x: any) => x.flight_number === "IX381");
  assert.deepEqual(ixFares.map((x: any) => x.departure_time).sort(), ["10:30", "10:40", "10:40"]);
  // Keep mine for all on a single remaining check only keeps that one.
  const k: any = await decideFlightCheck(env, db, T, p.find((x: any) => x.travel_date === "2026-12-21").id, "keep", null, { sheets: s.sheets, now: NOW }, { sameFlight: true });
  assert.equal(k.decided, 1);
  assert.equal((await pending()).length, 1);
  assert.equal((await pg.query<any>(`SELECT count(*) AS n FROM audit_logs WHERE action LIKE 'FLIGHT_CHECK_%'`)).rows[0].n, 3);
  // Admin's list shows today and later only: the 6 Dec check disappears once that day has passed.
  assert.deepEqual((await listFlightChecks(db, T, NOW)).map((x) => x.travelDate), ["2026-12-06"]);
  assert.deepEqual(await listFlightChecks(db, T, new Date("2026-12-06T20:00:00Z")), []);   // 7 Dec in India
});

test("infant fare per airline: the sheet row's value first, then the airline's fixed ₹ price, then the general setting", async () => {
  const { infantFareFor } = await import("../src/lib/group-sheet.js");
  const set = { infantFareMode: "percent" as const, infantFareValue: 10, infantFareByAirline: { IX: 7900, SV: 3900 } };
  assert.equal(infantFareFor(40900, null, set, { airline: "SV", currency: "INR" }), 3900);
  assert.equal(infantFareFor(40900, 3000, set, { airline: "sv", currency: "INR" }), 3000);   // a value typed in the sheet row wins
  assert.equal(infantFareFor(40900, null, set, { airline: "OV", currency: "INR" }), 4090);   // not in the list: general setting
  assert.equal(infantFareFor(900, null, set, { airline: "SV", currency: "SAR" }), 90);       // ₹ amounts only for ₹ fares
  // Sync: SV and OV rows get their own infant prices.
  await saveGroupSheetSettings(env, T, { enabled: true, sheetUrl: LINK, autoPublish: false, flightCheck: false, defaultSeats: 9, infantFareMode: "free", infantFareByAirline: { SV: 3900, OV: 5000 } });
  const s = fakeSheet(sheetRows());
  await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: NOW });
  const f = await fares();
  assert.ok(f.length >= 1);
  for (const x of f) assert.equal(Number(x.infant_fare), x.airline === "SV" ? 3900 : 5000);
  // The API checks the codes and saves the table.
  const app = new Hono().use("*", async (c: any, next) => { c.set("db", db); c.set("tenantId", T); c.set("userId", null); c.set("userRole", "SUPER_ADMIN"); await next(); }).route("/fs", flightSourcesAdminRoutes);
  const put = (byAirline: unknown) => app.request("/fs/group-sheet", { method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, sheetUrl: LINK, autoPublish: false, flightCheck: true, defaultSeats: 0, infantFareByAirline: byAirline }) }, env);
  assert.equal((await put({ IX: 7900, "6E": 6300, J9: 7900 })).status, 200);
  assert.equal((await put({ INDIGO: 6300 })).status, 400);
  assert.equal((await put({ IX: -1 })).status, 400);
});

test("Publish column: Yes / No in the sheet publishes or unpublishes on each sync; empty leaves Admin's choice", async () => {
  const rows = sheetRows().map((r, i) => [...r, i === 0 ? "Publish" : ""]);
  rows[1][11] = "Yes";   // SV 713 row
  rows[3][11] = "no";    // Salam Air row
  rows[3][2] = "OV 123";  // no schedule API here: rows need a flight number to import
  const s = fakeSheet(rows);
  let r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: NOW });
  assert.equal(r.ok, true, r.errors.join("; "));
  let f = await fares();
  const by = (fn: string) => f.find((x: any) => x.flight_number === fn);
  assert.equal(by("SV713").is_published, 1);
  assert.equal(by("OV123").is_published, 0);
  assert.equal(r.published, 1);
  // Admin publishes the Salam Air fare; the sheet still says No → unpublished again. Row 3 (empty) keeps Admin's choice.
  await pg.query(`UPDATE manual_fares SET is_published = 1 WHERE flight_number IN ('OV123')`);
  s.table[1][11] = "N";
  r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: new Date(NOW.getTime() + 3_600_000) });
  f = await fares();
  assert.deepEqual([by("SV713").is_published, by("OV123").is_published], [0, 0]);
  assert.equal(r.unpublished, 2);
  assert.ok((await pg.query<any>(`SELECT count(*) AS n FROM audit_logs WHERE action = 'GROUP_FARES_PUBLISHED_BY_SHEET'`)).rows[0].n >= 2);
  // Not Yes / No: the row is reported, nothing guessed.
  s.table[1][11] = "maybe";
  r = await syncGroupSheet(env, db, T, { sheets: s.sheets, schedule: null, now: new Date(NOW.getTime() + 7_200_000) });
  assert.ok(r.errors.some((e) => /Row 2: publish "maybe" must be Yes or No/.test(e)));
});

test("flight check budget: at most 40 schedule lookups an hour, shared by every sync in that hour", async () => {
  const sch = fakeSchedule(SCHEDULE);
  const hourKey = `group_sheet_lookups:${T}:${NOW.toISOString().slice(0, 13)}`;
  await env.TENANT_CACHE_KV.put(hourKey, "39");            // earlier syncs this hour used 39
  await syncGroupSheet(env, db, T, { sheets: fakeSheet(sheetRows()).sheets, schedule: sch.api, now: NOW });
  assert.equal(await env.TENANT_CACHE_KV.get(hourKey), "40");
  const checked = (await pg.query<any>(`SELECT count(*) AS n FROM group_sheet_rows WHERE checked_at IS NOT NULL`)).rows[0].n;
  assert.equal(Number(checked), 1);
  const calls = sch.calls.length;
  await syncGroupSheet(env, db, T, { sheets: fakeSheet(sheetRows()).sheets, schedule: sch.api, now: new Date(NOW.getTime() + 15 * 60_000) });
  assert.equal(sch.calls.length, calls);                   // budget used up: nothing more this hour
  await syncGroupSheet(env, db, T, { sheets: fakeSheet(sheetRows()).sheets, schedule: sch.api, now: new Date(NOW.getTime() + 60 * 60_000) });
  assert.ok(sch.calls.length > calls);                     // next hour: lookups again
});

test("sheet button: right key syncs and answers in one line; wrong key refused; repeat clicks within a minute reuse the result", async () => {
  const s = fakeSheet(sheetRows());
  const deps = { sheets: s.sheets, schedule: null, now: NOW };
  assert.equal((await sheetButtonSync(env as any, db, T, "zgs_nokey", deps)).status, 401);     // no key made yet
  const { key } = await createSheetButtonKey(env, T, NOW);
  assert.match(key, /^zgs_[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify([...(env.TENANT_CACHE_KV as any).store.values()]).includes(key));   // only the hash is kept
  assert.equal((await sheetButtonSync(env as any, db, T, key.slice(0, -1) + (key.endsWith("A") ? "B" : "A"), deps)).status, 401);
  const r = await sheetButtonSync(env as any, db, T, key, deps);
  assert.equal(r.status, 200); assert.equal(r.ok, true);
  assert.match(r.message, /^Website updated: \d+ group fares? on the website/);
  const imported = (await fares()).length;
  assert.ok(imported > 0);
  const again = await sheetButtonSync(env as any, db, T, key, { ...deps, sheets: undefined as any, now: new Date(NOW.getTime() + 30_000) });
  assert.match(again.message, /^Updated a moment ago\. Website updated/);
  // A new key replaces the old one.
  const { key: key2 } = await createSheetButtonKey(env, T, NOW);
  assert.equal((await sheetButtonSync(env as any, db, T, key, { ...deps, now: new Date(NOW.getTime() + 120_000) })).status, 401);
  assert.equal((await sheetButtonSync(env as any, db, T, key2, { ...deps, now: new Date(NOW.getTime() + 120_000) })).status, 200);
  // Sheet switched off in Admin.
  await saveGroupSheetSettings(env, T, { enabled: false, sheetUrl: LINK, autoPublish: false, flightCheck: true, defaultSeats: 0 });
  assert.equal((await sheetButtonSync(env as any, db, T, key2, deps)).status, 409);
});

test("sheet button routes: Admin makes / removes the key (audited, never shown again); the public route refuses a wrong key", async () => {
  const admin = new Hono<any>().use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "TENANT_ADMIN"); c.set("userId", null); await next(); })
    .route("/fs", flightSourcesAdminRoutes);
  const made = await (await admin.request("/fs/group-sheet/button", { method: "POST" }, env)).json() as any;
  assert.match(made.key, /^zgs_/);
  const got = await (await admin.request("/fs/group-sheet", {}, env)).json() as any;
  assert.ok(got.sheetButton?.createdAt);
  assert.ok(!JSON.stringify(got).includes(made.key) && !JSON.stringify(got).includes("hash"));
  const pub = new Hono<any>().use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); await next(); }).route("/gf", groupFareRoutes);
  const bad = await pub.request("/gf/sheet-sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "zgs_wrong" }) }, env);
  assert.equal(bad.status, 401);
  assert.match(((await bad.json()) as any).message, /not valid/);
  assert.equal((await admin.request("/fs/group-sheet/button", { method: "DELETE" }, env)).status, 200);
  assert.equal(((await (await admin.request("/fs/group-sheet", {}, env)).json()) as any).sheetButton, null);
  const actions = (await pg.query<any>(`SELECT action FROM audit_logs ORDER BY created_at`)).rows.map((r: any) => r.action);
  assert.deepEqual(actions.filter((a: string) => a.startsWith("GROUP_SHEET_BUTTON")), ["GROUP_SHEET_BUTTON_KEY_CREATED", "GROUP_SHEET_BUTTON_KEY_REMOVED"]);
  // The staff role can't make keys.
  const staff = new Hono<any>().use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "STAFF"); c.set("userId", null); await next(); })
    .route("/fs", flightSourcesAdminRoutes);
  assert.notEqual((await staff.request("/fs/group-sheet/button", { method: "POST" }, env)).status, 200);
});
