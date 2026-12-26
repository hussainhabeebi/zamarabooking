import { freezeBookingPrice } from "./lib/booking-price-lock.js";
// CF Queue consumer — processes BOOKING_QUEUE and NOTIFY_QUEUE messages
// Handles: INITIATE_PAYMENT, PAYMENT_CAPTURED, NOTIFY_BOOKING_CONFIRMATION

import { emailBookingFailed } from "./lib/transactional-emails.js";
import type { Env } from "./types.js";
import { createDb } from "@zamrabooking/db";
import {
  bookings, bookingPassengers, payments, walletAccounts, walletTransactions,
  tenants, tenantSupplierConfigs,
} from "@zamrabooking/db/schema";
import { eq, and, sql } from "drizzle-orm";
import { getBookableAdapter, TripjackClient } from "@zamrabooking/suppliers";
import { normalizeBookingResponse } from "./lib/booking-response.js";
import { resolveFlightSuppliers } from "./routes/search.js";
import {
  acquireBookingLock, errorDetail, explainMissingPnr, isTestBooking, logBookingEvent, recordBookingError, recordQueueReceipt, releaseBookingLock,
} from "./lib/booking-recovery.js";
import { getPhonePeToken, phonePeConfigForTenant, refundPhonePeOrder } from "./lib/phonepe.js";
import { createRazorpayOrder, createNomodCheckout, createRefundRazorpay, RAZORPAY_ENABLED, refundNomodCharge, resolveNomodApiKey } from "./lib/payment-gateway.js";
import { creditBookingBonus, creditWallet } from "./lib/customer-wallet.js";
import { rewardReferral } from "./lib/referral.js";
import { agentWallet, creditAgentWallet, settleAgentBooking } from "./lib/agent-program.js";
import { collectExchanges, persistExchanges } from "./lib/api-exchanges.js";
import { renderETicketHtml, storeETicket } from "./lib/eticket.js";
import { bytesToBase64, eticketDocument, eticketFileName, renderETicketPdf } from "./lib/eticket-pdf.js";
import { renderItineraryHtml } from "./lib/itinerary.js";
import { parseBookingDetails } from "./lib/trips.js";
import { buildBookingConfirmationMessage } from "./lib/notify.js";
import { emailLayout, getEmailSettings, sendMail } from "./lib/email.js";
import { emailShell, escapeHtml, money, notifyCustomer, sendCustomerWhatsApp, WEB_URL } from "./lib/customer-notify.js";
import { getManualSettings, isOfflineSupplier, takeManualSeats } from "./lib/flight-sources.js";
import { sendGroupBookingAlert, sendPaymentReceived, sendTicketIssued } from "./lib/whatsapp-automation.js";
import { sendPurchaseConversion } from "./lib/ads-tracking.js";
import { confirmGroupSeats } from "./lib/group-fares.js";
import { bookOnAkbar } from "./lib/akbar-booking-runner.js";
import { baggageRequestSummary } from "./lib/baggage-request.js";

// ── Message type discriminated union ─────────────────────────────

interface InitiatePaymentMsg {
  type:      "INITIATE_PAYMENT";
  bookingId: string;
  tenantId:  string;
  method:    "GATEWAY" | "WALLET";
  agentId?:  string;
}

export interface PaymentCapturedMsg {
  type:             "PAYMENT_CAPTURED";
  gatewayPaymentId: string;
  orderId:          string;
  amount:           number;
}

interface NotifyBookingMsg {
  type:       "NOTIFY_BOOKING_CONFIRMATION";
  bookingId:  string;
  tenantId:   string;
  eticketKey: string;
  // Ticket numbers arrived after the confirmation (Akbar): email the updated e-ticket once, no WhatsApp.
  update?:    "TICKET_NUMBERS";
}

interface NotifyOtpMsg {
  type:     "NOTIFY_OTP";
  phone:    string;
  otp:      string;
  tenantId: string;
}

type BookingQueueMsg   = InitiatePaymentMsg | PaymentCapturedMsg;

// What the customer actually paid: the fare total plus any gateway convenience fee
// (bookings.convenience_fee, kept out of totalAmount so supplier and refund maths stay on the fare).
const paidTotal = (b: { totalAmount: string; convenienceFee?: string | null }) => Number(b.totalAmount) + Number(b.convenienceFee ?? 0);
type NotifyQueueMsg    = NotifyBookingMsg | NotifyOtpMsg;

// ── Booking Queue consumer ────────────────────────────────────────

// Same D1 database as the HTTP API (tenant middleware).
function queueDb(env: Env) {
  return createDb(env.DB);
}

// Matches max_retries = 3 on the zamra-bookings consumer (1 try + 3 retries).
const BOOKING_MAX_ATTEMPTS = 4;

export async function handleBookingQueue(
  batch: MessageBatch<BookingQueueMsg>,
  env: Env,
): Promise<void> {
  const db = queueDb(env);

  for (const msg of batch.messages) {
    try {
      const data = msg.body;

      if (data.type === "INITIATE_PAYMENT") {
        await handleInitiatePayment(db, env, data);
      } else if (data.type === "PAYMENT_CAPTURED") {
        await recordQueueReceipt(env, data.orderId, msg.attempts);
        try {
          await handlePaymentCaptured(db, env, data, msg.attempts, msg.attempts >= BOOKING_MAX_ATTEMPTS);
        } catch (err) {
          await recordQueueReceipt(env, data.orderId, msg.attempts, err);
          throw err;
        }
      }

      msg.ack();
    } catch (err) {
      console.error(`[BookingQueue] Failed to process msg ${msg.id}:`, err);
      msg.retry();
    }
  }
}

// ── INITIATE_PAYMENT ─────────────────────────────────────────────

async function handleInitiatePayment(
  db: ReturnType<typeof createDb>,
  env: Env,
  data: InitiatePaymentMsg,
): Promise<void> {
  const [booking] = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.id, data.bookingId), eq(bookings.tenantId, data.tenantId)))
    .limit(1);

  if (!booking) {
    throw new Error(`Booking ${data.bookingId} not found`);
  }

  if (booking.status !== "HELD") {
    console.warn(`Booking ${data.bookingId} is ${booking.status}, skipping payment initiation`);
    return;
  }

  await freezeBookingPrice(db, data.tenantId, booking);
  const total   = Number(booking.totalAmount);
  const currency = booking.currency;

  if (data.method === "WALLET" && data.agentId) {
    // Deduct from agent wallet
    const [wallet] = await db
      .select()
      .from(walletAccounts)
      .where(eq(walletAccounts.agentId, data.agentId))
      .limit(1);

    if (!wallet) throw new Error("Wallet not found for agent");

    const available = Number(wallet.balance) + Number(wallet.creditLimit ?? 0);
    if (available < total) {
      await db.update(bookings)
        .set({ status: "PAYMENT_FAILED", updatedAt: new Date() })
        .where(eq(bookings.id, data.bookingId));
      throw new Error("Insufficient wallet balance");
    }

    // Deduct wallet and record transaction
    await db.update(walletAccounts)
      .set({ balance: String(Number(wallet.balance) - total), updatedAt: new Date() })
      .where(eq(walletAccounts.id, wallet.id));

    await db.insert(walletTransactions).values({
      walletAccountId: wallet.id,
      type:            "BOOKING_DEBIT",
      amount:          String(total),
      balanceBefore:   String(wallet.balance),
      balanceAfter:    String(Number(wallet.balance) - total),
      bookingId:       data.bookingId,
      note:            `Payment for booking ${data.bookingId}`,
      performedById:   data.agentId,
    });

    // Insert a WALLET payment record and mark booking PAYMENT_PENDING (confirm below)
    await db.insert(payments).values({
      bookingId:       data.bookingId,
      gateway:         "WALLET",
      amount:          String(total),
      currency:        currency,
      status:          "SUCCESS",
      gatewayPaymentId: `wallet_${data.bookingId}`,
    });

    await db.update(bookings)
      .set({ status: "PAYMENT_PENDING", updatedAt: new Date() })
      .where(eq(bookings.id, data.bookingId));

    // Trigger booking confirmation immediately for wallet payments
    await env.BOOKING_QUEUE.send({
      type:             "PAYMENT_CAPTURED",
      gatewayPaymentId: `wallet_${data.bookingId}`,
      orderId:          `wallet_${data.bookingId}`,
      amount:           total,
    });

    return;
  }

  // Gateway payment — get tenant payment config
  const [tenant] = await db
    .select({
      paymentConfig: tenants.paymentConfig,
      slug:          tenants.slug,
    })
    .from(tenants)
    .where(eq(tenants.id, data.tenantId))
    .limit(1);

  if (!tenant) throw new Error(`Tenant ${data.tenantId} not found`);

  const paymentConfig = tenant.paymentConfig as {
    razorpay?: { keyId: string; keySecret: string };
    nomod?:    { apiKey: string; apiSecret: string };
  } | null;

  // Fall back to platform-level credentials if tenant hasn't set own
  const useRazorpay = RAZORPAY_ENABLED && currency === "INR";
  let gatewayResult;

  if (useRazorpay) {
    const keyId     = paymentConfig?.razorpay?.keyId     ?? env.RAZORPAY_KEY_ID;
    const keySecret = paymentConfig?.razorpay?.keySecret ?? env.RAZORPAY_KEY_SECRET;

    gatewayResult = await createRazorpayOrder(
      { keyId, keySecret },
      {
        amount:   total,
        currency: "INR",
        receipt:  `bk_${data.bookingId.slice(0, 20)}`,
        notes:    { bookingId: data.bookingId, tenantId: data.tenantId },
      },
    );
  } else {
    const apiKey    = paymentConfig?.nomod?.apiKey    ?? env.NOMOD_API_KEY;
    const apiSecret = paymentConfig?.nomod?.apiSecret ?? env.NOMOD_API_SECRET;

    gatewayResult = await createNomodCheckout(
      { apiKey, apiSecret },
      {
        amount:      total,
        currency:    currency,
        reference:   data.bookingId,
        redirectUrl: `https://${tenant.slug}.zamrabooking.com/booking/${data.bookingId}/confirm`,
        description: `Flight booking ${data.bookingId}`,
      },
    );
  }

  // Store payment record
  await db.insert(payments).values({
    bookingId:      data.bookingId,
    gateway:        gatewayResult.gateway,
    gatewayOrderId: gatewayResult.orderId,
    amount:         String(total),
    currency:       currency,
    status:         "PENDING",
  });

  // Update booking to PAYMENT_PENDING
  await db.update(bookings)
    .set({ status: "PAYMENT_PENDING", updatedAt: new Date() })
    .where(eq(bookings.id, data.bookingId));

  // Store payment URL in KV for frontend to poll (60 min TTL)
  await env.SESSIONS_KV.put(
    `pay_url:${data.bookingId}`,
    JSON.stringify(gatewayResult),
    { expirationTtl: 3600 },
  );
}

// ── AUTO-REFUND ───────────────────────────────────────────────────

// Refund a customer wallet payment. The payment row is flipped SUCCESS → REFUNDED
// atomically first, so a retried queue message can't refund twice. Agent wallet
// payments (no customer debit on record) are left unchanged.
async function refundCustomerWalletPayment(db: ReturnType<typeof createDb>, bookingId: string): Promise<void> {
  const [debit] = await db
    .select({ walletAccountId: walletTransactions.walletAccountId, amount: walletTransactions.amount })
    .from(walletTransactions)
    .innerJoin(walletAccounts, eq(walletAccounts.id, walletTransactions.walletAccountId))
    .where(and(
      eq(walletTransactions.bookingId, bookingId),
      eq(walletTransactions.type, "BOOKING_DEBIT"),
      sql`${walletAccounts.userId} IS NOT NULL`,
    ))
    .limit(1);
  if (!debit) return;

  const [claimed] = await db.update(payments)
    .set({ status: "REFUNDED", refundCompletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(payments.bookingId, bookingId), eq(payments.gateway, "WALLET"), eq(payments.status, "SUCCESS")))
    .returning({ id: payments.id });
  if (!claimed) return;

  try {
    await creditWallet(db, debit.walletAccountId, Number(debit.amount), "REFUND_CREDIT", {
      bookingId, note: `Refund: booking ${bookingId.slice(0, 8)} could not be ticketed`,
    });
    console.info(`[autoRefund] wallet refund issued for booking ${bookingId}`);
  } catch (err) {
    console.error(`[autoRefund] wallet refund failed for booking ${bookingId}:`, err);
  }
}

// Refunds a failed agency booking to the agency wallet, once (claims the payment first).
async function refundAgentWalletPayment(db: ReturnType<typeof createDb>, bookingId: string): Promise<void> {
  const [claimed] = await db.update(payments)
    .set({ status: "REFUNDED", refundCompletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(payments.bookingId, bookingId), eq(payments.gateway, "WALLET"), eq(payments.status, "SUCCESS"), sql`${payments.gatewayPaymentId} LIKE 'agentwallet_%'`))
    .returning({ amount: payments.amount });
  if (!claimed) return;
  const [bk] = await db.select({ agentId: bookings.agentId, tenantId: bookings.tenantId }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (!bk?.agentId) return;
  try {
    const wallet = await agentWallet(db, bk.tenantId, bk.agentId);
    if (wallet) await creditAgentWallet(db, wallet.id, Number(claimed.amount), "REFUND_CREDIT", {
      bookingId, note: `Refund: booking ${bookingId.slice(0, 8)} could not be ticketed`,
    });
    console.info(`[autoRefund] agency wallet refund issued for booking ${bookingId}`);
  } catch (err) {
    console.error(`[autoRefund] agency wallet refund failed for booking ${bookingId}:`, err);
  }
}

async function triggerAutoRefund(
  db: ReturnType<typeof createDb>,
  env: Env,
  bookingId: string,
  gatewayPaymentId: string,
  amount: number,
): Promise<void> {
  // Agency wallet payments (agent portal) go back to the agency wallet.
  if (gatewayPaymentId.startsWith("agentwallet_")) {
    await refundAgentWalletPayment(db, bookingId);
    return;
  }
  // Customer wallet payments go back to the customer's wallet.
  if (gatewayPaymentId.startsWith("wallet_")) {
    await refundCustomerWalletPayment(db, bookingId);
    return;
  }

  const [payment] = await db
    .select({ id: payments.id, gateway: payments.gateway, gatewayOrderId: payments.gatewayOrderId, amount: payments.amount, currency: payments.currency })
    .from(payments)
    // The captured attempt (a booking can also have failed / abandoned attempts).
    .where(and(eq(payments.bookingId, bookingId), eq(payments.status, "SUCCESS")))
    .limit(1);

  if (!payment) {
    console.warn(`[autoRefund] No payment record for booking ${bookingId}`);
    return;
  }

  try {
    if (payment.gateway === "RAZORPAY") {
      const keyId     = env.RAZORPAY_KEY_ID;
      const keySecret = env.RAZORPAY_KEY_SECRET;
      if (!keyId || !keySecret) {
        console.error("[autoRefund] Razorpay credentials not configured");
        return;
      }
      const { refundId } = await createRefundRazorpay(
        { keyId, keySecret },
        { paymentId: gatewayPaymentId, amount, notes: { bookingId, reason: "booking_failed" } },
      );
      await db.update(payments).set({
        status:    "REFUNDED",
        updatedAt: new Date(),
      }).where(eq(payments.bookingId, bookingId));
      console.info(`[autoRefund] Razorpay refund ${refundId} issued for booking ${bookingId}`);
    } else if (payment.gateway === "NOMOD") {
      const [bk] = await db.select({ tenantId: bookings.tenantId }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
      const apiKey = bk ? await resolveNomodApiKey(env, bk.tenantId) : env.NOMOD_API_KEY;
      if (!apiKey) {
        console.error("[autoRefund] Nomod API key not configured; refund manually from the Nomod dashboard");
        return;
      }
      // Refund the full charge in the currency it was taken in (may be AED).
      const chargeAmount = Number(payment.amount);
      const outcome = await refundNomodCharge(apiKey, gatewayPaymentId, chargeAmount, "Booking could not be ticketed");
      if (!outcome.ok) {
        console.error(`[autoRefund] Nomod refund for booking ${bookingId} not confirmed: ${outcome.error}`);
        return;
      }
      await db.update(payments).set({
        status:           "REFUNDED",
        refundedAmount:   chargeAmount.toFixed(2),
        refundGatewayRef: `nomod:${outcome.refundId}`,
        refundCompletedAt: new Date(),
        updatedAt:        new Date(),
      }).where(eq(payments.bookingId, bookingId));
      console.info(`[autoRefund] Nomod refund ${outcome.refundId} issued for booking ${bookingId}`);
    } else if (payment.gateway === "PHONEPE" && payment.gatewayOrderId) {
      const [bk] = await db.select({ tenantId: bookings.tenantId }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
      const { config } = bk ? await phonePeConfigForTenant(env, bk.tenantId) : { config: null };
      if (!config) {
        console.error("[autoRefund] PhonePe credentials not configured; refund manually from the PhonePe dashboard");
        return;
      }
      const chargeAmount = Number(payment.amount);
      const token = await getPhonePeToken(config, env.TENANT_CACHE_KV);
      // Stable refund id: a retried queue message asks PhonePe for the same refund, not a second one.
      const merchantRefundId = `RF${payment.gatewayOrderId}`.slice(0, 63);
      const outcome = await refundPhonePeOrder(config, token, { merchantRefundId, merchantOrderId: payment.gatewayOrderId, amountInr: chargeAmount });
      if (!outcome.ok) {
        console.error(`[autoRefund] PhonePe refund for booking ${bookingId} not confirmed: ${outcome.error}`);
        return;
      }
      await db.update(payments).set({
        status:           "REFUNDED",
        refundedAmount:   chargeAmount.toFixed(2),
        refundGatewayRef: `phonepe:${outcome.refundId}`,
        refundCompletedAt: new Date(),
        updatedAt:        new Date(),
      }).where(eq(payments.id, payment.id));
      console.info(`[autoRefund] PhonePe refund ${outcome.refundId} (${outcome.state}) issued for booking ${bookingId}`);
    }
  } catch (refundErr) {
    // Refund failure must never swallow the original booking failure — log and continue
    console.error(`[autoRefund] Refund attempt failed for booking ${bookingId}:`, refundErr);
  }
}

// ── PAYMENT_CAPTURED ──────────────────────────────────────────────

// Books a paid booking with the supplier. Used by the queue and, directly, by the
// Admin retry and the stalled-booking recovery on the customer's confirmation page.
export async function processPaidBooking(env: Env, data: PaymentCapturedMsg, attempt = 1): Promise<void> {
  const db = queueDb(env);
  await handlePaymentCaptured(db, env, data, attempt, false);
}

async function handlePaymentCaptured(
  db: ReturnType<typeof createDb>,
  env: Env,
  data: PaymentCapturedMsg,
  attempt = 1,
  finalAttempt = false,
): Promise<void> {
  // Find the booking from the payment record
  const [payment] = await db
    .select({ bookingId: payments.bookingId })
    .from(payments)
    .where(eq(payments.gatewayOrderId, data.orderId))
    .limit(1);

  if (!payment) {
    throw new Error(`Payment for order ${data.orderId} not found`);
  }

  const [booking] = await db
    .select()
    .from(bookings)
    .where(eq(bookings.id, payment.bookingId))
    .limit(1);

  if (!booking) throw new Error(`Booking ${payment.bookingId} not found`);

  if (booking.status === "TICKETED" || booking.status === "CONFIRMED") {
    console.warn(`Booking ${booking.id} already confirmed, skipping`);
    return;
  }
  if (booking.status !== "PAYMENT_PENDING" && booking.status !== "HELD") {
    console.warn(`Booking ${booking.id} is ${booking.status}, not booking with the supplier`);
    return;
  }

  // One supplier booking at a time per booking (queue retry + automatic re-send).
  if (!(await acquireBookingLock(env, booking.id))) {
    await logBookingEvent(env, booking.id, "QUEUE", "warn", "Skipped: another run is already booking this seat with the supplier");
    return;
  }
  try {
    await logBookingEvent(env, booking.id, "QUEUE", "info",
      `Payment confirmed — starting ${booking.supplier} booking (attempt ${attempt}${finalAttempt ? ", final" : ""})`,
      { orderId: data.orderId, gatewayPaymentId: data.gatewayPaymentId, amount: data.amount });
    // Meta Conversions API Purchase (only when the visitor accepted ads cookies; once per booking).
    await sendPurchaseConversion(env, booking);
    if (isOfflineSupplier(booking.supplier)) await recordOfflinePayment(db, env, data, booking);
    else {
      // WhatsApp "payment received" before the supplier call (once per booking; never fails the booking).
      await sendPaymentReceived(env, db, booking).catch((err) => console.error(`[wa-payment] booking ${booking.id}:`, err));
      await bookPaidBooking(db, env, data, booking, finalAttempt);
    }
  } catch (err) {
    await recordBookingError(env, booking.id, err, attempt);
    await logBookingEvent(env, booking.id, "QUEUE", "error",
      `Attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`, errorDetail(err));
    throw err;
  } finally {
    await releaseBookingLock(env, booking.id);
  }
}

const OFFLINE_LABEL: Record<string, string> = { POOMAS: "Poomas", AKBAR: "Akbar Travels", MANUAL: "manual" };
// Where staff issue the ticket for each offline supplier.
const ISSUE_ON: Record<string, string> = { POOMAS: " on Poomas", AKBAR: " on Akbar Travels" };

// Poomas / Akbar / manual fares have no supplier call: record the payment, tell the
// customer the ticket is being issued, and ask staff to issue it (Admin → Bookings →
// Issue ticket, which sends the e-ticket).
async function recordOfflinePayment(
  db: ReturnType<typeof createDb>,
  env: Env,
  data: PaymentCapturedMsg,
  booking: typeof bookings.$inferSelect,
): Promise<void> {
  const flightData = (booking.flightData ?? {}) as Record<string, any>;
  const offline = { ...(flightData.offline ?? {}), ticketing: "PENDING", paidAt: new Date().toISOString() };
  await db.update(bookings)
    .set({ status: "CONFIRMED", flightData: { ...flightData, offline }, updatedAt: new Date() })
    .where(eq(bookings.id, booking.id));
  await db.update(payments).set({
    gatewayPaymentId: data.gatewayPaymentId, status: "SUCCESS", updatedAt: new Date(),
  }).where(eq(payments.gatewayOrderId, data.orderId));
  const label = OFFLINE_LABEL[booking.supplier ?? ""] ?? String(booking.supplier);
  await logBookingEvent(env, booking.id, "BOOK", "info",
    `Payment received for a ${label} fare — issue the ticket${ISSUE_ON[booking.supplier ?? ""] ?? ""} and enter the PNR in Admin → Bookings`
      + (offline.baggageRequest ? `. ${baggageRequestSummary(offline.baggageRequest)} — confirm the price with the customer before adding it` : ""),
    { orderId: data.orderId, amount: data.amount, ...(offline.baggageRequest ? { baggageRequest: offline.baggageRequest } : {}) });

  // Never let follow-up steps fail (and re-run) a paid booking.
  if (booking.supplier === "MANUAL" && offline.groupFare) {
    // Group fare: the seats were reserved at checkout; they are now sold (lib/group-fares.ts).
    const outcome = await confirmGroupSeats(db, booking.tenantId, booking.id)
      .catch((err) => { console.error(`[group-seats] booking ${booking.id}:`, err); return "ERROR" as const; });
    if (outcome === "RETAKEN") {
      await logBookingEvent(env, booking.id, "BOOK", "info", "Group fare: paid after the seat hold had expired; the seats were still free and are now sold", {}).catch(() => {});
    } else if (outcome === "OVERSOLD" || outcome === "NO_HOLD" || outcome === "ERROR") {
      await logBookingEvent(env, booking.id, "BOOK", "error",
        outcome === "OVERSOLD"
          ? "Group fare OVERSOLD: paid after the seat hold expired and the seats were sold to someone else. Confirm a seat with the group supplier or refund the customer."
          : "Group fare: the seat hold for this booking could not be confirmed. Check the seats left on the fare in Admin → Manual fares before issuing the ticket.",
        { outcome }).catch(() => {});
    }
    // Staff WhatsApp alert (Admin → Manual fares → "WhatsApp alerts for group bookings"). Never throws.
    try {
      const phones = (await getManualSettings(env, booking.tenantId)).groupAlertPhones ?? [];
      await sendGroupBookingAlert(env, db as never, booking, phones, outcome);
    } catch (err) {
      console.error(`[group-alert] booking ${booking.id}:`, err);
    }
  } else if (booking.supplier === "MANUAL" && typeof flightData.id === "string") {
    await takeManualSeats(db, booking.tenantId, flightData.id, booking.adultCount + booking.childCount)
      .catch((err) => console.error(`[manual-seats] booking ${booking.id}:`, err));
  }
  await creditBookingBonus(db, booking.id).catch((err) => console.error(`[wallet-bonus] booking ${booking.id}:`, err));
  await settleAgentBooking(env, db, booking).catch((err) => console.error(`[agent-settle] booking ${booking.id}:`, err));
  await rewardReferral(env, db, booking).catch((err) => console.error(`[referral] booking ${booking.id}:`, err));

  // Akbar API booking in AUTO mode (off by default; lib/akbar-booking.ts). When Akbar returns
  // the PNR the e-ticket email is queued and the "being issued" / staff messages are skipped.
  // Anything else leaves the booking with staff exactly as before. Never throws: the payment
  // is already recorded and must not be processed again.
  if (booking.supplier === "AKBAR") {
    const r = await bookOnAkbar(env, db, booking.id, { trigger: "AUTO" }).catch(async (err) => {
      await logBookingEvent(env, booking.id, "BOOK", "error", `Akbar API booking crashed: ${err instanceof Error ? err.message : String(err)}`, errorDetail(err)).catch(() => {});
      return null;
    });
    if (r?.outcome === "TICKETED") return;
  }

  const route = `${booking.origin} → ${booking.destination}`;
  const date = booking.departureDate.toISOString().slice(0, 10);
  const flight = [flightData.airlineName, flightData.flightNumber].filter(Boolean).join(" ");
  const tripsLink = `${WEB_URL}/trips`;
  await notifyCustomer(env, db, booking.tenantId, {
    email: booking.contactEmail, phone: booking.contactPhone, category: "booking",
    idempotencyKey: `offline-paid-${booking.id}`,
    bookingId: booking.id, whatsappCategory: "payment",
    whatsappTemplate: { key: "payment_received", bodyParams: [money(paidTotal(booking), booking.currency), route, date, booking.pnr || booking.id.slice(0, 8).toUpperCase()] },
    subject: `Booking received: ${route} on ${date}`,
    html: emailShell("We've received your booking", `<p>Thank you — your payment of <b>${escapeHtml(money(paidTotal(booking), booking.currency))}</b> for ${escapeHtml(route)}${flight ? ` (${escapeHtml(flight)})` : ""} on ${escapeHtml(date)} is confirmed.</p>
<p>Our team is issuing your ticket now. You'll receive the e-ticket with the airline PNR by email shortly.</p>${offline.baggageRequest ? "<p>Your additional baggage request is <b>pending</b>: it is not confirmed or charged yet. We'll contact you with the airline's price before adding it.</p>" : ""}`, { label: "View my trip", href: tripsLink }),
    whatsapp: `✅ *Booking received* — ${route} on ${date}${flight ? ` (${flight})` : ""}\nPayment confirmed. Our team is issuing your ticket; the e-ticket with your PNR will follow shortly.${offline.baggageRequest ? "\nExtra baggage request: pending — not confirmed or charged yet. We'll contact you with the airline's price." : ""}`,
  }).catch((err) => console.error(`[offline-paid] customer message ${booking.id}:`, err));

  // Ops alert: the operations inbox from Admin → Settings → Email, else the tenant's support email.
  try {
    const [tenant] = await db.select({ supportEmail: tenants.supportEmail }).from(tenants).where(eq(tenants.id, booking.tenantId)).limit(1);
    const opsEmail = (await getEmailSettings(env, booking.tenantId)).bccOps || tenant?.supportEmail;
    if (opsEmail) {
      await sendMail(env, db, booking.tenantId, {
        to: opsEmail, category: "admin", idempotencyKey: `offline-ticket-${booking.id}`,
        subject: `Issue ticket: ${route} ${date} (${label} fare, paid)`,
        html: emailLayout({
          title: "A paid booking needs a ticket",
          body: `<p>${escapeHtml(booking.contactEmail ?? "A customer")} paid for a ${escapeHtml(label)} fare. Issue the ticket${ISSUE_ON[booking.supplier ?? ""] ?? ""}, then open the booking in Admin and click <b>Issue ticket</b> to send the e-ticket.</p>`,
          rows: [["Route", route], ["Date", date], ["Flight", flight || "—"], ["Travellers", String(booking.adultCount + booking.childCount + booking.infantCount)],
            ["Amount paid", money(paidTotal(booking), booking.currency)], ["Booking ID", booking.id]],
          cta: { label: "Open in Admin", href: `https://admin.zamrabooking.com/bookings` },
        }),
      });
    }
  } catch (err) {
    console.error(`[offline-paid] ops alert ${booking.id}:`, err);
  }
}

async function bookPaidBooking(
  db: ReturnType<typeof createDb>,
  env: Env,
  data: PaymentCapturedMsg,
  booking: typeof bookings.$inferSelect,
  finalAttempt: boolean,
): Promise<void> {

  // Resolve suppliers exactly like search / checkout: the tenant DB rows plus the
  // Admin-saved TripJack integration (key + toggle) and Worker secrets. Using the
  // DB rows alone left TripJack "not available" here whenever it was configured
  // from Admin or env only, so paid bookings never reached the airline.
  const supplierRows = await db
    .select()
    .from(tenantSupplierConfigs)
    .where(eq(tenantSupplierConfigs.tenantId, booking.tenantId));

  const { platformCredentials, supplierConfigs } = await resolveFlightSuppliers(
    env,
    { supplierConfigs: supplierRows.map((s) => ({
      supplier:    s.supplier,
      isEnabled:   s.isEnabled,
      priority:    s.priority,
      credentials: s.credentials as Record<string, string> | null,
      timeoutMs:   s.timeoutMs,
      maxRetries:  s.maxRetries,
    })) } as unknown as Parameters<typeof resolveFlightSuppliers>[1],
    booking.tenantId,
  );

  // Raw TripJack exchanges (review / book / booking-details) for certification logs.
  const collector = collectExchanges();
  const flightMeta = (booking.flightData ?? {}) as Record<string, unknown>;
  const saveLogs = () => persistExchanges(env, db, booking.tenantId, collector.exchanges.splice(0), {
    bookingId: booking.id, searchId: typeof flightMeta.searchId === "string" ? flightMeta.searchId : null,
  });
  for (const cfg of supplierConfigs) {
    if (cfg.name === "TRIPJACK") cfg.credentials = { ...(cfg.credentials ?? {}), recorder: collector.recorder } as any;
  }
  if (platformCredentials.TRIPJACK) {
    platformCredentials.TRIPJACK = { ...platformCredentials.TRIPJACK, recorder: collector.recorder } as any;
  }

  // Load passengers
  const paxRows = await db
    .select()
    .from(bookingPassengers)
    .where(eq(bookingPassengers.bookingId, booking.id));

  // Before the airline is called, a failure is safe to retry. On the last attempt
  // stop the traveller waiting forever: fail the booking and refund the payment.
  const failBeforeBooking = async (err: unknown) => {
    if (!finalAttempt) throw err;
    console.error(`[booking] ${booking.id} could not reach the supplier after ${BOOKING_MAX_ATTEMPTS} attempts:`, err);
    await logBookingEvent(env, booking.id, "REFUND", "error",
      `Gave up after ${BOOKING_MAX_ATTEMPTS} attempts without reaching the airline — booking failed, payment refund started`, errorDetail(err));
    await db.update(bookings)
      .set({ status: "PAYMENT_FAILED", updatedAt: new Date() })
      .where(eq(bookings.id, booking.id));
    await triggerAutoRefund(db, env, booking.id, data.gatewayPaymentId, Number(booking.totalAmount));
    await emailBookingFailed(env, db, booking.id, data.gatewayPaymentId).catch((e) => console.error("[email] booking failed", e));
    throw err;
  };

  // Call supplier book()
  let adapter: ReturnType<typeof getBookableAdapter>;
  try {
    adapter = getBookableAdapter(booking.supplier as "RIYA" | "TRIPJACK", supplierConfigs, platformCredentials);
  } catch (err) {
    await logBookingEvent(env, booking.id, "SUPPLIER_CONFIG", "error",
      `${booking.supplier} is not configured/enabled for this tenant — check Admin → Integrations and API secrets`, errorDetail(err));
    return failBeforeBooking(err);
  }

  if (!adapter.book) {
    throw new Error(`${booking.supplier} adapter does not implement book()`);
  }

  const flightData = booking.flightData as Record<string, unknown>;

  // TripJack requires a review step before booking to obtain a booking session ID.
  // The review step may have been skipped during reservation creation (partner/checkout
  // flows). If supplierBookingRef is not set, call review now to get the session ID.
  let tripjackHoldId = booking.supplierBookingRef ?? "";
  if (booking.supplier === "TRIPJACK" && !tripjackHoldId) {
    const fareId = (flightData.id as string) ?? booking.supplierSessionId ?? "";
    if (!fareId) return failBeforeBooking(new Error(`TripJack booking ${booking.id}: no fare ID to review`));
    if (!adapter.revalidate) throw new Error("TripJack adapter missing revalidate");
    let reviewed;
    try { reviewed = await adapter.revalidate(fareId); } catch (err) {
      await saveLogs();
      await logBookingEvent(env, booking.id, "REVIEW", "error",
        "TripJack fare review failed — the fare may have expired or changed since search", { fareId, ...errorDetail(err) });
      return failBeforeBooking(err);
    }
    await logBookingEvent(env, booking.id, "REVIEW", "info", `Fare reviewed — TripJack booking ID ${reviewed.bookingId}`, { totalFare: reviewed.totalFare });
    tripjackHoldId = reviewed.bookingId;
    // Persist so retries don't call review again
    await db.update(bookings)
      .set({ supplierBookingRef: tripjackHoldId, updatedAt: new Date() })
      .where(eq(bookings.id, booking.id));
  }

  const paymentAmount = Math.round((Number(booking.totalAmount) - Number(booking.markup ?? 0)) * 100) / 100;
  // Checkout extras saved with the booking (GST, emergency contact, PAN, student /
  // senior ID, passport issue date, meal / baggage SSR) — matched to passengers by name.
  const tjExtras = ((flightData.tripjack ?? {}) as {
    held?: boolean;
    gstInfo?: { gstNumber: string; registeredName: string; email?: string; mobile?: string; address?: string };
    emergencyContact?: { name: string; phone?: string; email?: string };
    pax?: { passengerId?: string; type: string; firstName: string; lastName: string; passportIssueDate?: string; panNumber?: string; documentId?: string; ssr?: any }[];
  });
  const paxExtras = [...(tjExtras.pax ?? [])];
  const extrasFor = (p: { id?:string; passengerType: string; firstName: string; lastName: string }) => {
    const i = paxExtras.findIndex((x) => x.passengerId ? x.passengerId === p.id : x.type === p.passengerType
      && x.firstName.toLowerCase() === p.firstName.trim().toLowerCase() && x.lastName.toLowerCase() === p.lastName.trim().toLowerCase());
    return i >= 0 ? paxExtras.splice(i, 1)[0] : undefined;
  };
  await logBookingEvent(env, booking.id, "BOOK", "info", `Sending book request to ${booking.supplier}`, {
    supplierBookingId: tripjackHoldId || booking.supplierBookingRef, paymentAmount, passengers: paxRows.length,
  });
  // A held fare (hold now, pay later) is already booked ON_HOLD: pay it with
  // confirm-book instead of booking again.
  const heldRef = booking.supplier === "TRIPJACK" && (tjExtras as { held?: boolean }).held === true ? booking.supplierBookingRef : null;
  let bookResult;
  try {
    if (heldRef) {
      const tjConfig = supplierConfigs.find((s) => s.name === "TRIPJACK");
      const client = new TripjackClient({ ...(platformCredentials.TRIPJACK ?? {}), ...(tjConfig?.credentials ?? {}), recorder: collector.recorder } as ConstructorParameters<typeof TripjackClient>[0]);
      await logBookingEvent(env, booking.id, "BOOK", "info", `Confirming held booking ${heldRef} with TripJack (confirm-book)`, { paymentAmount });
      bookResult = normalizeBookingResponse(await client.confirmHold(heldRef, paymentAmount), heldRef) as Awaited<ReturnType<NonNullable<typeof adapter.book>>>;
    } else bookResult = await adapter.book({
      fareId:        flightData.id as string,
      holdId:        booking.supplier === "TRIPJACK" ? tripjackHoldId : (booking.supplierBookingRef ?? ""),
      sessionId:     booking.supplierSessionId ?? undefined,
      contactEmail:  booking.contactEmail ?? "",
      contactPhone:  booking.contactPhone ?? "",
      paymentRef:    data.gatewayPaymentId,
      // TripJack must be paid its reviewed net fare; totalAmount includes our markup.
      paymentAmount,
      ...(tjExtras.gstInfo ? { gstInfo: tjExtras.gstInfo } : {}),
      ...(tjExtras.emergencyContact ? { emergencyContact: tjExtras.emergencyContact } : {}),
      passengers: paxRows.map((p) => ({
        ...(() => {
          const x = extrasFor(p);
          return x ? {
            ...(x.passportIssueDate ? { passportIssueDate: x.passportIssueDate } : {}),
            ...(x.panNumber ? { panNumber: x.panNumber } : {}),
            ...(x.documentId ? { documentId: x.documentId } : {}),
            ...(x.ssr ? { ssr: x.ssr } : {}),
          } : {};
        })(),
        type:           p.passengerType as "ADULT" | "CHILD" | "INFANT",
        firstName:      p.firstName,
        lastName:       p.lastName,
        dob:            p.dob?.toISOString().slice(0, 10),
        gender:         p.gender ?? undefined,
        nationality:    p.nationality ?? undefined,
        passportNumber: p.passportNumber  ?? undefined,
        passportExpiry: p.passportExpiry?.toISOString().slice(0, 10),
        passportCountry: p.passportCountry ?? undefined,
      })),
    });
  } catch (err) {
    await saveLogs();
    console.error(`Supplier book() failed for booking ${booking.id}:`, err);
    await logBookingEvent(env, booking.id, "BOOK", "error",
      `${booking.supplier} rejected the book request — no PNR issued; payment refund started`, errorDetail(err));
    await db.update(bookings)
      .set({ status: "PAYMENT_FAILED", updatedAt: new Date() })
      .where(eq(bookings.id, booking.id));
    await triggerAutoRefund(db, env, booking.id, data.gatewayPaymentId, Number(booking.totalAmount));
    await emailBookingFailed(env, db, booking.id, data.gatewayPaymentId).catch((e) => console.error("[email] booking failed", e));
    throw err;
  }

  if (!bookResult.success) {
    await saveLogs();
    await logBookingEvent(env, booking.id, "BOOK", "error",
      `${booking.supplier} did not confirm the booking — no PNR issued; payment refund started`,
      { status: bookResult.status, bookingRef: bookResult.bookingRef, supplierResponse: JSON.stringify(bookResult.raw ?? {}).slice(0, 1500) });
    await db.update(bookings)
      .set({ status: "PAYMENT_FAILED", updatedAt: new Date() })
      .where(eq(bookings.id, booking.id));
    await triggerAutoRefund(db, env, booking.id, data.gatewayPaymentId, Number(booking.totalAmount));
    await emailBookingFailed(env, db, booking.id, data.gatewayPaymentId).catch((e) => console.error("[email] booking failed", e));
    throw new Error(`Supplier booking failed: ${JSON.stringify(bookResult)}`);
  }

  await logBookingEvent(env, booking.id, "BOOK", "info",
    `${booking.supplier} accepted the booking${bookResult.pnr ? ` — PNR ${bookResult.pnr}` : " — PNR not in the book response, checking booking details"}`,
    { bookingRef: bookResult.bookingRef, status: bookResult.status, ticketNumbers: bookResult.ticketNumbers });

  let lastDetailsRaw: unknown = null;
  let finalPnr = bookResult.pnr;
  let finalTickets = bookResult.ticketNumbers.filter(Boolean);
  let finalStatus: "CONFIRMED" | "TICKETED" = bookResult.status === "TICKETED" ? "TICKETED" : "CONFIRMED";
  await db.update(bookings).set({
    status:            finalStatus,
    pnr:               finalPnr || null,
    ticketNumbers:     finalTickets,
    supplierBookingRef: bookResult.bookingRef,
    updatedAt:         new Date(),
  }).where(eq(bookings.id, booking.id));

  // TripJack issues the PNR and ticket numbers asynchronously: read booking
  // details a few times and log why they are missing when they are.
  if (booking.supplier === "TRIPJACK" && bookResult.bookingRef && adapter.getPNRStatus) {
    const delays = [0, 4000, 8000, 12000];
    for (let i = 0; i < delays.length; i++) {
      if (delays[i]) await new Promise((resolve) => setTimeout(resolve, delays[i]));
      try {
        const details = await adapter.getPNRStatus(bookResult.bookingRef);
        lastDetailsRaw = details.raw ?? lastDetailsRaw;
        const tickets = details.passengers.map((p) => p.ticketNumber);
        const allTicketed = tickets.length > 0 && tickets.every(Boolean);
        if (details.pnr) finalPnr = details.pnr;
        if (tickets.some(Boolean)) finalTickets = tickets;
        if (allTicketed) finalStatus = "TICKETED";
        const reason = explainMissingPnr(details);
        const testBooking = isTestBooking(details.pnr);
        await logBookingEvent(env, booking.id, finalPnr && allTicketed ? "TICKET" : "BOOKING_DETAILS",
          finalPnr && allTicketed ? "info" : testBooking ? "info" : i === delays.length - 1 ? "error" : "warn",
          `Booking details check ${i + 1}/${delays.length}: ${reason}`,
          { orderStatus: details.status, statusMessage: details.statusMessage, pnr: details.pnr || null,
            tickets: details.passengers.map((p) => ({ name: p.name, ticketNumber: p.ticketNumber || null })) });
        if ((finalPnr && allTicketed) || testBooking) break;
        if (["FAILED", "ABORTED", "CANCELLED"].includes(details.status.toUpperCase())) break;
      } catch (err) {
        await logBookingEvent(env, booking.id, "BOOKING_DETAILS", i === delays.length - 1 ? "error" : "warn",
          `Booking details check ${i + 1}/${delays.length} failed: ${err instanceof Error ? err.message : String(err)}`, errorDetail(err));
      }
    }
    await db.update(bookings).set({
      status: finalStatus, pnr: finalPnr || null, ticketNumbers: finalTickets, updatedAt: new Date(),
    }).where(eq(bookings.id, booking.id));
    if (!finalPnr) {
      await logBookingEvent(env, booking.id, "PNR", "error",
        "Booking accepted by TripJack but no PNR yet — use \"Fetch booking details from TripJack\" later, or contact TripJack support with the booking ID",
        { bookingRef: bookResult.bookingRef });
    } else if (finalStatus !== "TICKETED" && !isTestBooking(finalPnr)) {
      await logBookingEvent(env, booking.id, "TICKET", "warn",
        `PNR ${finalPnr} issued but ticket numbers are not issued yet — the airline/TripJack is still ticketing`,
        { bookingRef: bookResult.bookingRef });
    }
  }
  await saveLogs();

  // Update payment record with gateway payment id
  await db.update(payments).set({
    gatewayPaymentId: data.gatewayPaymentId,
    status:           "SUCCESS",
    updatedAt:        new Date(),
  }).where(eq(payments.gatewayOrderId, data.orderId));

  // ₹50 wallet bonus for signed-in customers, once per confirmed booking.
  // Never let a bonus problem fail (and retry) an already-ticketed booking.
  try {
    if (await creditBookingBonus(db, booking.id)) console.info(`[wallet-bonus] credited for booking ${booking.id}`);
  } catch (err) {
    console.error(`[wallet-bonus] booking ${booking.id}:`, err);
  }
  // Agency booking: pay parent agencies their markup and the agency its commission.
  try {
    await settleAgentBooking(env, db, booking);
  } catch (err) {
    console.error(`[agent-settle] booking ${booking.id}:`, err);
  }
  // Refer-a-friend reward on the referred customer's first confirmed booking.
  try {
    if (await rewardReferral(env, db, booking)) console.info(`[referral] rewarded for booking ${booking.id}`);
  } catch (err) {
    console.error(`[referral] booking ${booking.id}:`, err);
  }

  // Generate e-ticket HTML
  const [tenantRow] = await db
    .select({
      name:         tenants.name,
      slug:         tenants.slug,
      customDomain: tenants.customDomain,
      logoUrl:      tenants.logoUrl,
      primaryColor: tenants.primaryColor,
      supportEmail: tenants.supportEmail,
    })
    .from(tenants)
    .where(eq(tenants.id, booking.tenantId))
    .limit(1);

  // E-ticket from TripJack's own booking details (flights, PNR, ticket numbers).
  // flightData from checkout only holds the fare ID, so it cannot build a ticket.
  let eticketKey = `etickets/${booking.id}.html`;
  try {
    const itinerary = lastDetailsRaw ? parseBookingDetails(lastDetailsRaw) : null;
    let eticketHtml: string;
    if (itinerary?.segments.length) {
      if (!itinerary.travellers.length) {
        itinerary.travellers = paxRows.map((p, i) => ({ name: `${p.firstName} ${p.lastName}`, type: p.passengerType, ticketNumber: finalTickets[i] || undefined }));
      }
      eticketHtml = renderItineraryHtml({
        bookingId: booking.id, pnr: finalPnr || null, status: finalStatus, bookedAt: booking.createdAt,
        origin: booking.origin, destination: booking.destination, totalAmount: paidTotal(booking), currency: booking.currency,
        contactEmail: booking.contactEmail, contactPhone: booking.contactPhone, itinerary, docType: "eticket",
      });
    } else {
      const fd = flightData as {
        airline: string; airlineName: string; flightNumber: string;
        origin: string; destination: string;
        departureTime: string; arrivalTime: string;
        cabinClass: string; isRefundable: boolean;
        baggage: { cabin: string; checked: string };
      };
      const departureTime = fd.departureTime ?? booking.departureDate.toISOString();
      eticketHtml = renderETicketHtml({
        bookingRef:    booking.id,
        pnr:           finalPnr,
        ticketNumbers: finalTickets,
        airline:       fd.airline ?? "",
        airlineName:   fd.airlineName ?? fd.airline ?? "",
        flightNumber:  fd.flightNumber ?? "",
        origin:        booking.origin,
        destination:   booking.destination,
        departureTime,
        arrivalTime:   fd.arrivalTime ?? departureTime,
        cabinClass:    fd.cabinClass ?? booking.cabinClass,
        isRefundable:  fd.isRefundable ?? false,
        baggage:       fd.baggage ?? { cabin: "", checked: "" },
        supplier:      booking.supplier,
        passengers:    paxRows.map((p, i) => ({
          name:         `${p.firstName} ${p.lastName}`,
          type:         p.passengerType,
          ticketNumber: finalTickets[i],
        })),
        totalAmount:  paidTotal(booking),
        currency:     booking.currency,
        brandName:    tenantRow?.name ?? "Zamra Travels",
        brandLogo:    tenantRow?.logoUrl ?? undefined,
        primaryColor: tenantRow?.primaryColor ?? "#0D4B96",
        supportEmail: tenantRow?.supportEmail ?? undefined,
      });
    }
    eticketKey = await storeETicket(env.DOCUMENTS_R2, booking.id, eticketHtml);
    await logBookingEvent(env, booking.id, "TICKET", "info",
      `E-ticket copy saved${itinerary?.segments.length ? " from TripJack booking details" : ""}`);
  } catch (err) {
    // Never fail (and retry) an already-booked seat over the ticket document.
    await logBookingEvent(env, booking.id, "TICKET", "error",
      "Could not create the e-ticket copy — it will be built from TripJack when the customer opens it", errorDetail(err));
  }

  // Queue notification
  await env.NOTIFY_QUEUE.send({
    type:       "NOTIFY_BOOKING_CONFIRMATION",
    bookingId:  booking.id,
    tenantId:   booking.tenantId,
    eticketKey,
  });
}

// ── Notification Queue consumer ───────────────────────────────────

export async function handleNotifyQueue(
  batch: MessageBatch<NotifyQueueMsg>,
  env: Env,
): Promise<void> {
  const db = queueDb(env);

  for (const msg of batch.messages) {
    try {
      const data = msg.body;
      if (data.type === "NOTIFY_BOOKING_CONFIRMATION") {
        await handleNotifyBookingConfirmation(db, env, data);
      } else if (data.type === "NOTIFY_OTP") {
        await handleNotifyOtp(db, env, data);
      }
      msg.ack();
    } catch (err) {
      console.error(`[NotifyQueue] Failed msg ${msg.id}:`, err);
      msg.retry();
    }
  }
}

async function handleNotifyOtp(
  db: ReturnType<typeof createDb>,
  env: Env,
  data: NotifyOtpMsg,
): Promise<void> {
  // WhatsApp Cloud API (authentication template) or the tenant's Leadvyne/Chatwoot inbox.
  const r = await sendCustomerWhatsApp(env, db, data.tenantId, {
    phone: data.phone, category: "otp",
    text: `Your ZamraBooking OTP is: *${data.otp}*\nValid for 10 minutes. Do not share this with anyone.`,
    template: { key: "otp", bodyParams: [data.otp], buttonUrlParam: data.otp },
  });
  if (!r.ok && r.via) console.error(`[NotifyQueue] OTP WhatsApp failed: ${r.error ?? "unknown error"}`);
}

async function handleNotifyBookingConfirmation(
  db: ReturnType<typeof createDb>,
  env: Env,
  data: NotifyBookingMsg,
): Promise<void> {
  const [booking] = await db
    .select()
    .from(bookings)
    .where(eq(bookings.id, data.bookingId))
    .limit(1);

  if (!booking) return;

  const paxRows = await db
    .select()
    .from(bookingPassengers)
    .where(eq(bookingPassengers.bookingId, data.bookingId));

  const [tenantRow] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, data.tenantId))
    .limit(1);

  const fd = booking.flightData as Record<string, unknown>;
  const passengerNames = paxRows.map((p) => `${p.firstName} ${p.lastName}`);

  // E-ticket PDF from the confirmed booking itself (status, airline PNR, issued ticket numbers,
  // travellers, flights). No PDF — and no attachment — without a confirmed booking and a PNR.
  let eticketPdf: Uint8Array | null = null;
  try {
    const doc = eticketDocument(booking, paxRows, tenantRow);
    if (doc) eticketPdf = renderETicketPdf(doc);
  } catch (err) {
    console.error(`[eticket-pdf] booking ${booking.id}:`, err);
  }

  // Send email confirmation (once per booking — Resend Idempotency-Key). A ticket-number update is its
  // own email, also once per booking.
  const ticketUpdate = data.update === "TICKET_NUMBERS";
  if (booking.contactEmail) {
    const dep = String(fd.departureTime ?? booking.departureDate?.toISOString?.() ?? "");
    await sendMail(env, db, data.tenantId, {
      to: booking.contactEmail, category: "booking", copyOps: true,
      idempotencyKey: ticketUpdate ? `booking-tickets:${booking.id}` : `booking-confirmed:${booking.id}`,
      subject: ticketUpdate
        ? `Your e-ticket — ticket numbers issued · PNR ${booking.pnr ?? ""} · ${booking.origin} → ${booking.destination}`
        : `Booking confirmed — PNR ${booking.pnr ?? ""} · ${booking.origin} → ${booking.destination}`,
      html: emailLayout({
        title: ticketUpdate ? "Your ticket numbers are issued 🎫" : "Your booking is confirmed ✈️", preheader: `PNR ${booking.pnr ?? ""} · ${booking.origin} → ${booking.destination}`,
        body: ticketUpdate ? `<p>The airline has issued your ticket numbers. Your updated e-ticket is attached — please use this one at the airport.</p>` : `<p>Thank you for booking with ${escapeHtml(tenantRow?.name ?? "ZamraBooking")}. ${eticketPdf
          ? "Your e-ticket is attached as a PDF — keep it handy at the airport with your passport / ID."
          : "Your e-ticket will be available under My Trips as soon as the airline issues it."}</p>`,
        rows: [
          ["PNR (airline reference)", booking.pnr ?? "—"],
          ["Route", `${booking.origin} → ${booking.destination}`],
          ...(dep ? [["Departure", formatDeparture(dep)] as [string, string]] : []),
          ["Travellers", passengerNames.join(", ")],
          ["Total paid", `${booking.currency} ${paidTotal(booking).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`],
        ],
        cta: { label: "Manage my booking", href: `${WEB_URL}/trips` },
        footerNote: "Check in online 48–24 hours before departure. Arrive at the airport 3 hours before international flights.",
      }),
      ...(eticketPdf ? { attachments: [{ filename: eticketFileName(booking.pnr ?? ""), content: bytesToBase64(eticketPdf) }] } : {}),
    });
  }

  // WhatsApp — Cloud API template or Leadvyne/Chatwoot (the confirmation only; not again for a ticket-number update)
  // Ticket numbers known: one "ticket issued" message (PNR + ticket numbers) instead of the confirmation.
  if (booking.contactPhone && (ticketUpdate || (booking.ticketNumbers ?? []).length > 0)) {
    await sendTicketIssued(env, db, booking).catch((err) => console.error(`[wa-ticket] booking ${booking.id}:`, err));
  } else if (!ticketUpdate && booking.contactPhone) {
    const brandName = tenantRow?.name ?? "ZamraBooking";
    const waMessage = buildBookingConfirmationMessage({
      brandName,
      pnr:          booking.pnr ?? "",
      origin:       fd.origin as string,
      destination:  fd.destination as string,
      departureTime: fd.departureTime as string,
      passengerNames,
      totalAmount:  paidTotal(booking),
      currency:     booking.currency,
    });
    const depDate = fd.departureTime ? new Date(fd.departureTime as string).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
    const r = await sendCustomerWhatsApp(env, db, data.tenantId, {
      phone: booking.contactPhone, text: waMessage,
      category: "booking", bookingId: booking.id, onceKey: `booking-confirmed:${booking.id}`,
      template: {
        key: "booking_confirmation",
        bodyParams: [brandName, booking.pnr ?? "-", `${fd.origin ?? booking.origin} → ${fd.destination ?? booking.destination}`, depDate || "-",
          passengerNames.join(", ") || "-", money(paidTotal(booking), booking.currency)],
      },
    });
    if (!r.ok && r.via) console.error("WhatsApp send failed (non-fatal):", r.error);
  }
}

function formatDeparture(iso: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return m[4] ? `${day}, ${m[4]}:${m[5]} (local time)` : day;
}
