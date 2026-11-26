// Customer / agency / staff messages: email via Resend (lib/email.ts) and
// WhatsApp — directly through Meta's WhatsApp Cloud API when configured
// (lib/whatsapp-cloud.ts), else via the tenant's Leadvyne/Chatwoot inbox.
// Never throws — a failed message must not fail the request or job that sent it.

import { leadvyneConfigs, tenants } from "@zamrabooking/db/schema";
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
  category?: EmailCategory;
  idempotencyKey?: string;   // Resend sends once per key within 24 h
  copyOps?: boolean;         // BCC the operations inbox
}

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
      promotional: msg.category === "alert",
    });
    sent.whatsapp = r.ok;
  }
  return sent;
}

export interface WhatsAppMessage {
  phone: string;
  text: string;
  template?: WaTemplateMessage;
  promotional?: boolean;   // price alerts etc.: skipped when the customer replied STOP
}

// One WhatsApp message: Cloud API first, then the Leadvyne/Chatwoot inbox. Never throws.
export async function sendCustomerWhatsApp(env: Env, db: Db, tenantId: string, msg: WhatsAppMessage): Promise<{ ok: boolean; via: "cloud" | "chatwoot" | null; id?: string; error?: string }> {
  try {
    const cloud = await resolveWaCloudConfig(env, tenantId);
    if (cloud) {
      if (msg.promotional && await isWaOptedOut(env, msg.phone, cloud.defaultCountryCode)) {
        return { ok: false, via: "cloud", error: "Customer opted out of WhatsApp alerts" };
      }
      const r = await sendWaNotification(cloud, msg.phone, { text: msg.text, ...(msg.template ? { template: msg.template } : {}) });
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
      await sendWhatsApp({
        phone: msg.phone, message: msg.text,
        chatwootBaseUrl: wa.chatwootBaseUrl, chatwootInboxId: wa.chatwootInboxId, chatwootApiToken: wa.chatwootApiToken,
      });
      return { ok: true, via: "chatwoot" };
    }
    return { ok: false, via: null, error: "WhatsApp is not configured" };
  } catch (err) {
    console.error("[customer-notify] WhatsApp failed", err);
    return { ok: false, via: null, error: err instanceof Error ? err.message : String(err) };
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
