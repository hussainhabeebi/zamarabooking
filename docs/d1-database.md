# Database: Cloudflare D1

The platform uses one database, **Cloudflare D1** (SQLite), bound to the API Worker as `DB`
(`apps/api/wrangler.toml`). Neon / Postgres, Hyperdrive and the `DATABASE_URL` secret are no longer used.

## Layout

| What | Where |
|---|---|
| Schema (Drizzle) | `packages/db/src/schema/*.ts` (column helpers in `columns.ts`) |
| Client | `packages/db/src/client.ts`: `createDb(env.DB)`, `batchAll(db, [...])` |
| Migrations | `packages/db/drizzle/d1/` (applied by wrangler, tracked in the `d1_migrations` table) |
| Neon → D1 data export | `packages/db/scripts/export-neon-to-d1.ts` |
| Test database | `apps/api/test/fixtures/d1-sqlite.ts`: in-memory SQLite (node:sqlite) behind the D1 API |

How values are stored:

- timestamps: TEXT, ISO-8601 UTC (`2026-01-31T09:15:00.000Z`), returned to code as `Date`;
- money (`decimal`): NUMERIC, returned as a string with its scale (`"1250.00"`);
- `jsonb` columns and the old `text[]` columns: TEXT holding JSON;
- booleans: INTEGER 0/1; dates: TEXT `YYYY-MM-DD`.

D1 limits to keep in mind: 100 bound parameters per statement (the client writes values into the SQL
when a statement needs more), 100 KB per SQL statement, no interactive transactions. Use one
conditional statement, or `batchAll()` (a D1 batch runs as one transaction).

## First-time setup

From `apps/api`:

1. `pnpm exec wrangler d1 create zamra-db` and put the printed `database_id` into `wrangler.toml`
   (`[[d1_databases]]`, replacing `REPLACE_WITH_D1_DATABASE_ID`).
2. `pnpm exec wrangler d1 migrations apply zamra-db --remote` (creates the tables and the
   platform tenant / admin seed). The `deploy.yml` workflow runs this before deploying the API.
3. Move the existing data (next section), then deploy the API.
4. After the API runs on D1, remove the old Worker secret: `pnpm exec wrangler secret delete DATABASE_URL`,
   and delete the Hyperdrive config and the `DATABASE_URL` GitHub secret.

Local development: `pnpm db:migrate:local`, then `pnpm --filter @zamrabooking/api dev`.

## Moving the data from Neon

Neon answers nothing while the project is over its quota (HTTP 402). Run the export once Neon is
reachable again (quota reset or plan raised for a day):

```sh
NEON_DATABASE_URL="postgresql://…" pnpm db:export-neon --out neon-data.sql   # add --skip-logs to leave out log tables
cd apps/api && pnpm exec wrangler d1 execute zamra-db --remote --file ../../neon-data.sql
```

The file first deletes every row in D1 (including the seed rows), then inserts all Neon rows, so
the import replaces the D1 data and can be repeated. Rows over D1's 100 KB statement limit are left
out and listed by the script (normally only very large log rows).

## Schema changes

Edit `packages/db/src/schema/*.ts`, then `pnpm db:generate` (writes a new file to
`packages/db/drizzle/d1`) and apply it with `pnpm db:migrate`.
