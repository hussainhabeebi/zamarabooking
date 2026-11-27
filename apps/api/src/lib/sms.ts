// SMS sending for customer sign-in OTPs (lib/customer-otp.ts, docs/customer-otp-login.md).
//
// The SMS provider is not chosen yet (MSG91 / 2Factor / Fast2SMS / …, plus India's DLT registration).
// Until a provider is added here and configured, OTP sign-in reports "not available" in production.
//   SMS_PROVIDER = "test"   only outside production: nothing is sent; the code is kept for tests.
//   (unset)                 no SMS: OTP sign-in is unavailable.
import type { Env } from "../types.js";

export interface SmsSender {
  name: string;
  /** Sends one text message. Throws on failure. */
  send(to: string, text: string): Promise<void>;
}

/** Messages "sent" by the test provider, newest last (tests only; never used in production). */
export const testOutbox: { to: string; text: string }[] = [];

export function smsSender(env: Pick<Env, "ENVIRONMENT"> & { SMS_PROVIDER?: string }): SmsSender | null {
  const provider = (env.SMS_PROVIDER ?? "").trim().toLowerCase();
  if (provider === "test" && env.ENVIRONMENT !== "production") {
    return { name: "test", async send(to, text) { testOutbox.push({ to, text }); } };
  }
  // Add the chosen provider here (its API, sender ID and DLT template ID as Worker secrets).
  return null;
}
