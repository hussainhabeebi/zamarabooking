// POST /api/book — public B2C direct booking (no auth required)
// TripJack and Riya support direct booking without an explicit hold step.

import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { getBookableAdapter, parseTripjackReview, parseTripjackSeatMap, reviewTotalFare, seatTotal, ssrTotal, TripjackClient, type ReviewSummary, type SegmentSeatMap } from "@zamrabooking/suppliers";
import { normalizeBookingResponse } from "../lib/booking-response.js";
import { resolveFlightSuppliers } from "./search.js";
import { logSupplierCall } from "../lib/supplier-logger.js";
import { signToken, verifyToken } from "./checkout.js";
import { optionalCustomerId } from "../lib/optional-customer.js";
import { optionalAgent } from "../lib/agent-markup.js";
import { resolveAgentNumber } from "../lib/agent-number.js";
import { AgentBlocked, agentPricing, assertAgentCanBook } from "../lib/agent-program.js";
import { bookings, bookingPassengers } from "@zamrabooking/db/schema";
import { and, eq } from "drizzle-orm";
import type { Env, Variables } from "../types.js";
import { collectExchanges, persistExchanges, persistInBackground, type ExchangeCollector } from "../lib/api-exchanges.js";
import { getAkbarSettings } from "../lib/flight-sources.js";
import { akbarBookingGate, akbarBookingUnits, akbarLegSource, AkbarStepError, type AkbarBookingState } from "../lib/akbar-booking.js";
import { akbarPrepayment } from "../lib/akbar-booking-runner.js";
import { passengerNameProblem } from "../lib/passenger-names.js";
import { fallbackHoldDeadline, findHoldDeadline, holdLabel } from "../lib/fare-hold.js";
import { parseBookingDetails } from "../lib/trips.js";
import { emailShell, escapeHtml, money, notifyCustomer, WEB_URL } from "../lib/customer-notify.js";
import { forgetOfflineFares, isOfflineSupplier, lookupOfflineFare, quoteOfflineFare, type OfflineSupplier } from "../lib/flight-sources.js";
import { releaseUnsavedHold, reserveGroupSeats } from "../lib/group-fares.js";
import { baggageRequestSummary, buildBaggageRequest } from "../lib/baggage-request.js";
import { logBookingEvent } from "../lib/booking-recovery.js";

const ssrPick = z.object({ key: z.string().min(1), code: z.string().min(1) });

const passengerSchema = z.object({
  type:            z.enum(["ADULT", "CHILD", "INFANT"]),
  firstName:       z.string().min(1),
  lastName:        z.string().min(1),
  dob:             z.string().optional(),
  gender:          z.enum(["M", "F"]).optional(),
  nationality:     z.string().max(2).optional(),
  passportNumber:  z.string().optional(),
  passportExpiry:  z.string().optional(),
  passportCountry: z.string().max(2).optional(),
  passportIssueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  panNumber:       z.string().regex(/^[A-Za-z]{5}\d{4}[A-Za-z]$/, "PAN must look like ABCDE1234F").optional(),
  documentId:      z.string().regex(/^[A-Za-z0-9]{3,30}$/, "Document ID must be letters and digits only").optional(),
  ssr: z.object({
    baggage: z.array(ssrPick).max(6).optional(),
    meal:    z.array(ssrPick).max(6).optional(),
    extra:   z.array(ssrPick).max(6).optional(),
    seat:    z.array(ssrPick).max(6).optional(),
  }).optional(),
}).superRefine((p, ctx) => {
  for (const [field, label] of [["firstName", "First name"], ["lastName", "Last name"]] as const) {
    const problem = passengerNameProblem(p[field], label);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: problem });
  }
});

const directBookSchema = z.object({
  fareId:        z.string().min(1),
  // POOMAS / MANUAL: paid here, ticketed by staff (lib/flight-sources.ts).
  supplier:      z.enum(["TRIPJACK", "RIYA", "POOMAS", "AKBAR", "MANUAL"]),
  // Up to 9 seats (adults + children); lap infants come on top, one per adult.
  passengers:    z.array(passengerSchema).min(1).max(18),
  contactEmail:  z.string().email(),
  contactPhone:  z.string().min(7),
  // The customer ticked "WhatsApp updates & reminders": stored as bookings.whatsapp_phone
  // (lib/whatsapp-automation.ts sends unfinished-booking reminders only to these).
  whatsappOptIn: z.boolean().optional(),
  // Fare data for the DB record (sourced from the search result displayed to the user)
  origin:        z.string().length(3),
  destination:   z.string().length(3),
  departureDate: z.string().date(),
  totalFare:     z.number().positive(),
  currency:      z.enum(["INR", "AED", "USD"]).default("INR"),
  searchId:      z.string().uuid().optional(),   // links the booking to its search's TripJack logs
  // Leadvyne Live Agency hand-off: the agency's ZamraBooking agent number (analytics only).
  leadAgentNumber: z.string().max(20).optional(),
  // Review-first flow (round trip / multi-city / SSR / GST): the bookingId from
  // POST /api/book/review. The fareId is then only informational.
  reviewBookingId: z.string().min(5).optional(),
  tripType:      z.enum(["ONEWAY", "ROUNDTRIP", "MULTICITY"]).default("ONEWAY"),
  // Akbar round trip / multi-city: one fare ID per leg, in leg order (fareId is the first).
  priceIds:      z.array(z.string().min(1)).min(1).max(6).optional(),
  // Staff-ticketed fares: each traveller's additional baggage choice, and the extra
  // weight requested per flight. Requests are never priced or charged here.
  baggageChoices:  z.array(z.enum(["NONE", "REQUEST"])).max(18).optional(),
  baggageRequests: z.array(z.object({
    passengerIndex: z.number().int().min(0).max(17),
    legIndex:       z.number().int().min(0).max(5),
    extraKg:        z.number().int(),
  })).max(108).optional(),
  gstInfo: z.object({
    gstNumber:      z.string().regex(/^\d{2}[A-Za-z0-9]{13}$/, "GSTIN must be 15 characters"),
    registeredName: z.string().min(2).max(35),
    email:          z.string().email().optional(),
    mobile:         z.string().min(7).max(15).optional(),
    address:        z.string().max(70).optional(),
  }).optional(),
  emergencyContact: z.object({
    name:  z.string().min(2),
    phone: z.string().min(7),
    email: z.string().email().optional(),
  }).optional(),
  // Hold now, pay later (TripJack, when the review allows it): seats are held
  // without payment and the customer pays before the airline's time limit.
  holdOnly:      z.boolean().optional(),
}).superRefine((b, ctx) => {
  const n = (t: string) => b.passengers.filter((p) => p.type === t).length;
  if (n("ADULT") < 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["passengers"], message: "At least one adult is required" });
  if (n("ADULT") + n("CHILD") > 9) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["passengers"], message: "Adults and children cannot exceed 9" });
  if (n("INFANT") > n("ADULT")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["passengers"], message: "Each infant must travel with an adult" });
});

// Review sessions kept server-side so /api/book can trust TF, conditions and SSR prices.
const REVIEW_KEY = (tenantId: string, bookingId: string) => `flight_review:${tenantId}:${bookingId}`;
interface StoredReview { priceIds: string[]; summary: ReviewSummary; createdAt: string }

// Checks a booking against TripJack's review conditions; returns the first problem.
function conditionProblem(review: ReviewSummary, body: z.infer<typeof directBookSchema>): string | null {
  const c = review.conditions;
  if (c.gstMandatory && !body.gstInfo) return "GST details are mandatory for this fare.";
  if (c.emergencyContactRequired && !body.emergencyContact) return "An emergency contact is mandatory for this fare.";
  for (const [i, p] of body.passengers.entries()) {
    const who = `Traveller ${i + 1}`;
    if (c.dobRequired[p.type] && !p.dob) return `${who}: date of birth is required.`;
    if (c.passportMandatory && !p.passportNumber) return `${who}: passport number is required.`;
    if (c.passportMandatory && !p.nationality) return `${who}: passport nationality is required.`;
    if ((c.passportMandatory || c.passportExpiryRequired) && p.passportNumber && !p.passportExpiry) return `${who}: passport expiry date is required.`;
    if (c.documentIdMandatory && p.type !== "INFANT" && !p.documentId) return `${who}: student / senior citizen ID is required.`;
    if (p.type === "INFANT" && (p.ssr?.baggage?.length || p.ssr?.meal?.length || p.ssr?.extra?.length)) return `${who}: infants cannot add meals or baggage.`;
  }
  return null;
}

export const bookDirectRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

// Capture every raw TripJack exchange made while booking and store it against the
// booking (or the request, if no booking was created) for certification logs.
bookDirectRoutes.use("/", async (c, next) => {
  const collector = collectExchanges();
  (c as any).set("exchanges", collector);
  await next();
  persistInBackground(c, persistExchanges(c.env, c.get("db"), c.get("tenantId"), collector.exchanges, {
    bookingId: (c as any).get("exchangeBookingId") ?? null,
    searchId: (c as any).get("exchangeSearchId") ?? null,
    requestId: (c as any).get("exchangeRequestId") ?? null,
  }));
});

// POST /api/book/review — TripJack Review for 1–6 priceIds (one-way / COMBO: 1,
// domestic return: 2, domestic multi-city: one per leg). Returns the session
// bookingId, TF, conditions (GST / passport / DOB / PAN / document ID /
// emergency contact / hold / seat), per-segment SSR options and fare alerts.
bookDirectRoutes.post("/review", zValidator("json", z.object({
  priceIds: z.array(z.string().min(1)).min(1).max(6),
  searchId: z.string().uuid().optional(),
  // Travellers the fare is for (per-passenger markup of displayTotal); default 1 adult.
  adults:   z.number().int().min(1).max(9).optional(),
  children: z.number().int().min(0).max(9).optional(),
  infants:  z.number().int().min(0).max(4).optional(),
})), async (c) => {
  const { priceIds, searchId, adults, children, infants } = c.req.valid("json");
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const requestId = crypto.randomUUID();
  const { platformCredentials, supplierConfigs } = await resolveFlightSuppliers(c.env, c.get("tenant"), tenantId);
  const config = supplierConfigs.find((s) => s.name === "TRIPJACK");
  if (!config?.isEnabled) return c.json({ errorCode: "BOOKING_UNAVAILABLE", requestId }, 503);

  const collector = collectExchanges();
  const client = new TripjackClient({ recorder: collector.recorder, ...(platformCredentials.TRIPJACK ?? {}), ...(config.credentials ?? {}) });
  const started = Date.now();
  try {
    const { result } = await client.review(priceIds);
    const summary = parseTripjackReview(result as Record<string, unknown>);
    const ttl = Math.max(60, Math.min(summary.conditions.sessionSeconds ?? 900, 1800));
    await c.env.SESSIONS_KV.put(REVIEW_KEY(tenantId, summary.bookingId),
      JSON.stringify({ priceIds, summary, createdAt: new Date().toISOString() } satisfies StoredReview), { expirationTtl: ttl });
    persistInBackground(c, persistExchanges(c.env, db, tenantId, collector.exchanges, { searchId: searchId ?? null, requestId }));
    runInBackground(c, logSupplierCall(db, { tenantId, supplier: "TRIPJACK", endpoint: "/fms/v1/review",
      httpStatus: 200, level: summary.totalFare ? "INFO" : "WARN", requestId,
      requestSummary: { priceIds, bookingId: summary.bookingId, tf: summary.totalFare, conditions: summary.conditions,
        fareIdentifiers: summary.fareIdentifiers, fareAlert: summary.fareAlert, ssrSegments: summary.segments.filter((s) => s.ssr.baggage.length || s.ssr.meal.length).length },
      durationMs: Date.now() - started }));
    // Customer price incl. markup, for booking pages opened without a price in
    // the link (e.g. WhatsApp / Leadvyne hand-offs).
    const first = summary.segments[0], last = summary.segments[summary.segments.length - 1];
    const displayTotal = summary.totalFare
      ? await customerPrice(db, tenantId, summary.totalFare, { origin: first?.origin ?? "", destination: last?.destination ?? "", supplier: "TRIPJACK", airline: summary.airline ?? first?.airline ?? "" },
          null, { pax: { adults: adults ?? 1, children: children ?? 0, infants: infants ?? 0 } })
      : undefined;
    return c.json({ ...summary, displayTotal, expiresAt: new Date(Date.now() + ttl * 1000).toISOString(), requestId });
  } catch (err: any) {
    persistInBackground(c, persistExchanges(c.env, db, tenantId, collector.exchanges, { searchId: searchId ?? null, requestId }));
    runInBackground(c, logSupplierCall(db, { tenantId, supplier: "TRIPJACK", endpoint: "/fms/v1/review",
      httpStatus: typeof err?.statusCode === "number" ? err.statusCode : undefined, level: "ERROR", requestId: err?.requestId ?? requestId,
      requestSummary: { priceIds, supplierErrorCodes: err?.supplierErrorCodes }, errorCode: err?.code,
      errorMessage: err?.supplierMessage ? `${err.message} — TripJack: ${err.supplierMessage}` : err?.message,
      durationMs: Date.now() - started }));
    const expired = err?.code === "FARE_EXPIRED";
    return c.json({
      error: expired ? "This fare is no longer available. Please search again." : "We couldn't confirm availability right now.",
      errorCode: expired ? "FARE_EXPIRED" : "FARE_REVIEW_FAILED", supplierMessage: err?.supplierMessage, requestId: err?.requestId ?? requestId,
    }, expired ? 409 : 503);
  }
});

// POST /api/book/seat-map — TripJack seat map for a reviewed booking (conditions.isa).
// The parsed map is kept for the fare session so the booking can price the seats.
const SEAT_MAP_KEY = (tenantId: string, bookingId: string) => `flight_seatmap:${tenantId}:${bookingId}`;

bookDirectRoutes.post("/seat-map", zValidator("json", z.object({ reviewBookingId: z.string().min(5), searchId: z.string().uuid().optional() })), async (c) => {
  const { reviewBookingId, searchId } = c.req.valid("json");
  const tenantId = c.get("tenantId");
  const stored = await c.env.SESSIONS_KV.get(REVIEW_KEY(tenantId, reviewBookingId), "json") as StoredReview | null;
  if (!stored) return c.json({ errorCode: "FARE_EXPIRED", error: "Your fare session expired. Please search again." }, 409);
  if (!stored.summary.conditions.seatApplicable) return c.json({ errorCode: "SEAT_NOT_APPLICABLE", error: "Seat selection is not available for this fare." }, 400);
  const cached = await c.env.SESSIONS_KV.get(SEAT_MAP_KEY(tenantId, reviewBookingId), "json").catch(() => null) as SegmentSeatMap[] | null;
  if (cached?.length) return c.json({ segments: cached });
  const { platformCredentials, supplierConfigs } = await resolveFlightSuppliers(c.env, c.get("tenant"), tenantId);
  const config = supplierConfigs.find((s) => s.name === "TRIPJACK");
  const collector = collectExchanges();
  const client = new TripjackClient({ recorder: collector.recorder, ...(platformCredentials.TRIPJACK ?? {}), ...(config?.credentials ?? {}) });
  const requestId = crypto.randomUUID();
  try {
    const raw = await client.seatMap(reviewBookingId) as any;
    const segments = parseTripjackSeatMap(raw);
    const ttl = Math.max(60, Math.min(stored.summary.conditions.sessionSeconds ?? 900, 1800));
    if (segments.length) await c.env.SESSIONS_KV.put(SEAT_MAP_KEY(tenantId, reviewBookingId), JSON.stringify(segments), { expirationTtl: ttl });
    persistInBackground(c, persistExchanges(c.env, c.get("db"), tenantId, collector.exchanges, { searchId: searchId ?? null, requestId }));
    if (!segments.length) return c.json({ errorCode: "SEAT_MAP_EMPTY", error: "The airline hasn't released seats for this flight yet." }, 404);
    return c.json({ segments });
  } catch (err: any) {
    persistInBackground(c, persistExchanges(c.env, c.get("db"), tenantId, collector.exchanges, { searchId: searchId ?? null, requestId }));
    runInBackground(c, logSupplierCall(c.get("db"), { tenantId, supplier: "TRIPJACK", endpoint: "/fms/v1/seat", level: "ERROR", requestId,
      httpStatus: typeof err?.statusCode === "number" ? err.statusCode : undefined, requestSummary: { bookingId: reviewBookingId },
      errorCode: err?.code ?? "SEAT_MAP_FAILED", errorMessage: err?.message, responseSnippet: err?.responseSnippet }));
    return c.json({ errorCode: "SEAT_MAP_FAILED", error: "Seat map is unavailable right now." }, 502);
  }
});

// GET /api/book/held/:id — a held fare for the "pay later" page; authorised by
// the checkout token sent in the hold message (X-Checkout-Token).
bookDirectRoutes.get("/held/:id", async (c) => {
  const id = c.req.param("id");
  let payload: Record<string, unknown>;
  try { payload = await verifyToken(c.req.header("X-Checkout-Token") ?? "", c.env.JWT_SECRET); }
  catch { return c.json({ error: "This payment link has expired. Please search again." }, 401); }
  if (payload.sub !== id || payload.tenantId !== c.get("tenantId")) return c.json({ error: "Invalid payment link" }, 403);
  const [b] = await c.get("db").select({
    id: bookings.id, status: bookings.status, origin: bookings.origin, destination: bookings.destination,
    departureDate: bookings.departureDate, pnr: bookings.pnr, heldUntil: bookings.heldUntil,
    totalAmount: bookings.totalAmount, currency: bookings.currency,
    adultCount: bookings.adultCount, childCount: bookings.childCount, infantCount: bookings.infantCount,
  }).from(bookings).where(and(eq(bookings.id, id), eq(bookings.tenantId, c.get("tenantId")))).limit(1);
  if (!b) return c.json({ error: "Booking not found" }, 404);
  const expired = b.status === "HELD" && !!b.heldUntil && b.heldUntil.getTime() < Date.now();
  return c.json({ booking: { ...b, totalAmount: Number(b.totalAmount), expired } });
});

bookDirectRoutes.post("/", zValidator("json", directBookSchema, (result, c) => {
  if (!result.success) {
    const nameIssue = result.error.issues.find((i) => i.path.includes("firstName") || i.path.includes("lastName"))
      ?? result.error.issues.find((i) => ["panNumber", "documentId", "gstNumber", "registeredName", "passportIssueDate"].some((f) => i.path.includes(f)));
    return c.json({ errorCode: "BOOKING_DETAILS_INVALID", ...(nameIssue ? { error: nameIssue.message } : {}) }, 400);
  }
}), async (c) => {
  const body     = c.req.valid("json");
  const db       = c.get("db");
  const tenantId = c.get("tenantId");
  const tenant   = c.get("tenant");
  const requestId = crypto.randomUUID();
  const exchanges = (c as any).get("exchanges") as ExchangeCollector | undefined;
  (c as any).set("exchangeRequestId", requestId);
  if (body.searchId) (c as any).set("exchangeSearchId", body.searchId);
  const customerId = await optionalCustomerId(c);
  // B2B: an agency login books for its customers (paid from the agency wallet).
  const agent = customerId ? null : await optionalAgent(c);
  // Customer sent by a Leadvyne Live Agency: tag the booking with the agency (no wallet / pricing effect).
  const leadAgent = !agent && body.leadAgentNumber
    ? await resolveAgentNumber(c.env, db, tenantId, body.leadAgentNumber).catch(() => null)
    : null;
  const leadAgentTag = leadAgent ? { leadAgent: { id: leadAgent.id, number: leadAgent.number } } : {};
  if (agent) {
    try {
      await assertAgentCanBook(c.env, db, tenantId, agent.agentId, {
        origin: body.origin.toUpperCase(), destination: body.destination.toUpperCase(), departureDate: body.departureDate,
        names: body.passengers.map((p) => `${p.firstName.trim()} ${p.lastName.trim()}`),
      });
    } catch (err) {
      if (err instanceof AgentBlocked) return c.json({ error: err.message, errorCode: err.code, requestId }, 403);
      throw err;
    }
  }

  if (isOfflineSupplier(body.supplier)) {
    return bookOfflineFare(c, body, body.supplier, { customerId, agent, leadAgentTag, requestId });
  }

  const { platformCredentials: platformCreds, supplierConfigs } = await resolveFlightSuppliers(c.env, tenant, tenantId);

  if (!supplierConfigs.some((s) => s.name === body.supplier && s.isEnabled)) {
    return c.json({ errorCode: "BOOKING_UNAVAILABLE", requestId }, 503);
  }
  const adapter = getBookableAdapter(body.supplier as "TRIPJACK" | "RIYA", supplierConfigs, platformCreds);
  if (!adapter.book) {
    throw new HTTPException(400, { message: `${body.supplier} does not support direct booking` });
  }

  // TripJack fare IDs are search references. Review immediately before booking so
  // the supplier gives us a fresh booking session instead of rejecting a stale ID.
  let bookingSessionId = body.fareId;
  let tripjackClient: TripjackClient | undefined;
  let reviewPaymentAmount: number | undefined;
  let reviewAirline: string | undefined;
  let reviewSummary: ReviewSummary | undefined;
  let reviewedPriceIds: string[] = [body.fareId];
  if (body.supplier === "TRIPJACK") {
    const tripjackConfig = supplierConfigs.find((s) => s.name === "TRIPJACK");
    const client = new TripjackClient({
      recorder: exchanges?.recorder,
      ...(platformCreds.TRIPJACK ?? {}),
      ...(tripjackConfig?.credentials ?? {}),
    });
    tripjackClient = client;
    const reviewStart = Date.now();
    if (body.reviewBookingId) {
      const stored = await c.env.SESSIONS_KV.get(REVIEW_KEY(tenantId, body.reviewBookingId), "json") as StoredReview | null;
      if (!stored) return c.json({ error: "Your fare session expired. Please search again.", errorCode: "FARE_EXPIRED", requestId }, 409);
      bookingSessionId = stored.summary.bookingId;
      reviewPaymentAmount = stored.summary.totalFare;
      reviewAirline = stored.summary.airline;
      reviewSummary = stored.summary;
      reviewedPriceIds = stored.priceIds;
    } else try {
      const review = await client.validateFare(body.fareId);
      bookingSessionId = review.bookingId;
      // TripJack requires paymentInfos.amount = TF from the review response exactly.
      // review.result is already raw.data (unwrapped by validateFare).
      // TF is at results[0].totalPriceInfo or results[0].fareGroups[0].totalPriceInfo.
      const rr = review.result as any;
      reviewAirline = findAirlineCode(rr);
      reviewSummary = parseTripjackReview(rr);
      // TripJack review: response uses either "results" or "tripInfos" at the top level
      // depending on the API version / proxy. Try both.
      const rFirstResult = rr?.results?.[0] ?? rr?.tripInfos?.[0];
      const priceInfo = rFirstResult?.totalPriceInfo;
      const fd  = priceInfo?.fd;
      const tfd = priceInfo?.totalFareDetail;
      const fg0Price = rFirstResult?.fareGroups?.[0]?.totalPriceInfo;
      const fg0fd  = fg0Price?.fd;
      const fg0tfd = fg0Price?.totalFareDetail;
      // Also try the top-level totalPriceInfo directly on rr (some gateway versions)
      const rrPrice = rr?.totalPriceInfo;
      const rrfd  = rrPrice?.fd;
      const rrtfd = rrPrice?.totalFareDetail;
      // The booking total for every traveller (never one adult's per-pax fare).
      const n = (t: string) => body.passengers.filter((p) => p.type === t).length;
      reviewPaymentAmount = reviewTotalFare(rr, { adults: n("ADULT"), children: n("CHILD"), infants: n("INFANT") }).TF;
      if (!reviewPaymentAmount) {
        // Log the raw structure so the next request tells us the correct path.
        console.warn("[book-review] TF not found; payable booking will be rejected. rr keys:",
          JSON.stringify(Object.keys(rr ?? {})), "snippet:", JSON.stringify(rr).slice(0, 500));
      }
      void logSupplierCall(db, { tenantId, supplier: "TRIPJACK", endpoint: "/fms/v1/review",
        httpStatus: 200, level: reviewPaymentAmount ? "INFO" : "WARN", requestId,
        requestSummary: { fareId: body.fareId, bookingId: review.bookingId, tf: reviewPaymentAmount,
          tfMissing: !reviewPaymentAmount || undefined },
        responseSnippet: !reviewPaymentAmount ? JSON.stringify(priceInfo ?? fg0Price ?? rrPrice ?? rr).slice(0, 800) : undefined,
        durationMs: Date.now() - reviewStart });
    } catch (err: any) {
      console.error("[book-review]", JSON.stringify({ code: err?.code, requestId: err?.requestId }));
      // waitUntil: a bare promise can be cancelled once the response is sent.
      runInBackground(c, logSupplierCall(db, { tenantId, supplier: "TRIPJACK", endpoint: "/fms/v1/review",
        httpStatus: typeof err?.statusCode === "number" ? err.statusCode : undefined,
        level: "ERROR", requestId: err?.requestId ?? requestId,
        requestSummary: { fareId: body.fareId, supplierErrorCodes: err?.supplierErrorCodes },
        errorCode: err?.code,
        errorMessage: err?.supplierMessage ? `${err.message} — TripJack: ${err.supplierMessage}` : err?.message,
        durationMs: Date.now() - reviewStart }));
      return c.json({ error: err?.code === "FARE_EXPIRED" ? "This fare is no longer available." : "We couldn't confirm availability. Your details are still here.",
        errorCode: err?.code === "FARE_EXPIRED" ? "FARE_EXPIRED" : "FARE_REVIEW_FAILED",
        diagnosticCode: err?.code, requestId: err?.requestId ?? requestId }, err?.code === "FARE_EXPIRED" ? 409 : 503);
    }

    if (typeof reviewPaymentAmount !== "number" || !Number.isFinite(reviewPaymentAmount) || reviewPaymentAmount <= 0) {
      return c.json({
        error: "We couldn't confirm the airline's current total. Please search again. You have not been charged.",
        errorCode: "FARE_REVIEW_FAILED",
        diagnosticCode: "REVIEW_TOTAL_INVALID",
        requestId,
      }, 503);
    }

    // Safe payment flow: save booking as PAYMENT_PENDING and let the frontend
    // call /api/payments/checkout to get a payment URL. The actual TripJack
    // book() call happens in the queue consumer after payment is captured.
    // Customer pays TripJack's reviewed fare plus the tenant markup (the same rules
    // search used for the displayed price). TripJack itself is paid the net fare.
    let ssrAmount = 0;
    let seatAmount = 0;
    if (reviewSummary) {
      const problem = conditionProblem(reviewSummary, body);
      if (problem) return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: problem, requestId }, 400);
      const ssr = ssrTotal(reviewSummary.segments, body.passengers);
      if (ssr.invalid.length) return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: `Unavailable meal / baggage choice (${ssr.invalid[0]}). Please choose again.`, requestId }, 400);
      ssrAmount = ssr.total;
      if (body.passengers.some((p) => p.ssr?.seat?.length)) {
        if (!reviewSummary.conditions.seatApplicable) return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: "Seat selection is not available for this fare.", requestId }, 400);
        const maps = await c.env.SESSIONS_KV.get(SEAT_MAP_KEY(tenantId, bookingSessionId!), "json").catch(() => null) as SegmentSeatMap[] | null;
        if (!maps?.length) return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: "Your seat selection expired. Please choose your seats again.", requestId }, 400);
        const seats = seatTotal(maps, body.passengers);
        if (seats.invalid.length) return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: `Seat unavailable (${seats.invalid[0]}). Please choose another seat.`, requestId }, 400);
        seatAmount = seats.total;
        ssrAmount = Math.round((ssrAmount + seatAmount) * 100) / 100;
      }
    }
    // TripJack is paid TF + chosen SSR (paymentInfos.amount); markup applies to the fare only.
    const fareAmount = reviewPaymentAmount;
    const supplierAmount = Math.round((fareAmount + ssrAmount) * 100) / 100;
    // The reviewed amount covers the whole journey: markup once, for every passenger.
    const companyFareAmount = await customerPrice(db, tenantId, fareAmount, {
      origin: body.origin.toUpperCase(), destination: body.destination.toUpperCase(),
      supplier: body.supplier, airline: reviewAirline ?? "",
    }, agent?.agentId ?? null, { pax: paxOf(body.passengers) });
    // Agencies pay their NET price: company price + each parent agency's markup.
    const agentQuote = agent ? (await agentPricing(c.env, db, tenantId, agent.agentId)).price(companyFareAmount) : null;
    const fareCustomerAmount = agentQuote?.net ?? companyFareAmount;
    const customerAmount = fareCustomerAmount + ssrAmount;
    const markupAmount = Math.max(0, Math.round((customerAmount - supplierAmount) * 100) / 100);

    // Hold now, pay later: book with TripJack without payment (ON_HOLD) first.
    let hold: { ref: string; pnr: string | null; until: Date } | null = null;
    if (body.holdOnly) {
      if (!body.reviewBookingId || !reviewSummary?.conditions.holdAllowed || !tripjackClient) {
        return c.json({ errorCode: "HOLD_NOT_ALLOWED", error: "This fare can't be held. Please pay now to book it.", requestId }, 400);
      }
      if (ssrAmount > 0) {
        return c.json({ errorCode: "HOLD_NOT_ALLOWED", error: "Meals, baggage and seats can't be added to a held fare. Remove them, or pay now.", requestId }, 400);
      }
      const holdStart = Date.now();
      try {
        const raw = await tripjackClient.book({
          fareId: body.fareId, holdId: bookingSessionId!, holdOnly: true,
          passengers: body.passengers.map(({ ssr: _ssr, ...p }) => p),
          contactEmail: body.contactEmail, contactPhone: body.contactPhone, paymentRef: "HOLD",
          ...(body.gstInfo ? { gstInfo: body.gstInfo } : {}),
          ...(body.emergencyContact ? { emergencyContact: body.emergencyContact } : {}),
        });
        const held = normalizeBookingResponse(raw, bookingSessionId!);
        if (!held.success) throw Object.assign(new Error("TripJack did not hold the booking"), { responseSnippet: JSON.stringify(raw).slice(0, 800) });
        let until = findHoldDeadline(raw);
        let pnr = held.pnr || null;
        try {
          const details = await tripjackClient.pnrStatus(held.bookingRef);
          pnr ||= parseBookingDetails(details).pnr ?? null;
          until ??= findHoldDeadline(details);
        } catch { /* the PNR also shows later in My Trips */ }
        hold = { ref: held.bookingRef, pnr, until: until ?? fallbackHoldDeadline(new Date(body.departureDate)) };
        runInBackground(c, logSupplierCall(db, { tenantId, supplier: "TRIPJACK", endpoint: "/oms/v1/air/book", level: "INFO", requestId,
          requestSummary: { bookingId: hold.ref, hold: true, pnr: hold.pnr, holdUntil: hold.until.toISOString(), deadlineFromSupplier: Boolean(until) },
          durationMs: Date.now() - holdStart }));
      } catch (err: any) {
        runInBackground(c, logSupplierCall(db, { tenantId, supplier: "TRIPJACK", endpoint: "/oms/v1/air/book", level: "ERROR", requestId,
          httpStatus: typeof err?.statusCode === "number" ? err.statusCode : undefined,
          requestSummary: { bookingId: bookingSessionId, hold: true },
          responseSnippet: err?.responseSnippet, errorCode: "HOLD_FAILED",
          errorMessage: err?.supplierDetail ?? err?.message, durationMs: Date.now() - holdStart }));
        return c.json({ errorCode: "HOLD_FAILED", error: "The airline couldn't hold this fare right now. You can still pay now to book it.", requestId }, 422);
      }
    }

    let pendingBooking: typeof bookings.$inferSelect | undefined;
    try {
      [pendingBooking] = await db.insert(bookings).values({
        tenantId,
        userId:             customerId,
        ...(agent ? { agentId: agent.agentId } : {}),
        channel:            agent ? "B2B_PORTAL" : "B2C_WEB",
        status:             hold ? "HELD" : "PAYMENT_PENDING",
        tripType:           body.tripType,
        cabinClass:         "ECONOMY",
        origin:             body.origin.toUpperCase(),
        destination:        body.destination.toUpperCase(),
        departureDate:      new Date(body.departureDate),
        flightData:         {
          id: body.fareId,
          ...(body.searchId ? { searchId: body.searchId } : {}),
          ...leadAgentTag,
          ...(agent && agentQuote ? { agentPricing: {
            agentUserId: agent.userId, companyPrice: companyFareAmount, net: agentQuote.net,
            selling: Math.round((agentQuote.selling + ssrAmount) * 100) / 100, shares: agentQuote.shares,
          } } : {}),
          // Everything the post-payment TripJack book needs beyond the passenger rows.
          checkoutPriceProtocol: 1,
          tripjack: {
            priceIds: reviewedPriceIds,
            reviewBookingId: bookingSessionId,
            fareIdentifiers: reviewSummary?.fareIdentifiers ?? [],
            conditions: reviewSummary?.conditions ?? null,
            ssrAmount,
            ...(hold ? { held: true } : {}),
            ...(seatAmount ? { seatAmount } : {}),
            ...(body.gstInfo ? { gstInfo: body.gstInfo } : {}),
            ...(body.emergencyContact ? { emergencyContact: body.emergencyContact } : {}),
            pax: body.passengers.map((p) => ({
              type: p.type, firstName: p.firstName.trim(), lastName: p.lastName.trim(),
              ...(p.passportIssueDate ? { passportIssueDate: p.passportIssueDate } : {}),
              ...(p.panNumber ? { panNumber: p.panNumber.toUpperCase() } : {}),
              ...(p.documentId ? { documentId: p.documentId } : {}),
              ...(p.ssr ? { ssr: p.ssr } : {}),
            })),
            segments: reviewSummary?.segments.map(({ ssr: _ssr, ...seg }) => seg) ?? [],
          },
        },
        ...(body.gstInfo ? { gstNumber: body.gstInfo.gstNumber.toUpperCase() } : {}),
        adultCount:         body.passengers.filter((p) => p.type === "ADULT").length,
        childCount:         body.passengers.filter((p) => p.type === "CHILD").length,
        infantCount:        body.passengers.filter((p) => p.type === "INFANT").length,
        baseFare:           String(supplierAmount),
        taxes:              "0",
        markup:             String(markupAmount),
        totalAmount:        String(supplierAmount + markupAmount),
        currency:           body.currency,
        supplier:           body.supplier,
        supplierBookingRef: hold?.ref ?? bookingSessionId,
        ...(hold ? { heldUntil: hold.until, ...(hold.pnr ? { pnr: hold.pnr } : {}) } : {}),
        contactEmail:       body.contactEmail,
        contactPhone:       body.contactPhone,
        ...(body.whatsappOptIn ? { whatsappPhone: body.contactPhone } : {}),
      }).returning();
      (c as any).set("exchangeBookingId", pendingBooking?.id);

      await db.insert(bookingPassengers).values(
        body.passengers.map((p) => ({
          bookingId:       pendingBooking!.id,
          passengerType:   p.type,
          firstName:       p.firstName,
          lastName:        p.lastName,
          dob:             p.dob ? new Date(p.dob) : null,
          gender:          p.gender ?? null,
          nationality:     p.nationality ?? null,
          passportNumber:  p.passportNumber  ?? null,
          passportExpiry:  p.passportExpiry  ? new Date(p.passportExpiry) : null,
          passportCountry: p.passportCountry ?? p.nationality ?? null,
        })),
      );
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[book-save]", JSON.stringify({ requestId, error: errMsg }));
      return c.json({ errorCode: "BOOKING_SAVE_FAILED", requestId }, 500);
    }

    // Short-lived checkout token so the browser can start the Nomod payment for
    // this booking only (/api/payments/checkout accepts it via X-Checkout-Token).
    const now = Math.floor(Date.now() / 1000);
    // A held fare can be paid until the airline's time limit (link in the hold message).
    const exp = hold ? Math.max(now + 20 * 60, Math.floor(hold.until.getTime() / 1000)) : now + 20 * 60;
    const checkoutToken = await signToken(
      { sub: pendingBooking!.id, tenantId, iat: now, exp },
      c.env.JWT_SECRET,
    );

    if (hold) {
      const amount = supplierAmount + markupAmount;
      const payLink = `${WEB_URL}/pay?${new URLSearchParams({ b: pendingBooking!.id, t: checkoutToken })}`;
      const route = `${body.origin.toUpperCase()} → ${body.destination.toUpperCase()}`;
      runInBackground(c, notifyCustomer(c.env, db, tenantId, {
        email: body.contactEmail, phone: body.contactPhone, category: "booking",
        subject: `Fare on hold: ${route} — pay by ${holdLabel(hold.until)}`,
        html: emailShell("Your fare is on hold", `<p>${escapeHtml(route)} on ${escapeHtml(body.departureDate)} is held${hold.pnr ? ` (airline PNR <b>${escapeHtml(hold.pnr)}</b>)` : ""}.</p>
<p>Pay <b>${escapeHtml(money(amount, body.currency))}</b> before <b>${escapeHtml(holdLabel(hold.until))} (IST)</b> to get your e-ticket. After that the airline releases the seats.</p>`, { label: "Pay now", href: payLink }),
        whatsapp: `🔒 *Fare on hold* — ${route} on ${body.departureDate}${hold.pnr ? `\nPNR: ${hold.pnr}` : ""}\nPay ${money(amount, body.currency)} before ${holdLabel(hold.until)} (IST) to get your ticket:\n${payLink}`,
      }));
      return c.json({
        success: true, held: true, bookingId: pendingBooking!.id, pnr: hold.pnr, heldUntil: hold.until.toISOString(),
        amount, currency: body.currency, requiresPayment: true, checkoutToken, requestId,
      }, 201);
    }

    return c.json({
      success:         true,
      bookingId:       pendingBooking!.id,
      amount:          supplierAmount + markupAmount,
      currency:        body.currency,
      requiresPayment: true,
      checkoutToken,
      requestId,
    }, 201);
  }

  // Log that a book attempt is being made — written before the call so CF timeout can't swallow it.
  void logSupplierCall(db, { tenantId, supplier: body.supplier as "TRIPJACK", endpoint: "/oms/v1/air/book",
    level: "INFO", requestId,
    requestSummary: { bookingId: bookingSessionId, fareId: body.fareId,
      origin: body.origin, destination: body.destination, paxCount: body.passengers.length,
      paymentAmount: reviewPaymentAmount ?? body.totalFare, status: "INITIATED" } });

  let result;
  const bookStart = Date.now();
  try {
    const params = {
      fareId:         body.fareId,
      holdId:         bookingSessionId,
      passengers:     body.passengers,
      contactEmail:   body.contactEmail,
      contactPhone:   body.contactPhone,
      paymentRef:     "DIRECT_B2C",
      paymentAmount:  reviewPaymentAmount ?? body.totalFare,
    };
    result = tripjackClient
      ? normalizeBookingResponse(await tripjackClient.book(params), bookingSessionId)
      : await adapter.book(params);
  } catch (err: any) {
    // Once sent, a network/5xx failure cannot establish that no booking exists.
    const status = Number(err?.statusCode);
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError" || /timeout/i.test(String(err?.message));
    if (status === 409) {
      c.executionCtx.waitUntil(logSupplierCall(db, { tenantId, supplier: body.supplier as "TRIPJACK", endpoint: "/oms/v1/air/book",
        httpStatus: 409, level: "ERROR", requestId,
        requestSummary: { bookingId: bookingSessionId, origin: body.origin, destination: body.destination },
        errorCode: "FARE_EXPIRED", errorMessage: "Booking session expired", durationMs: Date.now() - bookStart }));
      return c.json({ errorCode: "FARE_EXPIRED", requestId }, 409);
    }
    const rejected = [400, 401, 403, 404, 422, 429].includes(status);
    const httpSupplierMsg = typeof (err as any)?.supplierDetail === "string" && (err as any).supplierDetail.trim()
      ? (err as any).supplierDetail.trim() : undefined;
    const errorCode = isTimeout ? "BOOK_TIMEOUT" : rejected ? "BOOKING_REJECTED" : "BOOKING_STATUS_UNKNOWN";
    console.error("[book-submit]", JSON.stringify({ requestId, httpStatus: status || null, code: errorCode }));
    c.executionCtx.waitUntil(logSupplierCall(db, { tenantId, supplier: body.supplier as "TRIPJACK", endpoint: "/oms/v1/air/book",
      httpStatus: status || undefined, level: "ERROR", requestId,
      requestSummary: { bookingId: bookingSessionId, origin: body.origin, destination: body.destination, paxCount: body.passengers.length },
      errorCode,
      errorMessage: httpSupplierMsg ?? err?.message, durationMs: Date.now() - bookStart }));
    return c.json({ errorCode: isTimeout ? "BOOKING_STATUS_UNKNOWN" : rejected ? "BOOKING_REJECTED" : "BOOKING_STATUS_UNKNOWN",
      requestId, bookingReference: bookingSessionId,
      ...(httpSupplierMsg ? { supplierMessage: httpSupplierMsg } : {}) }, isTimeout ? 502 : rejected ? 422 : 502);
  }

  if (!result.success) {
    const raw = result.raw as any;
    const orderMsg = String(raw?.data?.order?.statusMessage ?? raw?.data?.statusMessage ?? "");
    const topMsg   = String(raw?.status?.statusMessage ?? "");
    console.error("[book-rejected]", JSON.stringify({ requestId, orderMsg, topMsg, paymentAmount: reviewPaymentAmount ?? body.totalFare, raw: JSON.stringify(raw).slice(0, 600) }));
    c.executionCtx.waitUntil(logSupplierCall(db, { tenantId, supplier: body.supplier as "TRIPJACK", endpoint: "/oms/v1/air/book",
      httpStatus: 200, level: "ERROR", requestId,
      requestSummary: { bookingId: bookingSessionId, origin: body.origin, destination: body.destination, paxCount: body.passengers.length },
      responseSnippet: JSON.stringify(raw).slice(0, 800),
      errorCode: "BOOKING_REJECTED", errorMessage: orderMsg || topMsg || "Supplier rejected booking",
      durationMs: Date.now() - bookStart }));
    // If the raw TripJack response indicates session/fare expiry, surface it as FARE_EXPIRED
    // so the frontend shows "search again" rather than "contact support".
    const rawMsg = (orderMsg + " " + topMsg).toLowerCase();
    if (/expir|no longer available|booking session|no tripjack comment|no comment found|session not found/i.test(rawMsg)) {
      return c.json({ errorCode: "FARE_EXPIRED", requestId }, 409);
    }
    const supplierMessage = (orderMsg || topMsg) || undefined;
    return c.json({ errorCode: "BOOKING_REJECTED", requestId, ...(supplierMessage ? { supplierMessage } : {}) }, 422);
  }

  // Persist booking record
  let booking: typeof bookings.$inferSelect | undefined;
  try {
  [booking] = await db.insert(bookings).values({
    tenantId,
    userId:             customerId,
    channel:            "B2C_WEB",
    status:             result.status === "CONFIRMED" || result.status === "TICKETED" ? "CONFIRMED" : "HELD",
    tripType:           "ONEWAY",
    cabinClass:         "ECONOMY",
    origin:             body.origin.toUpperCase(),
    destination:        body.destination.toUpperCase(),
    departureDate:      new Date(body.departureDate),
    flightData:         { id: body.fareId, ...(body.searchId ? { searchId: body.searchId } : {}), ...leadAgentTag },
    adultCount:         body.passengers.filter((p) => p.type === "ADULT").length,
    childCount:         body.passengers.filter((p) => p.type === "CHILD").length,
    infantCount:        body.passengers.filter((p) => p.type === "INFANT").length,
    baseFare:           String(body.totalFare),
    taxes:              "0",
    totalAmount:        String(body.totalFare),
    currency:           body.currency,
    supplier:           body.supplier,
    supplierBookingRef: result.bookingRef,
    pnr:                result.pnr ?? null,
    contactEmail:       body.contactEmail,
    contactPhone:       body.contactPhone,
    ...(body.whatsappOptIn ? { whatsappPhone: body.contactPhone } : {}),
  }).returning();
  (c as any).set("exchangeBookingId", booking?.id);

  const bookingId = booking.id;
  await db.insert(bookingPassengers).values(
    body.passengers.map((p) => ({
      bookingId,
      passengerType:   p.type,
      firstName:       p.firstName,
      lastName:        p.lastName,
      dob:             p.dob ? new Date(p.dob) : null,
      gender:          p.gender ?? null,
      nationality:     p.nationality ?? null,
      passportNumber:  p.passportNumber  ?? null,
      passportExpiry:  p.passportExpiry  ? new Date(p.passportExpiry) : null,
      passportCountry: p.nationality ?? null,
    })),
  );
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error("[book-save]", JSON.stringify({ requestId, bookingReference: result.bookingRef, error: errMsg }));
    c.executionCtx.waitUntil(logSupplierCall(db, { tenantId, supplier: body.supplier as "TRIPJACK", endpoint: "db:bookings:insert",
      level: "ERROR", requestId,
      requestSummary: { bookingRef: result.bookingRef, pnr: result.pnr },
      errorCode: "DB_WRITE_FAILED", errorMessage: errMsg }));
    // The supplier accepted this request. Do not invite a duplicate booking.
    return c.json({ success: true, bookingId: booking?.id, pnr: result.pnr,
      bookingReference: result.bookingRef, status: result.status,
      warningCode: "BOOKING_SAVE_PENDING", requestId }, 202);
  }

  return c.json({
    success:          true,
    bookingId:        booking.id,
    pnr:              result.pnr,
    bookingReference: result.bookingRef,
    status:           result.status,
  }, 201);
});

// Poomas / manual fares: no supplier call before payment. The fare is priced on the
// server (remembered Poomas search price, or the manual fare row), saved as
// PAYMENT_PENDING, and after payment waits in Admin for staff to issue the ticket.
// Akbar journey legs must follow on from each other (round trip: out and back).
// Same-day journeys are fine as long as each flight departs after the previous one lands.
export function journeyLegsProblem(legs: { origin: string; destination: string; departureTime: string; arrivalTime?: string }[], tripType: string): "JOURNEY_MISMATCH" | "JOURNEY_TIMES_CONFLICT" | null {
  if (legs.length < 2 || (tripType === "ROUNDTRIP" && legs.length !== 2)) return "JOURNEY_MISMATCH";
  if (tripType === "ROUNDTRIP" && (legs[1].origin !== legs[0].destination || legs[1].destination !== legs[0].origin)) return "JOURNEY_MISMATCH";
  if (tripType === "MULTICITY" && legs.some((l, i) => i > 0 && l.origin !== legs[i - 1].destination)) return "JOURNEY_MISMATCH";
  // Local times at the shared airport, "YYYY-MM-DDTHH:mm" — comparable as strings.
  const t = (v?: string) => (v ?? "").slice(0, 16);
  return legs.every((l, i) => i === 0 || t(l.departureTime) > t(legs[i - 1].arrivalTime || legs[i - 1].departureTime)) ? null : "JOURNEY_TIMES_CONFLICT";
}
export const journeyLegsMatch = (legs: Parameters<typeof journeyLegsProblem>[0], tripType: string) => journeyLegsProblem(legs, tripType) === null;

async function bookOfflineFare(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  body: z.infer<typeof directBookSchema>,
  supplier: OfflineSupplier,
  ctx: {
    customerId: string | null;
    agent: Awaited<ReturnType<typeof optionalAgent>>;
    leadAgentTag: Record<string, unknown>;
    requestId: string;
  },
) {
  const db = c.get("db");
  const tenantId = c.get("tenantId");
  const { agent, requestId } = ctx;
  const count = (t: string) => body.passengers.filter((p) => p.type === t).length;
  const pax = { adults: count("ADULT"), children: count("CHILD"), infants: count("INFANT") };

  if (body.holdOnly) return c.json({ errorCode: "HOLD_NOT_ALLOWED", error: "This fare can't be held. Please pay now to book it.", requestId }, 400);
  if (body.passengers.some((p) => p.ssr?.baggage?.length || p.ssr?.meal?.length || p.ssr?.extra?.length || p.ssr?.seat?.length)) {
    return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: "Meals, baggage and seats can't be added to this fare online. Ask us after booking.", requestId }, 400);
  }
  // Round trip / multi-city (Akbar): every leg is quoted from the search, never from the browser.
  const journey = supplier === "AKBAR" && body.tripType !== "ONEWAY" && (body.priceIds?.length ?? 0) > 1;
  const fareIds = journey ? body.priceIds! : [body.fareId];
  // Each leg is looked up on its own so the error names the leg and the actual reason.
  const looked = await Promise.all(fareIds.map((id) => lookupOfflineFare(c.env, db, tenantId, supplier, id, pax)));
  const legName = (i: number) => !journey ? "this flight" : body.tripType === "ROUNDTRIP" ? (i === 0 ? "the outbound flight" : "the return flight") : `flight ${i + 1}`;
  const fail = (status: 400 | 409, errorCode: string, error: string, extra: Record<string, unknown> = {}) => {
    // Diagnostics for Workers logs: codes and leg positions only, no passenger data.
    console.warn("[book-offline]", JSON.stringify({ requestId, supplier, tripType: body.tripType, legs: fareIds.length, errorCode, ...extra }));
    return c.json({ error, errorCode, requestId, ...extra }, status);
  };
  const party = looked.find((r): r is { reason: "GROUP_FARE_PARTY"; message: string } => "reason" in r && r.reason === "GROUP_FARE_PARTY");
  if (party) return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: party.message, requestId }, 400);
  const missing = looked.findIndex((r) => "reason" in r && r.reason === "NOT_FOUND");
  if (missing >= 0) return fail(409, "FARE_EXPIRED", `The fare for ${legName(missing)} is no longer available. Please search again.`, { leg: missing });
  const changed = looked.findIndex((r) => "reason" in r && r.reason === "PASSENGERS_CHANGED");
  if (changed >= 0) {
    const s = (looked[changed] as { searched: { adults: number; children: number; infants: number } }).searched;
    return fail(409, "PASSENGERS_CHANGED", `This fare was priced for ${s.adults} adult(s), ${s.children ?? 0} child(ren) and ${s.infants ?? 0} infant(s). Please search again with the travellers you are booking.`, { leg: changed });
  }
  const legs = looked.map((r) => (r as { fare: NonNullable<Awaited<ReturnType<typeof quoteOfflineFare>>> }).fare);
  const fare = legs[0];
  const lastLeg = legs[legs.length - 1];
  const routeOk = fare.origin === body.origin.toUpperCase()
    && (journey ? [fare.destination, lastLeg.destination].includes(body.destination.toUpperCase()) : fare.destination === body.destination.toUpperCase());
  const journeyProblem = journey ? journeyLegsProblem(legs, body.tripType) : null;
  if (!routeOk || journeyProblem === "JOURNEY_MISMATCH") {
    return fail(409, "JOURNEY_MISMATCH", "The selected flights don't match the journey you searched. Please search again.");
  }
  if (journeyProblem === "JOURNEY_TIMES_CONFLICT") {
    return fail(409, "JOURNEY_TIMES_CONFLICT", "The return flight departs before the outbound flight arrives. Please choose a later return flight.");
  }

  // Akbar API booking (off unless enabled in Admin): confirm the live fare of every leg with
  // SmartPricer → GetSPricer and the airline's traveller checklist before the customer pays.
  let akbarPricing: AkbarBookingState | null = null;
  if (supplier === "AKBAR") {
    const settings = await getAkbarSettings(c.env, tenantId).catch(() => null);
    const gateOpen = !!settings && akbarBookingGate(c.env, settings).allowed;
    // RT / RS round trip from one search: one Akbar itinerary for both legs. Only with "Round-trip
    // fares" on and API booking allowed (it must be priced with Akbar before payment), and only as
    // the onward + return pair of one search that Akbar's rules allow.
    const sources = legs.map((f) => akbarLegSource(f.raw as Record<string, any>, f));
    const roundTrip = sources.some((l) => l.fareType);
    if (roundTrip && !(gateOpen && settings!.roundTripFares === "ON")) {
      return fail(409, "FARE_EXPIRED", "This round-trip fare is no longer available. Please search again.");
    }
    let units: ReturnType<typeof akbarBookingUnits> | null = null;
    if (roundTrip) {
      try { units = akbarBookingUnits(sources); }
      catch (err) {
        if (!(err instanceof AkbarStepError)) throw err;
        return fail(409, "JOURNEY_MISMATCH", "The selected onward and return flights can't be booked together. Please search again.", { reason: err.message });
      }
    }
    if (gateOpen) {
      const collector = ((c as any).get("exchanges") as ExchangeCollector | undefined) ?? collectExchanges();
      try {
        akbarPricing = await akbarPrepayment(c.env, tenantId, collector, {
          legs: units ?? legs.map((f) => {
            const r = (f.raw ?? {}) as Record<string, any>;
            return { tui: String(r.tui ?? ""), index: String(r.index ?? ""), orderId: r.orderId ?? null, netFare: Number(r.netFare ?? f.totalFare) };
          }),
          pax: body.passengers.map((p) => ({ ...p, gender: p.gender ?? null })),
          departureDates: legs.map((f) => String(f.departureTime).slice(0, 10)),
        });
      } catch (err) {
        if (err instanceof AkbarStepError && err.code === "TRAVELLER_DETAILS_MISSING") return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: err.message, requestId }, 400);
        // Akbar re-priced or refused these fares: their search references are stale, so forget them —
        // a retry is told to search again instead of sending the same references to Akbar.
        if (err instanceof AkbarStepError && ["FARE_INCREASED", "FARE_CHANGED", "FARE_UNAVAILABLE"].includes(err.code)) {
          runInBackground(c, forgetOfflineFares(c.env, tenantId, fareIds));
        }
        if (err instanceof AkbarStepError && (err.code === "FARE_INCREASED" || err.code === "FARE_CHANGED")) {
          runInBackground(c, logSupplierCall(db, { tenantId, supplier: "AKBAR", endpoint: "/flights/GetSPricer", level: "WARN", requestId,
            errorCode: err.code, errorMessage: err.message.slice(0, 500), requestSummary: { stage: "checkout pre-payment pricing", ...err.detail } }));
          return fail(409, "FARE_CHANGED", "The airline has changed this fare. Please search again for the latest price.", err.detail);
        }
        const reason = err instanceof Error ? err.message : String(err);
        const step = err instanceof AkbarStepError ? err.code : "AKBAR_CALL_FAILED";
        console.warn("[book-akbar-price]", JSON.stringify({ requestId, step, error: reason }));
        // Akbar's own answer (e.g. "GetSPricer: …") in Admin → Supplier logs, next to the raw calls of this requestId.
        runInBackground(c, logSupplierCall(db, { tenantId, supplier: "AKBAR", endpoint: "/flights/SmartPricer", level: "ERROR", requestId,
          errorCode: step, errorMessage: reason.slice(0, 500),
          requestSummary: { stage: "checkout pre-payment pricing", tripType: body.tripType, legs: legs.length, roundTrip: units ? units[0]?.roundTrip?.fareType ?? null : null } }));
        return fail(409, "FARE_EXPIRED", "We couldn't confirm this fare with the airline. Please search again.", { step });
      }
    }
  }

  // Additional baggage can only be requested here: staff confirm and price it later.
  const baggage = buildBaggageRequest(body.passengers, legs, body.baggageChoices, body.baggageRequests);
  if ("problem" in baggage) return c.json({ errorCode: "BOOKING_DETAILS_INVALID", error: baggage.problem, requestId }, 400);

  const supplierAmount = Math.round(legs.reduce((n, f) => n + f.totalFare, 0) * 100) / 100;
  // Priced leg by leg exactly as search priced the legs the customer picked: the fixed markup
  // (per passenger) once, on the first leg; later legs of a journey only a percentage rule.
  const legPrices = await Promise.all(legs.map((leg, i) => customerPrice(db, tenantId, leg.totalFare, {
    origin: leg.origin, destination: leg.destination, supplier, airline: leg.airline, cabinClass: leg.cabinClass,
  }, agent?.agentId ?? null, { pax, continuation: i > 0 })));
  const companyFareAmount = Math.round(legPrices.reduce((n, v) => n + v, 0) * 100) / 100;
  const agentQuote = agent ? (await agentPricing(c.env, db, tenantId, agent.agentId)).price(companyFareAmount) : null;
  const customerAmount = agentQuote?.net ?? companyFareAmount;
  const markupAmount = Math.max(0, Math.round((customerAmount - supplierAmount) * 100) / 100);
  const { raw, ...fareSnapshot } = fare;

  // Group fare (Zamra's blocked seats): take the seats before saving the booking, in one
  // conditional update, so two checkouts can't both get the last seats (lib/group-fares.ts).
  const groupFare = supplier === "MANUAL" && (raw as Record<string, unknown> | undefined)?.groupFare === true;
  // Sheet group fares are booked on request (lib/group-requests.ts): no online booking or payment.
  if (groupFare && (raw as Record<string, unknown>).source === "GROUP_SHEET") {
    return fail(409, "GROUP_FARE_REQUEST_ONLY", "This group fare is booked on request. Please use REQUEST FOR BOOKING or contact us on WhatsApp.");
  }
  const bookingId = crypto.randomUUID();
  let groupHold: { holdId: string; expiresAt: string } | null = null;
  if (groupFare) {
    const seats = pax.adults + pax.children;
    const held = await reserveGroupSeats(db, { tenantId, fareId: body.fareId, bookingId, seats });
    if (!held.ok) {
      const left = held.seatsLeft ?? 0;
      return fail(409, "GROUP_FARE_SOLD_OUT", left > 0 && left < seats
        ? `Only ${left} seat${left === 1 ? "" : "s"} left on this group fare. Please choose fewer travellers.`
        : "This group fare is sold out or no longer on sale.", { seatsLeft: left });
    }
    groupHold = { holdId: held.holdId, expiresAt: held.expiresAt };
  }

  let booking: typeof bookings.$inferSelect | undefined;
  try {
    [booking] = await db.insert(bookings).values({
      id:            bookingId,
      tenantId,
      userId:        ctx.customerId,
      ...(agent ? { agentId: agent.agentId } : {}),
      channel:       agent ? "B2B_PORTAL" : "B2C_WEB",
      status:        "PAYMENT_PENDING",
      tripType:      journey ? body.tripType : "ONEWAY",
      cabinClass:    (["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"].includes(fare.cabinClass) ? fare.cabinClass : "ECONOMY") as "ECONOMY",
      origin:        fare.origin,
      destination:   fare.destination,
      departureDate: new Date(body.departureDate),
      flightData: {
        id: body.fareId,
        ...(body.searchId ? { searchId: body.searchId } : {}),
        ...ctx.leadAgentTag,
        ...(agent && agentQuote ? { agentPricing: {
          agentUserId: agent.userId, companyPrice: companyFareAmount, net: agentQuote.net,
          selling: agentQuote.selling, shares: agentQuote.shares,
        } } : {}),
        // Flight details for the e-ticket and Admin.
        airline: fare.airline, airlineName: fare.airlineName, flightNumber: fare.flightNumber,
        origin: fare.origin, destination: fare.destination,
        departureTime: fare.departureTime, arrivalTime: fare.arrivalTime, cabinClass: fare.cabinClass,
        isRefundable: legs.every((f) => f.isRefundable), baggage: fare.baggage,
        ...(akbarPricing ? { akbarBooking: akbarPricing } : {}),
        offline: {
          supplier,
          ticketing: "AWAITING_PAYMENT",
          fare: fareSnapshot,
          sourceRef: raw,
          // Each leg is ticketed by staff on Akbar with its own TUI / Index.
          ...(journey ? { legs: legs.map(({ raw: legRef, ...leg }) => ({ ...leg, sourceRef: legRef })) } : {}),
          ...(baggage.request ? { baggageRequest: baggage.request } : {}),
          ...(groupHold ? { groupFare: { manualFareId: body.fareId, title: (raw as Record<string, unknown>).title ?? null, seats: pax.adults + pax.children, holdId: groupHold.holdId, holdExpiresAt: groupHold.expiresAt } } : {}),
          ...(body.gstInfo ? { gstInfo: body.gstInfo } : {}),
          ...(body.emergencyContact ? { emergencyContact: body.emergencyContact } : {}),
          pax: body.passengers.map((p) => ({
            type: p.type, firstName: p.firstName.trim(), lastName: p.lastName.trim(),
            ...(p.passportIssueDate ? { passportIssueDate: p.passportIssueDate } : {}),
            ...(p.panNumber ? { panNumber: p.panNumber.toUpperCase() } : {}),
            ...(p.documentId ? { documentId: p.documentId } : {}),
          })),
        },
      },
      ...(body.gstInfo ? { gstNumber: body.gstInfo.gstNumber.toUpperCase() } : {}),
      adultCount:   pax.adults,
      childCount:   pax.children,
      infantCount:  pax.infants,
      baseFare:     String(supplierAmount),
      taxes:        "0",
      markup:       String(markupAmount),
      totalAmount:  String(supplierAmount + markupAmount),
      currency:     body.currency,
      supplier,
      contactEmail: body.contactEmail,
      contactPhone: body.contactPhone,
      ...(body.whatsappOptIn ? { whatsappPhone: body.contactPhone } : {}),
    }).returning();
    (c as any).set("exchangeBookingId", booking?.id);
    await db.insert(bookingPassengers).values(body.passengers.map((p) => ({
      bookingId:       booking!.id,
      passengerType:   p.type,
      firstName:       p.firstName,
      lastName:        p.lastName,
      dob:             p.dob ? new Date(p.dob) : null,
      gender:          p.gender ?? null,
      nationality:     p.nationality ?? null,
      passportNumber:  p.passportNumber ?? null,
      passportExpiry:  p.passportExpiry ? new Date(p.passportExpiry) : null,
      passportCountry: p.passportCountry ?? p.nationality ?? null,
    })));
  } catch (err: unknown) {
    console.error("[book-save]", JSON.stringify({ requestId, supplier, error: err instanceof Error ? err.message : String(err) }));
    // The booking wasn't saved: give its group fare seats back now (not only at expiry).
    if (groupHold) await releaseUnsavedHold(db, tenantId, bookingId).catch((e) => console.error("[book-save] group seats not released", e));
    return c.json({ errorCode: "BOOKING_SAVE_FAILED", requestId }, 500);
  }

  if (baggage.request) {
    c.executionCtx.waitUntil(logBookingEvent(c.env, booking!.id, "BOOK", "warn", baggageRequestSummary(baggage.request), { baggageRequest: baggage.request })
      .catch((err) => console.error("[baggage-request] log", err)));
  }

  const now = Math.floor(Date.now() / 1000);
  const checkoutToken = await signToken({ sub: booking!.id, tenantId, iat: now, exp: now + 20 * 60 }, c.env.JWT_SECRET);
  return c.json({
    success: true, bookingId: booking!.id, amount: supplierAmount + markupAmount, currency: body.currency,
    ...(baggage.request ? { baggageRequest: { status: baggage.request.status, charged: false } } : {}),
    requiresPayment: true, checkoutToken, requestId,
  }, 201);
}

// Passengers by type, for per-passenger markup.
function paxOf(passengers: { type: string }[]) {
  const n = (t: string) => passengers.filter((p) => p.type === t).length;
  return { adults: n("ADULT"), children: n("CHILD"), infants: n("INFANT") };
}

// First airline code in a TripJack review response (tripInfos[].sI[].fD.aI.code).
function findAirlineCode(value: unknown, depth = 0): string | undefined {
  if (!value || typeof value !== "object" || depth > 8) return undefined;
  const code = (value as any)?.fD?.aI?.code;
  if (typeof code === "string" && code) return code;
  for (const v of Object.values(value as Record<string, unknown>)) {
    const found = findAirlineCode(v, depth + 1);
    if (found) return found;
  }
  return undefined;
}

// Applies the tenant's markup rules to the supplier amount (lib/markup.ts): per passenger, once per
// journey — the same calculation search used for the price the customer saw. If rules can't be
// loaded the supplier amount is used, matching search's fallback.
export async function customerPrice(
  db: Variables["db"], tenantId: string, supplierAmount: number,
  fare: { origin: string; destination: string; supplier: string; airline: string; cabinClass?: string },
  agentId: string | null = null,
  opts: { pax?: { adults: number; children?: number; infants?: number } | null; continuation?: boolean } = {},
): Promise<number> {
  try {
    const { applyMarkup } = await import("../lib/markup.js");
    const { markupRules } = await import("@zamrabooking/db/schema");
    const { rulesFor } = await import("../lib/agent-program.js");
    // Company-wide rules, plus this agency's own rules when an agency books.
    const rules = rulesFor(await db.select().from(markupRules).where(eq(markupRules.tenantId, tenantId)), agentId);
    const priced = applyMarkup({ ...fare, cabinClass: fare.cabinClass ?? "ECONOMY", totalFare: supplierAmount } as any, rules, opts);
    return Math.round(Math.max(priced, supplierAmount) * 100) / 100;
  } catch (err) {
    console.error("[book] markup unavailable; charging supplier amount", err);
    return supplierAmount;
  }
}

// Keeps background work alive after the response when a Worker execution
// context exists (always in production); falls back to a detached promise.
function runInBackground(c: { executionCtx: { waitUntil(p: Promise<unknown>): void } }, work: Promise<unknown>) {
  try { c.executionCtx.waitUntil(work); } catch { void work; }
}
