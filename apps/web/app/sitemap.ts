import type { MetadataRoute } from "next";
import { SITE_URL, SITEMAP_PAGES } from "./lib/seo";

// /sitemap.xml — the public pages Google should index (lib/seo.ts).
export default function sitemap(): MetadataRoute.Sitemap {
  return SITEMAP_PAGES.map(([path, changeFrequency, priority]) => ({
    url: `${SITE_URL}${path === "/" ? "" : path}`,
    changeFrequency,
    priority,
  }));
}
