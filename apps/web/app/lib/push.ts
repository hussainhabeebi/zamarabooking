// Browser push notifications for fare alerts (service worker /sw.js, API GET /api/fares/push-key).
//
// iPhone / iPad: Safari supports Web Push only for a site added to the Home Screen (iOS / iPadOS 16.4+),
// opened from its Home Screen icon. In a normal Safari tab there is no PushManager, so the alert form
// shows how to add ZamraBooking to the Home Screen instead of the checkbox (pushHelp below).
const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";

export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** iPhone / iPad (iPadOS reports itself as a Mac with touch). */
export const isIos = () =>
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

/** Opened from the Home Screen (installed web app) rather than a browser tab. */
export const isStandalone = () =>
  typeof window !== "undefined" &&
  ((navigator as Navigator & { standalone?: boolean }).standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true);

/** What the alert form should offer on this device. */
export type PushHelp = "ready" | "ios-add-to-home" | "ios-update" | "none";
export function pushHelp(): PushHelp {
  if (pushSupported()) return "ready";
  if (isIos()) return isStandalone() ? "ios-update" : "ios-add-to-home";
  return "none";
}

const toKey = (b64: string) => {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

/** Registers the service worker early, so subscribing after the tap is quick (safe to call repeatedly). */
export function preparePush() {
  if (pushSupported()) navigator.serviceWorker.register("/sw.js").catch(() => {});
}

// Asks permission and returns this device's subscription (JSON), or an error message.
// Must be called straight from the customer's tap: Safari only shows the permission prompt during
// a user gesture, so the permission is requested BEFORE any network call.
export async function subscribeToPush(): Promise<{ subscription: PushSubscriptionJSON } | { error: string }> {
  if (!pushSupported()) {
    return { error: isIos()
      ? "On iPhone, add ZamraBooking to your Home Screen and open it from there to get notifications (iOS 16.4 or later)."
      : "This browser doesn't support notifications." };
  }
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") {
    return { error: isIos()
      ? "Notifications are off for ZamraBooking. Turn them on in Settings → Notifications → ZamraBooking."
      : "Notifications are blocked for this site. Allow them in your browser settings." };
  }
  const res = await fetch(`${API}/api/fares/push-key`, { headers: { "x-tenant-slug": "zamra" } }).catch(() => null);
  if (!res?.ok) return { error: "Notifications aren't available right now." };
  const { publicKey } = await res.json() as { publicKey: string };
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const sub = existing ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(publicKey) });
  return { subscription: sub.toJSON() };
}
