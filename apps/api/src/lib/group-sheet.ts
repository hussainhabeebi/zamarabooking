// Group fares from the client's Google Sheet ("Zamra Live Rates"), docs/group-sheet.md.
//
// Every hour (and on "Sync now" in Admin → Manual fares):
//   1. Read the tab through the Google Sheets API (service account, shared as Editor).
//   2. Give every row a permanent "Zamra ID" (a column Zamra adds at the end), so a row keeps its
//      group fare and bookings when rows are sorted, inserted or edited.
//   3. Flight check (AeroDataBox): for each upcoming row, find the scheduled flight and
//        - fill an EMPTY flight number / departure / arrival time, in RED text;
//        - refresh a value Zamra filled earlier (still exactly what Zamra wrote), in red;
//        - never change a value someone typed: when it differs from the schedule, it waits in
//          Admin → Manual fares → Flight checks for Accept (written in red) or Keep mine.
//   4. Import every complete row as a group fare (manual_fares, source GROUP_SHEET). Price, flight,
//      times, baggage and the booking deadline come from the sheet; Published, title, description,
//      min / max travellers and child / infant fares are set in Admin and kept. Rows removed from the
//      sheet are deactivated (never deleted: bookings keep their fare).
//   Seats: the sheet's "Available Seats" is used whenever it changes (less the seats customers are
//   paying for right now); between changes Zamra's own count goes down as customers book.
// Nothing here touches bookings, payments or the seat holds.

import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { flightChecks, groupSheetRows, manualFares, tenants } from "@zamrabooking/db/schema";
import type { Db } from "@zamrabooking/db";
import type { Env } from "../types.js";
import { parseDate, parseTime } from "./flight-sources.js";
import { FOREIGN_CURRENCIES } from "./fx.js";
import { istDay } from "./search-analytics.js";
import { parseServiceAccount, sheetRef, SheetsClient, type CellWrite } from "./google-sheets.js";
import { aeroDataBox, cleanFlightNumber, displayFlightNumber, findScheduledFlight, type ScheduleClient, type ScheduledFlight } from "./flight-schedule.js";
import { audit } from "./agent-program.js";

// ── Settings (TENANT_CACHE_KV) ───────────────────────────────────────────────

export interface GroupSheetSyncResult {
  at: string; ok: boolean; rows: number; imported: number; deactivated: number;
  filled: number; mismatches: number; notFound: number; skipped: number; errors: string[];
  relinked: number;   // rows whose Zamra ID belonged to another route / date / airline
  published?: number; unpublished?: number;   // changed by the sheet's "Publish" column
}
export interface GroupSheetSettings {
  enabled: boolean;       // read the sheet every 15 minutes
  sheetUrl: string;       // Google Sheets link (with the tab's gid)
  autoPublish: boolean;   // new rows go on the website straight away (else staff publish them)
  flightCheck: boolean;   // check / fill flight numbers and times with the schedule API
  defaultSeats: number;   // seats when "Available Seats" is empty (0 = not bookable until filled)
  // Infant price when the sheet has no "Infant Fare" column / value: free, a fixed amount, or % of the adult fare.
  infantFareMode?: "free" | "fixed" | "percent";
  infantFareValue?: number;
  // Fixed infant price per airline (INR), e.g. { IX: 7900, SV: 3900 }: used for that airline's INR fares
  // when the row has no "Infant Fare" value, before the setting above.
  infantFareByAirline?: Record<string, number>;
  lastSync?: GroupSheetSyncResult;
}
export const DEFAULT_GROUP_SHEET: GroupSheetSettings = { enabled: false, sheetUrl: "", autoPublish: false, flightCheck: true, defaultSeats: 0, infantFareMode: "free", infantFareValue: 0 };

/** Infant price for a sheet row: the sheet's own value, else the airline's fixed price, else the setting (null = free). */
export function infantFareFor(price: number, sheetValue: number | null, s: Pick<GroupSheetSettings, "infantFareMode" | "infantFareValue" | "infantFareByAirline">,
  row?: { airline: string; currency: string }): number | null {
  if (sheetValue !== null) return sheetValue;
  const byAirline = row && row.currency === "INR" ? s.infantFareByAirline?.[row.airline.toUpperCase()] : undefined;
  if (byAirline !== undefined && Number.isFinite(byAirline) && byAirline >= 0) return Math.round(byAirline);
  const v = Number(s.infantFareValue) || 0;
  if (s.infantFareMode === "fixed" && v > 0) return Math.round(v);
  if (s.infantFareMode === "percent" && v > 0) return Math.round((price * Math.min(v, 100)) / 100);
  return null;
}

// Airline names as the airlines write them (the sheet often has them in capitals).
const AIRLINE_NAMES: Record<string, string> = {
  "6E": "IndiGo", IX: "Air India Express", AI: "Air India", QP: "Akasa Air", SG: "SpiceJet", SV: "Saudia", XY: "flynas", F3: "flyadeal",
  EK: "Emirates", FZ: "flydubai", G9: "Air Arabia", "3L": "Air Arabia Abu Dhabi", EY: "Etihad Airways", QR: "Qatar Airways",
  WY: "Oman Air", OV: "SalamAir", GF: "Gulf Air", KU: "Kuwait Airways", J9: "Jazeera Airways", UL: "SriLankan Airlines",
};
export function airlineDisplayName(code: string, typed: string | null): string | null {
  if (AIRLINE_NAMES[code]) return AIRLINE_NAMES[code];
  if (!typed) return null;
  return typed === typed.toUpperCase() ? typed.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : typed;
}
const settingsKey = (tenantId: string) => `admin_settings:${tenantId}:group_sheet`;

export async function getGroupSheetSettings(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string): Promise<GroupSheetSettings> {
  const saved = await env.TENANT_CACHE_KV.get(settingsKey(tenantId), "json").catch(() => null) as Partial<GroupSheetSettings> | null;
  return { ...DEFAULT_GROUP_SHEET, ...(saved ?? {}) };
}
export const saveGroupSheetSettings = (env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, s: GroupSheetSettings) =>
  env.TENANT_CACHE_KV.put(settingsKey(tenantId), JSON.stringify(s));

// ── Reading the sheet ────────────────────────────────────────────────────────

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");
type Col = "sector" | "airline" | "flightNumber" | "date" | "departure" | "arrival" | "price" | "childFare" | "infantFare" | "currency" | "seats" | "deadline" | "baggage" | "publish" | "zamraId";
const COLUMN_RULES: Record<Col, (h: string) => boolean> = {
  sector:       (h) => h.startsWith("sector") || h === "route",
  airline:      (h) => h === "airline" || h === "airlinename" || h === "carrier",
  flightNumber: (h) => h.startsWith("flightn") || h === "flight" || h === "flightno",
  date:         (h) => h === "departuredate" || h === "date" || h === "traveldate",
  departure:    (h) => h === "departuretime" || h === "deptime" || h === "std",
  arrival:      (h) => h === "arrivaltime" || h === "arrtime" || h === "sta",
  childFare:    (h) => h.startsWith("childfare") || h === "child" || h === "childprice",
  infantFare:   (h) => h.startsWith("infantfare") || h === "infant" || h === "infantprice",
  price:        (h) => h.startsWith("groupfare") || h === "fare" || h === "price" || h === "adultfare",
  currency:     (h) => h === "currency",
  seats:        (h) => h.includes("seat"),
  deadline:     (h) => h.includes("deadline"),
  baggage:      (h) => h.startsWith("baggage"),
  publish:      (h) => h === "publish" || h === "published" || h === "onwebsite" || h === "showonwebsite",
  zamraId:      (h) => h === "zamraid",
};
const REQUIRED: Col[] = ["sector", "airline", "flightNumber", "date", "departure", "arrival", "price"];
export const ZAMRA_ID_HEADER = "Zamra ID";

export function mapColumns(header: string[]): { cols: Partial<Record<Col, number>>; missing: Col[] } {
  const cols: Partial<Record<Col, number>> = {};
  header.forEach((h, i) => {
    const n = norm(h);
    if (!n) return;
    for (const c of Object.keys(COLUMN_RULES) as Col[]) if (cols[c] === undefined && COLUMN_RULES[c](n)) { cols[c] = i; break; }
  });
  return { cols, missing: REQUIRED.filter((c) => cols[c] === undefined) };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** 2026-12-06, 06/12/2026, 6-Dec-2026, 6 Dec 2026, Dec 6, 2026 → YYYY-MM-DD. */
export function sheetDate(v: string): string | null {
  const s = v.trim();
  const direct = parseDate(s);
  if (direct) return direct;
  let m = s.match(/^(\d{1,2})[\s/-]([A-Za-z]{3})[A-Za-z]*[\s/,-]*(\d{4})$/);
  let d: number, mon: number, y: number;
  if (m) [d, mon, y] = [Number(m[1]), MONTHS.indexOf(m[2].toLowerCase()), Number(m[3])];
  else if ((m = s.match(/^([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{4})$/))) [mon, d, y] = [MONTHS.indexOf(m[1].toLowerCase()), Number(m[2]), Number(m[3])];
  else return null;
  if (mon < 0) return null;
  return parseDate(`${y}-${mon + 1}-${d}`);
}

export interface SheetRow {
  row: number;              // 0-based row in the tab
  key: string;              // Zamra ID
  origin: string; destination: string; date: string;
  airline: string; airlineName: string | null;
  flightNumber: string;     // cleaned ("SV713"), "" when empty
  departureTime: string;    // HH:MM, "" when empty
  arrivalTime: string;
  price: number; currency: string;
  childFare: number | null; infantFare: number | null;   // from optional "Child Fare" / "Infant Fare" columns
  seats: number | null;
  publish: boolean | null;  // optional "Publish" column: Yes / No; empty = Admin decides
  saleEndsAt: Date | null;
  checkedBaggage: string | null; cabinBaggage: string | null;
}

const CURRENCIES = ["INR", ...FOREIGN_CURRENCIES] as string[];

/** One sheet row, or why it can't be used. */
export function readRow(cells: string[], cols: Partial<Record<Col, number>>, row: number, key: string): SheetRow | string {
  const get = (c: Col) => (cols[c] === undefined ? "" : String(cells[cols[c]!] ?? "").trim());
  const sector = get("sector").toUpperCase().match(/^([A-Z]{3})\s*(?:→|->|–|—|-|\/|TO)\s*([A-Z]{3})$/);
  if (!sector) return `sector "${get("sector")}" must look like CCJ → JED`;
  const date = sheetDate(get("date"));
  if (!date) return `departure date "${get("date")}" is not a date`;
  const airlineText = get("airline");
  const code = airlineText.match(/\(([A-Z0-9]{2})\)/i)?.[1] ?? (/^[A-Z0-9]{2}$/i.test(airlineText) ? airlineText : null);
  if (!code) return `airline "${airlineText}" needs its 2-letter code in brackets, e.g. SAUDI AIRLINES (SV)`;
  const airlineName = airlineText.replace(/\([^)]*\)/, "").trim() || null;
  const priceText = get("price").replace(/[,\s₹]/g, "");
  const price = Number(priceText);
  if (!priceText || !Number.isFinite(price) || price <= 0) return `group fare price "${get("price")}" is not a price`;
  const optPrice = (c: Col) => {
    const t = get(c).replace(/[,\s₹]/g, "");
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const childFare = optPrice("childFare"), infantFare = optPrice("infantFare");
  if (childFare === undefined || infantFare === undefined) return "child / infant fare must be a price";
  const currency = (get("currency") || "INR").toUpperCase();
  if (!CURRENCIES.includes(currency)) return `currency "${currency}" is not supported`;
  const depText = get("departure"), arrText = get("arrival");
  const departureTime = depText ? parseTime(depText) : "";
  const arrivalTime = arrText ? parseTime(arrText) : "";
  if (departureTime === null || arrivalTime === null) return "departure / arrival time must look like 09:55";
  const publishText = get("publish").toLowerCase().replace(/[^a-z0-9]/g, "");
  const publish = !publishText ? null
    : ["yes", "y", "true", "1", "publish", "published", "on", "show"].includes(publishText) ? true
    : ["no", "n", "false", "0", "unpublish", "notpublished", "unpublished", "off", "hide", "hidden"].includes(publishText) ? false
    : undefined;
  if (publish === undefined) return `publish "${get("publish")}" must be Yes or No (or empty)`;
  const seatsText = get("seats");
  const seats = seatsText ? Number(seatsText) : null;
  if (seats !== null && (!Number.isInteger(seats) || seats < 0 || seats > 999)) return `available seats "${seatsText}" must be a whole number`;
  let saleEndsAt: Date | null = null;
  const dl = get("deadline");
  if (dl) {
    const [dPart, tPart] = dl.split(/\s+(?=\d{1,2}[:.]\d{2})/);
    const d = sheetDate(dPart), t = tPart ? parseTime(tPart) : "23:59";
    if (!d || !t) return `booking deadline "${dl}" is not a date`;
    saleEndsAt = new Date(`${d}T${t}:00+05:30`);   // India time
  }
  const bag = get("baggage");
  const checked = bag.match(/(\d+\s*(?:kg|pc|pcs|piece)s?)\s*(?:check|hold|checked)/i)?.[1] ?? null;
  const cabin = bag.match(/(\d+\s*kg)\s*(?:cabin|hand)/i)?.[1] ?? null;
  return {
    row, key, origin: sector[1], destination: sector[2], date,
    airline: code.toUpperCase(), airlineName,
    flightNumber: cleanFlightNumber(get("flightNumber")),
    departureTime, arrivalTime, price, currency, childFare, infantFare, seats, publish, saleEndsAt,
    checkedBaggage: checked ? checked.replace(/\s+/g, " ") : bag || null,
    cabinBaggage: cabin ? cabin.replace(/\s+/g, " ") : null,
  };
}

const identity = (r: { origin: string; destination: string; date: string; airline: string }) => `${r.origin}|${r.destination}|${r.date}|${r.airline}`;
const signature = (r: Pick<SheetRow, "flightNumber" | "departureTime" | "arrivalTime">) => `${r.flightNumber}|${r.departureTime}|${r.arrivalTime}`;
const newKey = () => `Z${crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;

// ── Sync ─────────────────────────────────────────────────────────────────────

export interface SheetsLike {
  tabTitle(spreadsheetId: string, gid: number): Promise<string>;
  readTab(spreadsheetId: string, title: string): Promise<string[][]>;
  writeCells(spreadsheetId: string, title: string, gid: number, cells: CellWrite[]): Promise<void>;
}
export interface SyncDeps { sheets?: SheetsLike; schedule?: ScheduleClient | null; now?: Date; maxLookups?: number }

const RECHECK_DAYS = 7;          // a row already checked is checked again after a week
const LOOKAHEAD_DAYS = 330;      // schedules further ahead are not reliable
const MAX_LOOKUPS = 40;          // schedule API calls per hour (cost), shared by all syncs in that hour; the rest wait

function clients(env: Env, deps: SyncDeps) {
  const sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const sheets = deps.sheets ?? (sa ? new SheetsClient(sa) : null);
  const schedule = deps.schedule !== undefined ? deps.schedule
    : env.AERODATABOX_API_KEY ? aeroDataBox(env.AERODATABOX_API_KEY, env.AERODATABOX_HOST || undefined) : null;
  return { sheets, schedule, serviceAccountEmail: sa?.client_email ?? null };
}

export const serviceAccountEmail = (env: Env) => parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON)?.client_email ?? null;

export async function syncGroupSheet(env: Env, db: Db, tenantId: string, deps: SyncDeps = {}): Promise<GroupSheetSyncResult> {
  const settings = await getGroupSheetSettings(env, tenantId);
  const now = deps.now ?? new Date();
  const result: GroupSheetSyncResult = { at: now.toISOString(), ok: false, rows: 0, imported: 0, deactivated: 0, filled: 0, mismatches: 0, notFound: 0, skipped: 0, errors: [], relinked: 0, published: 0, unpublished: 0 };
  const finish = async () => {
    await saveGroupSheetSettings(env, tenantId, { ...settings, lastSync: result });
    return result;
  };
  const ref = sheetRef(settings.sheetUrl);
  if (!ref) { result.errors.push("Add the Google Sheets link of the group fares tab first."); return finish(); }
  const { sheets, schedule } = clients(env, deps);
  if (!sheets) { result.errors.push("The Google service account is not set up (GOOGLE_SERVICE_ACCOUNT_JSON in Cloudflare)."); return finish(); }

  let title: string, table: string[][];
  try {
    title = await sheets.tabTitle(ref.spreadsheetId, ref.gid);
    table = await sheets.readTab(ref.spreadsheetId, title);
  } catch (err) {
    result.errors.push(`Couldn't read the sheet: ${err instanceof Error ? err.message : String(err)}`);
    return finish();
  }
  if (!table.length) { result.errors.push("The sheet is empty."); return finish(); }
  const { cols, missing } = mapColumns(table[0]);
  if (missing.length) { result.errors.push(`Missing column(s) in the first row: ${missing.join(", ")}`); return finish(); }

  // 2. Zamra IDs. Each row keeps its ID, unless the ID's fare is for another route / date / airline
  //    (rows sorted or pasted over without the ID column): then the row gets the ID of the fare it
  //    really is, when that is clear, else a new ID. A fare is never moved onto a different flight.
  const idWrites: CellWrite[] = [];
  if (cols.zamraId === undefined) {
    cols.zamraId = Math.max(...table.map((r) => r.length));
    idWrites.push({ row: 0, col: cols.zamraId, value: ZAMRA_ID_HEADER });
  }
  const savedRows = await db.select().from(groupSheetRows).where(eq(groupSheetRows.tenantId, tenantId));
  const fareOf = new Map((await db.select({ id: manualFares.id, origin: manualFares.origin, destination: manualFares.destination, travelDate: manualFares.travelDate, airline: manualFares.airline, flightNumber: manualFares.flightNumber, departureTime: manualFares.departureTime })
    .from(manualFares).where(and(eq(manualFares.tenantId, tenantId), eq(manualFares.source, "GROUP_SHEET")))).map((f) => [f.id, f]));
  const keyFare = new Map<string, { ident: string; flightNumber: string; departureTime: string }>();
  for (const g of savedRows) {
    const f = g.manualFareId ? fareOf.get(g.manualFareId) : undefined;
    if (f) keyFare.set(g.rowKey, { ident: identity({ origin: f.origin, destination: f.destination, date: f.travelDate, airline: f.airline }), flightNumber: cleanFlightNumber(f.flightNumber), departureTime: f.departureTime ?? "" });
  }
  const entries: { i: number; key: string; given: string; r: SheetRow | string }[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < table.length; i++) {
    const cells = table[i];
    if (!cells.some((v, j) => j !== cols.zamraId && String(v ?? "").trim())) continue;
    const given = String(cells[cols.zamraId] ?? "").trim();
    const key = given && !seen.has(given) ? given : "";   // "" = new row, or a row copied with its ID
    if (key) seen.add(key);
    entries.push({ i, key, given, r: readRow(cells, cols, i, key) });
  }
  const moved = new Set(entries.filter((e) => e.key && typeof e.r !== "string" && keyFare.has(e.key) && keyFare.get(e.key)!.ident !== identity(e.r)).map((e) => e.key));
  const free = new Map<string, { key: string; flightNumber: string; departureTime: string }[]>();   // fares no row holds now, by route / date / airline
  for (const [key, f] of keyFare) if (!seen.has(key) || moved.has(key)) free.set(f.ident, [...(free.get(f.ident) ?? []), { key, flightNumber: f.flightNumber, departureTime: f.departureTime }]);
  for (const e of entries) {
    if (e.key && !moved.has(e.key)) continue;
    const r = e.r;
    if (typeof r !== "string") {
      const pool = free.get(identity(r)) ?? [];
      // Same flight and time, else the only fare with that flight number or that time, else the only fare.
      const only = (list: typeof pool) => (list.length === 1 ? list[0] : undefined);
      const pick = pool.find((p) => r.flightNumber && r.departureTime && p.flightNumber === r.flightNumber && p.departureTime === r.departureTime)
        ?? (r.flightNumber ? only(pool.filter((p) => p.flightNumber === r.flightNumber)) : undefined)
        ?? (r.departureTime ? only(pool.filter((p) => p.departureTime === r.departureTime)) : undefined)
        ?? only(pool);
      if (pick) pool.splice(pool.indexOf(pick), 1);
      e.key = r.key = pick?.key ?? newKey();
      if (e.given && e.key !== e.given) result.relinked++;
    } else if (!e.key) e.key = newKey();
    if (e.key !== e.given) idWrites.push({ row: e.i, col: cols.zamraId, value: e.key });
  }
  const rows: SheetRow[] = [];
  for (const e of entries) {
    if (typeof e.r === "string") {
      result.skipped++;
      if (result.errors.length < 20) result.errors.push(`Row ${e.i + 1}: ${e.r}`);
    } else rows.push(e.r);
  }
  result.rows = rows.length + result.skipped;
  try {
    await sheets.writeCells(ref.spreadsheetId, title, ref.gid, idWrites);
  } catch (err) {
    result.errors.unshift(`Couldn't write the Zamra IDs into the sheet: ${err instanceof Error ? err.message : String(err)}`);
    return finish();
  }

  const saved = new Map(savedRows.map((g) => [g.rowKey, g]));

  // 3. Flight check.
  const today = istDay(now);
  const lastDay = istDay(new Date(now.getTime() + LOOKAHEAD_DAYS * 86_400_000));
  const fills: CellWrite[] = [];
  const apiOf = new Map<string, ScheduledFlight>();
  if (settings.flightCheck && schedule) {
    let lookups = 0;
    // Syncs run every 15 minutes and on demand (Admin "Sync now", the sheet's "Update website" button), so the
    // lookups are counted per hour: the paid schedule API is never asked more than MAX_LOOKUPS times an hour.
    const budgetKey = `group_sheet_lookups:${tenantId}:${now.toISOString().slice(0, 13)}`;
    const usedThisHour = deps.maxLookups !== undefined ? 0 : Number(await env.TENANT_CACHE_KV.get(budgetKey).catch(() => null) ?? 0) || 0;
    const lookupLimit = deps.maxLookups ?? Math.max(0, MAX_LOOKUPS - usedThisHour);
    for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {   // soonest departures first
      if (r.date < today || r.date > lastDay) continue;
      const g = saved.get(r.key);
      const sig = signature(r);
      if (g?.keptSignature === sig) continue;   // staff chose "Keep mine" for exactly these values
      const due = !g?.checkedAt || g.checkedSignature !== sig || now.getTime() - new Date(g.checkedAt).getTime() > RECHECK_DAYS * 86_400_000;
      if (!due) continue;
      if (lookups >= lookupLimit) break;
      lookups++;
      let api: ScheduledFlight | null;
      try {
        api = await findScheduledFlight(schedule, { airline: r.airline, origin: r.origin, destination: r.destination, date: r.date, flightNumber: r.flightNumber, departureTime: r.departureTime || null });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await saveRowState(db, tenantId, r.key, g, { checkStatus: "ERROR", checkNote: "Flight schedule API error", checkedAt: now });
        if (/HTTP (401|403|429)\b/.test(msg)) {   // key refused or plan limit reached: the rest wait for the next hour
          result.errors.unshift(`Flight check paused: the flight schedule API refused the request (${/429/.test(msg) ? "plan limit reached" : "check the RapidAPI key / subscription"}). Rows wait for the next hour.`);
          break;
        }
        if (result.errors.length < 20) result.errors.push(`Row ${r.row + 1}: flight check failed (${msg})`);
        continue;
      }
      if (!api) {
        result.notFound++;
        await saveRowState(db, tenantId, r.key, g, { checkStatus: "NOT_FOUND", checkNote: `No ${r.airline} flight ${r.origin}→${r.destination} found on ${r.date}`, checkedSignature: sig, checkedAt: now });
        continue;
      }
      apiOf.set(r.key, api);
      const apiVals = { flightNumber: api.flightNumber, departureTime: api.departureTime, arrivalTime: api.arrivalTime ?? "" };
      const ours = { flightNumber: g?.apiFlightNumber ?? null, departureTime: g?.apiDepartureTime ?? null, arrivalTime: g?.apiArrivalTime ?? null };
      const colOf = { flightNumber: cols.flightNumber!, departureTime: cols.departure!, arrivalTime: cols.arrival! };
      let mismatch = false;
      for (const f of ["flightNumber", "departureTime", "arrivalTime"] as const) {
        const want = apiVals[f];
        if (!want || r[f] === want) continue;
        if (!r[f] || r[f] === ours[f]) {   // empty, or still the value Zamra filled before: fill / refresh in red
          fills.push({ row: r.row, col: colOf[f], value: f === "flightNumber" ? displayFlightNumber(want) : want, red: true });
          r[f] = want;
          result.filled++;
        } else mismatch = true;            // typed by someone: staff decide
      }
      if (mismatch) {
        result.mismatches++;
        await db.update(flightChecks).set({ status: "SUPERSEDED" })
          .where(and(eq(flightChecks.tenantId, tenantId), eq(flightChecks.rowKey, r.key), eq(flightChecks.status, "PENDING")));
        await db.insert(flightChecks).values({
          id: crypto.randomUUID(), tenantId, rowKey: r.key, sheetRow: r.row + 1, origin: r.origin, destination: r.destination, travelDate: r.date,
          airline: r.airline, sheetFlightNumber: r.flightNumber || null, sheetDepartureTime: r.departureTime || null, sheetArrivalTime: r.arrivalTime || null,
          apiFlightNumber: api.flightNumber, apiDepartureTime: api.departureTime, apiArrivalTime: api.arrivalTime, apiArrivalDayOffset: api.arrivalDayOffset,
        });
      }
      await saveRowState(db, tenantId, r.key, g, {
        apiFlightNumber: api.flightNumber, apiDepartureTime: api.departureTime, apiArrivalTime: api.arrivalTime, apiArrivalDayOffset: api.arrivalDayOffset,
        checkStatus: mismatch ? "MISMATCH" : fills.some((w) => w.row === r.row) ? "FILLED" : "OK",
        checkNote: mismatch ? "Typed value differs from the airline schedule: see Flight checks" : null,
        checkedSignature: signature(r), checkedAt: now,
      });
    }
    if (lookups && deps.maxLookups === undefined) {
      await env.TENANT_CACHE_KV.put(budgetKey, String(usedThisHour + lookups), { expirationTtl: 7200 }).catch(() => {});
    }
    try {
      await sheets.writeCells(ref.spreadsheetId, title, ref.gid, fills);
    } catch (err) {
      result.errors.unshift(`Couldn't write flight numbers / times into the sheet: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. Import as group fares.
  const fresh = new Map((await db.select().from(groupSheetRows).where(eq(groupSheetRows.tenantId, tenantId))).map((g) => [g.rowKey, g]));
  const liveFareIds: string[] = [];
  const publishedChanges: { id: string; publish: boolean }[] = [];
  const incomplete = { waiting: 0, notFound: 0, tooFar: 0, noCheck: 0 };
  const incompleteRows: string[] = [];
  for (const r of rows) {
    if (r.date < today) continue;
    if (!r.flightNumber || !r.departureTime || !r.arrivalTime) {
      result.skipped++;
      const st = fresh.get(r.key);
      const why = !schedule || !settings.flightCheck ? (incomplete.noCheck++, "type them in the sheet")
        : r.date > lastDay ? (incomplete.tooFar++, "too far ahead for the airline schedule: type them in the sheet")
        : st?.checkStatus === "NOT_FOUND" && st.checkedSignature === signature(r) ? (incomplete.notFound++, "not found in the airline schedule: type the flight number (and departure time) in the sheet")
        : (incomplete.waiting++, "waiting for the flight check");
      if (incompleteRows.length < 20) incompleteRows.push(`Row ${r.row + 1}: flight number or times missing, ${why}`);
      continue;
    }
    const g = fresh.get(r.key);
    const api = apiOf.get(r.key);
    const offset = api && api.flightNumber === r.flightNumber && api.departureTime === r.departureTime && api.arrivalTime === r.arrivalTime ? api.arrivalDayOffset
      : g?.apiFlightNumber === r.flightNumber && g?.apiDepartureTime === r.departureTime && g?.apiArrivalTime === r.arrivalTime && g?.apiArrivalDayOffset != null ? g.apiArrivalDayOffset
      : r.arrivalTime < r.departureTime ? 1 : 0;
    const fields = {
      travelDate: r.date, origin: r.origin, destination: r.destination, airline: r.airline, airlineName: airlineDisplayName(r.airline, r.airlineName),
      flightNumber: r.flightNumber, departureTime: r.departureTime, arrivalTime: r.arrivalTime, arrivalDayOffset: offset,
      adultFare: String(r.price), currency: r.currency, checkedBaggage: r.checkedBaggage, cabinBaggage: r.cabinBaggage,
      saleEndsAt: r.saleEndsAt, isActive: true, updatedAt: now,
      infantFare: (() => { const v = infantFareFor(r.price, r.infantFare, settings, r); return v === null ? null : String(v); })(),
      // A child pays the adult fare unless the row has a "Child Fare" value (the client's rule); a child price
      // saved earlier (from an old Child Fare column or Admin) is cleared on the next sync.
      childFare: r.childFare !== null ? String(r.childFare) : null,
    };
    const sheetSeats = r.seats ?? settings.defaultSeats;
    const [existing] = g?.manualFareId
      ? await db.select({ id: manualFares.id, isPublished: manualFares.isPublished }).from(manualFares).where(and(eq(manualFares.id, g.manualFareId), eq(manualFares.tenantId, tenantId))).limit(1)
      : [];
    let fareId: string;
    if (existing) {
      fareId = existing.id;
      const publishChange = r.publish !== null && r.publish !== existing.isPublished ? { isPublished: r.publish } : {};
      if ("isPublished" in publishChange) { if (r.publish) result.published!++; else result.unpublished!++; publishedChanges.push({ id: fareId, publish: !!r.publish }); }
      const seatsChanged = g!.sheetSeats !== sheetSeats;
      const [{ held }] = seatsChanged
        ? await db.all<{ held: number }>(sql`SELECT COALESCE(SUM(seats), 0) AS held FROM manual_fare_seat_holds WHERE manual_fare_id = ${fareId} AND status = 'HELD'`)
        : [{ held: 0 }];
      await db.update(manualFares).set({ ...fields, ...publishChange, ...(seatsChanged ? { seatsAvailable: Math.max(sheetSeats - Number(held), 0), seatsTotal: sheetSeats } : {}) })
        .where(eq(manualFares.id, fareId));
    } else {
      const [ins] = await db.insert(manualFares).values({
        ...fields, tenantId, source: "GROUP_SHEET", isGroupFare: true, isPublished: r.publish ?? settings.autoPublish,
        seatsAvailable: sheetSeats, seatsTotal: sheetSeats, minPax: 1, cabinClass: "ECONOMY",
        title: `${airlineDisplayName(r.airline, r.airlineName) ?? r.airline} group fare ${r.origin} → ${r.destination}`.slice(0, 120),
      }).returning({ id: manualFares.id });
      fareId = ins.id;
      if (r.publish) { result.published!++; publishedChanges.push({ id: fareId, publish: true }); }
    }
    await saveRowState(db, tenantId, r.key, g, { manualFareId: fareId, sheetSeats });
    liveFareIds.push(fareId);
    result.imported++;
  }

  const incompleteCount = incomplete.waiting + incomplete.notFound + incomplete.tooFar + incomplete.noCheck;
  if (incompleteCount) {
    const parts = [
      incomplete.waiting && `${incomplete.waiting} waiting for the flight check (up to ${MAX_LOOKUPS} rows an hour, soonest dates first)`,
      incomplete.notFound && `${incomplete.notFound} not found in the airline schedule`,
      incomplete.tooFar && `${incomplete.tooFar} too far ahead to check`,
      incomplete.noCheck && `${incomplete.noCheck} with the flight check off`,
    ].filter(Boolean);
    result.errors.push(`${incompleteCount} upcoming rows are not on the website yet because the flight number or times are missing: ${parts.join(", ")}.`);
    result.errors.push(...incompleteRows.slice(0, Math.max(0, 20 - result.errors.length)));
  }

  if (publishedChanges.length) await audit(db, { tenantId, userId: null, action: "GROUP_FARES_PUBLISHED_BY_SHEET", entity: "ManualFare", entityId: tenantId,
    before: null, after: { published: publishedChanges.filter((x) => x.publish).map((x) => x.id), unpublished: publishedChanges.filter((x) => !x.publish).map((x) => x.id) } }).catch(() => {});

  // Rows gone from the sheet (or now unusable / departed): off the website, kept for bookings.
  const gone = await db.update(manualFares).set({ isActive: false, updatedAt: now })
    .where(and(eq(manualFares.tenantId, tenantId), eq(manualFares.source, "GROUP_SHEET"), eq(manualFares.isActive, true),
      ...(liveFareIds.length ? [notInArray(manualFares.id, liveFareIds)] : [])))
    .returning({ id: manualFares.id });
  result.deactivated = gone.length;
  result.ok = true;
  return finish();
}

async function saveRowState(db: Db, tenantId: string, rowKey: string, existing: { id: string } | undefined, set: Partial<typeof groupSheetRows.$inferInsert>) {
  const at = new Date();
  await db.insert(groupSheetRows).values({ id: existing?.id ?? crypto.randomUUID(), tenantId, rowKey, ...set, updatedAt: at })
    .onConflictDoUpdate({ target: [groupSheetRows.tenantId, groupSheetRows.rowKey], set: { ...set, updatedAt: at } });
}

// ── "Update website" button in the Google Sheet (Apps Script → POST /api/group-fares/sheet-sync) ─────────
// The key is shown once in Admin (inside the script to paste); only its SHA-256 is kept. Kept apart from the
// settings, which every sync rewrites.
const syncKeyKey = (tenantId: string) => `admin_settings:${tenantId}:group_sheet_button`;
const sha256 = async (v: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))]
  .map((b) => b.toString(16).padStart(2, "0")).join("");
const SHEET_BUTTON_MIN_GAP_MS = 60_000;   // clicks within a minute of the last sync get that sync's result

export async function createSheetButtonKey(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, now = new Date()) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = "zgs_" + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await env.TENANT_CACHE_KV.put(syncKeyKey(tenantId), JSON.stringify({ hash: await sha256(key), createdAt: now.toISOString() }));
  return { key, createdAt: now.toISOString() };
}
export async function sheetButtonInfo(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string): Promise<{ createdAt: string } | null> {
  const v = await env.TENANT_CACHE_KV.get(syncKeyKey(tenantId), "json").catch(() => null) as { hash?: string; createdAt?: string } | null;
  return v?.hash ? { createdAt: v.createdAt ?? "" } : null;
}
export const removeSheetButtonKey = (env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string) => env.TENANT_CACHE_KV.delete(syncKeyKey(tenantId));

async function sheetButtonKeyOk(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, key: string) {
  const v = await env.TENANT_CACHE_KV.get(syncKeyKey(tenantId), "json").catch(() => null) as { hash?: string } | null;
  if (!v?.hash || !/^zgs_[A-Za-z0-9_-]{40,60}$/.test(key)) return false;
  const h = await sha256(key);
  let diff = h.length ^ v.hash.length;
  for (let i = 0; i < h.length; i++) diff |= h.charCodeAt(i) ^ (v.hash.charCodeAt(i) || 0);
  return diff === 0;
}

/** One line for the sheet's pop-up. */
export function sheetSyncMessage(r: GroupSheetSyncResult): string {
  if (!r.ok) return `Website not updated: ${r.errors[0] ?? "the sheet could not be read"}`;
  const parts = [
    `${r.imported} group fare${r.imported === 1 ? "" : "s"} on the website`,
    r.published ? `${r.published} published` : "", r.unpublished ? `${r.unpublished} unpublished` : "",
    r.deactivated ? `${r.deactivated} removed` : "", r.filled ? `${r.filled} flight details filled in red` : "",
    r.mismatches ? `${r.mismatches} flight check${r.mismatches === 1 ? "" : "s"} for staff` : "",
    r.skipped ? `${r.skipped} rows not on the website (see Admin)` : "",
  ].filter(Boolean);
  return `Website updated: ${parts.join(", ")}.`;
}

export async function sheetButtonSync(env: Env, db: Db, tenantId: string, key: string, deps: SyncDeps = {}):
  Promise<{ status: 200 | 401 | 409 | 422; ok: boolean; message: string; result?: GroupSheetSyncResult }> {
  if (!(await sheetButtonKeyOk(env, tenantId, key))) return { status: 401, ok: false, message: "This button's key is not valid any more. Ask ZamraBooking for the new script (Admin → Manual fares → Group fares sheet)." };
  const settings = await getGroupSheetSettings(env, tenantId);
  if (!settings.enabled || !settings.sheetUrl) return { status: 409, ok: false, message: "The group fares sheet is switched off in Admin (Manual fares → Group fares sheet)." };
  const now = deps.now ?? new Date();
  const last = settings.lastSync;
  if (last && now.getTime() - new Date(last.at).getTime() < SHEET_BUTTON_MIN_GAP_MS) {
    return { status: 200, ok: last.ok, message: `Updated a moment ago. ${sheetSyncMessage(last)}`, result: last };
  }
  const result = await syncGroupSheet(env, db, tenantId, deps);
  return { status: result.ok ? 200 : 422, ok: result.ok, message: sheetSyncMessage(result), result };
}

/** Cron: every tenant with the group fares sheet switched on. */
export async function syncAllGroupSheets(env: Env, db: Db) {
  const out: Record<string, Pick<GroupSheetSyncResult, "ok" | "imported" | "filled" | "mismatches" | "skipped">> = {};
  for (const { id } of await db.select({ id: tenants.id }).from(tenants)) {
    const s = await getGroupSheetSettings(env, id);
    if (!s.enabled || !s.sheetUrl) continue;
    const r = await syncGroupSheet(env, db, id);
    out[id] = { ok: r.ok, imported: r.imported, filled: r.filled, mismatches: r.mismatches, skipped: r.skipped };
  }
  return out;
}

// ── Staff decisions on a flight check ────────────────────────────────────────

// Pending checks for today and later only: a flight that has already flown can't change the website.
export async function listFlightChecks(db: Db, tenantId: string, now = new Date()) {
  return db.select().from(flightChecks).where(and(eq(flightChecks.tenantId, tenantId), eq(flightChecks.status, "PENDING"), gte(flightChecks.travelDate, istDay(now))))
    .orderBy(flightChecks.travelDate).limit(200);
}

/**
 * Accept: the schedule's flight number / times are written into the sheet in red, then the sheet is
 * synced so the group fare follows. Keep mine: the sheet stays; these exact values are not flagged again.
 */
export async function decideFlightCheck(env: Env, db: Db, tenantId: string, id: string, decision: "accept" | "keep", userId: string | null, deps: SyncDeps = {}, opts: { sameFlight?: boolean } = {}) {
  const [check] = await db.select().from(flightChecks).where(and(eq(flightChecks.id, id), eq(flightChecks.tenantId, tenantId))).limit(1);
  if (!check) return { ok: false as const, status: 404, error: "Flight check not found" };
  if (check.status !== "PENDING") return { ok: false as const, status: 409, error: "This flight check was already decided or replaced by a newer one." };
  // "For all dates": the other pending checks of the same flight with exactly the same difference.
  const same = (x: typeof check) => x.airline === check.airline && x.origin === check.origin && x.destination === check.destination
    && x.sheetFlightNumber === check.sheetFlightNumber && x.sheetDepartureTime === check.sheetDepartureTime && x.sheetArrivalTime === check.sheetArrivalTime
    && x.apiFlightNumber === check.apiFlightNumber && x.apiDepartureTime === check.apiDepartureTime && x.apiArrivalTime === check.apiArrivalTime;
  const checks = opts.sameFlight
    ? (await db.select().from(flightChecks).where(and(eq(flightChecks.tenantId, tenantId), eq(flightChecks.status, "PENDING"),
        eq(flightChecks.origin, check.origin), eq(flightChecks.destination, check.destination),
        gte(flightChecks.travelDate, istDay(deps.now ?? new Date()))))).filter(same)
    : [check];
  const stateOf = new Map((await db.select().from(groupSheetRows).where(and(eq(groupSheetRows.tenantId, tenantId),
    inArray(groupSheetRows.rowKey, [...new Set(checks.map((x) => x.rowKey))])))).map((g) => [g.rowKey, g]));
  const sig = (fn: string | null, dep: string | null, arr: string | null) => `${fn ?? ""}|${dep ?? ""}|${arr ?? ""}`;

  const done: typeof checks = [];
  const skipped: string[] = [];
  if (decision === "keep") {
    for (const x of checks) {
      await saveRowState(db, tenantId, x.rowKey, stateOf.get(x.rowKey), { keptSignature: sig(x.sheetFlightNumber, x.sheetDepartureTime, x.sheetArrivalTime), checkStatus: "KEPT", checkNote: "Staff kept the typed flight number / times" });
      done.push(x);
    }
  } else {
    const settings = await getGroupSheetSettings(env, tenantId);
    const ref = sheetRef(settings.sheetUrl);
    const { sheets } = clients(env, deps);
    if (!ref || !sheets) return { ok: false as const, status: 400, error: "The group fares sheet is not set up." };
    const title = await sheets.tabTitle(ref.spreadsheetId, ref.gid);
    const table = await sheets.readTab(ref.spreadsheetId, title);
    const { cols } = mapColumns(table[0] ?? []);
    const rowOf = new Map<string, number>();
    if (cols.zamraId !== undefined) table.forEach((r, i) => { const k = String(r[cols.zamraId!] ?? "").trim(); if (i > 0 && k && !rowOf.has(k)) rowOf.set(k, i); });
    const writes: CellWrite[] = [];
    for (const x of checks) {
      const rowIdx = rowOf.get(x.rowKey) ?? -1;
      const now = rowIdx < 0 ? null : readRow(table[rowIdx], cols, rowIdx, x.rowKey);
      if (!now || typeof now === "string" || identity(now) !== identity({ origin: x.origin, destination: x.destination, date: x.travelDate, airline: x.airline ?? now.airline })) {
        skipped.push(x.travelDate);
        continue;
      }
      if (x.apiFlightNumber) writes.push({ row: rowIdx, col: cols.flightNumber!, value: displayFlightNumber(x.apiFlightNumber), red: true });
      if (x.apiDepartureTime) writes.push({ row: rowIdx, col: cols.departure!, value: x.apiDepartureTime, red: true });
      if (x.apiArrivalTime) writes.push({ row: rowIdx, col: cols.arrival!, value: x.apiArrivalTime, red: true });
      done.push(x);
    }
    if (!done.length) return { ok: false as const, status: 409, error: rowOf.has(check.rowKey)
      ? "This sheet row now has a different route, date or airline. Click Sync sheet now and check again."
      : "This row is no longer in the sheet." };
    await sheets.writeCells(ref.spreadsheetId, title, ref.gid, writes);
    for (const x of done) await saveRowState(db, tenantId, x.rowKey, stateOf.get(x.rowKey), {
      apiFlightNumber: x.apiFlightNumber, apiDepartureTime: x.apiDepartureTime, apiArrivalTime: x.apiArrivalTime, apiArrivalDayOffset: x.apiArrivalDayOffset,
      checkedSignature: sig(x.apiFlightNumber, x.apiDepartureTime, x.apiArrivalTime), checkedAt: new Date(),
      checkStatus: "OK", checkNote: "Accepted the airline schedule",
    });
  }
  for (const x of done) {
    await db.update(flightChecks).set({ status: decision === "accept" ? "ACCEPTED" : "KEPT", decidedBy: userId, decidedAt: new Date() }).where(eq(flightChecks.id, x.id));
    await audit(db, { tenantId, userId, action: decision === "accept" ? "FLIGHT_CHECK_ACCEPTED" : "FLIGHT_CHECK_KEPT", entity: "FlightCheck", entityId: x.id,
      before: { flightNumber: x.sheetFlightNumber, departure: x.sheetDepartureTime, arrival: x.sheetArrivalTime, date: x.travelDate },
      after: decision === "accept" ? { flightNumber: x.apiFlightNumber, departure: x.apiDepartureTime, arrival: x.apiArrivalTime } : null });
  }
  const sync = decision === "accept" ? await syncGroupSheet(env, db, tenantId, { ...deps, schedule: null }) : null;
  return { ok: true as const, decided: done.length, skipped, sync };
}

/** Sheet state of the imported group fares (Admin table: "Sheet" badge, check status). */
export async function groupSheetStatus(db: Db, tenantId: string, fareIds: string[]) {
  if (!fareIds.length) return {} as Record<string, { rowKey: string; checkStatus: string | null; checkNote: string | null }>;
  const rows = await db.select().from(groupSheetRows).where(and(eq(groupSheetRows.tenantId, tenantId), inArray(groupSheetRows.manualFareId, fareIds)));
  return Object.fromEntries(rows.map((r) => [r.manualFareId!, { rowKey: r.rowKey, checkStatus: r.checkStatus, checkNote: r.checkNote }]));
}
