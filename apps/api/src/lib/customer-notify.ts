// Customer / agency / staff messages: email via Resend (lib/email.ts) and
// WhatsApp — directly through Meta's WhatsApp Cloud API when configured
// (lib/whatsapp-cloud.ts), else via the tenant's Leadvyne/Chatwoot inbox.
// Never throws — a failed message must not fail the request or job that sent it.

import { leadvyneConfigs, whatsappLogs } from "@zamrabooking/db/schema";
import { and, eq } from "drizzle-orm";
import type { Db } from "@zamrabooking/db";
import type { Env } from "../types.js";
import { sendWhatsApp } from "./notify.js";
import { isWaOptedOut, resolveWaCloudConfig, sendWaNotification, type WaTemplateMessage } from "./whatsapp-cloud.js";
import { emailLayout, sendMail, type EmailCategory } from "./email.js";

export const WEB_URL = "https://zamrabooking.com";
export const API_URL = "https://api.zamrabooking.com";

export interface CustomerMessage {
  email?: string | null;
  phone?: string | null;
  subject: string;
  html: string;
  whatsapp: string;
  whatsappTemplate?: WaTemplateMessage;   // approved Meta template (Cloud API); the text is the fallback
  whatsappCategory?: WhatsAppCategory;    // overrides the category taken from the email category
  bookingId?: string;
  category?: EmailCategory;
  idempotencyKey?: string;   // Resend sends once per key within 24 h
  copyOps?: boolean;         // BCC the operations inbox
}

const WA_CATEGORY: Partial<Record<EmailCategory, WhatsAppCategory>> = {
  alert: "alert", booking: "booking", payment: "payment", agency: "agency", wallet: "wallet", auth: "otp",
};

export async function notifyCustomer(env: Env, db: Db, tenantId: string, msg: CustomerMessage): Promise<{ email: boolean; whatsapp: boolean }> {
  const sent = { email: false, whatsapp: false };
  if (msg.email) {
    const r = await sendMail(env, db, tenantId, {
      to: msg.email, subject: msg.subject, html: msg.html, category: msg.category ?? "general",
      ...(msg.idempotencyKey ? { idempotencyKey: msg.idempotencyKey } : {}), ...(msg.copyOps ? { copyOps: true } : {}),
    });
    sent.email = r.ok;
  }
  if (msg.phone) {
    const r = await sendCustomerWhatsApp(env, db, tenantId, {
      phone: msg.phone, text: msg.whatsapp, ...(msg.whatsappTemplate ? { template: msg.whatsappTemplate } : {}),
      promotional: msg.category === "alert" || msg.whatsappCategory === "checkout",
      category: msg.whatsappCategory ?? (WA_CATEGORY[msg.category ?? "general"] ?? "general"),
      ...(msg.bookingId ? { bookingId: msg.bookingId } : {}),
      ...(msg.idempotencyKey ? { onceKey: msg.idempotencyKey } : {}),
    });
    sent.whatsapp = r.ok;
  }
  return sent;
}

export type WhatsAppCategory = "alert" | "booking" | "payment" | "ticket" | "reminder" | "checkout" | "otp" | "agency" | "wallet" | "staff" | "general";

export interface WhatsAppMessage {
  phone: string;
  text: string;
  template?: WaTemplateMessage;
  promotional?: boolean;   // price alerts, unfinished-booking reminders: skipped after the customer replied STOP
  category?: WhatsAppCategory;
  bookingId?: string;
  onceKey?: string;        // sent at most once per key (30 days), so queue retries don't repeat a message
}

export type WhatsAppResult = { ok: boolean; via: "cloud" | "chatwoot" | null; id?: string; error?: string; skipped?: boolean };

const ONCE_TTL = 30 * 86_400;

// One WhatsApp message: Cloud API first, then the Leadvyne/Chatwoot inbox. Logged in
// whatsapp_logs (Admin → Reports → Notifications). Never throws.
export async function sendCustomerWhatsApp(env: Env, db: Db, tenantId: string, msg: WhatsAppMessage): Promise<WhatsAppResult> {
  const onceKey = msg.onceKey ? `wa_once:${tenantId}:${msg.onceKey}` : null;
  let result: WhatsAppResult;
  let template: string | null = null;
  try {
    if (onceKey && (await env.TENANT_CACHE_KV.get(onceKey).catch(() => null)) !== null) {
      return { ok: true, via: null, skipped: true };
    }
    result = await dispatchWhatsApp(env, db, tenantId, msg, (t) => { template = t; });
  } catch (err) {
    console.error("[customer-notify] WhatsApp failed", err);
    result = { ok: false, via: null, error: err instanceof Error ? err.message : String(err) };
  }
  if (result.ok && onceKey) await env.TENANT_CACHE_KV.put(onceKey, "1", { expirationTtl: ONCE_TTL }).catch(() => {});
  if (result.via || result.skipped) {
    await logWhatsApp(db, {
      tenantId, toPhone: msg.phone, category: msg.category ?? "general", template, via: result.via,
      status: result.ok ? "SENT" : result.skipped ? "SKIPPED" : "FAILED",
      providerId: result.id ?? null, bookingId: msg.bookingId ?? null, error: result.error ?? null,
    });
  }
  return result;
}

async function dispatchWhatsApp(env: Env, db: Db, tenantId: string, msg: WhatsAppMessage, usedTemplate: (name: string | null) => void): Promise<WhatsAppResult> {
  const cloud = await resolveWaCloudConfig(env, tenantId);
  if (cloud) {
    if (msg.promotional && await isWaOptedOut(env, msg.phone, cloud.defaultCountryCode)) {
      return { ok: false, via: "cloud", skipped: true, error: "Customer opted out (replied STOP)" };
    }
    const r = await sendWaNotification(cloud, msg.phone, { text: msg.text, ...(msg.template ? { template: msg.template } : {}) });
    usedTemplate(r.mode === "template" && msg.template ? cloud.templates[msg.template.key].name : null);
    if (!r.ok) console.error(`[whatsapp-cloud] send failed (${r.code ?? "-"}): ${r.error}`);
    return { ok: r.ok, via: "cloud", ...(r.id ? { id: r.id } : {}), ...(r.error ? { error: r.error } : {}) };
  }
  const [wa] = await db.select({
    chatwootBaseUrl: leadvyneConfigs.chatwootBaseUrl,
    chatwootInboxId: leadvyneConfigs.chatwootInboxId,
    chatwootApiToken: leadvyneConfigs.chatwootApiToken,
  }).from(leadvyneConfigs)
    .where(and(eq(leadvyneConfigs.tenantId, tenantId), eq(leadvyneConfigs.isActive, true))).limit(1);
  if (wa?.chatwootBaseUrl && wa.chatwootInboxId && wa.chatwootApiToken) {
    try {
      await sendWhatsApp({
        phone: msg.phone, message: msg.text,
        chatwootBaseUrl: wa.chatwootBaseUrl, chatwootInboxId: wa.chatwootInboxId, chatwootApiToken: wa.chatwootApiToken,
      });
      return { ok: true, via: "chatwoot" };
    } catch (err) {
      return { ok: false, via: "chatwoot", error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: false, via: null, error: "WhatsApp is not configured" };
}

async function logWhatsApp(db: Db, row: Omit<typeof whatsappLogs.$inferInsert, "id">) {
  try {
    await db.insert(whatsappLogs).values({ id: crypto.randomUUID(), ...row });
  } catch (err) {
    console.error("[whatsapp-log] insert failed", err);
  }
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));

export function money(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${currency} ${Math.round(amount)}`;
  }
}

// Branded email: every message uses the shared Resend layout (lib/email.ts).
export function emailShell(title: string, bodyHtml: string, cta?: { label: string; href: string }) {
  return emailLayout({ title, body: bodyHtml, ...(cta ? { cta } : {}) });
}
