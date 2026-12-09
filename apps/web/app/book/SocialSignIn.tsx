"use client";

import { useEffect, useRef, useState } from "react";

import { APPLE_SCRIPT, GOOGLE_SCRIPT, completeSocial, loadScript, socialProviders, startSocial, type SocialChallenge as Challenge, type SocialResult as Result } from "../lib/social-signin";

export default function SocialSignIn({ apiUrl, onSuccess }: { apiUrl: string; onSuccess: (result: Result) => void }) {
  const googleButton = useRef<HTMLDivElement>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const [apple, setApple] = useState<Challenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [available, setAvailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  async function complete(provider: "google" | "apple", challenge: Challenge, idToken: string, extra: object = {}) {
    setBusy(true); setError("");
    try {
      onSuccessRef.current(await completeSocial(apiUrl, provider, challenge, idToken, extra));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed. Your details are still here.");
      setAttempt((v) => v + 1);
    } finally { setBusy(false); }
  }

  useEffect(() => {
    let active = true;
    setApple(null);
    const prepare = (provider: "google" | "apple") => startSocial(apiUrl, provider);
    void (async () => {
      try {
        const providers = await socialProviders(apiUrl);
        if (!active) return;
        setAvailable(providers.google || providers.apple);
        const results = await Promise.allSettled([
          providers.google ? (async () => {
            await loadScript(GOOGLE_SCRIPT);
            const challenge = await prepare("google");
            if (!active || !googleButton.current || !window.google) return;
            window.google.accounts.id.initialize({ client_id: challenge.clientId, nonce: challenge.nonce, auto_select: false,
              callback: (r) => { if (active) void complete("google", challenge, r.credential); } });
            googleButton.current.replaceChildren();
            window.google.accounts.id.renderButton(googleButton.current, { theme: "outline", size: "large", text: "continue_with" });
          })() : Promise.resolve(),
          providers.apple ? (async () => {
            await loadScript(APPLE_SCRIPT);
            const challenge = await prepare("apple");
            if (active) setApple(challenge);
          })() : Promise.resolve(),
        ]);
        if (active && results.some((r) => r.status === "rejected")) setError("One sign-in option couldn't load. Continue as a guest or retry.");
      } catch { /* Guest and email sign-in remain available if config lookup fails. */ }
    })();
    return () => { active = false; window.google?.accounts.id.cancel(); };
  }, [apiUrl, attempt]);

  async function signInApple() {
    if (!apple || !window.AppleID || busy) return;
    setBusy(true); setError("");
    try {
      window.AppleID.auth.init({ clientId: apple.clientId, scope: "name email", redirectURI: apple.redirectUri!,
        state: apple.challengeId, nonce: apple.nonce, usePopup: true });
      const result = await window.AppleID.auth.signIn();
      await complete("apple", apple, result.authorization.id_token, {
        code: result.authorization.code, state: result.authorization.state,
        name: [result.user?.name?.firstName, result.user?.name?.lastName].filter(Boolean).join(" ") || undefined,
      });
    } catch { setError("Apple sign-in wasn't completed. You can try again or continue as a guest."); setAttempt((v) => v + 1); }
    finally { setBusy(false); }
  }

  return (
    <div aria-busy={busy}>
      {available && <p className="signinNote">Sign in or create your customer account. No password needed.</p>}
      <div className="socialButtons" style={busy ? { pointerEvents: "none", opacity: .6 } : undefined}>
        <div ref={googleButton} />
        {apple && <button type="button" className="appleButton" onClick={signInApple} disabled={busy}>Continue with Apple</button>}
      </div>
      {busy && <p role="status">Signing in…</p>}
      {error && <p role="alert">{error} <button type="button" className="linkBtn" onClick={() => { setError(""); setAttempt((v) => v + 1); }}>Retry sign-in</button></p>}
    </div>
  );
}
