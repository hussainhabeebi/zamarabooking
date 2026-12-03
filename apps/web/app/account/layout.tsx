import type { Metadata } from "next";

// Personal / payment / live-search pages: kept out of search engines (lib/seo.ts).
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
