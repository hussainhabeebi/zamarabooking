// Sign-in codes by WhatsApp (docs/customer-otp-login.md): used when no SMS provider is set up and the
// tenant has the WhatsApp Cloud API connected (Admin → Settings → WhatsApp). Sent as the approved
// authentication template `zamra_otp` (copy-code button); the code itself is never logged.
import type { Env, Variables } from "../types.js";
import type { OtpSender } from "./customer-otp.js";
import { resolveWaCloudConfig } from "./whatsapp-cloud.js";
import { sendCustomerWhatsApp } from "./customer-notify.js";

export async function whatsappOtpSender(env: Env, db: Variables["db"], tenantId: string): Promise<OtpSender | null> {
  const cloud = await resolveWaCloudConfig(env, tenantId).catch(() => null);
  if (!cloud) return null;
  return {
    channel: "whatsapp", name: "whatsapp-cloud",
    async send(phone, code) {
      const r = await sendCustomerWhatsApp(env, db, tenantId, {
        phone, category: "otp",
        text: `${code} is your ZamraBooking login code. Valid for 10 minutes. Do not share it with anyone.`,
        template: { key: "otp", bodyParams: [code], buttonUrlParam: code },
      });
      if (!r.ok) throw new Error(r.error ?? "WhatsApp message not sent");
    },
  };
}
