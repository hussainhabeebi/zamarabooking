"use client";
// Google One Tap (docs/customer-otp-login.md): a visitor who is not signed in sees Google's small
// "Continue as …" box on arrival. One tap signs them in; after that, Google signs them in automatically on
// later visits (auto_select) and the session lasts a year on the device. It never blocks the page: the
// WhatsApp-code sign-in stays on /login, and nothing shows until Google sign-in is set up on the API.
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { readCustomerToken } from "../lib/customer-api";
import { GOOGLE_SCRIPT, completeSocial, loadScript, saveSocialSession, socialProviders, startSocial } from "../lib/social-signin";

const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";
// Pages with their own sign-in or a payment / hand-off in progress: no prompt there.
const SKIP = ["/login", "/signup", "/forgot-password", "/reset-password", "/book", "/checkout", "/pay", "/admin"];
const SHOWN_KEY = "zb_onetap_shown";
// Set by "Sign out" (lib/customer-api.ts): the box still shows, but no automatic sign-in until they tap it.
const SIGNED_OUT_KEY = "zb_onetap_signed_out";
function signedOutBefore() { try { return localStorage.getItem(SIGNED_OUT_KEY) === "1"; } catch { return false; } }

export default function GoogleOneTap() {
  const pathname = usePathname() ?? "/";
  useEffect(() => {
    if (SKIP.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return;
    if (readCustomerToken()) return;
    try { if (sessionStorage.getItem(SHOWN_KEY)) return; } catch { /* private mode: still try once */ }
    let active = true;
    const timer = window.setTimeout(() => void (async () => {
      try {
        const { google } = await socialProviders(API);
        if (!active || !google) return;
        await loadScript(GOOGLE_SCRIPT);
        const challenge = await startSocial(API, "google");
        if (!active || !window.google || readCustomerToken()) return;
        try { sessionStorage.setItem(SHOWN_KEY, "1"); } catch {}
        window.google.accounts.id.initialize({
          client_id: challenge.clientId, nonce: challenge.nonce, auto_select: !signedOutBefore(), cancel_on_tap_outside: false,
          itp_support: true, use_fedcm_for_prompt: true, context: "signin",
          callback: (r) => {
            void completeSocial(API, "google", challenge, r.credential).then((result) => {
              saveSocialSession(result);
              // My Trips shows the signed-in view only after a fresh load.
              if (window.location.pathname.startsWith("/trips")) window.location.reload();
            }).catch(() => { /* the visitor can still sign in from the menu */ });
          },
        });
        window.google.accounts.id.prompt();
      } catch { /* Google unavailable: the site works as before */ }
    })(), 1500);
    return () => { active = false; clearTimeout(timer); window.google?.accounts.id.cancel(); };
  }, [pathname]);
  return null;
}
