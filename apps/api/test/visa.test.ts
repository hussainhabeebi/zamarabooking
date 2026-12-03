import test, { before } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { createTestDb, type TestSql } from "./fixtures/d1-sqlite.js";
import { visaRoutes } from "../src/routes/visa.js";
import { visaAdminRoutes } from "../src/routes/admin/visa.js";
import { estimateVisaAmount, visaReference, VISA_APPLY_PER_IP_HOUR, statusMessage } from "../src/lib/visa.js";
import { sectionFor, staffCanOpen } from "../src/lib/admin-access.js";

const T = "visa-tenant";
let db: any, pg: TestSql;
function memoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    async get(k: string, t?: string) { const v = store.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; },
    async put(k: string, v: string) { store.set(k, v); },
    async delete(k: string) { store.delete(k); },
  };
}
function memoryR2() {
  const store = new Map<string, { body: ArrayBuffer; type?: string }>();
  return {
    store,
    async put(k: string, v: ArrayBuffer, o?: { httpMetadata?: { contentType?: string } }) { store.set(k, { body: v, type: o?.httpMetadata?.contentType }); },
    async get(k: string) { const o = store.get(k); return o ? { body: new Blob([o.body]).stream() } : null; },
  };
}
const env: any = { SESSIONS_KV: memoryKv(), TENANT_CACHE_KV: memoryKv(), DOCUMENTS_R2: memoryR2(), JWT_SECRET: "s", ENVIRONMENT: "test" };
const app = () => new Hono<any>()
  .use("*", async (c, next) => { c.set("db", db); c.set("tenantId", T); c.set("userRole", "SUPER_ADMIN"); await next(); })
  .route("/visa", visaRoutes).route("/admin/visa", visaAdminRoutes);
const json = (path: string, method = "GET", body?: unknown) => app().request(path, {
  method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
}, env);
function applyForm(fields: Record<string, string>, files = [{ name: "passport.pdf", type: "application/pdf", label: "Passport copy" }]) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  for (const x of files) { f.append("files", new File([new Uint8Array([1, 2, 3])], x.name, { type: x.type })); f.append("labels", x.label); }
  return f;
}
const apply = (form: FormData, ip = "5.5.5.5") => app().request("/visa/apply", { method: "POST", body: form, headers: { "cf-connecting-ip": ip } }, env);

let umrahId = "";

before(async () => {
  ({ db, pg } = createTestDb());
  await pg.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Visa', 'visa')`, [T]);
});

test("reference and price estimate", () => {
  assert.match(visaReference(), /^VZ-[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(estimateVisaAmount({ adultPrice: 12800, childPrice: 12800 }, 2, 1), 38400);
  assert.equal(estimateVisaAmount({ adultPrice: 1000, childPrice: null }, 1, 2), 3000);   // child falls back to adult price
  assert.equal(estimateVisaAmount({ adultPrice: null, childPrice: null }, 1, 0), null);   // price on request
  const msg = statusMessage({ name: "Ravi", reference: "VZ-ABCDEF", service: { name: "Umrah visa" } as any, status: "APPROVED", adminNote: "Visa attached", quotedAmount: 12800, currency: "INR" }, (n) => `₹${n}`);
  assert.match(msg, /Umrah visa application VZ-ABCDEF with ZamraBooking: Approved/);
  assert.match(msg, /Amount: ₹12800/);
});

test("staff need the visa section", () => {
  assert.equal(sectionFor("/api/admin/visa/applications"), "visa");
  assert.equal(staffCanOpen("/api/admin/visa/services", ["visa"]), true);
  assert.equal(staffCanOpen("/api/admin/visa/services", ["bookings"]), false);
});

test("starter price list: added once; website shows active services only", async () => {
  const r = await json("/admin/visa/services/starter", "POST");
  assert.equal(r.status, 201);
  const { services } = await r.json() as any;
  assert.equal(services.length, 4);
  assert.equal((await json("/admin/visa/services/starter", "POST")).status, 409);
  const apostille = services.find((s: any) => s.name === "Apostille");
  assert.equal(apostille.category, "DOCUMENT");
  umrahId = services.find((s: any) => s.name === "Umrah visa").id;
  const off = await json(`/admin/visa/services/${apostille.id}`, "PATCH", { active: false });
  assert.equal(off.status, 200);
  const pub = await (await json("/visa/services")).json() as any;
  assert.deepEqual(pub.services.map((s: any) => s.name).sort(), ["Dubai visit visa – 30 days", "Dubai visit visa – 60 days", "Umrah visa"]);
  const dubai = pub.services.find((s: any) => s.name === "Dubai visit visa – 30 days");
  assert.equal(dubai.adultPrice, null);
  assert.deepEqual(dubai.requirements, ["Passport copy", "Photo", "Passport cover page"]);
  assert.equal(pub.services[0].active, undefined);   // admin-only fields not shown
});

test("admin can set the Dubai prices and add a service", async () => {
  const pub = await (await json("/visa/services")).json() as any;
  const dubai = pub.services.find((s: any) => s.name === "Dubai visit visa – 30 days");
  const r = await json(`/admin/visa/services/${dubai.id}`, "PATCH", { adultPrice: 6500, childPrice: 6000 });
  assert.equal((await r.json() as any).service.adultPrice, 6500);
  const add = await json("/admin/visa/services", "POST", { country: "Oman", name: "Oman tourist visa", duration: "3–5 days", adultPrice: 4000, requirements: ["Passport copy", "Photo"] });
  assert.equal(add.status, 201);
  assert.equal((await json("/admin/visa/services", "POST", { country: "O", name: "x" })).status, 400);
});

test("apply: checks the form and the documents", async () => {
  const ok = { serviceId: umrahId, name: "Ravi Kumar", phone: "9846606766", adults: "2", children: "0" };
  assert.equal((await apply(applyForm({ ...ok, serviceId: "nope" }))).status, 400);
  assert.equal((await apply(applyForm({ ...ok, phone: "123" }))).status, 400);
  assert.equal((await apply(applyForm({ ...ok, adults: "0" }))).status, 400);
  assert.equal((await apply(applyForm(ok, []))).status, 400);
  assert.equal((await apply(applyForm(ok, [{ name: "x.exe", type: "application/x-msdownload", label: "Passport" }]))).status, 400);
});

let ref = "";
let appId = "";
test("apply: saves the application, documents go to private storage, price estimated", async () => {
  const r = await apply(applyForm({ serviceId: umrahId, name: " Ravi  <b>Kumar</b> ", phone: "+91 98466 06766", email: "ravi@example.com", adults: "2", children: "0", travelDate: "2027-01-15" },
    [{ name: "passport.pdf", type: "application/pdf", label: "Passport copy" }, { name: "iqama.jpg", type: "image/jpeg", label: "Iqama copy" }]));
  assert.equal(r.status, 201);
  const d = await r.json() as any;
  assert.match(d.reference, /^VZ-/);
  assert.equal(d.estimatedAmount, 25600);
  ref = d.reference; appId = d.id;
  const [row] = (await pg.query(`SELECT name, phone, status, adults, travel_date, estimated_amount, attachments, service FROM visa_applications WHERE id = $1`, [d.id])).rows;
  assert.equal(row.name, "Ravi b Kumar /b");
  assert.equal(row.phone, "+919846606766");
  assert.equal(row.status, "NEW");
  assert.equal(Number(row.estimated_amount), 25600);
  const parse = (v: any) => (typeof v === "string" ? JSON.parse(v) : v);
  const att = parse(row.attachments);
  assert.deepEqual(att.map((a: any) => a.label), ["Passport copy", "Iqama copy"]);
  assert.ok(att.every((a: any) => a.key.startsWith(`visa-applications/${T}/${ref}/`) && env.DOCUMENTS_R2.store.has(a.key)));
  assert.equal(parse(row.service).name, "Umrah visa");   // price list kept as it was when applying
});

test("status check needs the reference and the same mobile number", async () => {
  assert.equal((await json(`/visa/status?ref=${ref}&phone=9999999999`)).status, 404);
  assert.equal((await json(`/visa/status?ref=bad&phone=9846606766`)).status, 400);
  const d = await (await json(`/visa/status?ref=${ref.toLowerCase()}&phone=09846606766`)).json() as any;
  assert.equal(d.status, "NEW");
  assert.equal(d.statusLabel, "Received");
  assert.equal(d.documents, 2);
  assert.equal(d.internalNote, undefined);
  assert.equal(d.phone, undefined);
});

test("admin: list, update status with price and note, open a document", async () => {
  const list = await (await json(`/admin/visa/applications?status=NEW`)).json() as any;
  assert.equal(list.total, 1);
  assert.equal(list.counts.NEW, 1);
  assert.equal((await (await json(`/admin/visa/applications?q=${ref}`)).json() as any).total, 1);
  const r = await json(`/admin/visa/applications/${appId}`, "PATCH", { status: "APPROVED", quotedAmount: 25000, adminNote: "Your visa is ready", internalNote: "paid by UPI", notify: false });
  assert.equal(r.status, 200);
  const a = (await r.json() as any).application;
  assert.equal(a.status, "APPROVED");
  assert.equal(a.quotedAmount, 25000);
  const pub = await (await json(`/visa/status?ref=${ref}&phone=9846606766`)).json() as any;
  assert.equal(pub.statusLabel, "Approved");
  assert.equal(pub.adminNote, "Your visa is ready");
  assert.equal(pub.quotedAmount, 25000);
  assert.equal(pub.internalNote, undefined);
  const key = a.attachments[0].key;
  const f = await app().request(`/admin/visa/applications/${appId}/file?key=${encodeURIComponent(key)}`, {}, env);
  assert.equal(f.status, 200);
  assert.equal(f.headers.get("Content-Type"), "application/pdf");
  assert.equal((await app().request(`/admin/visa/applications/${appId}/file?key=other`, {}, env)).status, 404);
  assert.equal((await json(`/admin/visa/applications/${appId}`, "PATCH", { status: "DONE" })).status, 400);
});

test(`limit: ${VISA_APPLY_PER_IP_HOUR} applications per IP per hour`, async () => {
  for (let i = 0; i < VISA_APPLY_PER_IP_HOUR; i++) await apply(applyForm({ serviceId: "x", name: "A", phone: "1" }), "9.9.9.9");
  assert.equal((await apply(applyForm({ serviceId: umrahId, name: "Ravi", phone: "9846606766" }), "9.9.9.9")).status, 429);
});
