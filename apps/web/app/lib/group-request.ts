// Group fare booking requests on the website (docs/group-requests.md): sheet group fares are not paid
// online. The booking page saves a request as soon as it opens, then REQUEST FOR BOOKING submits it.

export interface GroupRequest {
  id: string; requestNo: string; status: string; submitted: boolean;
  name: string | null; phone: string | null;
  adults: number; children: number; infants: number;
  fareTotal: number | null; currency: string;
}

const KEY = "zb_group_key";
const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** This browser's key, so a guest's request is found again (and only by them). Not used for tracking. */
export function browserKey(store: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): string {
  try {
    const saved = store?.getItem(KEY);
    if (saved && KEY_RE.test(saved)) return saved;
    const fresh = crypto.randomUUID().replace(/-/g, "");
    store?.setItem(KEY, fresh);
    return fresh;
  } catch {
    return crypto.randomUUID().replace(/-/g, "");
  }
}

/** "+91 98470 12345", "9847012345" → a WhatsApp number we can accept, or why not. */
export function checkWhatsApp(v: string): string | null {
  const digits = v.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return "Please enter a valid WhatsApp number with country code, e.g. +91 98765 43210.";
  return null;
}

/** wa.me link with the request already typed, for customers who prefer to message us themselves. */
export function whatsappLink(href: string, f: { requestNo?: string | null; origin: string; destination: string; date: string; flight: string; travellers: string; name?: string | null }) {
  const lines = [
    "Hello Zamra, I'd like to book this group fare:",
    `${f.origin} → ${f.destination}${f.date ? ` · ${f.date}` : ""}`,
    f.flight ? `Flight: ${f.flight}` : "",
    f.travellers ? `Travellers: ${f.travellers}` : "",
    f.requestNo ? `Request: ${f.requestNo}` : "",
    f.name ? `Name: ${f.name}` : "",
  ].filter(Boolean);
  return `${href}?text=${encodeURIComponent(lines.join("\n"))}`;
}
