import type { Metadata } from "next";

// Application form with personal details: kept out of search engines (lib/seo.ts).
export const metadata: Metadata = { title: "Apply for a visa | ZamraBooking", robots: { index: false, follow: true } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
