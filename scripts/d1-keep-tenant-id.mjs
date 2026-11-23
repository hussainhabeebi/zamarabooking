#!/usr/bin/env node
// Fresh D1 start: give the platform tenant (slug "zamra") the SAME id it had in Neon.
//
// Admin settings (Akbar, TripJack, payments, manual fares, analytics …) are stored in the
// TENANT_CACHE_KV namespace under "admin_settings:<tenantId>:…". The D1 seed creates the
// tenant with a new random id, so without this step those settings would not be found.
//
//   pnpm db:keep-tenant-id                 # finds the id from the KV keys (remote)
//   pnpm db:keep-tenant-id <tenant-id>     # or give it yourself
//   pnpm db:keep-tenant-id --local [id]    # against the local D1 / KV (wrangler dev)
//
// Run it right after `pnpm db:migrate`, before anyone signs up or books. It only changes the
// seed rows (tenant, admin user, supplier configs, default markup rule). Neon is not touched.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = path.join(root, "apps/api");
const args = process.argv.slice(2);
const where = args.includes("--local") ? "--local" : "--remote";
let id = args.find((a) => !a.startsWith("--"));

const wrangler = (...a) => execFileSync("pnpm", ["exec", "wrangler", ...a], { cwd: apiDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

if (!id) {
  const toml = readFileSync(path.join(apiDir, "wrangler.toml"), "utf8");
  const ns = /binding\s*=\s*"TENANT_CACHE_KV"\s*\n\s*id\s*=\s*"([^"]+)"/.exec(toml)?.[1];
  if (!ns) throw new Error("TENANT_CACHE_KV namespace id not found in apps/api/wrangler.toml");
  const out = wrangler("kv", "key", "list", "--namespace-id", ns, "--prefix", "admin_settings:", where);
  const keys = JSON.parse(out.slice(out.indexOf("[")));
  const ids = [...new Set(keys.map((k) => k.name.split(":")[1]).filter(Boolean))];
  if (ids.length !== 1) {
    console.error(ids.length ? `Several tenant ids in KV: ${ids.join(", ")}. Pass the platform tenant's id as an argument.` : "No admin_settings keys in KV — nothing to keep. The fresh tenant id is fine.");
    process.exit(ids.length ? 1 : 0);
  }
  id = ids[0];
  console.log(`Tenant id from KV settings: ${id}`);
}
if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new Error(`Not a tenant id: ${id}`);

const sql = `
PRAGMA defer_foreign_keys = true;
UPDATE users                   SET tenant_id = '${id}' WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'zamra');
UPDATE tenant_supplier_configs SET tenant_id = '${id}' WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'zamra');
UPDATE markup_rules            SET tenant_id = '${id}' WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'zamra');
UPDATE tenants                 SET id        = '${id}' WHERE slug = 'zamra';
SELECT id, slug FROM tenants WHERE slug = 'zamra';`;
console.log(wrangler("d1", "execute", "zamra-db", where, "--command", sql));
console.log(`Platform tenant now uses id ${id}. Existing admin settings in KV apply again.`);
