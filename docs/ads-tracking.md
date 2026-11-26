# Ads, retargeting and audiences

Brings back customers who searched but didn't book, using **Meta Pixel + Conversions API** and
**Google (GA4, Google Ads conversions and remarketing)**. Example: someone searches Calicut → Dubai and
leaves; the next day they see a ZamraBooking ad for that route on Facebook or Instagram.

**Ships OFF.** Nothing loads and no banner shows until a full admin turns it on in
**Admin → Settings → Ads & Tracking** and enters the IDs.

## What runs where

| Piece | Where | Notes |
|---|---|---|
| Cookie banner | `apps/web/app/components/Tracking.tsx` | *Accept all* / *Reject* / *Choose* (analytics and advertising separately). *Cookie settings* in the footer reopens it. Turning a choice off reloads the page so its tags stop. |
| Google Consent Mode v2 | same | Everything starts as `denied` and is granted per choice. |
| GA4, Google Ads, GTM, Meta Pixel | same | Loaded only after consent. The Meta Pixel and Google Ads need *advertising*; GA4 needs *analytics*. A browser that sends **Global Privacy Control** has advertising off unless the visitor ticks it. |
| Events | `apps/web/app/lib/tracking.ts` | See the table below. |
| Meta Conversions API | `apps/api/src/lib/ads-tracking.ts` | Server-side `Purchase` when the payment is captured (queue). Sent only when the visitor accepted advertising cookies. The booking request carries `ads: { consent, fbp, fbc }`, kept 14 days in KV. Email and phone are SHA-256 hashed. The event id is the booking id, so Meta merges it with the browser's `Purchase`. Sent once per booking. |
| IDs for the website | `GET /api/analytics/ads-config` | IDs only; the Conversions API token never leaves the server. Cached for 5 minutes. |

## Events

Every event carries `origin`, `destination`, `route` (`CCJ-DXB`), `departure_date`,
`days_to_departure` and the number of travellers. Meta events also use the standard travel fields
(`content_type: flight`, `origin_airport`, `destination_airport`, `departing_departure_date`, …).

| Journey step | GA4 / Google Ads | Meta |
|---|---|---|
| Search results shown | `search` (+ Ads `view_search_results`) | `Search` |
| Fare chosen (booking page opened) | `view_item` | `ViewContent` |
| Booking submitted | `begin_checkout` | `InitiateCheckout` |
| Fare alert created | `generate_lead` (+ optional Ads conversion) | `Lead` |
| Payment succeeded | `purchase` (+ Ads purchase conversion) | `Purchase` (browser + Conversions API) |

## Audience segmentation (built in Meta and Google Ads from these events)

| Audience | Rule (last 30 days unless noted) |
|---|---|
| Searched a route, didn't book | `Search` where `route = CCJ-DXB`, excluding `Purchase` |
| Destination interest | `Search` where `destination = DXB` (any origin) |
| Travelling soon | `Search` where `days_to_departure ≤ 21` |
| Checkout abandoners | `InitiateCheckout`, excluding `Purchase` (7 days) |
| Fare-alert subscribers | `Lead` |
| Past customers (exclude, or upsell return trips) | `Purchase` (180 days) |

Example ad copy for the first audience: *"കാലിക്കറ്റിൽ നിന്ന് ദുബായിലേക്ക് യാത്ര ചെയ്യാൻ പദ്ധതിയുണ്ടോ? മികച്ച
നിരക്കിൽ നിങ്ങളുടെ വിമാന ടിക്കറ്റുകൾ ZamraBooking.com വഴി ബുക്ക് ചെയ്യൂ."*

## Setup

1. **Meta Events Manager**: create or choose the Pixel, then copy the Pixel ID. *Settings → Conversions API →
   Generate access token*. Verify the zamrabooking.com domain in Business Settings.
2. **GA4**: copy the measurement ID (`G-…`). **Google Ads**: copy the tag ID (`AW-…`) and the conversion
   labels (Purchase, and optionally Lead). Link GA4 and Google Ads to share audiences.
3. Admin → Settings → Ads & Tracking: enter the IDs and the token, then tick *Turn on tracking* and save.
4. Test in Meta's *Test events* tab with the test event code. Remove the code afterwards.

## Privacy

- Nothing that identifies a visitor is sent to Google or Meta without consent. Our own search analytics
  (`docs/search-analytics.md`) is separate and unchanged.
- Only hashed email and phone go to Meta, and only for paid bookings whose visitor accepted advertising
  cookies.
- **Before you turn this on**, the privacy policy needs a paragraph like the draft below, approved by your
  legal adviser:

> With your permission (cookie banner), we use cookies from Google (Analytics, Ads) and Meta (Facebook,
> Instagram) to measure our website and show you ZamraBooking offers based on the routes you searched.
> When you pay for a booking, we may also send Meta a scrambled (hashed) copy of your email and phone number
> so that the purchase is counted and you are not shown ads for a trip you already booked. You can change
> your choice at any time under "Cookie settings" at the bottom of every page.
