// Scheduled flight number and times from AeroDataBox (RapidAPI), docs/group-sheet.md.
// Two lookups:
//   by flight number + date   GET /flights/number/{number}/{date}
//   by departure airport      GET /flights/airports/iata/{code}/{from}/{to}?direction=Departure&withLeg=true
//                             (a window of at most 12 hours), filtered by airline and destination
// Times are the airports' local times ("2026-12-06 09:55+05:30"), the same as the sheet.
// The response is read defensively (both scheduledTime.local and the older scheduledTimeLocal).

export interface ScheduledFlight {
  flightNumber: string;      // "SV713"
  airline: string | null;    // IATA code
  origin: string;
  destination: string;
  departureTime: string;     // HH:MM local
  arrivalTime: string | null;
  arrivalDayOffset: number;  // arrival local date - departure local date
  departureDate: string;     // YYYY-MM-DD local
}

export interface ScheduleClient {
  byNumber(flightNumber: string, date: string): Promise<ScheduledFlight[]>;
  departures(origin: string, date: string, fromHour: number, toHour: number): Promise<ScheduledFlight[]>;
}

const pad = (n: number) => String(n).padStart(2, "0");
const localOf = (t: any): string | null => {
  const v = t?.scheduledTime?.local ?? t?.scheduledTimeLocal ?? t?.revisedTime?.local ?? null;
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(v) ? v : null;
};
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
export const cleanFlightNumber = (v: string | null | undefined) => (v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function readFlight(f: any): ScheduledFlight | null {
  const dep = f?.departure, arr = f?.arrival;
  const depLocal = localOf(dep);
  const origin = dep?.airport?.iata, destination = arr?.airport?.iata;
  if (!depLocal || typeof origin !== "string" || typeof destination !== "string") return null;
  const arrLocal = localOf(arr);
  return {
    flightNumber: cleanFlightNumber(f.number),
    airline: typeof f.airline?.iata === "string" ? f.airline.iata.toUpperCase() : null,
    origin: origin.toUpperCase(), destination: destination.toUpperCase(),
    departureDate: depLocal.slice(0, 10), departureTime: depLocal.slice(11, 16),
    arrivalTime: arrLocal ? arrLocal.slice(11, 16) : null,
    arrivalDayOffset: arrLocal ? days(depLocal.slice(0, 10), arrLocal.slice(0, 10)) : 0,
  };
}

export function aeroDataBox(apiKey: string, host = "aerodatabox.p.rapidapi.com", fetchImpl?: typeof fetch): ScheduleClient {
  const send = (input: string, init?: RequestInit) => (fetchImpl ? fetchImpl(input, init) : fetch(input, init));   // plain call (Workers)
  const get = async (path: string) => {
    const res = await send(`https://${host}${path}`, { headers: { "X-RapidAPI-Key": apiKey, "X-RapidAPI-Host": host, Accept: "application/json" } });
    if (res.status === 204 || res.status === 404) return null;
    const text = await res.text();
    if (!res.ok) throw new Error(`Flight schedule API: HTTP ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  return {
    async byNumber(flightNumber, date) {
      const d = await get(`/flights/number/${encodeURIComponent(cleanFlightNumber(flightNumber))}/${date}?withAircraftImage=false&withLocation=false`);
      return (Array.isArray(d) ? d : []).map(readFlight).filter((f): f is ScheduledFlight => f !== null);
    },
    async departures(origin, date, fromHour, toHour) {
      const from = `${date}T${pad(fromHour)}:00`, to = toHour >= 24 ? `${date}T23:59` : `${date}T${pad(toHour)}:00`;
      const d = await get(`/flights/airports/iata/${origin}/${from}/${to}?direction=Departure&withLeg=true&withCancelled=false&withCodeshared=false&withCargo=false&withPrivate=false&withLocation=false`);
      return (Array.isArray(d?.departures) ? d.departures : []).map(readFlight).filter((f: ScheduledFlight | null): f is ScheduledFlight => f !== null);
    },
  };
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * The scheduled flight for a sheet row: by its flight number when it has one, else that airline's
 * departure from the origin to the destination on the date, closest to the typed departure time
 * (within 3 hours). null when nothing matches.
 */
export async function findScheduledFlight(api: ScheduleClient, q: { airline: string; origin: string; destination: string; date: string; flightNumber?: string | null; departureTime?: string | null }): Promise<ScheduledFlight | null> {
  const onRoute = (f: ScheduledFlight) => f.origin === q.origin && f.destination === q.destination && f.departureDate === q.date;
  const fn = cleanFlightNumber(q.flightNumber);
  if (fn) {
    const hit = (await api.byNumber(fn, q.date)).find(onRoute);
    if (hit) return hit;
  }
  const windows: [number, number][] = q.departureTime
    ? [[Math.max(0, Math.floor(minutes(q.departureTime) / 60) - 3), Math.min(24, Math.floor(minutes(q.departureTime) / 60) + 4)]]
    : [[0, 12], [12, 24]];
  const found: ScheduledFlight[] = [];
  for (const [a, b] of windows) found.push(...(await api.departures(q.origin, q.date, a, b)));
  const candidates = found.filter((f) => onRoute(f) && (!f.airline || f.airline === q.airline) && f.flightNumber.startsWith(q.airline));
  if (!candidates.length) return null;
  if (!q.departureTime) return candidates.length === 1 ? (await withArrival(api, candidates[0])) : null;   // several flights, no time: can't tell which
  const target = minutes(q.departureTime);
  const best = candidates.map((f) => ({ f, d: Math.abs(minutes(f.departureTime) - target) })).sort((x, y) => x.d - y.d)[0];
  return best.d <= 180 ? withArrival(api, best.f) : null;
}

// Airport departure lists may lack the arrival time: read it from the flight-number lookup.
async function withArrival(api: ScheduleClient, f: ScheduledFlight): Promise<ScheduledFlight> {
  if (f.arrivalTime) return f;
  const full = (await api.byNumber(f.flightNumber, f.departureDate)).find((x) => x.origin === f.origin && x.destination === f.destination);
  return full ?? f;
}

/** "SV713" → "SV 713" (how the sheet writes it). */
export const displayFlightNumber = (fn: string) => fn.replace(/^([A-Z0-9]{2})(\d+[A-Z]?)$/, "$1 $2");
