import type { Metadata } from "next";

// Status lookup by reference + mobile number: kept out of search engines (lib/seo.ts).
export const metadata: Metadata = { title: "Visa application status | ZamraBooking", robots: { index: false, follow: true } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
