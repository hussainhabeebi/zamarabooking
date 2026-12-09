"use client";
// Google on the sign-in page, beside the WhatsApp code (docs/customer-otp-login.md). Shows nothing until Google
// sign-in is set up on the API (GOOGLE_CLIENT_ID): until then the page is the plain WhatsApp-code sign-in.
// Once set up: a "Continue with Google" button plus Google One Tap ("Continue as …"), which signs a returning
// customer in automatically (auto_select) — except right after "Sign out", when it waits for a tap.
// The session lasts a year on this device, like the WhatsApp code.
import { useEffect, useRef, useState } from "react";
import { GOOGLE_SCRIPT, completeSocial, loadScript, saveSocialSession, socialProviders, startSocial } from "../../lib/social-signin";

const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";
const SIGNED_OUT_KEY = "zb_onetap_signed_out";   // set by signOut() in lib/customer-api.ts
function signedOutBefore() { try { return localStorage.getItem(SIGNED_OUT_KEY) === "1"; } catch { return false; } }

export default function GoogleButton({ next }: { next: string }) {
  const box = useRef<HTMLDivElement>(null);
  const nextRef = useRef(next);
  nextRef.current = next;
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { google } = await socialProviders(API);
        if (!active || !google) return;
        await loadScript(GOOGLE_SCRIPT);
        const challenge = await startSocial(API, "google");
        if (!active || !box.current || !window.google) return;
        window.google.accounts.id.initialize({
          client_id: challenge.clientId, nonce: challenge.nonce, auto_select: !signedOutBefore(), cancel_on_tap_outside: false,
          itp_support: true, use_fedcm_for_prompt: true, context: "signin",
          callback: (r) => {
            setBusy(true); setError("");
            void completeSocial(API, "google", challenge, r.credential)
              .then((result) => { saveSocialSession(result); window.location.assign(nextRef.current); })
              .catch((err) => { setError(err instanceof Error ? err.message : "Google sign-in failed."); setBusy(false); setAttempt((v) => v + 1); });
          },
        });
        box.current.replaceChildren();
        window.google.accounts.id.renderButton(box.current, { theme: "outline", size: "large", text: "continue_with", shape: "pill", width: 300 });
        setReady(true);
        if (attempt === 0) window.google.accounts.id.prompt();   // One Tap, once per page visit
      } catch { /* Google unavailable: the WhatsApp code still works */ }
    })();
    return () => { active = false; window.google?.accounts.id.cancel(); };
  }, [attempt]);

  return (
    <div className="zb-google" style={ready || error ? undefined : { display: "none" }} aria-busy={busy}>
      <div ref={box} className="zb-google-btn" style={busy ? { pointerEvents: "none", opacity: .6 } : undefined} />
      {busy && <p className="zb-sub" role="status">Signing you in…</p>}
      {error && <p className="zb-err" role="alert">{error}</p>}
      {ready && <div className="zb-or"><span>or use your mobile number</span></div>}
    </div>
  );
}
