import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import type { Env, Variables } from "./types.js";
import { resolveTenant } from "./middleware/tenant.js";
import { authMiddleware } from "./middleware/auth.js";
import { rateLimitMiddleware } from "./middleware/ratelimit.js";
import { searchRoutes }        from "./routes/search.js";
import { hotelRoutes }         from "./routes/hotel.js";
import { insuranceRoutes }     from "./routes/insurance.js";
import { aiRoutes }            from "./routes/ai.js";
import { fareRoutes }          from "./routes/fares.js";
import { groupFareRoutes }     from "./routes/group-fares.js";
import { agentPortalRoutes, agentPublicRoutes } from "./routes/agent-portal.js";
import { sweepFareAlerts }     from "./lib/fare-alert-sweep.js";
import { runLeadRules }        from "./lib/crm.js";
import { bookingRoutes }       from "./routes/booking.js";
import { duffelSandboxRoutes } from "./routes/duffel-sandbox.js";
import { bookDirectRoutes }    from "./routes/book.js";
import { integrationRoutes }   from "./routes/integrations.js";
import { agentRoutes }         from "./routes/agents.js";
import { walletRoutes }        from "./routes/wallet.js";
import { authRoutes }          from "./routes/auth.js";
import { adminRoutes }         from "./routes/admin/index.js";
import { webhookRoutes }       from "./routes/webhooks/index.js";
import { TenantRateLimiter }   from "./lib/rate-limiter.js";
import { handleBookingQueue, handleNotifyQueue } from "./queue-consumer.js";
import { paymentRoutes }       from "./routes/payments.js";
import { eticketRoutes }       from "./routes/eticket.js";
import { refreshAutoRates } from "./lib/fx.js";
import { staffPasswordRoutes } from "./routes/admin/users.js";
import { sessionRoutes }       from "./routes/session.js";
import { checkoutRoutes }      from "./routes/checkout.js";
import { whatsappRoutes }      from "./routes/whatsapp.js";
import { partnerRoutes }       from "./routes/partner.js";
import { profileRoutes }       from "./routes/profile.js";
import { recentSearchRoutes }  from "./routes/recent-searches.js";
import { fareBaggageRoutes }   from "./routes/fare-baggage.js";
import { customerWalletRoutes } from "./routes/customer-wallet.js";
import { customerTripRoutes, guestTripRoutes } from "./routes/trips.js";
import { customerAccountRoutes, customerSupportRoutes, createGuestSupportRequest } from "./routes/customer-account.js";
import { syncAllManualFareSheets } from "./lib/flight-sources.js";
import { syncAllGroupSheets } from "./lib/group-sheet.js";
import { writeAllAkbarSpecialSheets } from "./lib/akbar-special-sheet.js";
import { releaseGroupSeats } from "./lib/group-fares.js";
import { runAkbarAutoChecks } from "./lib/akbar-auto-check.js";
import { runWhatsAppReminders } from "./lib/whatsapp-automation.js";
import { createDb } from "@zamrabooking/db";
import { analyticsRoutes, trackBooking, trackSearch } from "./routes/analytics.js";
import { visaRoutes } from "./routes/visa.js";
import { b2fRoutes } from "./routes/b2f.js";
import { runB2fAutomation } from "./lib/b2f.js";
import { purgeAnalytics } from "./lib/search-analytics.js";
import { purgeFareHistory } from "./lib/fare-history.js";

// wrangler.toml [triggers] crons.
const SHEET_SYNC_CRON = "41 * * * *";
// With the hourly run above: the group fares sheet is read every 15 minutes (:11, :26, :41, :56).
const GROUP_SHEET_CRON = "11,26,56 * * * *";

export { TenantRateLimiter };

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use("*", logger());
// ZAMRA B2F poster images are shown on b2f.zamrabooking.com and shared, so they may be loaded cross-origin.
const defaultSecureHeaders = secureHeaders();
const publicImageHeaders = secureHeaders({ crossOriginResourcePolicy: "cross-origin" });
app.use("*", (c, next) => (c.req.path.startsWith("/api/b2f/public/posters/") ? publicImageHeaders(c, next) : defaultSecureHeaders(c, next)));
app.use("*", cors({origin:(origin)=>origin,credentials:true,allowMethods:["GET","POST","PUT","PATCH","DELETE","OPTIONS"],allowHeaders:["Content-Type","Authorization","X-Tenant-ID","X-API-Key","x-tenant-slug","X-Session-ID","X-Channel","X-ZAMRA-INTEGRATION-KEY","X-Checkout-Token","X-Trip-Token","X-FP-Agent"],exposeHeaders:["Content-Disposition","X-Search-Event-Id"]}));
app.get("/health",(c)=>c.json({status:"ok",env:c.env.ENVIRONMENT,worker:"zamra-api",timestamp:new Date().toISOString()}));
app.use("*", resolveTenant);
app.use("/api/*", rateLimitMiddleware);
// Customer search tracking (Admin → Analytics; off until switched on). Runs around the search and
// booking routes without changing them: routes/analytics.ts.
app.use("/api/search", trackSearch);
app.use("/api/book",   trackBooking);

// ── Public routes (no auth) ────────────────────────────────────
app.route("/api/auth",           authRoutes);
app.route("/api/auth/staff",     staffPasswordRoutes);   // admin staff: forgot / set password (public)
app.route("/webhooks",           webhookRoutes);
app.route("/api/search",         searchRoutes);
app.route("/api/hotels",         hotelRoutes);
app.route("/api/insurance",      insuranceRoutes);
app.route("/api/ai",             aiRoutes);
app.route("/api/fares",          fareRoutes);
app.route("/api/group-fares",    groupFareRoutes);
app.route("/api/fare-baggage",   fareBaggageRoutes);   // Akbar baggage from free SSR (off by default)
app.route("/api/agent-public",   agentPublicRoutes);
app.route("/api/duffel-sandbox", duffelSandboxRoutes);
app.route("/api/book",           bookDirectRoutes);
app.route("/api/analytics",      analyticsRoutes);
app.route("/api/visa",           visaRoutes);
// ZAMRA B2F (docs/b2f.md): public + freelancer routes; the freelancer token (scope "b2f") is checked inside.
app.route("/api/b2f",            b2fRoutes as never);   // public: price list, apply with documents, status (docs/visa.md)
app.route("/api/integrations",   integrationRoutes);
app.route("/api/partner/v1",    partnerRoutes);
// Guest "find my booking" — authorised by a short-lived signed trip token.
app.route("/api/trips",          guestTripRoutes);
app.post("/api/trips/support",   createGuestSupportRequest);

// Checkout token verification — validated by the signed JWT token itself
app.route("/api/checkout",       checkoutRoutes);

// ── Authenticated routes ───────────────────────────────────────
app.use("/api/bookings/*", authMiddleware);
// The checkout configuration (which payment methods are on) is public: the booking
// page needs it before the customer has a checkout token or an account.
app.use("/api/payments/*", (c, next) =>
  c.req.method === "GET" && c.req.path === "/api/payments/config" ? next() : authMiddleware(c, next));
app.use("/api/eticket/*",  authMiddleware);
app.use("/api/agents/*",   authMiddleware);
app.use("/api/agent/*",    authMiddleware);
app.use("/api/wallet/*",   authMiddleware);
app.use("/api/session/*",  authMiddleware);
// Admin service-token bypass: if ADMIN_SERVICE_TOKEN is set and matches the
// Authorization header, skip JWT verification and grant SUPER_ADMIN access.
app.use("/api/admin/*", async (c, next) => {
  const serviceToken = c.env.ADMIN_SERVICE_TOKEN;
  if (serviceToken) {
    const auth = c.req.header("Authorization") ?? "";
    if (auth === `Bearer ${serviceToken}`) {
      c.set("userRole", "SUPER_ADMIN");
      return next();
    }
  }
  return authMiddleware(c, next);
});
app.use("/api/profile/*", authMiddleware);
app.use("/api/whatsapp/*", authMiddleware);

app.route("/api/session",  sessionRoutes);
app.route("/api/bookings", bookingRoutes);
app.route("/api/payments", paymentRoutes);
app.route("/api/eticket",  eticketRoutes);
app.route("/api/agents",   agentRoutes);
app.route("/api/agent/trips", customerTripRoutes);   // agency portal: same trip routes, agency-scoped
app.route("/api/agent",    agentPortalRoutes);
app.route("/api/wallet",   walletRoutes);
app.route("/api/whatsapp", whatsappRoutes);
app.route("/api/admin",    adminRoutes);
app.route("/api/profile/wallet", customerWalletRoutes);
app.route("/api/profile/trips",   customerTripRoutes);
app.route("/api/profile/account", customerAccountRoutes);
app.route("/api/profile/support", customerSupportRoutes);
app.route("/api/profile/recent-searches", recentSearchRoutes);
app.route("/api/profile",  profileRoutes);

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  const status = "status" in err ? (err as { status: number }).status : 500;

  // Sanitize SupplierError: expose only the human-readable body, not the supplier name or HTTP code
  if ((err as any).name === "SupplierError") {
    const body: string = (err as any).body ?? "Something went wrong — please try again";
    const isExpired = /(?:fare|price|booking session)\s+(?:has\s+|is\s+)?expired|fare\s+(?:is\s+)?no longer available|sold[ -]?out/i.test(body);
    return c.json(
      { error: body, errorCode: isExpired ? "FARE_EXPIRED" : "SUPPLIER_ERROR" },
      (status >= 400 && status < 600 ? status : 502) as 400 | 422 | 500 | 502,
    );
  }

  return c.json({ error: err.message ?? "Internal server error" }, status as 400 | 500);
});

export default {
  fetch: app.fetch.bind(app),
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    if (batch.queue === "zamra-bookings") {
      await handleBookingQueue(batch as MessageBatch<never>, env);
    } else if (batch.queue === "zamra-notifications") {
      await handleNotifyQueue(batch as MessageBatch<never>, env);
    }
  },
  // Cron (wrangler.toml [triggers]): hourly Google Sheet sync of manual fares (group fares sheet every 15 minutes);
  // every 4 hours, re-check routes with fare alerts and refresh exchange rates.
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // AKBAR SPLR FARES sheet (view-only, docs/akbar-special-sheet.md): every 15 minutes with the group sheet.
    const akbarSheet = () => ctx.waitUntil(writeAllAkbarSpecialSheets(env, createDb(env.DB))
      .then((r) => console.info("[akbar-special-sheet] write", JSON.stringify(r)))
      .catch((err) => console.error("[akbar-special-sheet] write", err)));
    if (event.cron === GROUP_SHEET_CRON) {
      ctx.waitUntil(syncAllGroupSheets(env, createDb(env.DB))
        .then((r) => console.info("[group-sheet] sync", JSON.stringify(r)))
        .catch((err) => console.error("[group-sheet] sync", err)));
      akbarSheet();
      return;
    }
    if (event.cron === SHEET_SYNC_CRON) {
      ctx.waitUntil(syncAllManualFareSheets(env, createDb(env.DB))
        .then((r) => console.info("[manual-fares] sheet sync", JSON.stringify(Object.fromEntries(Object.entries(r).map(([t, s]) => [t, { ok: s.ok, imported: s.imported, skipped: s.skipped }])))))
        .catch((err) => console.error("[manual-fares] sheet sync", err)));
      // Group fares sheet: flight check (fills in red / flags typed differences) and import as group fares.
      ctx.waitUntil(syncAllGroupSheets(env, createDb(env.DB))
        .then((r) => console.info("[group-sheet] sync", JSON.stringify(r)))
        .catch((err) => console.error("[group-sheet] sync", err)));
      akbarSheet();
      // Group fares: seats of unpaid checkouts past their hold, and of cancelled bookings, go back on sale.
      ctx.waitUntil(releaseGroupSeats(createDb(env.DB))
        .then((r) => console.info("[group-fares] seats released", JSON.stringify(r)))
        .catch((err) => console.error("[group-fares] seat release", err)));
      // WhatsApp trip reminders (departure tomorrow) and unfinished-booking reminders (opted-in only).
      ctx.waitUntil(runWhatsAppReminders(env, createDb(env.DB))
        .then((r) => console.info("[whatsapp-reminders]", JSON.stringify(r)))
        .catch((err) => console.error("[whatsapp-reminders]", err)));
      // Customers & leads: customer numbers, lead rules A/B/D/E (docs/crm.md). Only the CRM tables are written.
      ctx.waitUntil(runLeadRules(env, createDb(env.DB) as never)
        .then((r) => console.info("[crm] lead rules", JSON.stringify(r)))
        .catch((err) => console.error("[crm] lead rules", err)));
      // ZAMRA B2F: class / assignment / quote / follow-up reminders and the Monday performance report.
      ctx.waitUntil(runB2fAutomation(env, createDb(env.DB))
        .then((r) => console.info("[b2f] automation", JSON.stringify(r)))
        .catch((err) => console.error("[b2f] automation", err)));
      // Akbar bookings paid on Akbar but still without a PNR or ticket numbers: read-only status check.
      ctx.waitUntil(runAkbarAutoChecks(env, createDb(env.DB))
        .then((r) => console.info("[akbar-auto-check]", JSON.stringify(r)))
        .catch((err) => console.error("[akbar-auto-check]", err)));
      return;
    }
    // Search analytics older than 13 months (only the two analytics tables).
    ctx.waitUntil(purgeAnalytics(createDb(env.DB)).then((r) => console.info("[search-analytics] purged", JSON.stringify(r))).catch((err) => console.error("[search-analytics] purge", err)));
    // Fare history rows 30 days after their travel date (only the fare_history table).
    ctx.waitUntil(purgeFareHistory(createDb(env.DB)).then((r) => console.info("[fare-history] purged", JSON.stringify(r))).catch((err) => console.error("[fare-history] purge", err)));
    ctx.waitUntil(sweepFareAlerts(env).then((r) => console.info("[fare-alert-sweep]", r)).catch((err) => console.error("[fare-alert-sweep]", err)));
    // Automatic exchange rates (INR ↔ GCC currencies, USD) for prices and AED payments.
    ctx.waitUntil(refreshAutoRates(env).then((r) => console.info("[fx] auto rates", r.ok ? r.rates.source : r.error)).catch((err) => console.error("[fx]", err)));
  },
};
