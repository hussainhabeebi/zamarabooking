// One-off data move: Neon (Postgres) → Cloudflare D1 (SQLite).
//
// Reads every table of the schema from Neon and writes an SQL file of INSERT statements
// for D1. The file first DELETEs all rows (including the seed rows the D1 migrations
// created), so importing it replaces the D1 data with the Neon data.
//
//   NEON_DATABASE_URL="postgresql://…" pnpm db:export-neon [--out neon-data.sql] [--skip-logs]
//   cd apps/api && pnpm exec wrangler d1 execute zamra-db --remote --file ../../neon-data.sql
//
// --skip-logs leaves out supplier_api_logs, supplier_exchanges, audit_logs, email_logs,
// search_events and site_visits (large, not needed to run the site).
//
// Neon must be reachable: while the project is over its quota (HTTP 402) every query fails;
// wait for the quota to reset or raise the plan, run this once, then switch to D1.
import { neon } from "@neondatabase/serverless";
import { writeFileSync } from "node:fs";
import { is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "../src/schema/index.js";

const LOG_TABLES = new Set(["supplier_api_logs", "supplier_exchanges", "audit_logs", "email_logs", "search_events", "site_visits"]);
// D1 rejects a single SQL statement over 100 KB.
const MAX_STATEMENT_BYTES = 100_000;

type Query = (text: string) => Promise<{ r: Record<string, unknown> }[]>;
type TableConfig = ReturnType<typeof getTableConfig>;

/** Tables ordered parents first (by their foreign keys), so every row's references exist when inserted. */
function parentsFirst(tables: TableConfig[]): TableConfig[] {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const done = new Set<string>(), out: TableConfig[] = [];
  const visit = (t: TableConfig, path: Set<string>) => {
    if (done.has(t.name) || path.has(t.name)) return;
    path.add(t.name);
    for (const fk of t.foreignKeys) {
      const parent = getTableConfig(fk.reference().foreignTable).name;
      if (parent !== t.name && byName.has(parent)) visit(byName.get(parent)!, path);
    }
    done.add(t.name); out.push(t);
  };
  for (const t of [...tables].sort((a, b) => a.name.localeCompare(b.name))) visit(t, new Set());
  return out;
}

type Kind = "timestamp" | "decimal" | "json" | "boolean" | "integer" | "text";

function kindOf(col: { columnType: string; getSQLType(): string }): Kind {
  const t = col.getSQLType().toLowerCase();
  if (col.columnType === "SQLiteCustomColumn") return t === "numeric" ? "decimal" : "timestamp";
  if (col.columnType === "SQLiteBoolean") return "boolean";
  if (col.columnType === "SQLiteTextJson") return "json";
  if (col.columnType === "SQLiteInteger") return "integer";
  return "text";
}

function literal(value: unknown, kind: Kind): string {
  if (value === null || value === undefined) return "NULL";
  switch (kind) {
    case "boolean": return value ? "1" : "0";
    case "integer": return String(Math.trunc(Number(value)));
    case "decimal": {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`Bad number ${String(value)}`);
      return String(value);
    }
    case "timestamp": {
      // to_jsonb gives "2026-01-31T09:15:00.123456+00:00"; keep milliseconds, store as UTC ISO.
      const s = String(value).replace(/(\.\d{3})\d+/, "$1");
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) throw new Error(`Bad timestamp ${String(value)}`);
      return `'${d.toISOString()}'`;
    }
    case "json": return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
    default: return `'${String(value).replace(/'/g, "''")}'`;
  }
}

export async function exportSql(query: Query, opts: { skipLogs?: boolean; log?: (m: string) => void } = {}): Promise<string> {
  const log = opts.log ?? console.log;
  const tables = parentsFirst((Object.values(schema) as unknown[])
    .filter((v): v is SQLiteTable => is(v, SQLiteTable)).map((t) => getTableConfig(t)));

  const lines: string[] = [
    "-- Neon → D1 data export. Replaces all rows in the D1 database.",
    `-- Generated ${new Date().toISOString()}`,
    "PRAGMA defer_foreign_keys = true;",
  ];
  for (const t of [...tables].reverse()) lines.push(`DELETE FROM "${t.name}";`);

  for (const t of tables) {
    if (opts.skipLogs && LOG_TABLES.has(t.name)) { log(`skip  ${t.name}`); continue; }
    const cols = t.columns.map((c) => ({ name: c.name, kind: kindOf(c as never) }));
    const rows = await query(`SELECT to_jsonb(t) AS r FROM "${t.name}" t`);
    let skipped = 0;
    for (const { r } of rows) {
      const values = cols.map((c) => literal(r[c.name], c.kind));
      const stmt = `INSERT INTO "${t.name}" (${cols.map((c) => `"${c.name}"`).join(", ")}) VALUES (${values.join(", ")});`;
      if (Buffer.byteLength(stmt) > MAX_STATEMENT_BYTES) {
        skipped++;
        log(`  ${t.name} ${String(r.id ?? "")}: row is over 100 KB — left out (D1 statement limit)`);
        continue;
      }
      lines.push(stmt);
    }
    log(`table ${t.name}: ${rows.length - skipped} rows${skipped ? ` (${skipped} too large, left out)` : ""}`);
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const args = process.argv.slice(2);
  const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : "neon-data.sql";
  const url = process.env.NEON_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error("Set NEON_DATABASE_URL to the Neon connection string.");
    process.exit(1);
  }
  const pg = neon(url);
  const sqlText = await exportSql((text) => pg(text) as unknown as Promise<{ r: Record<string, unknown> }[]>, { skipLogs: args.includes("--skip-logs") });
  writeFileSync(out, sqlText);
  console.log(`\nWrote ${out}. Import it with:\n  cd apps/api && pnpm exec wrangler d1 execute zamra-db --remote --file ${out.startsWith("/") ? out : `../../${out}`}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
