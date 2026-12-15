"use client";
import { useEffect, useState } from "react";
import { api } from "./api";

export interface SiteSettings {
  siteName: string; tagline: string; about: string; whatsapp: string; phone: string; email: string; address: string;
  paymentInstructions: string; upiId: string; bookingPortalUrl: string; directCriteria: string; directMinLevel: string;
}
export interface Course {
  id: string; slug: string; title: string; summary: string | null; description: string | null; level: string | null; duration: string | null;
  price: number; currency: string; highlights: string[]; mentorId: string | null;
}
export interface Mentor { id: string; name: string; expertise: string | null; bio: string | null }
export interface Site { settings: SiteSettings; courses: Course[]; mentors: Mentor[]; freelancers: number; starLevels: { key: string; label: string; min: number }[] }

let cache: Promise<Site> | null = null;

/** Public site content (settings, courses, mentors), loaded once per page view. */
export function useSite() {
  const [site, setSite] = useState<Site | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    cache ??= api<Site>("/api/b2f/public/site", { auth: false });
    cache.then(setSite).catch((e) => { cache = null; setError(e.message); });
  }, []);
  return { site, error };
}

export const waLink = (phone: string, text = "Hello ZAMRA B2F, I would like to know more.") =>
  `https://wa.me/${phone.replace(/\D/g, "").replace(/^(\d{10})$/, "91$1")}?text=${encodeURIComponent(text)}`;
