// Customer sign-in history (migration 0008_signin_history_search_flights.sql, docs/crm.md).
// One row per website sign-in: how (method), device type and country. No IP address or user agent is stored.
// Best effort: a failure here is logged and never stops the sign-in.
import { customerSignIns } from "@zamrabooking/db/schema";
import { cleanCountry, deviceClass } from "./search-analytics.js";

export type SignInMethod = "otp" | "password" | "register" | "password_reset" | `social:${string}`;

export interface SignInRequest { header(name: string): string | undefined }

export async function recordSignIn(db: any, tenantId: string, userId: string, method: SignInMethod, req?: SignInRequest) {
  try {
    await db.insert(customerSignIns).values({
      id: crypto.randomUUID(), tenantId, userId, method: method.slice(0, 40),
      device: deviceClass(req?.header("user-agent")), country: cleanCountry(req?.header("cf-ipcountry")),
    });
  } catch (err) {
    console.error("[sign-ins] record", err);
  }
}

export const SIGN_IN_LABEL: Record<string, string> = {
  otp: "Mobile code (OTP)", password: "Password", register: "New account", password_reset: "Password reset",
};
export const signInLabel = (m: string) => SIGN_IN_LABEL[m] ?? (m.startsWith("social:") ? `${m.slice(7).replace(/^./, (c) => c.toUpperCase())} account` : m);
