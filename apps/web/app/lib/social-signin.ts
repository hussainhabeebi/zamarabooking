// Google / Apple sign-in helpers shared by the checkout buttons (book/SocialSignIn.tsx) and the sign-in page's
// Google button + One Tap (login/GoogleButton.tsx). The API checks the provider's token (routes/social-auth.ts) and
// returns a customer session that lasts a year, like the WhatsApp-code sign-in.
import { SESSION_COOKIE } from "./login-gate";

export type SocialProvider = "google" | "apple";
export type SocialChallenge = { challengeId: string; nonce: string; clientId: string; redirectUri?: string; proof: string };
export type SocialResult = { token: string; expiresIn?: number; customer: { name: string | null; email: string | null } };
type AppleResponse = { authorization: { id_token: string; code: string; state: string }; user?: { name?: { firstName?: string; lastName?: string } } };

declare global {
  interface Window {
    google?: { accounts: { id: {
      initialize: (options: {
        client_id: string; nonce: string; callback: (result: { credential: string }) => void; auto_select: boolean;
        cancel_on_tap_outside?: boolean; itp_support?: boolean; use_fedcm_for_prompt?: boolean; context?: "signin" | "signup" | "use";
      }) => void;
      renderButton: (node: HTMLElement, options: { theme: string; size: string; text: string; width?: number; shape?: string }) => void;
      prompt: () => void;
      cancel: () => void;
    } } };
    AppleID?: { auth: { init: (options: { clientId: string; scope: string; redirectURI: string; state: string; nonce: string; usePopup: boolean }) => void;
      signIn: () => Promise<AppleResponse> } };
  }
}

const HEADERS = { "Content-Type": "application/json", "x-tenant-slug": "zamra" };
export const GOOGLE_SCRIPT = "https://accounts.google.com/gsi/client";
export const APPLE_SCRIPT = "https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js";

const scripts = new Map<string, Promise<void>>();
export function loadScript(src: string) {
  if (!scripts.has(src)) scripts.set(src, new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src; script.async = true;
    const timer = window.setTimeout(() => { scripts.delete(src); reject(new Error("Sign-in took too long to load.")); }, 12000);
    script.onload = () => { clearTimeout(timer); resolve(); };
    script.onerror = () => { clearTimeout(timer); scripts.delete(src); script.remove(); reject(new Error("Sign-in could not load.")); };
    document.head.appendChild(script);
  }));
  return scripts.get(src)!;
}

/** Which providers the API has set up (hidden when not configured). */
export async function socialProviders(apiUrl: string): Promise<{ google: boolean; apple: boolean }> {
  try {
    const res = await fetch(`${apiUrl}/api/auth/social/providers`, { headers: { "x-tenant-slug": "zamra" }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return { google: false, apple: false };
    const d = await res.json() as { google?: boolean; apple?: boolean };
    return { google: !!d.google, apple: !!d.apple };
  } catch { return { google: false, apple: false }; }
}

/** A single-use sign-in challenge (nonce + proof), valid for 5 minutes. */
export async function startSocial(apiUrl: string, provider: SocialProvider): Promise<SocialChallenge> {
  const proof = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof));
  const proofHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const res = await fetch(`${apiUrl}/api/auth/social/start`, {
    method: "POST", headers: HEADERS, body: JSON.stringify({ provider, proofHash }), signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error("Sign-in is unavailable right now.");
  return { ...await res.json(), proof } as SocialChallenge;
}

export async function completeSocial(apiUrl: string, provider: SocialProvider, challenge: SocialChallenge, idToken: string, extra: object = {}): Promise<SocialResult> {
  const res = await fetch(`${apiUrl}/api/auth/social/complete`, {
    method: "POST", headers: HEADERS,
    body: JSON.stringify({ provider, challengeId: challenge.challengeId, proof: challenge.proof, idToken, ...extra }),
    signal: AbortSignal.timeout(20000),
  });
  const result = await res.json().catch(() => ({})) as SocialResult & { error?: string };
  if (!res.ok || !result.token) throw new Error(result.error ?? "Sign-in failed. Please try again.");
  return result;
}

/** Keep the session on this device (the same cookie as the WhatsApp-code sign-in) and tell the header. */
export function saveSocialSession(result: SocialResult) {
  document.cookie = `${SESSION_COOKIE}=${result.token}; Path=/; SameSite=Lax; Secure; Max-Age=${result.expiresIn ?? 365 * 86400}`;
  try { localStorage.removeItem("zb_onetap_signed_out"); } catch {}
  window.dispatchEvent(new Event("zamrabooking:profile-updated"));
}
