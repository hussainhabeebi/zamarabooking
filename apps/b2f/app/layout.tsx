import type { Metadata, Viewport } from "next";
import "./b2f.css";

export const metadata: Metadata = {
  title: { default: "ZAMRA B2F — Learn flight ticketing, start your freelance ticketing business", template: "%s · ZAMRA B2F" },
  description: "ZAMRA B2F by ZAMRA TRAVELS: flight ticketing training, practical ticketing, booking support for your customers and tools to grow your freelance ticketing business.",
  icons: { icon: "/logo.png", apple: "/logo.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 5, themeColor: "#0D4B96" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
