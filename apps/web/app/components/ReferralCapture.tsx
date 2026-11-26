"use client";

// Referral links (https://zamrabooking.com/?ref=CODE): remembers the code for 30 days,
// counts one click per browser, and applies it once the visitor is signed in (a new account
// within 30 days, before its first booking — lib/referral.ts on the API decides).
import { useEffect } from "react";
import { API, ApiError, apiCall, readCustomerToken } from "../lib/customer-api";

const KEY = "zb_ref";
const MAX_AGE = 30 * 86_400_000;

export default function ReferralCapture() {
  useEffect(() => {
    try {
      const fromUrl = new URLSearchParams(location.search).get("ref")?.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (fromUrl && fromUrl.length >= 4 && fromUrl.length <= 20) {
        const prev = JSON.parse(localStorage.getItem(KEY) ?? "null") as { code: string } | null;
        if (prev?.code !== fromUrl) {
          localStorage.setItem(KEY, JSON.stringify({ code: fromUrl, at: Date.now() }));
          fetch(`${API}/api/analytics/referral-click`, {
            method: "POST", headers: { "Content-Type": "application/json", "x-tenant-slug": "zamra" }, body: JSON.stringify({ code: fromUrl }),
          }).catch(() => {});
        }
      }
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { code: string; at: number } | null;
      if (!saved) return;
      if (Date.now() - saved.at > MAX_AGE) { localStorage.removeItem(KEY); return; }
      if (!readCustomerToken()) return;
      apiCall("/api/profile/wallet/referral/apply", { method: "POST", body: JSON.stringify({ code: saved.code }) })
        .then(() => localStorage.removeItem(KEY))
        // 400 / 404 / 409: own code, invalid, already used or not a new account — don't retry.
        .catch((e) => { if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 401) localStorage.removeItem(KEY); });
    } catch { /* storage blocked */ }
  }, []);
  return null;
}
