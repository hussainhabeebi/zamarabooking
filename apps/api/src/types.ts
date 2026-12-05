import type { KVNamespace, R2Bucket, Queue, D1Database, DurableObjectNamespace } from "@cloudflare/workers-types";
import type { Db } from "@zamrabooking/db";

export interface Env {
  ENVIRONMENT:          string;
  // Customer sign-in OTP by SMS (lib/sms.ts). "test" works outside production only.
  SMS_PROVIDER?:        string;
  PLATFORM_TENANT_SLUG: string;
  SESSIONS_KV:      KVNamespace;
  TENANT_CACHE_KV:  KVNamespace;
  FARE_CACHE_KV:    KVNamespace;
  DOCUMENTS_R2:     R2Bucket;
  PUBLIC_ASSETS_R2: R2Bucket;
  BOOKING_QUEUE:    Queue;
  NOTIFY_QUEUE:     Queue;
  DB:               D1Database;   // Cloudflare D1 (SQLite) — the only database
  TENANT_RATE_LIMITER: DurableObjectNamespace;
  JWT_SECRET:             string;
  GOOGLE_CLIENT_ID?:      string;
  APPLE_CLIENT_ID?:       string;
  APPLE_CLIENT_SECRET?:   string;
  APPLE_REDIRECT_URI?:    string;
  SOCIAL_AUTH_ORIGINS?:   string;
  RIYA_API_KEY:           string;
  RIYA_API_SECRET:        string;
  RIYA_API_BASE_URL:      string;
  TRIPJACK_API_KEY:       string;
  TRIPJACK_API_BASE_URL:  string;
  TRIPJACK_OMS_BASE_URL?: string;  // OMS (book/cancel) base URL — set when proxy only covers FMS
  TRIPJACK_PROXY_KEY:     string;
  AKBAR_GATEWAY_KEY?:     string;  // shared with apps/akbar-gateway (Coolify) for Akbar's IP whitelist
  // "approved" lets Akbar API booking run with PRODUCTION credentials (after UAT certification).
  AKBAR_API_BOOKING_PRODUCTION?: string;
  SERP_API_KEY:           string;
  GEMINI_MODEL?:          string;   // optional override for plain-language search (default gemini-2.5-flash)
  GEMINI_SCAN_MODEL?:     string;   // optional model for document / ticket reading (default GEMINI_MODEL)
  PORTAL_URL?:            string;   // agency portal address for links in emails (default https://portal.zamrabooking.com)
  ADMIN_URL?:             string;   // admin panel address for staff password links (default https://admin.zamrabooking.com)
  DUFFEL_API_KEY:         string;
  ZAMRA_INTEGRATION_KEY: string;
  RAZORPAY_KEY_ID:        string;
  RAZORPAY_KEY_SECRET:    string;
  RAZORPAY_WEBHOOK_SECRET: string;
  NOMOD_API_KEY:          string;
  NOMOD_API_SECRET:       string;
  NOMOD_WEBHOOK_SECRET:   string;
  // PhonePe (optional when set in Admin → Settings → Payments)
  PHONEPE_CLIENT_ID?:        string;
  PHONEPE_CLIENT_SECRET?:    string;
  PHONEPE_CLIENT_VERSION?:   string;
  PHONEPE_ENV?:              string;   // "sandbox" | "production" (default)
  PHONEPE_WEBHOOK_USERNAME?: string;
  PHONEPE_WEBHOOK_PASSWORD?: string;
  RESEND_API_KEY:         string;
  EMAIL_FROM?:            string;   // default sender address (must be verified in Resend), e.g. bookings@zamrabooking.com
  EMAIL_REPLY_TO?:        string;   // default reply-to address
  GEMINI_API_KEY:         string;

  // Static service token for admin app server-to-server calls (any random secret)
  ADMIN_SERVICE_TOKEN?:     string;

  // One-time admin bootstrap (set in Cloudflare dashboard, unset after first use)
  PLATFORM_ADMIN_EMAIL?:    string;
  PLATFORM_ADMIN_PASSWORD?: string;

  // WhatsApp Business Cloud API (Meta) — direct notifications (lib/whatsapp-cloud.ts).
  // Platform-wide fallback; a tenant can set its own number in Admin → Settings → WhatsApp.
  WHATSAPP_CLOUD_ACCESS_TOKEN?: string;   // system-user access token with whatsapp_business_messaging
  WHATSAPP_PHONE_NUMBER_ID?:    string;   // the business phone number's ID (not the number itself)
  WHATSAPP_API_VERSION?:        string;   // Graph API version, default v21.0
  WHATSAPP_APP_SECRET?:         string;   // Meta app secret: verifies /webhooks/whatsapp signatures
  WHATSAPP_VERIFY_TOKEN?:       string;   // any random string, entered in Meta's webhook setup

  // Group fares sheet (lib/group-sheet.ts, docs/group-sheet.md).
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;   // Google Cloud service account key (JSON); the sheet is shared with its email as Editor
  AERODATABOX_API_KEY?:         string;   // flight schedules (RapidAPI key for AeroDataBox)
  AERODATABOX_HOST?:            string;   // default aerodatabox.p.rapidapi.com

  // Web Push (browser / mobile push for fare alerts, lib/web-push.ts, docs/web-push.md)
  VAPID_PUBLIC_KEY?:  string;   // base64url, 65-byte P-256 public key (also shown to browsers)
  VAPID_PRIVATE_KEY?: string;   // base64url, 32-byte private key
  VAPID_SUBJECT?:     string;   // contact, e.g. mailto:support@zamrabooking.com

  // Leadvyne WhatsApp gateway
  LEADVYNE_API_KEY:       string;
  LEADVYNE_API_SECRET:    string;
  LEADVYNE_BASE_URL:      string;
  LEADVYNE_INSTANCE_ID:   string;
  LEADVYNE_WEBHOOK_SECRET: string;
}

export interface Variables {
  db:       Db;
  tenantId: string;
  tenant:   TenantContext;
  userId?:  string;
  userRole?: string;
  agentId?: string;
  partnerApiKeyId?: string;
  partnerName?: string;
  checkoutBookingId?: string;
}

export interface TenantContext {
  id:              string;
  slug:            string;
  name:            string;
  plan:            string;
  region:          string;
  defaultCurrency: string;
  searchRpmLimit:  number;
  bookingRpmLimit: number;
  supplierConfigs: SupplierConfigEntry[];
  paymentConfig:   PaymentConfig | null;
}

export interface SupplierConfigEntry {
  supplier:    string;
  isEnabled:   boolean;
  priority:    number;
  credentials: Record<string, string> | null;
  timeoutMs:   number;
  maxRetries:  number;
}

export interface PaymentConfig {
  razorpay?: { keyId: string; keySecret: string };
  nomod?:    { apiKey: string; apiSecret: string };
}

