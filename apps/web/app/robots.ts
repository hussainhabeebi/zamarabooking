import type { MetadataRoute } from "next";
import { PRIVATE_PATHS, SITE_URL } from "./lib/seo";

// /robots.txt — everything public may be crawled except personal, payment and live-search pages.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: PRIVATE_PATHS }],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
