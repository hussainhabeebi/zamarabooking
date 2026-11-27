# Push notifications (fare alerts)

Customers can get the price-drop alert as a **push notification** on their phone or computer, alongside
WhatsApp and email. On the search page, the fare-alert form shows *"Also notify me on this device"*.
Ticking it asks the browser for permission and stores the device's push subscription with the alert.

| | |
|---|---|
| Browsers | Chrome, Edge, Firefox and Samsung Internet on Android and desktop. iPhone / iPad: only for ZamraBooking added to the Home Screen and opened from there (iOS / iPadOS 16.4+). In a normal Safari tab the alert form shows the *Add to Home Screen* steps instead of the checkbox; on older iOS it says an update is needed. |
| Server | `apps/api/src/lib/web-push.ts`: standard Web Push, VAPID (RFC 8292) + `aes128gcm` encryption (RFC 8291). No third-party service. Only real push-service hosts (Google, Mozilla, Microsoft, Apple) are accepted. |
| Website | `public/sw.js` shows the notification; tapping it opens a fresh search for the route and date. `app/lib/push.ts` subscribes. |
| Sent | `sendFareAlerts` (`lib/fare-insights.ts`), with the same price rules as WhatsApp / email. A subscription the browser removed (HTTP 404 / 410) is dropped. |
| Admin | Analytics → Fare alerts shows which alerts have push. |

## Setup (one time)

```
node apps/api/scripts/vapid-keys.mjs          # prints a new key pair
cd apps/api
pnpm exec wrangler secret put VAPID_PUBLIC_KEY
pnpm exec wrangler secret put VAPID_PRIVATE_KEY
pnpm exec wrangler secret put VAPID_SUBJECT   # mailto:support@zamrabooking.com
```

Until the keys are set, `GET /api/fares/push-key` answers 404 and the checkbox shows an error when it is ticked.
Don't change the keys later: existing subscriptions stop working.

Safari shows the permission prompt only straight after the customer's tap, so `subscribeToPush` asks for
permission before any network call. The manifest (`public/manifest.json`, `display: standalone`) and the
Apple touch icon make the Home Screen app.

This is browser push. A native app (Firebase / APNs) would need an app first.
