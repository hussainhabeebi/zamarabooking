# Database: Cloudflare D1

The platform uses one database, **Cloudflare D1** (SQLite), bound to the API Worker as `DB`
(`apps/api/wrangler.toml`). Neon / Postgres, Hyperdrive and the `DATABASE_URL` secret are no longer used.

## Layout

| What | Where |
|---|---|
| Schema (Drizzle) | `packages/db/src/schema/*.ts` (column helpers in `columns.ts`) |
| Client | `packages/db/src/client.ts`: `createDb(env.DB)`, `batchAll(db, [...])` |
| Migrations | `packages/db/drizzle/d1/` (applied by wrangler, tracked in the `d1_migrations` table) |
| Keep the old tenant id | `scripts/d1-keep-tenant-id.mjs` (`pnpm db:keep-tenant-id`) |
| Test database | `apps/api/test/fixtures/d1-sqlite.ts`: in-memory SQLite (node:sqlite) behind the D1 API |

How values are stored:

- timestamps: TEXT, ISO-8601 UTC (`2026-01-31T09:15:00.000Z`), returned to code as `Date`;
- money (`decimal`): NUMERIC, returned as a string with its scale (`"1250.00"`);
- `jsonb` columns and the old `text[]` columns: TEXT holding JSON;
- booleans: INTEGER 0/1; dates: TEXT `YYYY-MM-DD`.

D1 limits to keep in mind: 100 bound parameters per statement (the client writes values into the SQL
when a statement needs more), 100 KB per SQL statement, no interactive transactions. Use one
conditional statement, or `batchAll()` (a D1 batch runs as one transaction).

## First-time setup (fresh D1, Neon left as it is)

D1 starts empty: no data is copied from Neon, and nothing in Neon is changed or deleted. The
API does not use Neon at all.

From the repository root:

1. `cd apps/api && pnpm exec wrangler d1 create zamra-db`, and put the printed `database_id` into
   `apps/api/wrangler.toml` (`[[d1_databases]]`, replacing `REPLACE_WITH_D1_DATABASE_ID`).
2. `pnpm db:migrate` — creates the tables and the platform tenant (`zamra`), its supplier
   configs, default markup rule and the `admin@zamrabooking.com` user (no password).
3. `pnpm db:keep-tenant-id` — gives the new `zamra` tenant the id it had in Neon (read from the
   `admin_settings:<tenantId>:…` keys in TENANT_CACHE_KV), so the saved Admin settings (Akbar,
   TripJack, payments, manual fares, analytics, …) keep working. Run it before anyone books.
4. Admin login: set the Worker secrets `PLATFORM_ADMIN_EMAIL` (your admin email) and
   `PLATFORM_ADMIN_PASSWORD`, deploy the API, then call once
   `curl -X POST https://api.zamrabooking.com/api/auth/admin-init`.
   It creates that SUPER_ADMIN user (or sets the password of the seeded admin). Sign in, then
   delete `PLATFORM_ADMIN_PASSWORD` (`pnpm exec wrangler secret delete PLATFORM_ADMIN_PASSWORD`).
   Other staff, agents and customers sign up / are added again from Admin.
5. Optional clean-up: `pnpm exec wrangler secret delete DATABASE_URL` and the Hyperdrive config.
   The Neon project itself can stay as an archive of the old data.

The `deploy.yml` workflow applies new D1 migrations before each API deploy.

Local development: `pnpm db:migrate:local`, `pnpm db:keep-tenant-id --local` (optional), then
`pnpm --filter @zamrabooking/api dev`.

What starts empty in D1: bookings, payments, wallets and their balances, agents, customers,
staff accounts, manual fares, logs and analytics. They remain readable in Neon (when its quota
allows) but the site no longer reads them.

## Schema changes

Edit `packages/db/src/schema/*.ts`, then `pnpm db:generate` (writes a new file to
`packages/db/drizzle/d1`) and apply it with `pnpm db:migrate`.
