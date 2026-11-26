// Meta WhatsApp Cloud API webhook (callback URL https://api.zamrabooking.com/webhooks/whatsapp).
//
//   GET  — subscription check: echoes hub.challenge when hub.verify_token = WHATSAPP_VERIFY_TOKEN
//   POST — events, signed with X-Hub-Signature-256 (HMAC of the raw body, WHATSAPP_APP_SECRET):
//          • message statuses: delivered / read / failed recorded on whatsapp_logs
//          • customer replies "STOP" / "START": price-alert opt-out / opt-in for that number

import type { Context } from "hono";
import type { Env, Variables } from "../../types.js";
import { createDb } from "@zamrabooking/db";
import { whatsappLogs } from "@zamrabooking/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import {
  DEFAULT_API_VERSION, DEFAULT_TEMPLATES, START_WORDS, STOP_WORDS, sendWaText, setWaOptOut, verifyMetaSignature,
} from "../../lib/whatsapp-cloud.js";

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

interface WaWebhookBody {
  object?: string;
  entry?: {
    changes?: {
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string };
        messages?: { from?: string; type?: string; text?: { body?: string }; button?: { text?: string } }[];
        statuses?: { id?: string; status?: string; recipient_id?: string; errors?: { code?: number; title?: string; message?: string }[] }[];
      };
    }[];
  }[];
}

// Delivery status from Meta on the logged message: sent → delivered → read, or failed.
// Statuses can arrive out of order, so a later state is never overwritten by an earlier one.
const STATUS_FROM: Record<string, { to: string; from: string[] }> = {
  delivered: { to: "DELIVERED", from: ["SENT"] },
  read:      { to: "READ",      from: ["SENT", "DELIVERED"] },
  failed:    { to: "FAILED",    from: ["SENT", "DELIVERED"] },
};

export async function updateDeliveryStatus(env: Env, providerId: string, status: string, error: string | null) {
  const s = STATUS_FROM[status];
  if (!s) return;
  const db = createDb(env.DB);
  await db.update(whatsappLogs)
    .set({ status: s.to, updatedAt: new Date(), ...(s.to === "FAILED" && error ? { error } : {}) })
    .where(and(eq(whatsappLogs.providerId, providerId), inArray(whatsappLogs.status, s.from)))
    .catch((err) => console.error("[whatsapp-webhook] status update", err));
}

export function whatsappWebhookVerify(c: Ctx) {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token");
  const challenge = c.req.query("hub.challenge") ?? "";
  if (mode === "subscribe" && c.env.WHATSAPP_VERIFY_TOKEN && token === c.env.WHATSAPP_VERIFY_TOKEN) {
    return c.text(challenge, 200);
  }
  return c.text("Forbidden", 403);
}

export async function whatsappWebhook(c: Ctx) {
  const secret = c.env.WHATSAPP_APP_SECRET;
  if (!secret) return c.json({ error: "WhatsApp webhook not configured" }, 503);
  const raw = await c.req.text();
  if (!(await verifyMetaSignature(secret, raw, c.req.header("X-Hub-Signature-256")))) {
    return c.json({ error: "Invalid signature" }, 401);
  }
  let body: WaWebhookBody;
  try { body = JSON.parse(raw) as WaWebhookBody; } catch { return c.json({ error: "Invalid JSON" }, 400); }

  const work: Promise<unknown>[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      if (!v) continue;
      for (const st of v.statuses ?? []) {
        const e = st.errors?.[0];
        if (st.status === "failed") {
          console.error(`[whatsapp-webhook] message ${st.id} to …${(st.recipient_id ?? "").slice(-4)} failed: ${e?.code ?? "-"} ${e?.title ?? ""} ${e?.message ?? ""}`.trim());
        }
        if (st.id && st.status) work.push(updateDeliveryStatus(c.env, st.id, st.status, e ? `${e.code ?? ""} ${e.title ?? e.message ?? ""}`.trim() : null));
      }
      for (const m of v.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? "";
        if (!m.from || !text) continue;
        const stop = STOP_WORDS.test(text);
        const start = !stop && START_WORDS.test(text);
        if (!stop && !start) continue;
        work.push((async () => {
          await setWaOptOut(c.env, `+${m.from}`, stop);
          // The customer just wrote to us, so a free-form reply is allowed (24-hour window).
          const phoneNumberId = v.metadata?.phone_number_id;
          if (phoneNumberId && c.env.WHATSAPP_CLOUD_ACCESS_TOKEN) {
            await sendWaText({
              accessToken: c.env.WHATSAPP_CLOUD_ACCESS_TOKEN, phoneNumberId,
              apiVersion: c.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION, defaultCountryCode: "91", templates: DEFAULT_TEMPLATES,
            }, m.from!, stop
              ? "നിരക്ക് അലർട്ടുകൾ നിർത്തി. You won't get price alerts on WhatsApp any more. Reply START to turn them back on."
              : "നിരക്ക് അലർട്ടുകൾ വീണ്ടും ഓൺ ചെയ്തു. Price alerts are back on.");
          }
        })().catch((err) => console.error("[whatsapp-webhook] opt-out", err)));
      }
    }
  }
  if (work.length) c.executionCtx.waitUntil(Promise.all(work));
  return c.json({ ok: true });
}
