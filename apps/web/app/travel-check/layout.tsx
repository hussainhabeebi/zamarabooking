import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Baggage checker & travel assistance | ZamraBooking",
  description: "Check your baggage allowance and travel requirements before you fly from Kerala to the Gulf and beyond.",
  alternates: { canonical: "/travel-check" },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
