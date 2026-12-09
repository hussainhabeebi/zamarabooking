"use client";
// "Continue with Google" on the sign-in page, beside the WhatsApp code. Hidden until Google sign-in is set up
// on the API (GOOGLE_CLIENT_ID). The session lasts a year on this device, like the WhatsApp code.
import { useEffect, useRef, useState } from "react";
import { GOOGLE_SCRIPT, completeSocial, loadScript, saveSocialSession, socialProviders, startSocial } from "../../lib/social-signin";

const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";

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
          client_id: challenge.clientId, nonce: challenge.nonce, auto_select: false, context: "signin",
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
      } catch { /* Google unavailable: the WhatsApp code still works */ }
    })();
    return () => { active = false; window.google?.accounts.id.cancel(); };
  }, [attempt]);

  return (
    <div className="zb-google" hidden={!ready && !error} aria-busy={busy}>
      <div ref={box} className="zb-google-btn" style={busy ? { pointerEvents: "none", opacity: .6 } : undefined} />
      {busy && <p className="zb-sub" role="status">Signing you in…</p>}
      {error && <p className="zb-err" role="alert">{error}</p>}
      {ready && <div className="zb-or"><span>or use your mobile number</span></div>}
    </div>
  );
}
