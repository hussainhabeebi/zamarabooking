// Direct WhatsApp notifications through Meta's WhatsApp Business Cloud API
// (graph.facebook.com), no Leadvyne / Chatwoot inbox in between.
//
// Configuration, per tenant (Admin → Settings → WhatsApp, provider "WABA_DIRECT"):
//   admin_settings:<tenant>:whatsapp = { enabled, provider: "WABA_DIRECT",
//     cloud: { accessToken, phoneNumberId, businessAccountId?, apiVersion? },
//     defaultCountryCode, templates: { fare_drop: { name, language }, … } }
// or platform-wide through Worker secrets (used when a tenant saved no WhatsApp settings):
//   WHATSAPP_CLOUD_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID  (+ optional WHATSAPP_API_VERSION)
//
// Business-initiated messages (a fare drop days after the search) need a template
// approved by Meta; a free-form text is only delivered within 24 hours of the
// customer's last message. So every notification is sent as its template when one
// is configured, and falls back to plain text when the template is missing or not
// approved yet. Templates to submit to Meta: docs/whatsapp-cloud-api.md.

import type { Env } from "../types.js";

export const DEFAULT_API_VERSION = "v21.0";
const GRAPH = "https://graph.facebook.com";

export type WaTemplateKey = "fare_drop" | "booking_confirmation" | "otp"
  | "payment_received" | "ticket_issued" | "trip_reminder" | "booking_reminder" | "group_booking_alert" | "group_request_alert";
export interface WaTemplateRef { name: string; language: string }

// Names and languages of the templates in docs/whatsapp-cloud-api.md.
export const DEFAULT_TEMPLATES: Record<WaTemplateKey, WaTemplateRef> = {
  fare_drop:            { name: "zamra_fare_drop_ml",       language: "ml" },
  booking_confirmation: { name: "zamra_booking_confirm_v1", language: "en" },
  otp:                  { name: "zamra_otp",                language: "en" },
  payment_received:     { name: "zamra_payment_received",   language: "en" },
  ticket_issued:        { name: "zamra_ticket_issued",      language: "en" },
  trip_reminder:        { name: "zamra_trip_reminder",      language: "en" },
  booking_reminder:     { name: "zamra_booking_reminder",   language: "en" },
  group_booking_alert:  { name: "zamra_group_booking_alert", language: "en" },   // staff alert (docs/group-fares.md)
  group_request_alert:  { name: "zamra_group_request_alert", language: "en" },   // staff alert (docs/group-requests.md)
};

export interface WaCloudConfig {
  accessToken: string;
  phoneNumberId: string;
  apiVersion: string;
  defaultCountryCode: string;
  templates: Record<WaTemplateKey, WaTemplateRef>;
}

export interface WaTemplateMessage {
  key: WaTemplateKey;
  bodyParams: string[];
  buttonUrlParam?: string;   // dynamic suffix of the template's first URL button
}

export interface WaSendResult {
  ok: boolean;
  id?: string;               // wamid of the accepted message
  mode?: "template" | "text";
  error?: string;
  code?: number;             // Graph API error code (131047 = outside the 24-hour window, 132001 = template missing)
}

interface SavedWhatsAppSettings {
  enabled?: boolean;
  provider?: "LEADVYNE" | "WABA_DIRECT";
  cloud?: { accessToken?: string; phoneNumberId?: string; businessAccountId?: string; apiVersion?: string };
  defaultCountryCode?: string;
  bookingConfirmTemplate?: string;
  templates?: Partial<Record<WaTemplateKey, Partial<WaTemplateRef>>>;
}

export async function readWhatsAppSettings(env: Pick<Env, "TENANT_CACHE_KV">, tenantId: string): Promise<SavedWhatsAppSettings | null> {
  try {
    const raw = await env.TENANT_CACHE_KV.get(`admin_settings:${tenantId}:whatsapp`);
    return raw ? JSON.parse(raw) as SavedWhatsAppSettings : null;
  } catch {
    return null;
  }
}

// The Cloud API configuration for a tenant, or null when the tenant does not send
// through it (Leadvyne chosen, WhatsApp switched off, or nothing configured).
export async function resolveWaCloudConfig(env: Env, tenantId: string): Promise<WaCloudConfig | null> {
  const saved = await readWhatsAppSettings(env, tenantId);
  // Tenant switched Leadvyne on: its messages go through Leadvyne/Chatwoot only.
  if (saved?.provider === "LEADVYNE" && saved.enabled) return null;
  // Tenant chose the Cloud API but switched WhatsApp off.
  if (saved?.provider === "WABA_DIRECT" && saved.enabled === false) return null;

  const direct = saved?.provider === "WABA_DIRECT";
  const accessToken = (direct ? saved?.cloud?.accessToken : undefined) || env.WHATSAPP_CLOUD_ACCESS_TOKEN;
  const phoneNumberId = (direct ? saved?.cloud?.phoneNumberId : undefined) || env.WHATSAPP_PHONE_NUMBER_ID;
  if (!accessToken || !phoneNumberId) return null;

  const templates = { ...DEFAULT_TEMPLATES };
  if (saved?.bookingConfirmTemplate) templates.booking_confirmation = { ...templates.booking_confirmation, name: saved.bookingConfirmTemplate };
  for (const key of Object.keys(DEFAULT_TEMPLATES) as WaTemplateKey[]) {
    const t = saved?.templates?.[key];
    if (t?.name?.trim()) templates[key] = { name: t.name.trim(), language: t.language?.trim() || templates[key].language };
  }
  return {
    accessToken, phoneNumberId,
    apiVersion: (direct ? saved?.cloud?.apiVersion : undefined) || env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION,
    defaultCountryCode: (saved?.defaultCountryCode || "91").replace(/\D/g, "") || "91",
    templates,
  };
}

// Cloud API recipients are digits with the country code and no "+".
// "+971 50 123 4567" → "971501234567"; "00971…" → "971…"; a 10-digit Indian
// mobile ("98470 12345") gets the default country code.
export function normalizeWaPhone(phone: string, defaultCountryCode = "91"): string | null {
  const trimmed = phone.trim();
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (!trimmed.startsWith("+")) {
    if (digits.startsWith("00")) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith("0")) digits = defaultCountryCode + digits.slice(1);
    else if (digits.length === 10) digits = defaultCountryCode + digits;
  }
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

async function graphPost(cfg: WaCloudConfig, body: Record<string, unknown>): Promise<WaSendResult> {
  try {
    const res = await fetch(`${GRAPH}/${cfg.apiVersion}/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.accessToken}` },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...body }),
    });
    const data = await res.json().catch(() => ({})) as { messages?: { id: string }[]; error?: { message?: string; code?: number; error_data?: { details?: string } } };
    if (res.ok && data.messages?.[0]?.id) return { ok: true, id: data.messages[0].id };
    const e = data.error;
    return {
      ok: false,
      error: e?.error_data?.details || e?.message || `WhatsApp Cloud API HTTP ${res.status}`,
      ...(typeof e?.code === "number" ? { code: e.code } : {}),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function sendWaText(cfg: WaCloudConfig, to: string, text: string): Promise<WaSendResult> {
  const r = await graphPost(cfg, { to, type: "text", text: { body: text.slice(0, 4096), preview_url: /https?:\/\//.test(text) } });
  return { ...r, mode: "text" };
}

export function templateComponents(t: WaTemplateMessage) {
  const components: Record<string, unknown>[] = [];
  if (t.bodyParams.length) {
    components.push({ type: "body", parameters: t.bodyParams.map((text) => ({ type: "text", text: text.replace(/\s*\n\s*/g, " ").slice(0, 1024) || "-" })) });
  }
  if (t.buttonUrlParam) {
    components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: t.buttonUrlParam }] });
  }
  return components;
}

export async function sendWaTemplate(cfg: WaCloudConfig, to: string, t: WaTemplateMessage): Promise<WaSendResult> {
  const ref = cfg.templates[t.key];
  const r = await graphPost(cfg, {
    to, type: "template",
    template: { name: ref.name, language: { code: ref.language }, components: templateComponents(t) },
  });
  return { ...r, mode: "template" };
}

// Template first (delivered any time), plain text when the template can't be used.
export async function sendWaNotification(cfg: WaCloudConfig, phone: string, msg: { text: string; template?: WaTemplateMessage }): Promise<WaSendResult> {
  const to = normalizeWaPhone(phone, cfg.defaultCountryCode);
  if (!to) return { ok: false, error: "Invalid WhatsApp number" };
  if (msg.template) {
    const r = await sendWaTemplate(cfg, to, msg.template);
    if (r.ok) return r;
    console.warn(`[whatsapp-cloud] template ${cfg.templates[msg.template.key].name} failed (${r.code ?? "-"}: ${r.error}); sending text`);
  }
  return sendWaText(cfg, to, msg.text);
}

// ── Opt-out (customer replied STOP to the business number) ─────────────────────
// Price alerts and other promotional messages are skipped for opted-out numbers;
// OTPs and booking confirmations the customer asked for are still sent.

const optOutKey = (digits: string) => `wa_optout:${digits}`;

export async function isWaOptedOut(env: Pick<Env, "TENANT_CACHE_KV">, phone: string, defaultCountryCode = "91") {
  const digits = normalizeWaPhone(phone, defaultCountryCode);
  if (!digits) return false;
  return (await env.TENANT_CACHE_KV.get(optOutKey(digits)).catch(() => null)) !== null;
}

export async function setWaOptOut(env: Pick<Env, "TENANT_CACHE_KV">, phone: string, optedOut: boolean, defaultCountryCode = "91") {
  const digits = normalizeWaPhone(phone, defaultCountryCode);
  if (!digits) return;
  if (optedOut) await env.TENANT_CACHE_KV.put(optOutKey(digits), new Date().toISOString());
  else await env.TENANT_CACHE_KV.delete(optOutKey(digits));
}

export const STOP_WORDS = /^\s*(stop|unsubscribe|stop alerts?|cancel|നിർത്തുക|നിർത്തൂ)\s*[.!]?\s*$/i;
export const START_WORDS = /^\s*(start|subscribe|resume)\s*[.!]?\s*$/i;

// Webhook signature: X-Hub-Signature-256: sha256=<hex HMAC of the raw body with the app secret>.
export async function verifyMetaSignature(appSecret: string, rawBody: string, header: string | undefined | null) {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!m) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sig = new Uint8Array(m[1]!.match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(rawBody));
}
