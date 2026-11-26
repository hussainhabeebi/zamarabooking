// ZamraBooking service worker: shows fare-alert push notifications (API lib/web-push.ts)
// and opens the search when one is tapped. No caching.
self.addEventListener("push", (event) => {
  let msg = { title: "ZamraBooking", body: "A fare you follow has changed.", url: "/" };
  try { msg = { ...msg, ...event.data.json() }; } catch (e) { /* plain text or empty */ }
  event.waitUntil(self.registration.showNotification(msg.title, {
    body: msg.body, icon: "/icon-192.png", badge: "/icon-192.png", tag: msg.tag, renotify: Boolean(msg.tag),
    data: { url: msg.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) if (w.url === url && "focus" in w) return w.focus();
    return self.clients.openWindow(url);
  })());
});
