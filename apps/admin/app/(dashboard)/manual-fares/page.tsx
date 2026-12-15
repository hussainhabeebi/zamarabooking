"use client";
import { useCallback, useEffect, useState } from "react";
import { API, apiHeaders } from "@/lib/api";
import { GroupSheetPanel } from "./group-sheet";
import { AkbarSpecialSheetPanel } from "./akbar-special-sheet";
import { GroupRequests } from "./group-requests";

type Fare = {
  id: string; source: "ADMIN" | "SHEET" | "GROUP_SHEET"; travelDate: string; origin: string; destination: string;
  airline: string; airlineName: string | null; flightNumber: string; departureTime: string; arrivalTime: string;
  arrivalDayOffset: number; durationMinutes: number | null; stops: number; cabinClass: string;
  adultFare: string; childFare: string | null; infantFare: string | null; currency: string; seatsAvailable: number;
  checkedBaggage: string | null; cabinBaggage: string | null; isRefundable: boolean; notes: string | null; isActive: boolean;
  // Group fares (shown on the website at /group-fares when published).
  isGroupFare?: boolean; isPublished?: boolean; title?: string | null; description?: string | null; saleEndsAt?: string | null;
  minPax?: number; maxPax?: number | null; seatsTotal?: number | null;
  seats?: { held: number; sold: number; oversold: number };
  sheet?: { rowKey: string; checkStatus: string | null; checkNote: string | null };
};
type ManualSettings = { enabled: boolean; sheetUrl: string; autoSync: boolean; groupFares?: boolean; groupAlertPhones?: string[] };

// Sale end as "YYYY-MM-DDTHH:MM" in India time for the date-time field (the API reads it the same way).
const toIstInput = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 16) : "");

// Form fields use the Google Sheet column names (the API validates both the same way).
type Form = Record<string, string | boolean>;
const today = () => new Date().toISOString().slice(0, 10);
const blank = (): Form => ({
  date: today(), origin: "", destination: "", airline: "", airline_name: "", flight_number: "",
  departure_time: "", arrival_time: "", arrival_day_offset: "0", duration_minutes: "", stops: "0", cabin: "ECONOMY",
  adult_fare: "", child_fare: "", infant_fare: "", currency: "INR", seats: "9",
  checked_baggage: "", cabin_baggage: "", refundable: false, notes: "", active: true,
  group_fare: false, published: false, title: "", description: "", sale_ends_at: "", min_pax: "1", max_pax: "", seats_total: "",
});
const toForm = (f: Fare): Form => ({
  date: f.travelDate, origin: f.origin, destination: f.destination, airline: f.airline, airline_name: f.airlineName ?? "",
  flight_number: f.flightNumber, departure_time: f.departureTime, arrival_time: f.arrivalTime,
  arrival_day_offset: String(f.arrivalDayOffset), duration_minutes: f.durationMinutes == null ? "" : String(f.durationMinutes),
  stops: String(f.stops), cabin: f.cabinClass, adult_fare: f.adultFare, child_fare: f.childFare ?? "", infant_fare: f.infantFare ?? "",
  currency: f.currency, seats: String(f.seatsAvailable), checked_baggage: f.checkedBaggage ?? "", cabin_baggage: f.cabinBaggage ?? "",
  refundable: f.isRefundable, notes: f.notes ?? "", active: f.isActive,
  group_fare: !!f.isGroupFare, published: !!f.isPublished, title: f.title ?? "", description: f.description ?? "",
  sale_ends_at: toIstInput(f.saleEndsAt), min_pax: String(f.minPax ?? 1), max_pax: f.maxPax == null ? "" : String(f.maxPax),
  seats_total: f.seatsTotal == null ? "" : String(f.seatsTotal),
  // Group fares: the API applies the change from this number, so seats sold meanwhile are kept.
  seats_seen: String(f.seatsAvailable),
});
const CURRENCIES = ["INR", "AED", "SAR", "QAR", "OMR", "KWD", "BHD", "USD"];
const CABINS: [string, string][] = [["ECONOMY", "Economy"], ["PREMIUM_ECONOMY", "Premium economy"], ["BUSINESS", "Business"], ["FIRST", "First"]];
const price = (v: string | null, cur: string) => (v == null ? "—" : `${cur} ${Number(v).toLocaleString("en-IN")}`);

// Two tabs: the fares themselves, and the booking requests for sheet group fares (?tab=requests).
export default function ManualFaresPage() {
  const [tab, setTab] = useState<"fares" | "requests">("fares");
  const [newRequests, setNewRequests] = useState<number | null>(null);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tab") === "requests") setTab("requests");
    fetch(`${API}/api/admin/flight-sources/group-requests?status=SUBMITTED`, { headers: apiHeaders() })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d && setNewRequests(d.counts?.SUBMITTED ?? 0)).catch(() => {});
  }, []);
  const go = (t: "fares" | "requests") => {
    setTab(t);
    history.replaceState(null, "", t === "requests" ? "?tab=requests" : location.pathname);
  };
  const tabStyle = (on: boolean): React.CSSProperties => ({ background: "none", border: "none", borderBottom: `2px solid ${on ? "#3b82f6" : "transparent"}`, color: on ? "#f1f5f9" : "#94a3b8", padding: "8px 4px", fontWeight: 700, fontSize: 14, cursor: "pointer" });
  return (
    <div>
      <div role="tablist" style={{ display: "flex", gap: 20, borderBottom: "1px solid #334155", marginBottom: 16 }}>
        <button role="tab" aria-selected={tab === "fares"} style={tabStyle(tab === "fares")} onClick={() => go("fares")}>Fares</button>
        <button role="tab" aria-selected={tab === "requests"} style={tabStyle(tab === "requests")} onClick={() => go("requests")}>
          Group requests{newRequests ? <span style={{ marginLeft: 6, background: "#f59e0b", color: "#111827", borderRadius: 999, padding: "1px 7px", fontSize: 11 }}>{newRequests} new</span> : null}
        </button>
      </div>
      {tab === "fares" ? <FaresTab /> : <><h1 style={{ fontSize: 22, fontWeight: 700, color: "#f1f5f9", margin: "0 0 8px" }}>Group requests</h1><GroupRequests onCount={setNewRequests} /></>}
    </div>
  );
}

function FaresTab() {
  const [fares, setFares] = useState<Fare[] | null>(null);
  const [filter, setFilter] = useState({ from: today(), to: "", origin: "", destination: "", source: "", group: "" });
  const [settings, setSettings] = useState<ManualSettings | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());   // group fares ticked for publish / unpublish
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState<Fare | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setError("");
    const qs = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
    try {
      const res = await fetch(`${API}/api/admin/flight-sources/manual/fares?${qs}`, { headers: apiHeaders() });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? d.message ?? `HTTP ${res.status}`);
      setFares(d.fares);
    } catch (e: any) { setError(e.message); }
  }, [filter]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPicked(new Set()); }, [filter]);   // a new filter starts a new selection
  useEffect(() => {
    fetch(`${API}/api/admin/flight-sources`, { headers: apiHeaders() }).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.manual) setSettings(d.manual); }).catch(() => {});
  }, []);

  // Admin → website switch for group fares (full admins; saved with the manual fare settings).
  async function setGroupFaresOnline(on: boolean) {
    if (!settings) return;
    if (!confirm(on ? "Show published group fares on the website and let customers book them?" : "Hide all group fares from the website and stop new group bookings? Existing bookings are not affected.")) return;
    setBusy("switch"); setError(""); setNotice("");
    try {
      const res = await fetch(`${API}/api/admin/flight-sources/manual`, {
        method: "PUT", headers: apiHeaders(),
        body: JSON.stringify({ enabled: settings.enabled, sheetUrl: settings.sheetUrl ?? "", autoSync: settings.autoSync, groupFares: on }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? d.message ?? `HTTP ${res.status}`);
      setSettings({ ...settings, groupFares: on });
      setNotice(on ? "Group fares are on the website." : "Group fares are hidden from the website.");
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  // Staff WhatsApp numbers told about every paid group booking (full admins).
  async function saveAlertPhones(text: string) {
    if (!settings) return;
    const phones = text.split(/[,\n]+/).map((p) => p.trim()).filter(Boolean);
    setBusy("alerts"); setError(""); setNotice("");
    try {
      const res = await fetch(`${API}/api/admin/flight-sources/manual`, {
        method: "PUT", headers: apiHeaders(),
        body: JSON.stringify({ enabled: settings.enabled, sheetUrl: settings.sheetUrl ?? "", autoSync: settings.autoSync, groupAlertPhones: phones }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? d.message ?? `HTTP ${res.status}`);
      const r = await fetch(`${API}/api/admin/flight-sources`, { headers: apiHeaders() }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      setSettings(r?.manual ?? { ...settings, groupAlertPhones: phones });
      setNotice(phones.length ? "Saved. Each paid group booking is now sent to these WhatsApp numbers." : "Saved. No WhatsApp alerts for group bookings.");
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  // Publish / unpublish the ticked group fares in one go.
  async function bulk(action: "publish" | "unpublish") {
    const ids = [...picked];
    if (!ids.length) return;
    if (!confirm(action === "publish"
      ? `Publish ${ids.length} group fare${ids.length > 1 ? "s" : ""} on the website?${settings && !settings.groupFares ? " (Group fares on the website is Off: they show once it is turned on.)" : ""}`
      : `Take ${ids.length} group fare${ids.length > 1 ? "s" : ""} off the website? Existing bookings are not affected.`)) return;
    setBusy("bulk"); setError(""); setNotice("");
    try {
      const res = await fetch(`${API}/api/admin/flight-sources/manual/fares/bulk`, { method: "POST", headers: apiHeaders(), body: JSON.stringify({ ids, action }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? d.message ?? `HTTP ${res.status}`);
      setNotice(`${d.updated} group fare${d.updated === 1 ? "" : "s"} ${action === "publish" ? "published" : "unpublished"}.`);
      setPicked(new Set());
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy("save"); setError(""); setNotice("");
    try {
      const res = await fetch(`${API}/api/admin/flight-sources/manual/fares${editing ? `/${editing.id}` : ""}`, {
        method: editing ? "PUT" : "POST", headers: apiHeaders(), body: JSON.stringify(form),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? d.message ?? `HTTP ${res.status}`);
      setNotice(form.group_fare
        ? `${editing ? "Group fare updated" : "Group fare added"}${form.published && form.active ? " — the website shows it now" : " — not on the website until it is published and active"}${settings && !settings.groupFares ? " (group fares are switched off for the website)" : ""}.`
        : editing ? "Fare updated." : "Fare added — it shows in search now (allow up to 5 minutes for cached searches).");
      setForm(null); setEditing(null); load();
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function remove(f: Fare) {
    if (!confirm(`Delete ${f.flightNumber} ${f.origin}→${f.destination} on ${f.travelDate}?`)) return;
    setBusy(f.id); setError(""); setNotice("");
    try {
      const res = await fetch(`${API}/api/admin/flight-sources/manual/fares/${f.id}`, { method: "DELETE", headers: apiHeaders() });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
      load();
    } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }

  async function syncNow() {
    setBusy("sync"); setError(""); setNotice("");
    try {
      const res = await fetch(`${API}/api/admin/flight-sources/manual/sync`, { method: "POST", headers: apiHeaders() });
      const r = await res.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.errors?.join(" · ") || r.error || r.message || `HTTP ${res.status}`);
      setNotice(`Google Sheet synced: imported ${r.imported}, skipped ${r.skipped}.${r.errors?.length ? ` ${r.errors.join(" · ")}` : ""}`);
      load();
    } catch (e: any) { setError(`Sheet sync failed: ${e.message}`); } finally { setBusy(""); }
  }

  const set = (k: string, v: string | boolean) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const txt = (k: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label style={lbl}>{label}<input value={String(form?.[k] ?? "")} onChange={(e) => set(k, props.maxLength === 3 || k === "airline" ? e.target.value.toUpperCase() : e.target.value)} style={input} {...props} /></label>
  );

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700, color: "#f1f5f9", margin: 0 }}>Manual fares</h1>
          <p style={{ color: "#64748b", fontSize: 14, margin: "6px 0 0", maxWidth: 680, lineHeight: 1.5 }}>
            Your own prices, shown in search next to TripJack and Poomas. Fares from the Google Sheet are marked <b style={{ color: "#cbd5e1" }}>Sheet</b> and
            are replaced on every sync, so change those in the sheet. Turn the source on and link the sheet in <a href="/suppliers#manual" style={{ color: "#93c5fd" }}>Suppliers</a>.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button disabled={!!busy} onClick={syncNow} style={btnGhost}>{busy === "sync" ? "Syncing…" : "Sync Google Sheet now"}</button>
          <button onClick={() => { setEditing(null); setForm(blank()); }} style={btn}>+ Add fare</button>
        </div>
      </div>

      {settings && (
        <div style={{ ...card, marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", padding: 14 }}>
          <div style={{ fontSize: 13, color: "#cbd5e1", maxWidth: 720, lineHeight: 1.5 }}>
            <b style={{ color: "#f1f5f9" }}>Group fares on the website: {settings.groupFares ? <span style={{ color: "#86efac" }}>On</span> : <span style={{ color: "#fca5a5" }}>Off</span>}</b><br />
            Group fares marked <b>Published</b> and <b>Show in search</b> appear on the website (Group fares page and flight search) until their sale ends or the flight departs.
            Fares from the Google Sheet are booked on request (no online payment): customers send a booking request, listed under <b>Group requests</b>. Other group fares: seats are held for 30 minutes while a customer pays online; you issue the ticket and enter the PNR in Bookings.
          </div>
          <button disabled={!!busy} onClick={() => setGroupFaresOnline(!settings.groupFares)} style={settings.groupFares ? btnGhost : btn}>
            {busy === "switch" ? "Saving…" : settings.groupFares ? "Turn off on website" : "Turn on on website"}
          </button>
          <GroupAlertPhones key={(settings.groupAlertPhones ?? []).join(",")} phones={settings.groupAlertPhones ?? []} busy={busy === "alerts"} onSave={saveAlertPhones} />
        </div>
      )}

      <GroupSheetPanel onImported={load} />
      <AkbarSpecialSheetPanel />

      {error && <div style={errBox}>{error}</div>}
      {notice && <div style={okBox}>{notice}</div>}

      {form && (
        <form onSubmit={save} style={{ ...card, marginBottom: 16 }}>
          <h2 style={{ fontSize: 15, color: "#f1f5f9", margin: "0 0 12px" }}>{editing ? `Edit ${editing.flightNumber} on ${editing.travelDate}` : "Add a fare"}</h2>
          {editing?.source === "GROUP_SHEET" && <div style={{ ...errBox, borderColor: "#a16207", color: "#fde047", background: "rgba(234,179,8,.08)" }}>This group fare comes from the group fares sheet: price, flight, times, seats, baggage and the booking deadline are taken from the sheet. Here you set Published, title, description and traveller limits. Children pay the adult fare (unless the sheet has a “Child Fare” value); the infant fare comes from the sheet or the infant settings — changes to those two here are replaced on the next sheet update.</div>}
          {editing?.source === "SHEET" && <div style={{ ...errBox, borderColor: "#a16207", color: "#fde047", background: "rgba(234,179,8,.08)" }}>This fare came from the Google Sheet — the next sync will overwrite changes made here.</div>}
          <div style={grid}>
            <label style={lbl}>Date *<input type="date" required value={String(form.date)} onChange={(e) => set("date", e.target.value)} style={input} /></label>
            {txt("origin", "From (airport code) *", { required: true, maxLength: 3, placeholder: "COK" })}
            {txt("destination", "To (airport code) *", { required: true, maxLength: 3, placeholder: "DXB" })}
            {txt("airline", "Airline code *", { required: true, maxLength: 2, placeholder: "6E" })}
            {txt("airline_name", "Airline name", { placeholder: "IndiGo" })}
            {txt("flight_number", "Flight number *", { required: true, placeholder: "6E 1403" })}
            <label style={lbl}>Departs *<input type="time" required value={String(form.departure_time)} onChange={(e) => set("departure_time", e.target.value)} style={input} /></label>
            <label style={lbl}>Arrives *<input type="time" required value={String(form.arrival_time)} onChange={(e) => set("arrival_time", e.target.value)} style={input} /></label>
            <label style={lbl}>Arrival day<select value={String(form.arrival_day_offset)} onChange={(e) => set("arrival_day_offset", e.target.value)} style={input}><option value="0">Same day</option><option value="1">Next day (+1)</option><option value="2">+2 days</option></select></label>
            {txt("duration_minutes", "Flight time (minutes)", { inputMode: "numeric", placeholder: "Auto from times" })}
            <label style={lbl}>Stops<select value={String(form.stops)} onChange={(e) => set("stops", e.target.value)} style={input}><option value="0">Non-stop</option><option value="1">1 stop</option><option value="2">2 stops</option></select></label>
            <label style={lbl}>Cabin<select value={String(form.cabin)} onChange={(e) => set("cabin", e.target.value)} style={input}>{CABINS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            {txt("adult_fare", "Adult fare (incl. taxes) *", { required: true, inputMode: "decimal" })}
            {txt("child_fare", "Child fare", { inputMode: "decimal", placeholder: "Same as adult" })}
            {txt("infant_fare", "Infant fare", { inputMode: "decimal", placeholder: "Free" })}
            <label style={lbl}>Currency<select value={String(form.currency)} onChange={(e) => set("currency", e.target.value)} style={input}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></label>
            {txt("seats", form.group_fare ? "Seats left for sale" : "Seats available", { inputMode: "numeric" })}
            {txt("checked_baggage", "Checked baggage", { placeholder: "30 KG" })}
            {txt("cabin_baggage", "Cabin baggage", { placeholder: "7 KG" })}
            {txt("notes", "Internal notes")}
            <label style={{ ...lbl, flexDirection: "row", display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" checked={Boolean(form.refundable)} onChange={(e) => set("refundable", e.target.checked)} /> Refundable</label>
            <label style={{ ...lbl, flexDirection: "row", display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" checked={Boolean(form.active)} onChange={(e) => set("active", e.target.checked)} /> Show in search</label>
            {editing?.source !== "SHEET" && <label style={{ ...lbl, flexDirection: "row", display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" checked={Boolean(form.group_fare)} onChange={(e) => set("group_fare", e.target.checked)} /> Group fare (website)</label>}
          </div>
          {form.group_fare && (
            <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid #334155" }}>
              <h3 style={{ fontSize: 13, color: "#f1f5f9", margin: "0 0 4px" }}>Group fare on the website</h3>
              <p style={{ color: "#64748b", fontSize: 12, margin: "0 0 10px" }}>
                Price and detail changes show on the website straight away. Bookings already made keep the price they were sold at.
                {editing?.seats ? ` Now: ${editing.seats.held} seat(s) held by customers paying, ${editing.seats.sold} sold.` : ""}
              </p>
              <div style={grid}>
                {txt("title", "Title on the website *", { required: true, maxLength: 120, placeholder: "Kochi – Dubai Christmas group" })}
                <label style={lbl}>Sale ends (India time)<input type="datetime-local" value={String(form.sale_ends_at ?? "")} onChange={(e) => set("sale_ends_at", e.target.value)} style={input} /></label>
                {txt("min_pax", "Min travellers per booking", { inputMode: "numeric" })}
                {txt("max_pax", "Max travellers per booking", { inputMode: "numeric", placeholder: "No limit" })}
                {txt("seats_total", "Seats in the group block", { inputMode: "numeric", placeholder: "Optional" })}
                <label style={{ ...lbl, flexDirection: "row", display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" checked={Boolean(form.published)} onChange={(e) => set("published", e.target.checked)} /> Published</label>
              </div>
              <label style={{ ...lbl, marginTop: 10 }}>Description on the website
                <textarea value={String(form.description ?? "")} maxLength={2000} rows={3} onChange={(e) => set("description", e.target.value)} style={{ ...input, resize: "vertical" }} placeholder="What's included, ticketing time, name-change rules…" />
              </label>
              <p style={{ color: "#64748b", fontSize: 12, margin: "8px 0 0" }}>Up to 9 adults, 6 children and 4 infants per online booking. Larger groups: ask customers to contact you.</p>
            </div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button disabled={busy === "save"} style={btn}>{busy === "save" ? "Saving…" : editing ? "Save changes" : "Add fare"}</button>
            <button type="button" onClick={() => { setForm(null); setEditing(null); }} style={btnGhost}>Cancel</button>
          </div>
        </form>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12, alignItems: "end" }}>
        <label style={lbl}>From date<input type="date" value={filter.from} onChange={(e) => setFilter({ ...filter, from: e.target.value })} style={input} /></label>
        <label style={lbl}>To date<input type="date" value={filter.to} onChange={(e) => setFilter({ ...filter, to: e.target.value })} style={input} /></label>
        <label style={lbl}>From<input value={filter.origin} maxLength={3} onChange={(e) => setFilter({ ...filter, origin: e.target.value.toUpperCase() })} placeholder="Any" style={{ ...input, width: 90 }} /></label>
        <label style={lbl}>To<input value={filter.destination} maxLength={3} onChange={(e) => setFilter({ ...filter, destination: e.target.value.toUpperCase() })} placeholder="Any" style={{ ...input, width: 90 }} /></label>
        <label style={lbl}>Source<select value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value })} style={input}><option value="">All</option><option value="ADMIN">Added here</option><option value="SHEET">Google Sheet</option><option value="GROUP_SHEET">Group fares sheet</option></select></label>
        <label style={lbl}>Type<select value={filter.group} onChange={(e) => setFilter({ ...filter, group: e.target.value })} style={input}><option value="">All</option><option value="1">Group fares</option><option value="0">Other manual fares</option></select></label>
      </div>

      <div style={{ ...card, padding: 0, overflowX: "auto" }}>
        {!fares ? <p style={{ color: "#64748b", padding: 16 }}>Loading…</p> : fares.length === 0 ? (
          <p style={{ color: "#64748b", padding: 16, fontSize: 14 }}>No fares from {filter.from}. Add one, or link a Google Sheet in Flight sources.</p>
        ) : (
          <>
          {fares.some((f) => f.isGroupFare) && (() => {
            const groupIds = fares.filter((f) => f.isGroupFare).map((f) => f.id);
            const all = groupIds.every((id) => picked.has(id));
            return (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "10px 12px", borderBottom: "1px solid #334155", fontSize: 13, color: "#cbd5e1" }}>
                <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
                  <input type="checkbox" checked={all} onChange={() => setPicked(all ? new Set() : new Set(groupIds))} />
                  Select all {groupIds.length} group fares shown
                </label>
                <span style={{ color: "#94a3b8" }}>{picked.size ? `${picked.size} selected` : "Use the filters above to narrow by date, route or source."}</span>
                <span style={{ flex: 1 }} />
                <button style={btn} disabled={!picked.size || busy === "bulk"} onClick={() => bulk("publish")}>{busy === "bulk" ? "Saving…" : `Publish selected${picked.size ? ` (${picked.size})` : ""}`}</button>
                <button style={btnGhost} disabled={!picked.size || busy === "bulk"} onClick={() => bulk("unpublish")}>Unpublish selected</button>
              </div>
            );
          })()}
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr>{["", "Date", "Route", "Flight", "Times", "Cabin", "Adult", "Child / infant", "Seats", "Source", ""].map((h, i) => <th key={`${h}${i}`} style={th}>{h}</th>)}</tr></thead>
            <tbody>
              {fares.map((f) => (
                <tr key={f.id} style={{ opacity: f.isActive ? 1 : 0.5 }}>
                  <td style={{ ...td, width: 28 }}>{f.isGroupFare && <input type="checkbox" aria-label="Select" checked={picked.has(f.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(f.id)) n.delete(f.id); else n.add(f.id); return n; })} />}</td>
                  <td style={td}>{new Date(`${f.travelDate}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</td>
                  <td style={td}><b>{f.origin} → {f.destination}</b>{f.stops ? <small style={{ display: "block", color: "#94a3b8" }}>{f.stops} stop</small> : null}</td>
                  <td style={td}>{f.flightNumber}<small style={{ display: "block", color: "#94a3b8" }}>{f.airlineName ?? f.airline}</small></td>
                  <td style={td}>{f.departureTime} – {f.arrivalTime}{f.arrivalDayOffset ? <sup style={{ color: "#fbbf24" }}>+{f.arrivalDayOffset}</sup> : null}</td>
                  <td style={td}>{CABINS.find(([v]) => v === f.cabinClass)?.[1] ?? f.cabinClass}</td>
                  <td style={td}><b>{price(f.adultFare, f.currency)}</b>{f.isRefundable ? <small style={{ display: "block", color: "#86efac" }}>Refundable</small> : null}</td>
                  <td style={td}>{f.childFare ? price(f.childFare, f.currency) : "Adult"} / {f.infantFare ? price(f.infantFare, f.currency) : "Free"}</td>
                  <td style={{ ...td, color: f.seatsAvailable === 0 ? "#f87171" : "#e2e8f0", fontWeight: 700 }}>{f.seatsAvailable === 0 ? "Sold out" : f.seatsAvailable}
                    {f.seats && <small style={{ display: "block", color: "#94a3b8", fontWeight: 400 }}>{f.seats.sold} sold · {f.seats.held} held{f.seatsTotal ? ` · of ${f.seatsTotal}` : ""}</small>}
                    {f.seats?.oversold ? <small style={{ display: "block", color: "#f87171" }}>{f.seats.oversold} oversold</small> : null}</td>
                  <td style={td}><span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: f.source === "ADMIN" ? "#172554" : "#052e16", color: f.source === "ADMIN" ? "#93c5fd" : "#86efac" }}>{f.source === "SHEET" ? "Sheet" : f.source === "GROUP_SHEET" ? "Group sheet" : "Admin"}</span>{f.sheet?.checkStatus && f.sheet.checkStatus !== "OK" && <small title={f.sheet.checkNote ?? ""} style={{ display: "block", color: f.sheet.checkStatus === "FILLED" ? "#f87171" : f.sheet.checkStatus === "MISMATCH" ? "#fdba74" : "#94a3b8" }}>{({ FILLED: "Filled by schedule", MISMATCH: "Check flight", NOT_FOUND: "Not in schedule", KEPT: "Kept typed", ERROR: "Check failed" } as Record<string, string>)[f.sheet.checkStatus] ?? f.sheet.checkStatus}</small>}{!f.isActive && <small style={{ display: "block", color: "#94a3b8" }}>Hidden</small>}
                    {f.isGroupFare && <small style={{ display: "block", marginTop: 4 }}><span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "#3b0764", color: "#e9d5ff" }}>Group</span>{" "}
                      <span style={{ color: f.isPublished ? "#86efac" : "#94a3b8" }}>{f.isPublished ? "Published" : "Draft"}</span>
                      {f.title && <span style={{ display: "block", color: "#cbd5e1" }}>{f.title}</span>}</small>}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>
                    <button onClick={() => { setEditing(f); setForm(toForm(f)); window.scrollTo({ top: 0, behavior: "smooth" }); }} style={small}>Edit</button>{" "}
                    <button disabled={busy === f.id} onClick={() => remove(f)} style={{ ...small, color: "#fca5a5" }}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </>
        )}
      </div>
      {fares?.length === 500 && <p style={{ color: "#64748b", fontSize: 12, marginTop: 8 }}>Showing the first 500 fares — narrow the dates or route to see the rest.</p>}
    </div>
  );
}

const card: React.CSSProperties = { background: "#1e293b", borderRadius: 12, padding: 18, border: "1px solid #334155" };
const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 };
const lbl: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 5, fontSize: 12, fontWeight: 600, color: "#94a3b8" };
const input: React.CSSProperties = { padding: "8px 10px", background: "#0f172a", border: "1.5px solid #334155", borderRadius: 8, color: "#e2e8f0", fontSize: 14, minWidth: 0 };
const th: React.CSSProperties = { textAlign: "left", color: "#64748b", fontWeight: 600, padding: "10px 12px", borderBottom: "1px solid #334155", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "10px 12px", borderBottom: "1px solid #0f172a", color: "#e2e8f0", verticalAlign: "top" };
const btn: React.CSSProperties = { background: "#0D4B96", color: "white", border: "none", borderRadius: 8, padding: "9px 16px", fontWeight: 700, fontSize: 13, cursor: "pointer" };
const btnGhost: React.CSSProperties = { ...btn, background: "#0f172a", border: "1px solid #334155", color: "#e2e8f0" };
const small: React.CSSProperties = { background: "#0f172a", border: "1px solid #334155", color: "#e2e8f0", borderRadius: 6, padding: "4px 10px", fontWeight: 600, fontSize: 12, cursor: "pointer" };
const errBox: React.CSSProperties = { background: "rgba(239,68,68,.1)", border: "1px solid #7f1d1d", color: "#fca5a5", borderRadius: 8, padding: "10px 12px", fontSize: 13, margin: "0 0 12px" };
const okBox: React.CSSProperties = { background: "rgba(34,197,94,.1)", border: "1px solid #166534", color: "#86efac", borderRadius: 8, padding: "10px 12px", fontSize: 13, margin: "0 0 12px" };

function GroupAlertPhones({ phones, busy, onSave }: { phones: string[]; busy: boolean; onSave: (text: string) => void }) {
  const [text, setText] = useState(phones.join(", "));
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(text); }}
      style={{ flexBasis: "100%", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", borderTop: "1px solid #1e293b", paddingTop: 12, fontSize: 13, color: "#cbd5e1" }}>
      <b style={{ color: "#f1f5f9" }}>WhatsApp alerts for group bookings:</b>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. 9846606758 (several: separate with commas)"
        style={{ flex: "1 1 260px", padding: "7px 10px", borderRadius: 8, border: "1px solid #334155", background: "#0f172a", color: "#e2e8f0" }} />
      <button disabled={busy} style={btn}>{busy ? "Saving…" : "Save numbers"}</button>
      <span style={{ flexBasis: "100%", color: "#94a3b8", fontSize: 12 }}>
        These numbers get a WhatsApp when a customer sends a REQUEST FOR BOOKING on a sheet group fare (template <code>zamra_group_request_alert</code>),
        and when a customer pays online for another group fare (template <code>zamra_group_booking_alert</code>).
        Until a template is approved, its message only reaches a number that has messaged the business number in the last 24 hours.
      </span>
    </form>
  );
}
