// "AKBAR SPLR FARES": a view-only Google Sheet of Akbar's special fares (FCType AKB-SPCL, the client's
// "Akbar groups"), docs/akbar-special-sheet.md.
//
//   1. Every live customer search (one-way economy, adults only) records the AKB-SPCL fares it found:
//      one row per flight + travel date, latest price per adult with our markup (as on the website).
//      No extra Akbar searches: only what customers searched is known.
//   2. Every 15 minutes (and on "Write sheet now" in Admin → Manual fares) the sheet's tab is replaced
//      with the upcoming fares seen in the last few days, sorted by date and sector.
// The sheet is for viewing only: nothing is read back from it, and nothing here touches bookings,
// payments, the group fares sheet or the website's prices.

import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { akbarSpecialFares, tenants } from "@zamrabooking/db/schema";
import type { Db } from "@zamrabooking/db";
import type { Env } from "../types.js";
import { observable, type SearchShape } from "./fare-insights.js";
import { istDay } from "./search-analytics.js";
import { parseServiceAccount, sheetRef, SheetsClient } from "./google-sheets.js";
import { airlineDisplayName } from "./group-sheet.js";

/** Akbar's special fare types ("AKB-SPCL", "AKB_SPCL"). */
export const isAkbarSpecial = (f: { supplier?: string; fareIdentifier?: string }) =>
  f.supplier === "AKBAR" && /^AKB[-_ ]?SPCL/i.test(f.fareIdentifier ?? "");

/** Fares not seen in a search for this many days leave the sheet (Akbar may have sold them out). */
export const SHOW_SEEN_DAYS = 3;
/** Rows are deleted this many days after their travel date. */
const KEEP_DAYS_AFTER_TRAVEL = 2;
const MAX_ROWS = 3000;

// ── Settings (TENANT_CACHE_KV) ───────────────────────────────────────────────

export interface AkbarSheetWriteResult { at: string; ok: boolean; rows: number; error?: string }
export interface AkbarSheetSettings { enabled: boolean; sheetUrl: string; lastWrite?: AkbarSheetWriteResult }
const DEFAULT_SETTINGS: AkbarSheetSettings = { enabled: false, sheetUrl: "" };
const settingsKey = (tenantId: string) => `admin_settings:${tenantId}:akbar_special_sheet`;

export async function getAkbarSheetSettings(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string): Promise<AkbarSheetSettings> {
  const saved = await env.TENANT_CACHE_KV.get(settingsKey(tenantId), "json").catch(() => null) as Partial<AkbarSheetSettings> | null;
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
}
export const saveAkbarSheetSettings = (env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string, s: AkbarSheetSettings) =>
  env.TENANT_CACHE_KV.put(settingsKey(tenantId), JSON.stringify(s));

// ── Recording (search route, after the answer) ───────────────────────────────

interface SearchedFare {
  supplier?: string; fareIdentifier?: string; airline: string; airlineName?: string; flightNumber: string;
  origin: string; destination: string; departureTime: string; arrivalTime: string; stops?: number;
  totalFare: number; displayPrice?: number; perAdultFare?: number; currency: string;
  baggage?: { checked?: string; cabin?: string }; seatsLeft?: number;
}
type Shape = SearchShape & { children?: number; infants?: number };

const hhmm = (iso: string) => iso.match(/T(\d{2}:\d{2})/)?.[1] ?? null;
const dayOf = (iso: string) => iso.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? null;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** "713" / "SV713" / "SV 713|SV 304" → "SV 713" / "SV 713 / SV 304". */
export function flightLabel(airline: string, flightNumber: string): string {
  return flightNumber.split(/[|,]/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = p.toUpperCase().replace(/[\s-]+/g, "").match(/^([A-Z0-9]{2})(\d{1,5}[A-Z]?)$/);
    return m && /\D/.test(m[1]) ? `${m[1]} ${m[2]}` : `${airline} ${p.replace(/\s+/g, "")}`;
  }).join(" / ");
}

/** Records the AKB-SPCL fares of one search (only one-way economy searches for adults, so the price per adult is exact). */
export async function recordAkbarSpecialFares(db: Db, tenantId: string, s: Shape, fares: SearchedFare[], now = new Date()) {
  if (!observable(s) || (s.children ?? 0) > 0 || (s.infants ?? 0) > 0) return 0;
  const best = new Map<string, typeof akbarSpecialFares.$inferInsert>();
  for (const f of fares) {
    if (!isAkbarSpecial(f) || !(f.totalFare > 0)) continue;
    const date = dayOf(f.departureTime), dep = hhmm(f.departureTime);
    if (!date || !dep || date !== s.departureDate) continue;
    const shown = typeof f.displayPrice === "number" && f.displayPrice > 0 ? f.displayPrice : f.totalFare;
    const price = Math.round(typeof f.perAdultFare === "number" && f.perAdultFare > 0 ? shown * Math.min(1, f.perAdultFare / f.totalFare) : shown / Math.max(1, s.adults));
    if (!(price > 0)) continue;
    const arrDay = dayOf(f.arrivalTime);
    const row = {
      tenantId, origin: f.origin.toUpperCase(), destination: f.destination.toUpperCase(), travelDate: date,
      airline: f.airline.toUpperCase(), flightNumber: flightLabel(f.airline.toUpperCase(), f.flightNumber || ""), departureTime: dep,
      airlineName: airlineDisplayName(f.airline.toUpperCase(), f.airlineName ?? null) ?? f.airlineName ?? null,
      arrivalTime: hhmm(f.arrivalTime), arrivalDayOffset: arrDay ? Math.max(0, dayDiff(date, arrDay)) : 0,
      stops: Math.max(0, f.stops ?? 0), price, currency: String(f.currency || s.currency).toUpperCase(),
      checkedBaggage: f.baggage?.checked || null, cabinBaggage: f.baggage?.cabin || null,
      seatsLeft: typeof f.seatsLeft === "number" && f.seatsLeft > 0 ? f.seatsLeft : null,
      fareType: String(f.fareIdentifier).toUpperCase(), firstSeen: now, lastSeen: now,
    };
    const key = [row.travelDate, row.origin, row.destination, row.airline, row.flightNumber, row.departureTime].join("|");
    const prev = best.get(key);
    if (!prev || row.price < prev.price) best.set(key, row);   // several special options on one flight: the cheapest
  }
  const rows = [...best.values()];
  // D1 allows 100 bound values per statement: 19 columns → 5 rows per insert.
  for (let i = 0; i < rows.length; i += 5) {
    await db.insert(akbarSpecialFares).values(rows.slice(i, i + 5)).onConflictDoUpdate({
      target: [akbarSpecialFares.tenantId, akbarSpecialFares.travelDate, akbarSpecialFares.origin, akbarSpecialFares.destination,
        akbarSpecialFares.airline, akbarSpecialFares.flightNumber, akbarSpecialFares.departureTime],
      set: {
        airlineName: sql`excluded.airline_name`, arrivalTime: sql`excluded.arrival_time`, arrivalDayOffset: sql`excluded.arrival_day_offset`,
        stops: sql`excluded.stops`, price: sql`excluded.price`, currency: sql`excluded.currency`,
        checkedBaggage: sql`excluded.checked_baggage`, cabinBaggage: sql`excluded.cabin_baggage`, seatsLeft: sql`excluded.seats_left`,
        fareType: sql`excluded.fare_type`, lastSeen: sql`excluded.last_seen`,
      },
    });
  }
  return rows.length;
}

// ── The sheet ────────────────────────────────────────────────────────────────

export const SHEET_HEADER = ["Sector", "Airline", "Flight Number", "Departure Date", "Departure Time", "Arrival Time", "Stops",
  "Fare (per adult)", "Currency", "Baggage", "Seats Left", "Last Seen (IST)"];

const istStamp = (d: Date) => {
  const t = new Date(d.getTime() + 330 * 60_000).toISOString();
  return `${t.slice(8, 10)}-${MONTHS[Number(t.slice(5, 7)) - 1]}-${t.slice(0, 4)} ${t.slice(11, 16)}`;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const sheetDate = (iso: string) => `${iso.slice(8, 10)}-${MONTHS[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
const toDate = (v: Date | string) => (v instanceof Date ? v : new Date(v));

/** Upcoming special fares seen in the last SHOW_SEEN_DAYS days, as sheet rows (header first). */
export async function akbarSheetRows(db: Db, tenantId: string, now = new Date()): Promise<string[][]> {
  const since = new Date(now.getTime() - SHOW_SEEN_DAYS * 86_400_000);
  const list = await db.select().from(akbarSpecialFares)
    .where(and(eq(akbarSpecialFares.tenantId, tenantId), gte(akbarSpecialFares.travelDate, istDay(now)), gte(akbarSpecialFares.lastSeen, since)))
    .orderBy(asc(akbarSpecialFares.travelDate), asc(akbarSpecialFares.origin), asc(akbarSpecialFares.destination), asc(akbarSpecialFares.departureTime), asc(akbarSpecialFares.flightNumber))
    .limit(MAX_ROWS);
  return [SHEET_HEADER, ...list.map((r) => [
    `${r.origin}-${r.destination}`,
    r.airlineName ?? r.airline,
    r.flightNumber,
    sheetDate(r.travelDate),
    r.departureTime,
    r.arrivalTime ? `${r.arrivalTime}${r.arrivalDayOffset ? ` (+${r.arrivalDayOffset})` : ""}` : "",
    r.stops ? `${r.stops} stop${r.stops > 1 ? "s" : ""}` : "Non-stop",
    String(r.price),
    r.currency,
    [r.checkedBaggage && `${r.checkedBaggage} check-in`, r.cabinBaggage && `${r.cabinBaggage} cabin`].filter(Boolean).join(", "),
    r.seatsLeft ? String(r.seatsLeft) : "",
    istStamp(toDate(r.lastSeen as Date | string)),
  ])];
}

export interface TabWriter {
  tabTitle(spreadsheetId: string, gid: number): Promise<string>;
  readTab(spreadsheetId: string, title: string): Promise<string[][]>;
  replaceTab(spreadsheetId: string, title: string, gid: number, rows: string[][]): Promise<void>;
}
export interface WriteDeps { sheets?: TabWriter | null; now?: Date; force?: boolean }

const norm = (v: string | undefined) => (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** The tab may be replaced: empty, already Zamra's, or its first column is "Sector" (the client's own copy of the layout). */
export function tabIsOurs(table: string[][]) {
  const filled = table.some((r) => r.some((c) => String(c ?? "").trim()));
  return !filled || norm(table[0]?.[0]).startsWith("sector");
}

/** Replaces the tab with the current special fares (refuses a tab holding other data unless forced). */
export async function writeAkbarSpecialSheet(env: Env, db: Db, tenantId: string, deps: WriteDeps = {}): Promise<AkbarSheetWriteResult> {
  const settings = await getAkbarSheetSettings(env, tenantId);
  const now = deps.now ?? new Date();
  const result: AkbarSheetWriteResult = { at: now.toISOString(), ok: false, rows: 0 };
  const finish = async (error?: string) => {
    if (error) result.error = error;
    await saveAkbarSheetSettings(env, tenantId, { ...settings, lastWrite: result });
    return result;
  };
  const ref = sheetRef(settings.sheetUrl);
  if (!ref) return finish("Add the Google Sheets link of the AKBAR SPLR FARES tab first.");
  const sa = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const sheets = deps.sheets !== undefined ? deps.sheets : sa ? new SheetsClient(sa) : null;
  if (!sheets) return finish("The Google service account is not set up (GOOGLE_SERVICE_ACCOUNT_JSON in Cloudflare).");
  try {
    // Old rows go first (only this table).
    const cutoff = new Date(now.getTime() - KEEP_DAYS_AFTER_TRAVEL * 86_400_000).toISOString().slice(0, 10);
    await db.delete(akbarSpecialFares).where(and(eq(akbarSpecialFares.tenantId, tenantId), lt(akbarSpecialFares.travelDate, cutoff)));
    const rows = await akbarSheetRows(db, tenantId, now);
    const title = await sheets.tabTitle(ref.spreadsheetId, ref.gid);
    if (!deps.force && !tabIsOurs(await sheets.readTab(ref.spreadsheetId, title))) {
      return finish(`The tab "${title}" already has other data. Zamra replaces the whole tab, so use an empty tab (or press "Write sheet now" in Admin and confirm to replace it).`);
    }
    await sheets.replaceTab(ref.spreadsheetId, title, ref.gid, rows);
    result.ok = true;
    result.rows = rows.length - 1;
    return finish();
  } catch (err) {
    return finish(`Couldn't write the sheet: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Cron (every 15 minutes): every tenant with the sheet switched on. */
export async function writeAllAkbarSpecialSheets(env: Env, db: Db) {
  const out: Record<string, Pick<AkbarSheetWriteResult, "ok" | "rows" | "error">> = {};
  for (const { id } of await db.select({ id: tenants.id }).from(tenants)) {
    const s = await getAkbarSheetSettings(env, id);
    if (!s.enabled || !s.sheetUrl) continue;
    const r = await writeAkbarSpecialSheet(env, db, id);
    out[id] = { ok: r.ok, rows: r.rows, ...(r.error ? { error: r.error } : {}) };
  }
  return out;
}

/** Admin: how many special fares are known (upcoming / shown on the sheet). */
export async function akbarSpecialCounts(db: Db, tenantId: string, now = new Date()) {
  const since = new Date(now.getTime() - SHOW_SEEN_DAYS * 86_400_000);
  const [r] = await db.select({
    upcoming: sql<number>`count(*)`,
    shown: sql<number>`sum(case when ${akbarSpecialFares.lastSeen} >= ${since.toISOString()} then 1 else 0 end)`,
  }).from(akbarSpecialFares).where(and(eq(akbarSpecialFares.tenantId, tenantId), gte(akbarSpecialFares.travelDate, istDay(now))));
  return { upcoming: Number(r?.upcoming ?? 0), shown: Number(r?.shown ?? 0) };
}
