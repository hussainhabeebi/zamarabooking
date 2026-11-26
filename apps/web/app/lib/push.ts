// Browser push notifications for fare alerts (service worker /sw.js, API GET /api/fares/push-key).
const API = process.env.NEXT_PUBLIC_API_URL ?? "https://api.zamrabooking.com";

export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const toKey = (b64: string) => {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

// Asks permission and returns this device's subscription (JSON), or an error message.
export async function subscribeToPush(): Promise<{ subscription: PushSubscriptionJSON } | { error: string }> {
  if (!pushSupported()) return { error: "This browser doesn't support notifications. On iPhone, add ZamraBooking to your home screen first." };
  const res = await fetch(`${API}/api/fares/push-key`, { headers: { "x-tenant-slug": "zamra" } }).catch(() => null);
  if (!res?.ok) return { error: "Notifications aren't available right now." };
  const { publicKey } = await res.json() as { publicKey: string };
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { error: "Notifications are blocked for this site. Allow them in your browser settings." };
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const sub = existing ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(publicKey) });
  return { subscription: sub.toJSON() };
}
