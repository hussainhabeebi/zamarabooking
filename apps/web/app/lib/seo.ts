// Search-engine basics (sitemap.ts, robots.ts, page metadata). The live site is served on the bare
// domain (www does not resolve), so that is the canonical address Google should index.
import { HOTELS_ENABLED } from "./features";

export const SITE_URL = "https://zamrabooking.com";

export const DEFAULT_TITLE = "ZamraBooking – Flights from Kerala to the Gulf & worldwide";
export const DEFAULT_DESCRIPTION =
  "Compare and book flights from Kochi, Kozhikode (Calicut), Kannur and Thiruvananthapuram to Dubai, Abu Dhabi, Doha, " +
  "Jeddah, Muscat and more. Clear baggage details and WhatsApp support from Zamra Travels, Malappuram.";

/** Public pages listed in the sitemap: [path, how often it changes, priority]. */
export const SITEMAP_PAGES: [string, "daily" | "weekly" | "monthly" | "yearly", number][] = [
  ["/", "daily", 1],
  ["/group-fares", "daily", 0.8],
  ["/visa", "weekly", 0.8],
  ["/travel-check", "monthly", 0.6],
  ["/about", "yearly", 0.5],
  ["/contact", "yearly", 0.5],
  ["/refund-policy", "yearly", 0.3],
  ["/terms", "yearly", 0.3],
  ["/privacy", "yearly", 0.3],
  ["/shipping-policy", "yearly", 0.2],
];

/**
 * Not for search engines: personal pages, sign-in, payment, and live search results. Search result
 * URLs run a live supplier search on every visit, so crawlers must not open them (Akbar look-to-book).
 */
export const PRIVATE_PATHS = [
  "/search", "/book", "/checkout", "/pay", "/trips", "/account", "/wallet",
  "/login", "/signup", "/forgot-password", "/reset-password", "/admin", "/api/",
  "/insurance/booking", "/hotels/book",
  ...(HOTELS_ENABLED ? [] : ["/hotels"]),
];
