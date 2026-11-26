// POST /api/whatsapp/send     — send a message (staff only)
// POST /api/whatsapp/template — send an approved template message (staff only)
// GET  /api/whatsapp/status   — connection check for Admin → Settings → WhatsApp
//
// Provider "WABA_DIRECT" (or the WHATSAPP_CLOUD_* secrets with no tenant settings):
// Meta's WhatsApp Cloud API directly (lib/whatsapp-cloud.ts). Otherwise Leadvyne.

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import type { Env, Variables } from "../types.js";
import { ADMIN_ROLES } from "../lib/admin-access.js";
import { normalizeWaPhone, resolveWaCloudConfig, sendWaText, type WaSendResult } from "../lib/whatsapp-cloud.js";

export const whatsappRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

// Sending from the business number is for admin-panel users only, not customers or agencies.
whatsappRoutes.use("*", async (c, next) => {
  if (!(ADMIN_ROLES as readonly string[]).includes(c.get("userRole") ?? "")) {
    throw new HTTPException(403, { message: "Admin access required" });
  }
  return next();
});

function cloudResult(r: WaSendResult) {
  if (!r.ok) throw new HTTPException(502, { message: `WhatsApp Cloud API error${r.code ? ` ${r.code}` : ""}: ${r.error}` });
  return { ok: true, provider: "WABA_DIRECT", id: r.id };
}

// ── Leadvyne client helpers ────────────────────────────────────────────────────

interface LeadvyneConfig {
  apiKey:    string;
  apiSecret: string;
  baseUrl:   string;
  instanceId: string;
}

async function getLeadvyneConfig(env: Env, tenantId: string): Promise<LeadvyneConfig> {
  let saved: any = null;
  try {
    const raw = await env.TENANT_CACHE_KV.get(`admin_settings:${tenantId}:whatsapp`);
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }

  const apiKey = saved?.leadvyne?.apiKey || env.LEADVYNE_API_KEY;
  const instanceId = saved?.leadvyne?.instanceId || env.LEADVYNE_INSTANCE_ID;
  if (!apiKey || !instanceId) {
    throw new HTTPException(503, { message: "WhatsApp gateway not configured" });
  }

  return {
    apiKey,
    apiSecret: saved?.leadvyne?.apiSecret || env.LEADVYNE_API_SECRET || "",
    baseUrl: (saved?.leadvyne?.baseUrl || env.LEADVYNE_BASE_URL || "https://api.leadvyne.com").replace(/\/$/, ""),
    instanceId,
  };
}

async function leadvyneFetch(cfg: LeadvyneConfig, path: string, body?: unknown) {
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method:  body ? "POST" : "GET",
    headers: {
      "Content-Type":  "application/json",
      "Authorization": `Bearer ${cfg.apiKey}`,
      "X-Instance-ID": cfg.instanceId,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new HTTPException(502, { message: `Leadvyne error ${res.status}: ${text}` });
  }
  return res.json();
}

// ── Routes ─────────────────────────────────────────────────────────────────────

const sendSchema = z.object({
  to:      z.string().min(8),  // E.164 phone, e.g. "971501234567"
  message: z.string().min(1).max(4096),
  mediaUrl: z.string().url().optional(),
  mediaType: z.enum(["image", "document", "audio", "video"]).optional(),
});

whatsappRoutes.post("/send", zValidator("json", sendSchema), async (c) => {
  const { to, message, mediaUrl, mediaType } = c.req.valid("json");
  const cloud = await resolveWaCloudConfig(c.env, c.get("tenantId"));
  if (cloud) {
    const phone = normalizeWaPhone(to, cloud.defaultCountryCode);
    if (!phone) throw new HTTPException(400, { message: "Invalid WhatsApp number" });
    if (mediaUrl) {
      const type = mediaType ?? "document";
      const res = await fetch(`https://graph.facebook.com/${cloud.apiVersion}/${encodeURIComponent(cloud.phoneNumberId)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cloud.accessToken}` },
        body: JSON.stringify({ messaging_product: "whatsapp", to: phone, type, [type]: { link: mediaUrl, ...(type === "audio" ? {} : { caption: message }) } }),
      });
      const d = await res.json().catch(() => ({})) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
      return c.json(cloudResult(res.ok && d.messages?.[0] ? { ok: true, id: d.messages[0].id } : { ok: false, error: d.error?.message ?? `HTTP ${res.status}`, ...(d.error?.code ? { code: d.error.code } : {}) }));
    }
    return c.json(cloudResult(await sendWaText(cloud, phone, message)));
  }
  const cfg = await getLeadvyneConfig(c.env, c.get("tenantId"));

  const payload: Record<string, unknown> = { to, message };
  if (mediaUrl) {
    payload.media = { url: mediaUrl, type: mediaType ?? "document" };
  }

  const result = await leadvyneFetch(cfg, "/v1/messages/send", payload);
  return c.json(result);
});

const templateSchema = z.object({
  to:           z.string().min(8),
  templateName: z.string(),
  language:     z.string().default("en"),
  components:   z.array(z.object({
    type:       z.string(),
    parameters: z.array(z.record(z.unknown())),
  })).optional(),
});

whatsappRoutes.post("/template", zValidator("json", templateSchema), async (c) => {
  const body = c.req.valid("json");
  const cloud = await resolveWaCloudConfig(c.env, c.get("tenantId"));
  if (cloud) {
    const phone = normalizeWaPhone(body.to, cloud.defaultCountryCode);
    if (!phone) throw new HTTPException(400, { message: "Invalid WhatsApp number" });
    const res = await fetch(`https://graph.facebook.com/${cloud.apiVersion}/${encodeURIComponent(cloud.phoneNumberId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cloud.accessToken}` },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: phone, type: "template",
        template: { name: body.templateName, language: { code: body.language }, components: body.components ?? [] },
      }),
    });
    const d = await res.json().catch(() => ({})) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
    return c.json(cloudResult(res.ok && d.messages?.[0] ? { ok: true, id: d.messages[0].id } : { ok: false, error: d.error?.message ?? `HTTP ${res.status}`, ...(d.error?.code ? { code: d.error.code } : {}) }));
  }
  const cfg  = await getLeadvyneConfig(c.env, c.get("tenantId"));

  const result = await leadvyneFetch(cfg, "/v1/messages/template", {
    to:           body.to,
    templateName: body.templateName,
    language:     body.language,
    components:   body.components ?? [],
  });
  return c.json(result);
});

whatsappRoutes.get("/status", async (c) => {
  const cloud = await resolveWaCloudConfig(c.env, c.get("tenantId"));
  if (cloud) {
    // Reads the business number's details: proves the token and phone number ID work.
    const res = await fetch(`https://graph.facebook.com/${cloud.apiVersion}/${encodeURIComponent(cloud.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`, {
      headers: { Authorization: `Bearer ${cloud.accessToken}` },
    }).catch(() => null);
    const d = await res?.json().catch(() => ({})) as { display_phone_number?: string; verified_name?: string; quality_rating?: string; error?: { message?: string } } | undefined;
    if (res?.ok) return c.json({ configured: true, provider: "WABA_DIRECT", status: "connected", phone: d?.display_phone_number, name: d?.verified_name, quality: d?.quality_rating });
    return c.json({ configured: true, provider: "WABA_DIRECT", status: "error", error: d?.error?.message ?? "Could not reach the WhatsApp Cloud API" });
  }
  try {
    const cfg    = await getLeadvyneConfig(c.env, c.get("tenantId"));
    const result = await leadvyneFetch(cfg, "/v1/instance/status");
    return c.json({ configured: true, ...result as object });
  } catch (err: any) {
    if (err.status === 503) return c.json({ configured: false, error: err.message });
    return c.json({ configured: true, error: err.message, status: "error" });
  }
});
