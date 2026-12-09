import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./site-shell.css";
import SiteNav from "./components/SiteNav";
import GoogleOneTap from "./components/GoogleOneTap";
import SiteFooter from "./components/SiteFooter";
import Tracking from "./components/Tracking";
import ReferralCapture from "./components/ReferralCapture";
import { DEFAULT_DESCRIPTION, DEFAULT_TITLE, SITE_URL } from "./lib/seo";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: DEFAULT_TITLE,
  description: DEFAULT_DESCRIPTION,
  applicationName: "ZamraBooking",
  openGraph: {
    // No og:title / og:description here: Facebook and WhatsApp then use each page's own <title> and description.
    type: "website", siteName: "ZamraBooking", locale: "en_IN",
    images: [{ url: "/hero/zamra-aircraft.webp", alt: "ZamraBooking flights" }],
  },
  twitter: { card: "summary_large_image", images: ["/hero/zamra-aircraft.webp"] },
  manifest: "/manifest.json",
  icons: {
    icon: [{ url: "/favicon.ico", sizes: "any" }, { url: "/icon.png", type: "image/png", sizes: "512x512" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: { capable: true, statusBarStyle: "default", title: "ZamraBooking" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: "#0D4B96",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://images.unsplash.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://images.unsplash.com" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <header className="site-header zamra-header">
          <a href="/" className="site-logo-link">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="Zamra Travels" height={34} className="site-logo" />
            <span className="site-brand-name">ZamraBooking</span>
          </a>
          <SiteNav />
        </header>
        {children}
        <SiteFooter />
        <Tracking />
        <ReferralCapture />
        <GoogleOneTap />
      </body>
    </html>
  );
}
